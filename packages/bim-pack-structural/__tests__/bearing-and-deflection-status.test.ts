/**
 * @jest-environment node
 *
 * A beam end bears only where a column physically reaches it (#2331), and each
 * beam says how far its deflections can be read.
 */
import { scheduleV2Paper, type BimElement, type ModelState, type ParamValue } from "@permitzip/bim-kernel";
import { asElementId } from "@permitzip/bim-kernel/types";
import { BEAM_SCHEDULE, STRUCTURAL_FIELD_PROVIDER, beamEndColumn, structuralLoadPath } from "../src";
import { BEAM_TYPE, ROOF, ROOF_HEIGHT_FT, FT, twoBayFrame } from "./two-bay-frame";

const ROOF_MM = ROOF_HEIGHT_FT * FT;

function patch(m: ModelState, id: string, change: (el: BimElement) => BimElement): ModelState {
  const el = m.elements[id];
  if (!el) throw new Error(`missing ${id}`);
  return { ...m, elements: { ...m.elements, [id]: change(el) } };
}

/** Put a column's top `offsetMm` from the roof level, still tied to that level. */
function columnTop(m: ModelState, id: string, offsetMm: number): ModelState {
  return patch(m, id, (el) => {
    if (el.kind !== "column" || el.placement?.kind !== "line") throw new Error(`${id} is not a line column`);
    return { ...el, placement: { ...el.placement, endOffsetMm: ROOF_MM + offsetMm, topOffsetMm: offsetMm } };
  });
}

const beamValues = (m: ModelState, values: Readonly<Record<string, ParamValue>>) => patch(m, BEAM_TYPE, (el) => (el.kind === "element_type" ? { ...el, values: { ...el.values, ...values } } : el));

const beam = (m: ModelState, id: string) => {
  const found = structuralLoadPath(m).beams.find((b) => b.id === id);
  if (!found) throw new Error(`missing ${id}`);
  return found;
};

