/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Showcase sheet P-114 shows what documents.readDrawingSchedule and documents.readDrawingTags read from the two
 * linked PDFs it seeds. This reads the seeded links with the kit and fails when the sheet's table disagrees.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  FIXTURE_TAGS_PLAN,
  FIXTURE_TAGS_SCHEDULE,
  FIXTURE_TAGS_SHEET,
  FIXTURE_TAGS_TABLE,
  showcaseFixtureScheduleRows,
  showcaseFixtureTagRows,
} from "@permitzip/bim-first-party/seed";
import { UNDERLAYS_CAD_3D_FEATURE } from "@permitzip/bim-kernel";
import { measureIn } from "@permitzip/bim-units";
import { withShowcaseFixture } from "../../bim-first-party/testing/showcase";
import { defineScript, documents, runScript, sliceModel, type DrawingScheduleRead, type DrawingTagRead } from "../src";

installFirstPartyAddOns();
const showcase = withShowcaseFixture();

it("P-114's table is what the kit reads from the seeded P-601 schedule and P-101 plan", async () => {
  const model = showcase();
  expect(model.elements[FIXTURE_TAGS_SHEET]?.kind).toBe("sheet");
  expect(model.elements[FIXTURE_TAGS_TABLE]?.kind).toBe("view");
  let schedule: DrawingScheduleRead | undefined;
  let tags: DrawingTagRead | undefined;
  const script = defineScript({
    kind: "layout",
    reads: { levels: true, kinds: ["drawing_underlay"] },
    parameters: {},
    run(ctx) {
      schedule = documents.readDrawingSchedule(ctx, FIXTURE_TAGS_SCHEDULE, { edges: [0, 60, 200], minY: 10, maxY: 70, rowTolerance: 1 });
      tags = documents.readDrawingTags(ctx, FIXTURE_TAGS_PLAN, { prefixes: schedule.rows.map((r) => r.cells[0] ?? "") });
      ctx.report("P-114 reads", { rows: schedule.rows.length, tags: tags.tags.length });
    },
  });
  await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], [UNDERLAYS_CAD_3D_FEATURE]), values: {}, scriptHash: "sha256:p114" });
  if (!schedule || !tags) throw new Error("expected both reads");
  expect(schedule.notes).toEqual([]);
  expect(schedule.rows.map((r) => r.cells)).toEqual(showcaseFixtureScheduleRows().map((r) => [...r]));

  const mapped = showcaseFixtureTagRows().filter((r) => !r.fixture.startsWith("Not"));
  const read = tags.tags.map((t) => ({ mark: t.mark, x: String(Math.round(measureIn(t.at.x, "mm"))), y: String(Math.round(measureIn(t.at.y, "mm"))) }));
  expect(read.sort((a, b) => a.mark.localeCompare(b.mark))).toEqual(mapped.map(({ mark, x, y }) => ({ mark, x, y })).sort((a, b) => a.mark.localeCompare(b.mark)));
  expect(tags.counts.every((c) => c.count === 1)).toBe(true);
  // FD-1 is on the plan but not on P-601: it is in the table as not counted, and not among the tags read.
  expect(showcaseFixtureTagRows().find((r) => r.mark === "FD-1")?.fixture).toMatch(/^Not on P-601/);
  expect(tags.tags.some((t) => t.mark === "FD-1")).toBe(false);
  expect(tags.notes.join(" ")).toMatch(/FD-1/);
});
