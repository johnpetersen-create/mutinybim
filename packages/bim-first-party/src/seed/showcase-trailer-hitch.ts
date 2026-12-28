// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { RECORDED_HITCHES } from "./showcase-trailer-hitch.recorded";
import { showcaseTable } from "./showcase-table";

export const TRAILER_HITCH_SHEET = "sheet-g477-trailer-hitch";
export const TRAILER_HITCH_CHART = "view-g477-angle";
const ANSWERS = { within_declared_limit: "WITHIN", outside_declared_limit: "OUTSIDE", not_proven: "NOT PROVEN" } as const;
const degrees = (rad: number) => ((rad * 180) / Math.PI).toFixed(2);
const DASHES = ["dashed", "solid", "dotted"] as const;
const LIMIT = RECORDED_HITCHES[0]?.input.limitRad ?? 0;

/** G-477: how far a trailer folds at its hitch along three declared paths, from what `checks.trailerHitch` proves. */
export function showcaseTrailerHitchSheet(): Command[] {
  const sheetId = TRAILER_HITCH_SHEET;
  return [
    {
      type: "create_view", viewId: TRAILER_HITCH_CHART, name: "Hitch angle along the path", viewType: "chart",
      props: {
        discipline: "general",
        chart: {
          v: 1, space: "xy", size: { x: 300, y: 112 },
          sources: RECORDED_HITCHES.map(({ upper }, i) => ({
            id: `path-${i + 1}`, source: "table",
            params: { columns: [{ id: "travel", label: "Travel", unit: "m" }, { id: "angle", label: "Angle", unit: "rad" }], rows: upper.map((point) => [...point]) },
          })),
          axes: { x: { label: "Distance traveled, forward or back", unit: "m", min: 0 }, y: { label: "Largest angle the check allows for", unit: "rad", min: 0 } },
          layers: RECORDED_HITCHES.map(({ label }, i) => ({ id: `angle-${i + 1}`, source: `path-${i + 1}`, mark: "line", fields: { x: "travel", y: "angle" }, label, style: { dash: DASHES[i] ?? "solid", pen: "medium" } })),
          references: [{ id: "limit", axis: "y", at: { value: LIMIT, unit: "rad" }, label: `DECLARED LIMIT ${LIMIT} RAD` }],
        },
      },
    },
    { type: "create_sheet", sheetId, number: "G-477", name: "BACKING UP A TRAILER", discipline: "general", group: "Coordination", sortOrder: 8477, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-g477-angle", sheetId, viewId: TRAILER_HITCH_CHART, center: { x: 181, y: 92 } },
    showcaseTable(sheetId, "note-g477-answers", 2.6, 22, 172, 318, `EACH PATH AGAINST A ${degrees(LIMIT)}° LIMIT`, [
      "Path | Moves | Starts at | Largest | Ends at | Answer",
      ...RECORDED_HITCHES.map(({ label, input, verdict, endRad, rangeRad }) =>
        `${label} | ${input.segments.map(({ signedLengthM: m }) => `${Math.abs(m)} m ${m < 0 ? "back" : "forward"}`).join(", then ")} | ${degrees(input.initialAngleRad[1])}° | ${degrees(rangeRad[1])}° | ${degrees(endRad[1])}° | ${ANSWERS[verdict]}`),
    ]),
    {
      type: "create_text_note", itemId: "note-g477-trailer-hitch", ownerId: sheetId, at: { x: 22, y: 212 }, width: 318, textSize: 2.8,
      paragraphs: [
        { runs: [{ text: "WHAT THIS SHOWS", bold: true }] },
        { runs: [{ text: "Pull a trailer forward and it straightens. Back it up and it folds. The second path ends about where it began, inside the limit, but it passed the limit on the way, so the answer is outside. The third starts exactly at the limit and reads not proven, since nothing separates the two." }] },
        { runs: [{ text: "One unsteered axle 8 m behind a hitch over the towing axle, made up, no maker's. Only the angle is checked: not what the trailer sweeps, what it clears, tire slip or what the hitch can take. Run check-trailer-hitch to replay these answers, or give checks.trailerHitch your own path." }] },
      ],
    },
  ];
}