describe("a beam bears on a column only where the column reaches it", () => {
  it("reports the end unsupported when a top offset leaves a gap, and keeps the load off the footing", () => {
    const m = columnTop(twoBayFrame(), "C2A", -1000);
    const result = structuralLoadPath(m);
    expect(beam(m, "B2").startSupport).toBeNull();
    expect(result.unsupportedBeamEnds.map((u) => [u.beamId, u.end])).toEqual([["B2", "start"]]);
    // Only the column's own weight reaches its footing.
    const full = structuralLoadPath(twoBayFrame()).footings.find((f) => f.id === "F2A");
    const short = result.footings.find((f) => f.id === "F2A");
    expect(short?.load.live).toBe(0);
    expect(short?.load.total).toBeLessThan(full?.load.total ?? 0);
    // The member checks still find the column tied to the beam's level, to measure the gap.
    expect(beamEndColumn(m, "B2", "start")?.id).toBe("C2A");
  });

  // Its top is within 600 mm of B2, but the entire post is above the beam.
  const overheadPost = () => patch(columnTop(twoBayFrame(), "C2A", 500), "C2A", (el) => {
    if (el.kind !== "column" || el.placement?.kind !== "line") throw new Error("missing C2A");
    return { ...el, placement: { ...el.placement, startOffsetMm: ROOF_MM + 200 } };
  });

  it("keeps the reaction off a post entirely above the beam end", () => {
    const m = overheadPost();
    const result = structuralLoadPath(m);
    expect(beam(m, "B2").startSupport).toBeNull();
    expect(result.unsupportedBeamEnds).toContainEqual(expect.objectContaining({ beamId: "B2", end: "start" }));
    expect(result.columns.find((c) => c.id === "C2A")?.load.live).toBe(0);
  });

  it("keeps the reaction off a short post that stands at the beam end's own height", () => {
    const m = patch(overheadPost(), "C2A", (el) => {
      if (el.kind !== "column" || el.placement?.kind !== "line") throw new Error("missing C2A");
      return { ...el, placement: { ...el.placement, startOffsetMm: ROOF_MM } };
    });
    expect(beam(m, "B2").startSupport).toBeNull();
    expect(structuralLoadPath(m).unsupportedBeamEnds).toContainEqual(expect.objectContaining({ beamId: "B2", end: "start" }));
  });

  it("takes the column below without counting the overhead post as another support", () => {
    const above = overheadPost();
    const lower = twoBayFrame().elements["C2A"];
    if (lower?.kind !== "column") throw new Error("missing C2A");
    const m = { ...above, elements: { ...above.elements, "C2A-lower": { ...lower, id: asElementId("C2A-lower"), values: { mark: "C2A-lower" } } } };
    expect(beam(m, "B2").startColumnId).toBe("C2A-lower");
    expect(beamEndColumn(m, "B2", "start")?.id).toBe("C2A-lower");
    expect(structuralLoadPath(m).problems.some((p) => p.includes("multiple columns"))).toBe(false);
  });

  it("bears on a column cap a beam depth down, and on a column running through", () => {
    // A W16X26 is 399 mm deep: a top at its soffit is in contact.
    expect(beam(columnTop(twoBayFrame(), "C2A", -400), "B2").startColumnId).toBe("C2A");
    expect(beam(columnTop(twoBayFrame(), "C2A", 3000), "B2").startColumnId).toBe("C2A");
  });

  it("lets a girder deeper than the bearing height sit on its cap", () => {
    const deep = beamValues(twoBayFrame(), { "struct.section": "PC24X36" });
    expect(beam(columnTop(deep, "C2A", -910), "B2").startColumnId).toBe("C2A");
    expect(beam(columnTop(deep, "C2A", -1500), "B2").startColumnId).toBeNull();
  });

  it("takes the column that reaches over a short one at the same point, with no ambiguity", () => {
    const short = columnTop(twoBayFrame(), "C2A", -2000);
    const whole = twoBayFrame().elements["C2A"];
    if (whole?.kind !== "column") throw new Error("missing C2A");
    const m = { ...short, elements: { ...short.elements, "C2A-through": { ...whole, id: asElementId("C2A-through"), values: { mark: "C2A-through" } } } };
    const result = structuralLoadPath(m);
    expect(beam(m, "B2").startColumnId).toBe("C2A-through");
    expect(result.problems.some((p) => p.includes("multiple columns"))).toBe(false);
    expect(beamEndColumn(m, "B2", "start")?.id).toBe("C2A-through");
  });

  it("leaves the level itself out of it", () => {
    expect(twoBayFrame().elements[ROOF]?.kind).toBe("level");
    const m = columnTop(twoBayFrame(), "C2A", -2000);
    expect(beam(m, "B2").startSupport).toBeNull();
  });
});

/** `C2A` from `baseMm` to `topMm` measured from the roof level, B2's reference height, its top still tied to that level. */
function columnSpan(m: ModelState, baseMm: number, topMm: number, roofMm = ROOF_MM): ModelState {
  return patch(m, "C2A", (el) => {
    if (el.kind !== "column" || el.placement?.kind !== "line") throw new Error("missing C2A");
    return { ...el, placement: { ...el.placement, startOffsetMm: roofMm + baseMm, endOffsetMm: roofMm + topMm, topOffsetMm: topMm } };
  });
}

describe("how far below the beam end a column's base has to be", () => {
  it.each([[99, false], [100, true], [101, true]])("a base %i mm below: carries the end %s", (below, carries) => {
    // The top runs on past the beam, so only the base decides.
    const m = columnSpan(twoBayFrame(), -below, 3000);
    const result = structuralLoadPath(m);
    expect(beam(m, "B2").startColumnId).toBe(carries ? "C2A" : null);
    expect(result.unsupportedBeamEnds.some((u) => u.beamId === "B2" && u.end === "start")).toBe(!carries);
    expect((result.columns.find((c) => c.id === "C2A")?.load.live ?? 0) > 0).toBe(carries);
  });

  it.each([[99, false], [100, true], [101, true]])("a base %i mm below, with the top inside the bearing allowance: %s", (below, carries) => {
    expect(beam(columnSpan(twoBayFrame(), -below, 500), "B2").startColumnId).toBe(carries ? "C2A" : null);
  });

  it("counts exactly 100 mm at every roof height, where adding a level and an offset leaves a rounding error", () => {
    const lost: number[] = [];
    for (let ft = 8; ft < 60; ft += 0.5) for (const ground of [0, 1, 3.5, 10, 12]) {
      const source = twoBayFrame();
      const elements = Object.fromEntries(Object.entries(source.elements).map(([id, el]) => [id, el.kind !== "level" ? el : { ...el, elevationMm: (id === ROOF ? ft : ground) * FT }]));
      if (ft <= ground) continue;
      const m = columnSpan({ ...source, elements }, -100, 3000, ft * FT - ground * FT);
      if (beamEndColumn(m, "B2", "start")?.id !== "C2A" || beam(m, "B2").startColumnId !== "C2A") lost.push(ft);
    }
    expect(lost).toEqual([]);
  });

  it("never passes a reaction to a post on the beam, wherever on its depth the beam is placed from", () => {
    for (const [vertical, topOfBeamMm] of [["top", 0], ["center", 200], ["bottom", 400]] as const) {
      const m = patch(columnSpan(twoBayFrame(), topOfBeamMm, topOfBeamMm + 3000), "B2", (el) => {
        if (el.kind !== "beam" || el.placement?.kind !== "line") throw new Error("missing B2");
        return { ...el, placement: { ...el.placement, vertical } };
      });
      expect(beam(m, "B2").startSupport).toBeNull();
    }
  });
});

