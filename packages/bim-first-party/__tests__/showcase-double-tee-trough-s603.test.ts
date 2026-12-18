/**
 * @jest-environment node
 *
 * Showcase S-603: jet fans hung in a precast garage's double tee troughs.
 * The coordination check tests the 12DT34 tees by their section (flange and
 * stems), so JF-1 in DT-A's trough, JF-2 in the joint trough between the two
 * tees and JF-4 under a stem are clear, and JF-3 across DT-A's east stem is the
 * only hard clash. Before, each tee was a 12 ft x 34 in. box and JF-1, JF-2 and
 * JF-3 all clashed. The sheet prints both views and the result.
 */
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { buildSheetSceneFor, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { DOUBLE_TEE_TROUGH_CLASHES, DOUBLE_TEE_TROUGH_IDS, DOUBLE_TEE_TROUGH_SHEET } from "../src/seed/showcase-double-tee-trough";

const model = createShowcaseDemoModel("showcase-s603");
const mark = new Map<string, string>([...Object.entries(DOUBLE_TEE_TROUGH_IDS.tees), ...Object.entries(DOUBLE_TEE_TROUGH_IDS.walls), ...Object.entries(DOUBLE_TEE_TROUGH_IDS.fans)].map(([m, id]) => [id, m]));

describe("Showcase S-603: jet fans in double tee troughs", () => {
  it("reports JF-3 across a stem as the only clash of the bay", () => {
    const found = withModelStatePacks(model, () => {
      const engine = new LintEngine();
      engine.build(model, []);
      return engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "coordination" } });
    }).filter((f) => f.elementIds.some((id) => mark.has(id)));
    expect(found.map((f) => [f.rule, ...f.elementIds.map((id) => mark.get(id) ?? id).sort()])).toEqual(DOUBLE_TEE_TROUGH_CLASHES.map(([a, b]) => ["clash-hard", a, b]));
    expect(found[0]?.severity).toBe("error");
    // The fan straddles the whole stem. Moving it by the stem width still leaves a clash.
    expect(found[0]?.message).toContain("intersects the section");
    expect(found[0]?.fix?.hint).toContain("clear of every piece");
    expect(found[0]?.fix?.hint).not.toMatch(/by at least|[0-9]/);
  });

  it("draws the tees by their catalogue section", () => {
    for (const id of Object.values(DOUBLE_TEE_TROUGH_IDS.tees)) {
      expect(model.elements[id]).toMatchObject({ kind: "beam", classId: "struct.beam_precast", values: expect.objectContaining({ "struct.section": "12DT34" }) });
    }
  });

  it("prints the section, the plan and the result on S-603", () => {
    const svg = sceneToSvg(buildSheetSceneFor(model, DOUBLE_TEE_TROUGH_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
    expect(svg).toContain("JET FANS IN DOUBLE TEE TROUGHS");
    expect(svg).toContain("ACROSS DT-A'S EAST STEM");
    expect(svg).toContain("HARD CLASH");
    expect(svg).toContain("PRECASTER");
    const proof = sheetProof(model, DOUBLE_TEE_TROUGH_SHEET, { projectName: "Showcase" });
    expect(proof.counts).toMatchObject({ unit_leak: 0 });
  });
});
