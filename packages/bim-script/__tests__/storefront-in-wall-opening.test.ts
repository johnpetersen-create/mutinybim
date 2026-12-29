// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import example from "../examples/storefront-in-wall-opening";
import { building, defineScript, mechanical, runScript, sliceModel, thermal, units } from "../src";

beforeAll(() => installFirstPartyAddOns());

const EMPTY: ModelState = { modelId: "storefront-script", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };

it("counts the glass once and names the empty opening in the shipped example", async () => {
  const output = await runScript(example, { slice: sliceModel(EMPTY, example.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:storefront" });
  if (output.kind !== "edits") throw new Error(JSON.stringify(output));
  const reports = new Map((output.report ?? []).map((r) => [r.label, r.value]));
  const rows = reports.get("In the south wall") as { counts_as: string; area_m2: number; u: number | null; shgc: number | null }[];
  const area = (type: string) => rows.filter((r) => r.counts_as === type).reduce((t, r) => t + r.area_m2, 0);
  // The 4000 x 2700 mm hole holds a 1000 x 2100 mm door and the glass around it.
  expect([area("curtain_wall"), area("door"), area("opening")]).toEqual([8.7, 2.1, Math.PI * 0.6 ** 2].map((v) => expect.closeTo(v, 9)));
  expect(rows.filter((r) => r.counts_as === "curtain_wall").every((r) => r.u === 1.8 && r.shgc === 0.27)).toBe(true);
  expect(reports.get("Openings with nothing in them")).toEqual([expect.objectContaining({ areaM2: expect.closeTo(Math.PI * 0.6 ** 2, 9) })]);
  expect(reports.get("Glazing in the envelope schedule")).toEqual([expect.objectContaining({ assembly: expect.stringContaining("Storefront"), area_m2: 8.7, u: 1.8, shgc: 0.27, from: "Authored" })]);
});

it("names an empty opening in the audit, the schedule, the loads and the EnergyPlus model", async () => {
  const said: { audit?: unknown; messages?: readonly (readonly string[])[] } = {};
  const script = defineScript({
    kind: "layout",
    reads: { all: true, calc: ["mech.building_envelope_summary", "mech.thermal_design_day_loads"] },
    parameters: {},
    run(ctx) {
      const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
      const at = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });
      const walls = building.walls(ctx, { level, points: [at(0, 0), at(6000, 0), at(6000, 4000), at(0, 4000)], closed: true, thickness: units.mm(200), height: units.mm(3000) });
      building.wallOpening(ctx, { wall: walls.element(1), along: units.mm(3000), width: units.mm(3000), height: units.mm(2000), sill: units.mm(500) });
      building.spaceInWalls(ctx, { level, inside: at(3000, 2000), number: "1", name: "Room" });
      said.audit = building.envelopeAudit(ctx).unfilledOpenings;
      said.messages = [mechanical.envelopeSchedule(ctx).issues.map((i) => i.message), mechanical.designDayLoads(ctx).issues.map((i) => i.message), thermal.compileEpJson(ctx).warnings];
      ctx.label("Empty opening");
    },
  });
  await runScript(script, { slice: sliceModel(EMPTY, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:empty" });
  expect(said.audit).toEqual([expect.objectContaining({ areaM2: 6 })]);
  for (const messages of said.messages ?? []) {
    expect(messages.filter((m) => /is a hole to outdoors with no door, window or storefront in 6 m² of it/.test(m))).toHaveLength(1);
  }
  expect(said.messages).toHaveLength(3);
});
