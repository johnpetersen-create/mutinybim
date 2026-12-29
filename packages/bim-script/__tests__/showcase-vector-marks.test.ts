/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Showcase sheet G-958 shows what documents.reviewUnderlayVectorMarks says about each mark on the linked
 * E-601 page it seeds. This reads the seeded link with the kit and fails when the sheet's table disagrees.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { VECTOR_MARKS_ALL, VECTOR_MARKS_SHEET, VECTOR_MARKS_TABLE, VECTOR_MARKS_UNDERLAY, VECTOR_MARK_SEGMENTS, showcaseVectorMarkRows } from "@permitzip/bim-first-party/seed";
import { withShowcaseFixture } from "../../bim-first-party/testing/showcase";
import { defineScript, documents, runScript, sliceModel, type VectorMarkReview } from "../src";

installFirstPartyAddOns();
const showcase = withShowcaseFixture();

async function readMarks(allow: typeof VECTOR_MARKS_ALL, extra: Record<string, unknown> = {}): Promise<VectorMarkReview[]> {
  const model = showcase();
  const out: VectorMarkReview[] = [];
  const script = defineScript({
    kind: "layout",
    reads: { kinds: ["drawing_underlay"] },
    parameters: {},
    run(ctx) {
      for (const candidate of VECTOR_MARK_SEGMENTS.slice(1)) {
        out.push(documents.reviewUnderlayVectorMarks(ctx, { underlayId: VECTOR_MARKS_UNDERLAY, exemplar: VECTOR_MARK_SEGMENTS[0]!, candidate, allow, ...extra }));
      }
      ctx.report("G-958 read", { marks: out.length });
    },
  });
  await runScript(script, { slice: sliceModel(model, script.manifest.reads), values: {}, scriptHash: "sha256:g958" });
  return out;
}

it("G-958's table is what the kit reads from the seeded E-601 marks page", async () => {
  const model = showcase();
  expect(model.elements[VECTOR_MARKS_SHEET]?.kind).toBe("sheet");
  expect(model.elements[VECTOR_MARKS_TABLE]?.kind).toBe("view");
  const none = await readMarks([]);
  const all = await readMarks(VECTOR_MARKS_ALL);
  expect(none.map((r) => r.status)).toEqual(["match", "needs_opt_in", "needs_opt_in", "needs_opt_in", "no_match"]);
  expect(all.map((r) => r.status)).toEqual(["match", "match", "match", "match", "no_match"]);
  expect(all.map((r) => ("transform" in r ? r.transform : null))).toEqual(["exact", "quarter_turn", "uniform_scale", "mirror", null]);
  const rows = showcaseVectorMarkRows();
  expect(rows.map((r) => r.reason)).toEqual(all.map((r) => r.reason));
  expect(rows.map((r) => r.nothingAllowed)).toEqual(none.map((r) => r.status.replace(/_/g, " ")));
});

it("refuses a misspelt option or transform", async () => {
  await expect(readMarks([], { alow: ["mirror"] })).rejects.toThrow(/"alow".*"allow"/);
  await expect(readMarks(["mirorr" as never])).rejects.toThrow(/did you mean "mirror"/);
});
