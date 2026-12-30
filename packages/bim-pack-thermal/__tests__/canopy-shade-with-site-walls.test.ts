// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * A canopy over a window, on a site with freestanding walls. The shade in the
 * energy export comes from the roof parts past the building's own rooms.
 *
 * Before, one box round every room and every wall in the model stood for the
 * building. A trash enclosure across the yard stretched the box over the
 * canopy, so the canopy left the export with no warning.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { extractModelAnalyticalBoundaries, type ModelState, type Vec2 } from "@permitzip/bim-kernel";
import { twoLevels, type Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import { compileModelToEpJson } from "../src";
import { evaluateAnalyticalDesignDaySpaces, sunlitShare } from "../src/solver/analytical-design-day";

beforeAll(() => {
  installFirstPartyAddOns();
});

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];

function walls(m: Log, prefix: string, outline: readonly Vec2[], heightMm: number): void {
  outline.forEach((start, i) => m.ok({
    type: "create_element", kind: "wall", elementId: `${prefix}${i}`, levelId: "L1",
    placement: { kind: "line", start, end: outline[(i + 1) % outline.length]! }, size: { thicknessMm: 200, heightMm },
  }));
}
function roof(m: Log, id: string, outline: readonly Vec2[], undersideMm: number): void {
  m.ok({ type: "create_element", kind: "architecture.roof", elementId: id, levelId: "L1", size: { thicknessMm: 200 }, placement: { kind: "area", outline: [...outline] }, values: { "architecture.base_offset_mm": undersideMm } });
}
function room(m: Log, id: string, outline: readonly Vec2[]): void {
  m.ok({ type: "create_space", spaces: [{ spaceId: id, levelId: "L1", outline: [...outline], number: id, name: "Office" }] });
}

const SHELL = rect(0, 0, 10_000, 6000);
/** 4 m by 2 m over the south window. */
const CANOPY = rect(3000, -2000, 7000, 0);

/** A 10 x 6 m office with a 3 m south window, a canopy over it, and what else stands on the site. */
function office(more: (m: Log) => void = () => {}, drawn: { shell?: readonly Vec2[]; floor?: readonly Vec2[]; canopy?: readonly Vec2[] } = {}): ModelState {
  const m = twoLevels("canopy-and-site-walls");
  const shell = drawn.shell ?? SHELL;
  walls(m, "w", shell, 3600);
  m.ok({ type: "create_hosted", elementId: "window", kind: "opening", openingType: "window", hostId: "w0", s: 5000, side: 1, size: { widthMm: 3000, heightMm: 1800 } });
  room(m, "101", drawn.floor ?? shell);
  roof(m, "roof", shell, 3600);
  roof(m, "canopy", drawn.canopy ?? CANOPY, 3000);
  more(m);
  return m.head;
}
/** A walled enclosure to the south-west and a screen wall to the north-east: together they box in the whole site. */
const siteWalls = (m: Log): void => {
  walls(m, "enclosure", rect(-12_000, -9000, -8000, -6000), 1800);
  m.ok({ type: "create_element", kind: "wall", elementId: "screen", levelId: "L1", placement: { kind: "line", start: { x: 16_000, y: 9000 }, end: { x: 16_000, y: 12_000 } }, size: { thicknessMm: 200, heightMm: 1800 } });
};

const shading = (model: ModelState) => compileModelToEpJson(model).epJson["Shading:Building:Detailed"];
const area = (model: ModelState, id: string): number => extractModelAnalyticalBoundaries(model).shadingSurfaces.filter((s) => s.sourceElementId === id).reduce((sum, s) => sum + s.grossAreaM2, 0);
const solarW = (model: ModelState): number => {
  const space = evaluateAnalyticalDesignDaySpaces({ model }).spaces.find((s) => s.spaceId === "101");
  if (!space) throw new Error("no room 101");
  return space.coolingSensibleW;
};

