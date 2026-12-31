// SPDX-License-Identifier: Apache-2.0
/**
 * As-built element differences with recorded reasons and a live status-filtered
 * feedback log schedule (#2261).
 *
 * Models two design-record walls and then applies as-built site changes:
 * - Wall `asbuilt-wall-1` shifts 600 mm north with a linked field-verify
 *   question and answer explaining the site shift.
 * - Wall `asbuilt-wall-2` thickens from 150 mm to 200 mm with no linked
 *   recorded reason — so `documents.asBuiltDifferences` explicitly reports
 *   `hasRecordedReason: false` and `reasonSummary: "no recorded reason"`.
 * - An open follow-up RFI is recorded on `asbuilt-wall-2`, and a live
 *   status-filtered feedback log schedule (`documents.feedbackLogSchedule`) is
 *   placed on sheet G-964 showing only `open` records while a second query
 *   reads `answered` records.
 *
 * Across saved versions on a versioned model server, declare
 * `reads.asBuiltDifferences` (`{ from: "Design Record", to: "As-Built" }`)
 * and call `documents.asBuiltDifferences(ctx)` with no edits required.
 *
 * Run locally with `npm run example -- as-built-differences`.
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

const { ft, mm } = units;
const X0 = 1150;
const x0Mm = Math.round(units.in_(ft(X0), "mm"));
const x1Mm = Math.round(units.in_(ft(X0 + 20), "mm"));
const y2Mm = Math.round(units.in_(ft(15), "mm"));
const hMm = Math.round(units.in_(ft(10), "mm"));
const at = (xFt: number, yFt: number) => ({ x: ft(X0 + xFt), y: ft(yFt) });

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.label("Compare as-built differences with recorded reasons and place a live feedback log schedule");
    ctx.note({ publicNote: "Classify moved and resized as-built elements with recorded reasons and place a status-filtered live feedback log schedule." });

    const level = building.level(ctx, { id: "asbuilt-level-1", name: "As-Built Sample Level", elevation: ft(0) });
    const w1 = building.wall(ctx, { id: "asbuilt-wall-1", level, from: at(0, 0), to: at(20, 0), thickness: mm(150), height: ft(10) });
    const w2 = building.wall(ctx, { id: "asbuilt-wall-2", level, from: at(0, 15), to: at(20, 15), thickness: mm(150), height: ft(10) });

    // Baseline design-record snapshot before field changes.
    const baseline = {
      elements: {
        [level]: { id: level, kind: "level", name: "As-Built Sample Level", elevationMm: 0 },
        [w1]: { id: w1, kind: "wall", levelId: level, wallType: "generic", start: { x: x0Mm, y: 0 }, end: { x: x1Mm, y: 0 }, thickness: 150, height: hMm },
        [w2]: { id: w2, kind: "wall", levelId: level, wallType: "generic", start: { x: x0Mm, y: y2Mm }, end: { x: x1Mm, y: y2Mm }, thickness: 150, height: hMm },
      },
    };

    // 1. W-1 shifted 600 mm north with a recorded field-verify question & answer.
    ctx.edit({
      type: "move_wall",
      wallId: w1,
      delta: { x: 0, y: 600 },
    });
    const fv = documents.addQuestion(ctx, {
      id: "asbuilt-fv-1",
      type: "field_verify",
      number: "FV-1",
      askOf: "Contractor",
      text: "Existing column footing prevented placing W-1 on grid; shifted 600 mm north.",
      elementIds: [w1],
    });
    ctx.edit({
      type: "answer_question",
      questionId: fv,
      answer: "Verified on site and accepted for as-built record.",
      at: "2026-12-10T14:00:00.000Z",
    });

    // 2. W-2 thickened from 150 mm to 200 mm with NO recorded reason.
    ctx.edit({
      type: "set_element_thickness",
      elementIds: [w2],
      thicknessMm: 200,
    });

    // Compare baseline against current as-built working state.
    const diff = documents.asBuiltDifferences(ctx, {
      baseline: baseline as never,
      elementIds: [w1, w2],
    });
    ctx.report("As-built differences", {
      counts: diff.counts,
      rows: diff.differences.map((d) => ({
        elementId: d.elementId,
        categories: d.categories,
        planarMm: d.movement?.planarMm ?? null,
        resize: d.resize ? `${d.resize.before} -> ${d.resize.after}` : null,
        hasRecordedReason: d.hasRecordedReason,
        reasonSummary: d.reasonSummary,
      })),
    });

    // Record an open RFI for the unexplained resize, then place a live status-filtered feedback log schedule on G-964.
    documents.addQuestion(ctx, {
      id: "asbuilt-rfi-open",
      number: "RFI-ASBUILT-1",
      askOf: "Structural",
      text: "Confirm why wall asbuilt-wall-2 was built at 200 mm thickness instead of 150 mm.",
      elementIds: [w2],
    });

    const sheet = documents.sheet(ctx, { id: "sheet-asbuilt-feedback", number: "G-964", name: "AS-BUILT FEEDBACK LOG" });
    const openLog = documents.feedbackLogSchedule(ctx, {
      statuses: ["open"],
      elementIds: [w1, w2],
      title: "OPEN AS-BUILT FEEDBACK LOG",
      sheet,
      at: { x: mm(20), y: mm(25) },
      maxWidth: mm(320),
    });
    const answeredLog = documents.feedbackLogSchedule(ctx, {
      statuses: ["answered"],
      elementIds: [w1, w2],
    });
    ctx.report("Feedback log schedules", {
      openCount: openLog.total,
      openItems: openLog.entries.map((e) => `${e.label} (${e.status})`),
      answeredCount: answeredLog.total,
      answeredItems: answeredLog.entries.map((e) => `${e.label} (${e.status})`),
      placedItemId: openLog.itemId,
    });
  },
});
