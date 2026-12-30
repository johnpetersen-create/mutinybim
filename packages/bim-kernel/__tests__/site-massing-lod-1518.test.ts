/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Campus & downtown-scale surrounding massing (up to 2,000 footprints),
 * distance-based footprint LOD simplification, and `site:large_massing` gating (#1518).
 */
import {
  DEFAULT_SETTINGS,
  LEGACY_MAX_SITE_MASSING,
  MAX_SITE_MASSING,
  MASSING_LOD_MID_MM,
  MASSING_LOD_NEAR_MM,
  SITE_LARGE_MASSING_FEATURE,
  executeCommand,
  mergeSiteMassing,
  orientedMassingBox,
  prepareSiteMassingImport,
  simplifySiteMassingOutline,
  siteOf,
  withUpgradePolicy,
  type ModelState,
  type Revision,
  type SiteContextMassing,
  type Vec2,
} from "../src";

function emptyModel(): ModelState {
  return {
    modelId: "massing-1518",
    revision: 0 as Revision,
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

function complexRing(cx: number, cy: number, r = 12_000, sides = 16): Vec2[] {
  const pts: Vec2[] = [];
  for (let i = 0; i < sides; i += 1) {
    const a = (i / sides) * Math.PI * 2;
    // Slight jitter on alternating vertices to test RDP + OBB simplification.
    const rad = r + (i % 2 === 0 ? 400 : -400);
    pts.push({ x: cx + Math.cos(a) * rad, y: cy + Math.sin(a) * rad });
  }
  return pts;
}

function block(i: number, distMm: number): SiteContextMassing {
  const angle = (i * 2.39996) % (Math.PI * 2);
  const cx = Math.cos(angle) * distMm;
  const cy = Math.sin(angle) * distMm;
  return {
    id: `bldg-${i}`,
    outline: [
      { x: cx - 5000, y: cy - 4000 },
      { x: cx + 5000, y: cy - 4000 },
      { x: cx + 5000, y: cy + 4000 },
      { x: cx - 5000, y: cy + 4000 },
    ],
    heightMm: 10_000 + (i % 5) * 3000,
  };
}

describe("campus-scale surrounding massing & distance LOD (#1518)", () => {
  it("simplifies footprints by distance: near preserved, mid RDP-reduced, far 4-corner OBB", () => {
    const nearRing = complexRing(50_000, 0, 12_000, 20);
    expect(simplifySiteMassingOutline(nearRing, 50_000)).toEqual(nearRing);

    const midRing = complexRing(250_000, 0, 12_000, 24);
    const midOut = simplifySiteMassingOutline(midRing, 250_000);
    expect(midOut.length).toBeGreaterThanOrEqual(3);
    expect(midOut.length).toBeLessThan(midRing.length);

    const farRing = complexRing(600_000, 0, 12_000, 24);
    const farOut = simplifySiteMassingOutline(farRing, MASSING_LOD_MID_MM + 100_000);
    expect(farOut).toHaveLength(4);

    // Rotated rectangle keeps tight OBB dimensions.
    const theta = Math.PI / 6;
    const c = Math.cos(theta);
    const s = Math.sin(theta);
    const rotRect: Vec2[] = [
      { x: -10_000, y: -5_000 },
      { x: 10_000, y: -5_000 },
      { x: 10_000, y: 5_000 },
      { x: -10_000, y: 5_000 },
    ].map((p) => ({ x: p.x * c - p.y * s + 100_000, y: p.x * s + p.y * c + 50_000 }));
    const obb = orientedMassingBox(rotRect);
    expect(obb).not.toBeNull();
    const dims = [obb!.widthMm, obb!.depthMm].sort((a, b) => a - b);
    expect(dims[0]).toBeCloseTo(10_000, 0);
    expect(dims[1]).toBeCloseTo(20_000, 0);
  });

  it("allows up to 2,000 buildings when peers advertise site:large_massing and refuses >256 on older peers", () => {
    const campus = Array.from({ length: 400 }, (_, i) => block(i, i < 50 ? 60_000 : 300_000 + i * 500));
    expect(mergeSiteMassing([], campus)).toHaveLength(400);

    // Refuses > 256 when older peer doesn't read site:large_massing.
    const oldPeer = withUpgradePolicy(
      (f) => f !== SITE_LARGE_MASSING_FEATURE,
      () => executeCommand(emptyModel(), { type: "set_site_visual_context", surroundingMassing: campus }),
    );
    expect(oldPeer.ok).toBe(false);
    if (!oldPeer.ok) expect(oldPeer.error.message).toContain(`${LEGACY_MAX_SITE_MASSING}`);

    // Accepts 400 buildings on modern peers.
    const modern = withUpgradePolicy(
      () => true,
      () => executeCommand(emptyModel(), { type: "set_site_visual_context", surroundingMassing: campus }),
    );
    expect(modern.ok).toBe(true);
    if (modern.ok) {
      expect(siteOf(modern.model).visualContext?.surroundingMassing).toHaveLength(400);
    }

    // Still enforces the upper bound MAX_SITE_MASSING (2,000).
    const tooMany = Array.from({ length: MAX_SITE_MASSING + 1 }, (_, i) => block(i, 200_000));
    expect(() => mergeSiteMassing([], tooMany)).toThrow(`The site limit is ${MAX_SITE_MASSING}`);
  });

  it("applies distance LOD automatically in prepareSiteMassingImport when importing >256 footprints", () => {
    const origin = { latitudeDeg: 37.5407, longitudeDeg: -77.436, trueNorthDeg: 0 };
    const features = Array.from({ length: 300 }, (_, i) => {
      // Spread from 30 m out to 650 m north of origin, 16-vertex circles.
      const distM = 30 + i * 2.1;
      const dLat = distM / 111_111;
      const rLat = 8 / 111_111;
      const rLon = 8 / (111_111 * Math.cos((origin.latitudeDeg * Math.PI) / 180));
      const ring: [number, number][] = [];
      for (let k = 0; k < 16; k += 1) {
        const a = (k / 16) * Math.PI * 2;
        ring.push([origin.longitudeDeg + Math.cos(a) * rLon, origin.latitudeDeg + dLat + Math.sin(a) * rLat]);
      }
      ring.push(ring[0]!);
      return {
        type: "Feature",
        id: `osm-${i}`,
        properties: { height: 12 },
        geometry: { type: "Polygon", coordinates: [ring] },
      };
    });
    const prepared = prepareSiteMassingImport({ type: "FeatureCollection", features }, origin, { maxFootprints: 300 });
    expect(prepared.massing).toHaveLength(300);
    // Nearest building (< 150 m) keeps its full 16-vertex ring.
    expect(prepared.massing[0]!.outline.length).toBeGreaterThan(8);
    // Farthest building (> 400 m) is simplified to a 4-corner oriented box.
    expect(prepared.massing[prepared.massing.length - 1]!.outline).toHaveLength(4);
    expect(MASSING_LOD_NEAR_MM).toBe(150_000);
  });
});