describe("a canopy over a window, on a site with freestanding walls", () => {
  const alone = () => office();
  const onSite = () => office(siteWalls);

  it("writes the canopy as shade when the building stands alone", () => {
    expect(area(alone(), "canopy")).toBeCloseTo(8, 6);
    expect(Object.keys(shading(alone()) ?? {}).filter((name) => name.includes("canopy"))).toHaveLength(1);
    expect(compileModelToEpJson(alone()).warnings.join("\n")).not.toContain("bound no room");
  });

  it("writes the same shade once the walls are drawn", () => {
    expect(shading(onSite())).toEqual(shading(alone()));
    expect(solarW(onSite())).toBeCloseTo(solarW(alone()), 6);
  });

  it("says which walls the export leaves out", () => {
    const { warnings } = compileModelToEpJson(onSite());
    const left = warnings.filter((w) => w.includes("bound no room"));
    expect(left).toHaveLength(1);
    // A script keeps the first 50 warnings, so a big model must not push this one out.
    expect(warnings[0]).toBe(left[0]);
    expect(left[0]).toContain("enclosure0, enclosure1, enclosure2, enclosure3, screen");
    expect(extractModelAnalyticalBoundaries(onSite()).shadingOmissions.map((o) => o.elementId).sort()).toEqual(["enclosure0", "enclosure1", "enclosure2", "enclosure3", "screen"]);
  });

  it("leaves out nothing worth a warning when a wall or canopy is too far to shade a room", () => {
    // Followed to a sun 5° up, a shadow is 11.4 times as long as its height: 20.6 m for a 1.8 m wall.
    const far = office((m) => {
      walls(m, "near", rect(30_000, 0, 34_000, 3000), 1800);
      walls(m, "far", rect(31_000, 5000, 34_000, 8000), 1800);
      roof(m, "far-canopy", rect(80_000, 0, 84_000, 3000), 3000);
    });
    const { shadingOmissions, shadingSurfaces } = extractModelAnalyticalBoundaries(far);
    expect(shadingOmissions.map((o) => o.elementId).sort()).toEqual(["near0", "near2", "near3"]);
    expect(shadingSurfaces.map((s) => s.sourceElementId)).toEqual(["canopy"]);
  });

  it("keeps the shade beside a second building, and gives that building its own", () => {
    const shed = rect(-14_000, -12_000, -10_000, -9000);
    const both = office((m) => {
      walls(m, "shed", shed, 2400);
      room(m, "S1", shed);
      roof(m, "shed-roof", rect(-14_000, -13_000, -10_000, -9000), 2400);
      m.ok({ type: "create_element", kind: "wall", elementId: "screen", levelId: "L1", placement: { kind: "line", start: { x: 16_000, y: 9000 }, end: { x: 16_000, y: 12_000 } }, size: { thicknessMm: 200, heightMm: 1800 } });
    });
    expect(area(both, "canopy")).toBeCloseTo(8, 6);
    expect(area(both, "shed-roof")).toBeCloseTo(4, 6);
  });

  it("shades the notch of an L-shaped building", () => {
    const shell: Vec2[] = [{ x: 0, y: 0 }, { x: 10_000, y: 0 }, { x: 10_000, y: 3000 }, { x: 4000, y: 3000 }, { x: 4000, y: 6000 }, { x: 0, y: 6000 }];
    expect(area(office(undefined, { shell, canopy: rect(4000, 3000, 7000, 5000) }), "canopy")).toBeCloseTo(6, 6);
  });

  it("adds no shade from the building's own roof, with rooms drawn to the wall faces", () => {
    const floor = rect(100, 100, 9900, 5900);
    expect(area(office(siteWalls), "roof")).toBe(0);
    expect(area(office(siteWalls, { floor }), "roof")).toBe(0);
    expect(area(office(siteWalls, { floor }), "canopy")).toBeCloseTo(8, 6);
  });
});

