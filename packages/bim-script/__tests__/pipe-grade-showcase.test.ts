/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Showcase sheet P-117 quotes the invert at both ends of a sanitary branch before and after a 1/4 in. per ft grade
 * with the sewer end held. This runs plumbing.previewPipeGrade on the seeded branch with the options routes.slope
 * takes and fails when the note's numbers disagree.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { PIPE_GRADE_PIECES, PIPE_GRADE_SHEET, pipeGradeInverts } from "@permitzip/bim-first-party/seed";
import { serverProtocol } from "@permitzip/bim-sync";
import { measureIn } from "@permitzip/bim-units";
import { withShowcaseFixture } from "../../bim-first-party/testing/showcase";
import { defineScript, plumbing, runScript, sliceModel, units, type PipeGradePreview } from "../src";

installFirstPartyAddOns();
const showcase = withShowcaseFixture();

it("P-117's note is what plumbing.previewPipeGrade reports, and the preview changes nothing", async () => {
  const model = showcase();
  expect(model.elements[PIPE_GRADE_SHEET]?.kind).toBe("sheet");
  const script = defineScript({ kind: "route", reads: { all: true }, parameters: {}, run(ctx) {
    ctx.report("P-117", plumbing.previewPipeGrade(ctx, { segments: [...PIPE_GRADE_PIECES], slope: { rise: units.in(0.25), per: units.ft(1) }, toward: "start" }));
  } });
  const output = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], serverProtocol().features), values: {}, scriptHash: "sha256:p117" });
  if (output.kind !== "edits") throw new Error(JSON.stringify(output));
  expect(output.batches).toEqual([]);
  const report = output.report?.[0]?.value as PipeGradePreview;
  if (report.status !== "previewed") throw new Error(JSON.stringify(report));
  expect(report.chain.fixed).toMatchObject({ segmentId: PIPE_GRADE_PIECES[0], end: "start" });
  expect(report.chain.free).toMatchObject({ segmentId: PIPE_GRADE_PIECES[1], end: "end" });
  // The cap at the free end rides along with it.
  expect(report.changedIds.length).toBeGreaterThan(2);
  const ft = (m: Parameters<typeof measureIn>[0]) => Math.round(measureIn(m, "ft") * 100) / 100;
  for (const row of pipeGradeInverts(model)) {
    const piece = report.pieces.find((p) => p.segmentId === row.segmentId)!;
    expect(ft(piece.before.invert![row.end])).toBe(row.beforeFt);
    expect(ft(piece.after.invert![row.end])).toBe(row.afterFt);
  }
}, 300_000);
