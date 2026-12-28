// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { LIFT_REPORT, MOMENT_REPORT } from "./showcase-motion.recorded";

// The script test replays the recorded rows. Opening the demo never loads the motion solver.
function comparison(sheetId: string, column: number, example: string, title: string,
  rows: readonly { label: string; value: string }[], scope: string): Command[] {
  const viewId = "g446-" + example;
  const fields = [{ key: "label", label: "DECLARED CASE", widthMm: 66 }, { key: "value", label: "RESULT", widthMm: 32 }];
  return [
    {
      type: "create_view", viewId, name: title, viewType: "schedule",
      props: {
        discipline: "general",
        scheduleV2: {
          name: title,
          source: {
            kind: "static", columns: fields.map(({ key, label }) => ({ key, label })),
            rows: rows.map(({ label, value }) => ({ label, value: value.toUpperCase() })),
          },
          columns: fields.map(({ key, label, widthMm }) => ({ id: key, kind: "field" as const, path: key, heading: label, widthMm })),
          filters: [], sort: [], groups: [], grandTotals: false, itemize: true,
          presentation: { kind: "list" }, display: { textSizeMm: 2.4, emptyText: "—" },
          footerNotes: [scope, "Run " + example + " to replay."],
        },
      },
    },
    { type: "place_viewport", viewportId: "vp-" + viewId, sheetId, viewId, center: { x: 71 + 105 * column, y: 218 }, title: "none" },
  ];
}

export function motionComparisons(sheetId: string): Command[] {
  return [
    ...comparison(sheetId, 0, "check-scissor-lift", "SCISSOR LIFT   /   20 TO 70 DEGREES", LIFT_REPORT,
      "The 400 mm ram fits at both ends but binds near 45 degrees. Synthetic deck and ram only. Arm sweep and loads are unchecked."),
    ...comparison(sheetId, 1, "check-moment-balance", "DECK HINGE   /   60 DEGREES", MOMENT_REPORT,
      "The 110 N.m preload falls by 100 N.m per radian. This synthetic spring has no external load. Only the static margin is checked."),
  ];
}