describe("a canopy over a glass wall", () => {
  function glassOffice(canopy?: Vec2[], withWindow = false) {
    const m = twoLevels("glass-office");
    const ratings = { "architecture.thermal_transmittance": 2.27, "architecture.shgc": 0.5 };
    walls(m, "w", SHELL, 3600);
    m.ok({ type: "set_element_values", elementIds: ["w0"], values: { ...ratings, "material.id": "architecture.curtain_wall_glass" } });
    if (withWindow) {
      m.ok({ type: "create_hosted", elementId: "window", kind: "opening", openingType: "window", hostId: "w0", s: 5000, side: 1, size: { widthMm: 3000, heightMm: 1800 }, values: ratings });
    }
    room(m, "101", SHELL);
    roof(m, "roof", SHELL, 3600);
    if (canopy) roof(m, "canopy", canopy, 4000);
    const result = evaluateAnalyticalDesignDaySpaces({ model: m.head });
    const face = result.boundaries.spaces[0]?.surfaces.find((s) => s.glazedWall);
    expect(face?.netAreaM2).toBeCloseTo(withWindow ? 30.6 : 36, 6);
    return result.spaces[0]!;
  }

  it("cuts direct gain while leaving diffuse light and the heating load", () => {
    const clear = glassOffice();
    const shaded = glassOffice(rect(-5000, -8000, 15_000, 0));
    expect(shaded.components.glazingSolarW).toBeGreaterThan(0);
    expect(shaded.components.glazingSolarW).toBeLessThan(clear.components.glazingSolarW);
    expect(shaded.coolingSensibleW).toBeLessThan(clear.coolingSensibleW);
    expect(shaded.heatingTotalW).toBe(clear.heatingTotalW);
  });

  it("counts a matching window once, even when only part of the wall is shaded", () => {
    const clear = glassOffice();
    for (const canopy of [undefined, CANOPY]) {
      const wall = canopy ? glassOffice(canopy) : clear;
      const split = glassOffice(canopy, true);
      expect(split.components.glazingSolarW).toBeCloseTo(wall.components.glazingSolarW, 2);
      expect(split.coolingSensibleW).toBeCloseTo(wall.coolingSensibleW, 2);
    }
  });
});

describe("the share of a window an overhang leaves in the sun", () => {
  // 1 m square, facing south, with an eave 0.5 m deep and 0.2 m above its head.
  const window = [[0, 0, 0], [1000, 0, 0], [1000, 0, 1000], [0, 0, 1000]] as const;
  const eave = [[-3000, -500, 1200], [4000, -500, 1200], [4000, 0, 1200], [-3000, 0, 1200]] as const;
  const south = [0, -1, 0] as const;
  const sun = (altitude: number, fromSouth = 0) => {
    const [a, b] = [(altitude * Math.PI) / 180, (fromSouth * Math.PI) / 180];
    return [Math.cos(a) * Math.sin(b), -Math.cos(a) * Math.cos(b), Math.sin(a)] as const;
  };

  it("follows the sun", () => {
    // Shadow drop = 0.5 m x tan(altitude): 0.5 m at 45°, less the 0.2 m gap, is 0.3 m of shade.
    expect(sunlitShare(window, south, [eave], sun(45))).toBeCloseTo(0.7, 3);
    // 0.5 x tan 20° = 0.18 m, short of the window's head.
    expect(sunlitShare(window, south, [eave], sun(20))).toBe(1);
    // 0.5 x tan 70° = 1.37 m, past the sill.
    expect(sunlitShare(window, south, [eave], sun(70))).toBe(0);
    // From 60° to the side the sun looks steeper across the window: 0.5 x tan 30° / cos 60° = 0.577 m.
    expect(sunlitShare(window, south, [eave], sun(30, 60))).toBeCloseTo(1 - 0.377, 3);
  });

  it("counts shade once where overhangs overlap, and none from behind the window", () => {
    expect(sunlitShare(window, south, [eave, eave], sun(45))).toBeCloseTo(0.7, 3);
    const behind = eave.map(([x, y, z]) => [x, y + 500, z] as const);
    expect(sunlitShare(window, south, [behind], sun(45))).toBe(1);
    expect(sunlitShare(window, [0, 1, 0], [eave], sun(45))).toBe(1);
  });
});
