/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Showcase sheet P-115 shows what plumbing.readFixtureSymbols reads from the linked staff-room sheet it seeds.
 * This reads the seeded link with the kit and fails when the sheet's table disagrees.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { FIXTURE_SYMBOLS_LAYER, FIXTURE_SYMBOLS_SHEET, FIXTURE_SYMBOLS_TABLE, FIXTURE_SYMBOLS_UNDERLAY, showcaseFixtureSymbolRows } from "@permitzip/bim-first-party/seed";
import { UNDERLAYS_CAD_3D_FEATURE } from "@permitzip/bim-kernel";
import { measureIn } from "@permitzip/bim-units";
import { withShowcaseFixture } from "../../bim-first-party/testing/showcase";
import { defineScript, plumbing, runScript, sliceModel, type FixtureSymbolRead } from "../src";

installFirstPartyAddOns();
const showcase = withShowcaseFixture();

it("P-115's table is what the kit reads from the seeded A-102 staff-room sheet", async () => {
  const model = showcase();
  expect(model.elements[FIXTURE_SYMBOLS_SHEET]?.kind).toBe("sheet");
  expect(model.elements[FIXTURE_SYMBOLS_TABLE]?.kind).toBe("view");
  let read: FixtureSymbolRead | undefined;
  const script = defineScript({
    kind: "layout",
    reads: { levels: true, kinds: ["drawing_underlay"] },
    parameters: {},
    run(ctx) {
      read = plumbing.readFixtureSymbols(ctx, FIXTURE_SYMBOLS_UNDERLAY, { layers: [FIXTURE_SYMBOLS_LAYER] });
      ctx.report("P-115 read", { symbols: read.symbols.length });
    },
  });
  await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], [UNDERLAYS_CAD_3D_FEATURE]), values: {}, scriptHash: "sha256:p115" });
  if (!read) throw new Error("expected a read");
  expect(read.notes).toEqual([]);
  expect(read.symbols.map(s => s.kind)).toEqual(["sink", "lavatory", "locker_bank", "water_closet", "shower", "floor_drain"]);
  expect(read.symbols[0]?.bowls).toBe(2);
  expect(read.symbols[2]?.leaves).toBe(6);
  const mm = (v: Parameters<typeof measureIn>[0]) => String(Math.round(measureIn(v, "mm")));
  expect(read.symbols.map((s) => ({
    kind: s.kind, x: mm(s.at.x), y: mm(s.at.y), width: mm(s.width), depth: mm(s.depth),
    count: s.bowls !== undefined ? `${s.bowls} bowls` : s.leaves !== undefined ? `${s.leaves} leaves` : "",
  }))).toEqual(showcaseFixtureSymbolRows().map(({ kind, x, y, width, depth, count }) => ({ kind, x, y, width, depth, count })));
  // The water closet's tank is drawn on its -x end.
  expect(read.symbols.find((s) => s.kind === "water_closet")?.backDeg).toBe(180);
});
