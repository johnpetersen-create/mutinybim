// SPDX-License-Identifier: Apache-2.0
import { lengthText, type UnitSystem } from "@permitzip/bim-kernel";
import type { PieceCuts, PieceEnd } from "./piece-cuts";

/** Cuts in the words of someone at a saw. */
export const degrees = (d: number): string => `${(Math.round(d * 10) / 10).toFixed(1)} deg`;
const pitch = (deg: number) => `${Math.round(Math.tan((deg * Math.PI) / 180) * 1200) / 100}/12`;

/** Which side its long point is on, looking along the piece from its first end. */
export function longSide(e: PieceEnd, first: boolean): "left" | "right" | null {
  const p = e.planes[0];
  if (!p || e.planes.length > 1 || e.tiltDeg < 0.05) return null;
  const falls = p.nt / p.ns > 0;
  return falls === first ? "left" : "right";
}

export function endWords(e: PieceEnd, first: boolean): string {
  const mark = e.faceDeg >= 0.05 ? `${degrees(e.faceDeg)} (${pitch(e.faceDeg)})` : "";
  const tilt = e.tiltDeg >= 0.05 ? `saw tilted ${degrees(e.tiltDeg)}` : "";
  const long = longSide(e, first);
  if (e.kind === "square") return "square";
  if (e.kind === "double_cheek") return `two cheeks, each ${[mark && `marked ${mark}`, tilt].filter(Boolean).join(", ")}`;
  const what = e.kind === "on_plate" ? "to the plate, " : e.kind === "plumb" || e.kind === "cheek" ? "plumb, " : "";
  return `${what}${[mark && `marked ${mark}`, tilt, long && `long side ${long}`].filter(Boolean).join(", ")}`;
}

export const seatWords = (c: PieceCuts, units: UnitSystem): readonly string[] => c.seats.map((s) => `Seat on ${s.on}: ${lengthText(s.seatMm, units)} long, ${lengthText(s.heelMm, units)} plumb heel, ${lengthText(s.atMm, units)} up the bottom edge. ${lengthText(s.overPlumbMm, units)} left over it, plumb.`);
export const backingWords = (c: PieceCuts, units: UnitSystem): string | null => (c.backing ? `Top edge: bevel ${c.backing.deg.map(degrees).join(" and ")}, or set it down ${lengthText(c.backing.dropMm, units)}.` : null);
