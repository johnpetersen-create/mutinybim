// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import type { ModelState } from "@permitzip/bim-kernel";
import { extractThermalEnvelopeAndAssumptions } from "@permitzip/bim-pack-thermal";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import example from "../examples/envelope-compiler-notes";
import { defineScript, mechanical, runScript, sliceModel } from "../src";

let showcase: ModelState;
beforeAll(() => {
  installFirstPartyAddOns();
  showcase = createShowcaseDemoModel("envelope-compiler-notes-kit");
}, 300_000);

const run = async (script: ReturnType<typeof defineScript>) => {
  const output = await runScript(script, { slice: sliceModel(showcase, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:compiler-notes" });
  return new Map((output.report ?? []).map((r) => [r.label, r.value]));
};

describe("mechanical.envelopeSchedule compilerWarnings (#2336)", () => {
  it("lists the Showcase notes in the shipped example, and changes nothing", async () => {
    const output = await runScript(example, { slice: sliceModel(showcase, example.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:example" });
    expect(output.kind === "edits" ? output.batches.flatMap((b) => b.commands) : []).toEqual([]);
    const report = new Map((output.report ?? []).map((r) => [r.label, r.value])).get("EnergyPlus compiler notes on default values") as {
      ok: boolean; notes: number; compilerWarnings: string[]; epJsonDigest: string;
    };
    const expected = extractThermalEnvelopeAndAssumptions(showcase).compilerNotes;
    expect(report).toMatchObject({ ok: true, notes: expected.length, compilerWarnings: expected });
    expect(report.epJsonDigest).toMatch(/^sha256:/);
    expect(report.compilerWarnings).toContainEqual(expect.stringMatching(/^EnergyPlus openings: \d+ opening instance\(s\) used the default window SHGC/));
  });

  it("follows the schedule's own room filter: some rooms, none named, or the whole model", async () => {
    const reads = { levels: true, kinds: ["space", "zone", "wall", "opening", "slab", "architecture.roof", "load_point"], calc: ["mech.building_envelope_summary"] };
    const room = "sp-201";
    const script = defineScript({
      kind: "layout", reads, parameters: {},
      run(ctx) {
        ctx.report("whole", mechanical.envelopeSchedule(ctx).compilerWarnings);
        ctx.report("room", mechanical.envelopeSchedule(ctx, { spaceIds: [room] }).compilerWarnings);
        // An empty list names no room, and the schedule reads the whole model; the notes do the same.
        ctx.report("empty", mechanical.envelopeSchedule(ctx, { spaceIds: [] }).compilerWarnings);
      },
    });
    const got = await run(script);
    expect(got.get("whole")).toEqual(extractThermalEnvelopeAndAssumptions(showcase).compilerNotes);
    expect(got.get("room")).toEqual(extractThermalEnvelopeAndAssumptions(showcase, { spaceIds: new Set([room]) }).compilerNotes);
    expect(got.get("room")).not.toEqual(got.get("whole"));
    expect(got.get("empty")).toEqual(got.get("whole"));
  });
});
