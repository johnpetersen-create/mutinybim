/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Showcase sheet G-959 shows what documents.findUnderlayVectorMarks finds on the linked E-602 page it seeds,
 * for the whole page and for room 102. This reads the seeded link with the kit and fails when the sheet's
 * tables disagree.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  VECTOR_SEARCHES, VECTOR_SEARCH_AT, VECTOR_SEARCH_COPIES, VECTOR_SEARCH_EXEMPLAR, VECTOR_SEARCH_ROOM_102, VECTOR_SEARCH_SHEET, VECTOR_SEARCH_SUMMARY,
  VECTOR_SEARCH_UNDERLAY, showcaseVectorSearchCopies, showcaseVectorSearchSummary,
} from "@permitzip/bim-first-party/seed";
import { withShowcaseFixture } from "../../bim-first-party/testing/showcase";
import { defineScript, documents, runScript, sliceModel, type VectorMarkSearch } from "../src";

installFirstPartyAddOns();
const showcase = withShowcaseFixture();

async function search(spec: Record<string, unknown>[], levels = true): Promise<VectorMarkSearch[]> {
  const model = showcase();
  const out: VectorMarkSearch[] = [];
  const script = defineScript({
    kind: "layout",
    reads: { levels, kinds: ["drawing_underlay"] },
    parameters: {},
    run(ctx) {
      for (const s of spec) out.push(documents.findUnderlayVectorMarks(ctx, { underlayId: VECTOR_SEARCH_UNDERLAY, exemplar: VECTOR_SEARCH_EXEMPLAR, ...s }));
      ctx.report("G-959 read", { searches: out.length });
    },
  });
  await runScript(script, { slice: sliceModel(model, script.manifest.reads), values: {}, scriptHash: "sha256:g959" });
  return out;
}
const ok = (r: VectorMarkSearch | undefined) => {
  if (r?.status !== "searched") throw new Error(r?.reason ?? "no read");
  return r;
};

it("G-959's tables are what the kit finds on the seeded E-602 page", async () => {
  const model = showcase();
  expect(model.elements[VECTOR_SEARCH_SHEET]?.kind).toBe("sheet");
  expect(model.elements[VECTOR_SEARCH_SUMMARY]?.kind).toBe("view");
  expect(model.elements[VECTOR_SEARCH_COPIES]?.kind).toBe("view");
  const reads = (await search(VECTOR_SEARCHES.map(({ allow, region }) => ({ allow, ...(region ? { region } : {}) })))).map(ok);
  const summary = showcaseVectorSearchSummary();
  expect(summary.map((r) => [r.copies, r.marks, r.needsOptIn, r.notCopies, r.otherShapes, r.crossingRegion])).toEqual([
    ["6", "1, 2, 6, 7, 5, 3", "8, 4, 9", 1, 1, 0],
    ["8", "1, 2, 6, 7, 5, 4, 9, 3", "8", 1, 1, 0],
    ["2", "6, 7", "8, 9", 1, 1, 1],
  ]);
  expect(reads.map((r) => [r.copies.length, r.needsOptIn.length, r.notCopies, r.otherShapes, r.crossingRegion]))
    .toEqual(summary.map((r) => [Number(r.copies), r.needsOptIn.split(", ").length, r.notCopies, r.otherShapes, r.crossingRegion]));
  const whole = reads[0]!;
  expect(showcaseVectorSearchCopies().map((r) => r.at)).toEqual([...whole.copies, ...whole.needsOptIn].map((c) => `${c.at.x}, ${c.at.y}`));
});

it("places each copy in the model through the drawing's calibration, once its level is read", async () => {
  const [withLevel] = (await search([{}])).map(ok);
  const first = withLevel!.copies[0]!;
  const mmPerPt = (25.4 / 72) * 50;
  expect(first.modelAt?.x).toBeCloseTo(VECTOR_SEARCH_AT.x + first.at.x * mmPerPt, 3);
  expect(first.modelAt?.y).toBeCloseTo(VECTOR_SEARCH_AT.y + first.at.y * mmPerPt, 3);
  const [noLevel] = (await search([{}], false)).map(ok);
  expect(noLevel!.copies[0]?.modelAt).toBeUndefined();
  expect(noLevel!.modelNote).toMatch(/reads\.levels/);
});

it("refuses a misspelt option or transform", async () => {
  await expect(search([{ regoin: {} }])).rejects.toThrow(/"regoin".*"region"/);
  await expect(search([{ allow: ["mirorr"] }])).rejects.toThrow(/did you mean "mirror"/);
});

it("finds mark 11 with its attached leader on G-959 when includeAttached is true", async () => {
  const [whole, room102] = (await search([
    { includeAttached: true },
    { includeAttached: true, region: VECTOR_SEARCH_ROOM_102 },
  ])).map(ok);
  expect(whole!.copies).toHaveLength(7);
  expect(whole!.otherShapes).toBe(0);
  const mark11 = whole!.copies.find((c) => c.segments[0] === 55);
  expect(mark11).toMatchObject({ segments: [55, 56, 57, 58, 59], transform: "exact", attached: true });
  expect(room102!.copies).toHaveLength(3);
  expect(room102!.otherShapes).toBe(0);
  expect(room102!.copies.some((c) => c.segments[0] === 55 && c.attached === true)).toBe(true);
});
