/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** G-942's fourth table shows what the transformer-candidates example reads on the Showcase (#229). */
import { sheetViewportOverhangs, sheetViewportOverlaps } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { TRANSFORMER_CANDIDATES_TABLE, transformerCandidateRows } from "@permitzip/bim-first-party/seed";
import { withShowcaseFixture } from "../../bim-first-party/testing/showcase";
import { defineScript, electrical, runScript, sliceModel, type TransformerCandidatesResult } from "../src";
import example from "../examples/transformer-candidates";

installFirstPartyAddOns();
const showcase = withShowcaseFixture();
type Candidates = Extract<TransformerCandidatesResult, { refused?: undefined }>["candidates"];

it("G-942's transformer table is what the example reads, and the example edits nothing", async () => {
  const model = showcase();
  const out = await runScript(example, { slice: sliceModel(model, example.manifest.reads, [], []), values: {}, scriptHash: "sha256:g942-tx" });
  if (out.kind !== "edits") throw new Error("expected a read-only report");
  expect(out.steps).toBe(0);
  const candidates = out.report?.find((r) => r.label === "Candidates")?.value as Candidates | undefined;
  if (!candidates) throw new Error("expected the candidates");
  expect(candidates.map((c) => [c.kva, c.impedancePercent, c.result])).toEqual([[45, 4.1, "matches"], [75, 4.9, "matches"], [112.5, 3.7, "matches"]]);
  expect(candidates.every((c) => (c.secondaryFaultA ?? 0) > 0)).toBe(true);
  const props = (model.elements[TRANSFORMER_CANDIDATES_TABLE] as { props?: { scheduleV2?: { source?: { rows?: unknown } } } } | undefined)?.props;
  expect(props?.scheduleV2?.source?.rows).toEqual(transformerCandidateRows({ candidates }));
});

it("the kit refuses an option it doesn't know and a board with no name", async () => {
  const model = showcase();
  const run = (spec: object) => {
    const script = defineScript({ kind: "layout", reads: example.manifest.reads, parameters: {}, run: (ctx) => ctx.report("answer", electrical.transformerCandidates(ctx, spec as never)) });
    return runScript(script, { slice: sliceModel(model, script.manifest.reads, [], []), values: {}, scriptHash: "sha256:g942-tx2" });
  };
  await expect(run({ panel: "LP-1", breaker: 100 })).rejects.toThrow(/breaker/);
  await expect(run({ panel: " " })).rejects.toThrow(/name the board/);
});

it("returns a kit refusal a script can report when the board is missing", async () => {
  const script = defineScript({
    kind: "layout", reads: example.manifest.reads, parameters: {},
    run: ctx => ctx.report("answer", electrical.transformerCandidates(ctx, { panel: "not-a-board", necEdition: "2023" })),
  });
  const out = await runScript(script, { slice: sliceModel(showcase(), script.manifest.reads, [], []), values: {}, scriptHash: "sha256:g942-missing" });
  if (out.kind !== "edits") throw new Error("Expected a report");
  expect(out.steps).toBe(0);
  expect(out.report?.[0]?.value).toMatchObject({ refused: expect.stringContaining("not-a-board") });
});

it("keeps the transformer comparison clear of the other G-942 printed frames", () => {
  const model = showcase();
  const sheetId = "sheet-g942-engineering-handoffs";
  const id = "vp-g942-transformers";
  expect(model.elements[id]).toMatchObject({ sheetId });
  expect(model.elements["vp-g942-utility-boundary"]).toMatchObject({ sheetId });
  expect(sheetViewportOverlaps(model, sheetId).filter(o => o.viewportIds.includes(id))).toEqual([]);
  expect(sheetViewportOverhangs(model, sheetId).filter(o => o.viewportId === id)).toEqual([]);
});
