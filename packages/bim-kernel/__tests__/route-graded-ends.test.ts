/** @jest-environment node */
import { validateModel } from "../src";
import { K15Model, LAV, PVC, SAN } from "./k15-fixtures";

const base = { type: "route_run", levelId: "lvl-1", domain: "pipe", size: PVC(2), system: SAN } as const;
const high = { kind: "run_end", elementId: "high-s1", port: "end" } as const;
const low = { kind: "run_end", elementId: "low-s1", port: "start" } as const;
const join = { ...base, idPrefix: "join", from: high, to: low, points: [] };

function gap(lowZ = 937.5, runMm = 3000, y = 0): K15Model {
  const m = new K15Model();
  m.ok({ ...base, idPrefix: "high", elevationMm: 1025, points: [{ x: -1200, y: 0 }, { x: 0, y: 0 }] });
  m.ok({ ...base, idPrefix: "low", elevationMm: lowZ, points: [{ x: runMm, y }, { x: runMm + 1200, y }] });
  return m;
}

describe("grading between two fixed side-facing ends", () => {
  it.each([false, true])("joins the 3000 mm gap at 1 in 48 in a single piece (reverse %s)", (reverse) => {
    const m = gap();
    m.ok(reverse ? { ...join, from: low, to: high, slopeInPerFt: 0.25, flow: "against_points" } : join);
    const a = { x: 0, y: 0, z: 1000 };
    const b = { x: 3000, y: 0, z: 937.5 };
    const piece = m.seg("join-s1");
    expect(m.segs("join-")).toHaveLength(1);
    expect([piece.start, piece.end]).toEqual(reverse ? [b, a] : [a, b]);
    expect(m.seg("high-s1").end).toEqual(a);
    expect(m.seg("low-s1").start).toEqual(b);
    expect(m.seg("high-s1").links.end).toEqual({ elementId: piece.id, port: reverse ? "end" : "start" });
    expect(m.seg("low-s1").links.start).toEqual({ elementId: piece.id, port: reverse ? "start" : "end" });
    expect(validateModel(m.head)).toEqual([]);
  });

  it("fits two horizontal part connectors at their fixed elevations", () => {
    const m = new K15Model();
    m.place("source", LAV, 0, 0, 0, "A");
    m.place("receiver", { ...LAV, id: "receiver-type", definition: { ...LAV.definition,
      connectors: LAV.definition.connectors?.map((c) => ({ ...c, flowDirection: "in" as const })),
    } }, 0, 3000, -62.5, "B", 180);
    m.ok({ ...join, size: PVC(1.25), from: { kind: "part", partId: "source", connectorId: "waste" },
      to: { kind: "part", partId: "receiver", connectorId: "waste" } });
    expect(m.seg("join-s1")).toMatchObject({ start: { z: 613.6 }, end: { z: 551.1 } });
    expect(m.part("source").links?.waste?.port).toBe("start");
    expect(m.part("receiver").links?.waste?.port).toBe("end");
    expect(validateModel(m.head)).toEqual([]);
  });

  it("refuses insufficient fall without moving either end", () => {
    expect(gap(950).refused(join)).toMatch(/drain would reach its other end/);
  });

  it("checks the actual fall after snapping within connector tolerance", () => {
    for (const height of [937.501, 938]) {
      expect(gap(height).refused(join)).toMatch(/requested fall/);
      expect(gap(height).refused({ ...join, from: low, to: high, flow: "against_points" })).toMatch(/requested fall/);
    }
    expect(gap().refused({ ...join, slopeInPerFt: 0.251 })).toMatch(/requested fall/);
    // 62.5005 mm of fall can round to 62.500 on the storage grid.
    gap(937.5, 3000.024).ok(join);
    expect(gap(937.5, 3000.025).refused(join)).toMatch(/requested fall/);
  });

  it("rejects zero fall, reversed flow, transverse and plumb gaps between side ports", () => {
    expect(gap(1000).refused(join)).toMatch(/drain would reach its other end/);
    expect(gap().refused({ ...join, flow: "against_points" })).toMatch(/drain would reach its other end/);
    expect(gap(937.5, 0, 3000).refused(join)).toMatch(/straight out/);
    expect(gap(350, 0).refused(join)).toMatch(/route at that height/);
  });

  it("still enforces explicit heights and pumped routing", () => {
    const m = gap();
    expect(m.refused({ ...join, elevationMm: 900 })).toMatch(/route at that height/);
    expect(m.refused({ ...join, pumped: true })).toMatch(/route at that height/);
    expect(m.refused({ ...join, points: [{ x: 1500, y: 0, elevationMm: 500 }] })).toMatch(/last height change/);
  });
});
