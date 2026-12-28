// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { RECORDED_SLEWS } from "./showcase-steer-slew.recorded";
import { showcaseTable } from "./showcase-table";

export const STEER_SLEW_SHEET = "sheet-g474-steer-slew";
type Slew = (typeof RECORDED_SLEWS)[number];
type Rect = readonly [number, number, number, number];
type Point = readonly [number, number];

const degrees = (rad: number) => ((rad * 180) / Math.PI).toFixed(1);

/** Where each body stands at one hinge angle, in the frame the obstacles are declared in. The check has its own arithmetic: this only draws. */
function outlines({ input }: Slew, hingeRad: number): readonly (readonly Point[])[] {
  const front = Math.tan(hingeRad / 2), hinge: Point = [-input.axleSpanMm * Math.cos(front), -input.axleSpanMm * Math.sin(front)];
  const body = ([back, ahead, right, left]: Rect, yaw: number) => ([[back, right], [ahead, right], [ahead, left], [back, left]] as const)
    .map(([x, y]): Point => [hinge[0] + x * Math.cos(yaw) - y * Math.sin(yaw), hinge[1] + x * Math.sin(yaw) + y * Math.cos(yaw)]);
  return [body(input.frontBody, front), body(input.rearBody, front - hingeRad)];
}

/** Dashed where it starts, solid at the angle the answer is about: the contact, or the furthest it turns. */
function drawing(slew: Slew, i: number): Command[] {
  const ownerId = `view-g474-${i + 1}`, { input, contact } = slew;
  const turned = contact?.atRad ?? Math.max(...input.legs.map((leg) => leg.toRad));
  let drawn = 0;
  const ring = (points: readonly Point[], weight: "medium" | "wide", pattern: "solid" | "dashed"): Command =>
    ({ type: "add_drawing_item", itemId: `g474-${i + 1}-${++drawn}`, ownerId, shape: "polyline", closed: true, points: points.map(([x, y]) => ({ x, y })), lineStyle: { weight, pattern } });
  return [
    {
      type: "create_view", viewId: ownerId, name: `${slew.label}: ${turned === 0 ? "straight" : `hinge at ${degrees(turned)}°`}`, viewType: "detail",
      crop: { min: { x: -1420, y: -330 }, max: { x: 1180, y: 380 } }, props: { discipline: "general", scale: 18 },
    },
    ...(turned === 0 ? [] : outlines(slew, 0).map((points) => ring(points, "medium", "dashed"))),
    ...outlines(slew, turned).map((points) => ring(points, "wide", "solid")),
    ...input.obstacles.map(({ rect: [x0, x1, y0, y1] }): Command => ({
      type: "add_drawing_item", itemId: `g474-${i + 1}-${++drawn}`, ownerId, shape: "region", fill: { pattern: "solid" }, lineStyle: { weight: "medium" },
      points: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }],
    })),
  ];
}

/** G-474: a loader that folds at its hinge with its front axle still, and what `checks.steerSlew` proves about each case. */
export function showcaseSteerSlewSheet(): Command[] {
  const sheetId = STEER_SLEW_SHEET;
  return [
    { type: "create_sheet", sheetId, number: "G-474", name: "STEERING ON THE SPOT", discipline: "general", group: "Coordination", sortOrder: 8474, titleBlock: "ansi_b_mutinybim" },
    ...RECORDED_SLEWS.flatMap((slew, i): Command[] => [
      ...drawing(slew, i),
      { type: "place_viewport", viewportId: `vp-g474-${i + 1}`, sheetId, viewId: `view-g474-${i + 1}`, center: { x: i % 2 ? 266 : 98, y: i < 2 ? 62 : 122 }, scale: 18 },
    ]),
    showcaseTable(sheetId, "note-g474-answers", 2.6, 22, 172, 318, "WHAT THE CHECK PROVES ABOUT EACH TURN", [
      "Case | Hinge turns to | Answer | Proven clear up to | Pieces it was proven in",
      ...RECORDED_SLEWS.map(({ label, input, verdict, checkedRange, cells }) =>
        `${label} | ${input.legs.map((leg) => `${degrees(leg.toRad)}°`).join(", then ")} | ${verdict.toUpperCase()} | ${verdict === "clear" ? "The whole way" : checkedRange ? `${degrees(checkedRange.toRad)}° on turn ${checkedRange.leg + 1}` : "Nothing"} | ${cells}`),
    ]),
    {
      type: "create_text_note", itemId: "note-g474-steer-slew", ownerId: sheetId, at: { x: 22, y: 212 }, width: 318, textSize: 2.8,
      paragraphs: [
        { runs: [{ text: "WHAT THIS SHOWS", bold: true }] },
        { runs: [{ text: "An articulated loader steers with its front axle still, so its nose and tail both swing. Dashed is where it starts. Solid is a proven contact, or the furthest it turns. Clear covers every angle on the way, not just the ones drawn. A block that touches the side is neither clear nor a hit, so it reads not proven." }] },
        { runs: [{ text: "Made-up outlines, equal axle-to-hinge spans, no maker's sizes. Rolling, tire slip, loads and the two bodies meeting each other aren't checked. Run check-steer-slew to replay these answers, or give checks.steerSlew your own." }] },
      ],
    },
  ];
}
