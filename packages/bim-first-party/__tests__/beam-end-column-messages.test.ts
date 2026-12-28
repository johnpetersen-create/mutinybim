/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** What the member checks say of a beam end whose level's column is above it, or stops too far below, beside what the gravity load path does with it. */
import type { BimElement, ModelState } from "@permitzip/bim-kernel";
import { asElementId } from "@permitzip/bim-kernel/types";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { structuralLoadPath } from "@permitzip/bim-pack-structural";
import { installFirstPartyAddOns } from "../src";
import { FT, ROOF_HEIGHT_FT, twoBayFrame } from "../../bim-pack-structural/__tests__/two-bay-frame";

installFirstPartyAddOns();
const ROOF_MM = ROOF_HEIGHT_FT * FT;

function patch(m: ModelState, id: string, change: (el: BimElement) => BimElement): ModelState {
  const el = m.elements[id];
  if (!el) throw new Error(`missing ${id}`);
  return { ...m, elements: { ...m.elements, [id]: change(el) } };
}

const beam = (m: ModelState, id: string) => {
  const found = structuralLoadPath(m).beams.find((b) => b.id === id);
  if (!found) throw new Error(`missing ${id}`);
  return found;
};

/** `C2A` from `baseMm` to `topMm` measured from the roof level, B2's reference height, its top still tied to that level. */
function columnSpan(m: ModelState, baseMm: number, topMm: number): ModelState {
  return patch(m, "C2A", (el) => {
    if (el.kind !== "column" || el.placement?.kind !== "line") throw new Error("missing C2A");
    return { ...el, placement: { ...el.placement, startOffsetMm: ROOF_MM + baseMm, endOffsetMm: ROOF_MM + topMm, topOffsetMm: topMm } };
  });
}

/** What the structure checks say of B2's start, and how strongly. */
function startFindings(m: ModelState) {
  const engine = new LintEngine();
  engine.build(m, []);
  return engine.check({ config: DEFAULT_LINT_CONFIG })
    .filter((f) => f.elementIds.includes("B2") && ["struct.bearing_length", "struct.steel_connectivity", "struct.beam_end_unsupported"].includes(f.rule))
    .filter((f) => /start/.test(f.message))
    .map((f) => ({ rule: f.rule, severity: f.severity, message: f.message, hint: f.fix?.hint }));
}

/** The same frame with B2 a 24 in. x 36 in. precast beam. */
const precast = (m: ModelState) => patch(m, "B2", (el) => {
  if (el.kind !== "beam") throw new Error("missing B2");
  const { typeId: _type, ...own } = el;
  return { ...own, classId: "struct.beam_precast", values: { mark: "B2", "struct.section": "PC24X36" } };
});

describe("what the checks say of a column that is tied to the beam's level but doesn't carry it", () => {
  it("doesn't say a precast beam stops short of a post above it, or that the load path counts the post", () => {
    const m = precast(columnSpan(twoBayFrame(), 200, 500));
    expect(beam(m, "B2").startSupport).toBeNull();
    const [found, ...more] = startFindings(m);
    expect(more).toEqual([]);
    expect(found).toMatchObject({ rule: "struct.bearing_length", severity: "error" });
    expect(found?.message).toBe('C2A is 7.875" from B2 at its start but starts too high to carry it: the load path gives it no load');
    expect(found?.hint).toBe("add a support under B2, or check C2A's base height");
  });

  it("gives the height of a column that stops too low", () => {
    const m = precast(columnSpan(twoBayFrame(), -ROOF_MM, -1500));
    expect(beam(m, "B2").startSupport).toBeNull();
    const [found, ...more] = startFindings(m);
    expect(more).toEqual([]);
    expect(found).toMatchObject({ rule: "struct.bearing_length", severity: "error" });
    expect(found?.message).toMatch(/^C2A is .+ from B2 at its start but stops too low to carry it: the load path gives it no load$/);
  });

  it("keeps the steel wording neutral above and below", () => {
    for (const m of [columnSpan(twoBayFrame(), 200, 500), columnSpan(twoBayFrame(), -ROOF_MM, -1500)]) {
      const [found] = startFindings(m);
      expect(found).toMatchObject({ rule: "struct.steel_connectivity", severity: "error" });
      expect(found?.message).toMatch(/^B2's start passes .+ clear of C2A in height/);
    }
  });

  it("measures the lower column, not the post above it, and finds nothing wrong", () => {
    const above = precast(columnSpan(twoBayFrame(), 200, 500));
    const lower = columnSpan(twoBayFrame(), -ROOF_MM, -914.4).elements["C2A"];
    if (lower?.kind !== "column") throw new Error("missing C2A");
    const m = { ...above, elements: { ...above.elements, "C2A-lower": { ...lower, id: asElementId("C2A-lower"), values: { mark: "C2A-lower" } } } };
    expect(beam(m, "B2").startColumnId).toBe("C2A-lower");
    expect(startFindings(m).filter((f) => f.message.includes("C2A "))).toEqual([]);
  });
});