describe("deflection input status", () => {
  const withE = () => beamValues(twoBayFrame(), { "struct.elastic_modulus": 29_000 });
  const statusField = (m: ModelState, id: string) => {
    const el = m.elements[id];
    const field = STRUCTURAL_FIELD_PROVIDER.fields?.find((f) => f.path === "deflection_input_status");
    if (!el || !field?.read) throw new Error("missing");
    return field.read(el, { elements: m.elements, connectorToleranceMm: m.settings.connectorToleranceMm });
  };
  const noUse = (m: ModelState) => patch(m, "DECK-1", (el) => {
    if (el.kind !== "slab") throw new Error("no deck");
    const { ["struct.occupancy"]: _use, ...values } = el.values ?? {};
    return { ...el, values };
  });

  it("says Modeled when both deflections come from complete inputs", () => {
    expect(beam(withE(), "B2").deflectionInputStatus).toBe("Modeled");
    expect(statusField(withE(), "B2")).toBe("Modeled");
  });

  it("says Live incomplete, keeps the known total and gives no live deflection", () => {
    const b2 = beam(noUse(withE()), "B2");
    expect(b2.deflectionInputStatus).toBe("Live incomplete");
    expect(b2.maxDeflection).toBeDefined();
    expect(b2.maxLiveDeflection).toBeUndefined();
  });

  it("says Unavailable without E", () => {
    expect(statusField(twoBayFrame(), "B2")).toBe("Unavailable");
  });

  it("carries incomplete live load into the girder that receives the beam", () => {
    // B2 frames into a girder G on line A; only B2 has the deck of unknown use over it.
    const source = withE();
    const b2 = source.elements["B2"];
    if (b2?.kind !== "beam" || b2.placement?.kind !== "line") throw new Error("no B2");
    const start = { x: 0, y: 0 };
    const end = { x: 0, y: 50 * FT };
    const girder = { ...b2, id: asElementId("G"), start, end, values: { mark: "G" }, placement: { ...b2.placement, start, end } };
    const onGirder = patch(source, "B2", (el) => (el.kind === "beam" ? { ...el, values: { ...el.values, "struct.start_support": "G" } } : el));
    const { ["C2A"]: _gone, ...elements } = onGirder.elements;
    const m = noUse({ ...onGirder, elements: { ...elements, G: girder } });
    expect(beam(m, "B2").startSupport).toMatchObject({ kind: "girder", id: "G" });
    const g = beam(m, "G");
    expect(g.deflectionInputStatus).toBe("Live incomplete");
    expect(g.maxLiveDeflection).toBeUndefined();
  });

  it("prints the status in the beam schedule", () => {
    const paper = scheduleV2Paper(noUse(withE()), BEAM_SCHEDULE);
    if (paper.kind !== "list") throw new Error("not a list");
    const col = paper.table.evaluated.headings.indexOf("INPUT STATUS");
    expect(col).toBeGreaterThan(-1);
    expect(paper.table.evaluated.rows.find((r) => r[0] === "B2")?.[col]).toBe("Live incomplete");
  });
});
