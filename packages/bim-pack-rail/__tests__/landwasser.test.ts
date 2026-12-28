/** @jest-environment node */
import { readIfcSource } from "@permitzip/bim-ifc";
import { evaluateAlignmentFrame } from "@permitzip/bim-kernel";
import { decodeBridgeAlignment } from "@permitzip/bim-pack-bridge";
import { buildLandwasser } from "../../bim-pack-bridge/examples/landwasser/model";
import { landwasserRail } from "../examples/landwasser";
import { buildRailSummary, decodeRailTrackCorridor } from "../src";

describe("standalone Landwasser railway", () => {
  const { model, findings, ifc, packs } = buildLandwasser(landwasserRail);
  const elements = model.elements;

  it("adds the railway without replacing the base structure, terrain or views", () => {
    expect(findings).toEqual([]);
    expect(packs.map(p => p.manifest.id)).toEqual(["bridge", "rail"]);
    const bridge = buildLandwasser().model;
    for (const [id, record] of Object.entries(bridge.elements)) {
      if (record.kind.startsWith("bridge.") || record.kind === "view" || id === "swiss-relief") {
        expect(elements[id]).toEqual(record);
      }
    }
    expect(buildRailSummary(elements)).toMatchObject({
      trackCorridorCount: 2, totalTrackKm: 0.196, oleStructureCount: 12, oleWireSpanCount: 2,
    });
  });

  it("meets the ballasted approach at the same position, direction and gauge", () => {
    const track = decodeRailTrackCorridor(elements["track-albula"])!.railTrack;
    const approach = decodeRailTrackCorridor(elements["track-approach"])!.railTrack;
    expect(track).toMatchObject({ alignmentId: "albula", gaugeMm: 1000, trackForm: "slab" });
    expect(approach).toMatchObject({ alignmentId: "approach", gaugeMm: 1000, trackForm: "ballasted" });
    if (!track.alignmentId || !approach.alignmentId) throw new Error("Missing rail alignment reference");
    const main = decodeBridgeAlignment(elements[track.alignmentId])!.alignmentSpec;
    const west = decodeBridgeAlignment(elements[approach.alignmentId])!.alignmentSpec;
    const a = evaluateAlignmentFrame(main, track.endDistanceMm);
    const b = evaluateAlignmentFrame(west, approach.startDistanceMm);
    expect(a.origin.x).toBeCloseTo(b.origin.x, 3);
    expect(a.origin.y).toBeCloseTo(b.origin.y, 3);
    expect(a.origin.z).toBeCloseTo(b.origin.z, 3);
    expect(a.directionRad).toBeCloseTo(b.directionRad, 6);
  });

  it("puts both bogies of each stationary car on the curve within 3 mm", () => {
    const main = decodeBridgeAlignment(elements.albula)!.alignmentSpec;
    for (let i = 0; i < 5; i++) {
      const car = elements["RhB-" + (i + 1)];
      if (car?.kind !== "part") throw new Error("Missing carriage");
      const angle = car.rotationDeg * Math.PI / 180;
      for (const dx of [-5130, 5130]) {
        const { origin } = evaluateAlignmentFrame(main, 28800 + i * 15050 + dx);
        const x = car.position.x + Math.cos(angle) * dx;
        const y = car.position.y + Math.sin(angle) * dx;
        expect(Math.hypot(x - origin.x, y - origin.y)).toBeLessThan(3);
      }
    }
  });

  it("keeps the train and site out of the railway IFC and reads every product with bounds", () => {
    expect(ifc).toContain("IFCRAILWAY(");
    expect(ifc).not.toContain("RhB-");
    const { products } = readIfcSource(ifc, { sourceId: "rail", label: "Landwasser", disciplines: ["structural", "civil"] });
    expect(products).toHaveLength(292);
    expect(products.filter(p => p.entity === "IfcAlignment")).toHaveLength(2);
    expect(products.filter(p => p.entity === "IfcRail")).toHaveLength(2);
    expect(products.every(p => p.geometry.bounds)).toBe(true);
  });
});
