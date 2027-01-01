// SPDX-License-Identifier: Apache-2.0
import type { RoofFramingRead } from "./roof-framing-from-model";

/** What struct.rafter_ties takes from the framing: the pair a tie joins, in the calc's own units. */
export interface RafterTieGeometry {
  readonly pair: string;
  readonly runs_ft: readonly [number, number];
  readonly ridge_above_plate_in: number;
  readonly tie_above_plate_in: number;
  readonly rafter_spacing_in: number;
  readonly every: number;
  readonly collar_every?: number;
  /** To the collar tie's centre, for one over this pair or, where the pair has none, one like it. */
  readonly collar_above_plate_in?: number;
}

const r3 = (v: number) => Math.round(v * 1000) / 1000;

/** The geometry of one framed rafter tie (its key, RT5-RB1), or of the tie with the longest runs. Refused in words where the calc's statics don't hold. */
export function rafterTieGeometryOf(read: RoofFramingRead, key?: string): RafterTieGeometry | { readonly refused: string } {
  const { settings } = read.settings;
  if (settings.ridge === "beam") return { refused: `${read.framingId} has a ridge beam: it carries the rafters' tops, so they don't push the walls out and these tie forces don't apply. Design the beam under its own load.` };
  const ties = read.members.filter((m) => m.role === "rafter_tie" && m.pair);
  if (!ties.length) return { refused: `${read.framingId} has no rafter ties. Frame them with rafterTies in structural.frameRoof. A collar tie is not one: it is too near the ridge to hold the walls.` };
  const span = (t: (typeof ties)[number]) => (t.pair ? t.pair.runsMm[0] + t.pair.runsMm[1] : 0);
  const tie = key === undefined ? ties.reduce((a, b) => (span(b) > span(a) + 0.5 ? b : a)) : ties.find((m) => m.key === key);
  if (!tie?.pair) return { refused: `${read.framingId} has no rafter tie ${key ?? ""}. It has ${ties.slice(0, 6).map((t) => t.key).join(", ")}${ties.length > 6 ? ", …" : ""}.` };
  const { pair } = tie;
  const held = read.members.find((m) => pair.rafters.includes(m.key) && m.between?.length);
  if (held) return { refused: `Rafter ${held.key} also bears on ${held.between?.map((b) => b.on).join(", ")} between its wall and the ridge. How much that takes of the push depends on stiffness, so work the tie force out by hand.` };
  if (settings.spacingMm === null || !settings.rafterTies) return { refused: `${read.framingId} has no rafter spacing.` };
  // A collar can occur every few pairs. Use the matching pair first, then
  // only equivalent pairs on this ridge with an unambiguous collar height.
  let collarHeight: number | undefined;
  if (settings.collarTies) {
    const same: number[] = [], repeated: number[] = [];
    for (const m of read.members) {
      if (m.role !== "collar_tie" || !m.pair) continue;
      const c = m.pair;
      const height = r3(c.tieAbovePlateMm / 25.4);
      if (c.rafters.every((k) => pair.rafters.includes(k))) same.push(height);
      else if (settings.collarTies.every > 1 && c.ridgeKey === pair.ridgeKey &&
        r3(c.ridgeAbovePlateMm) === r3(pair.ridgeAbovePlateMm) &&
        c.runsMm.every((v, k) => r3(v) === r3(pair.runsMm[k] ?? 0))) repeated.push(height);
    }
    const choices = same.length ? same : repeated;
    if (choices.every((h) => h === choices[0])) collarHeight = choices[0];
  }
  return {
    pair: `${tie.key}: ${pair.rafters.join(" and ")}`,
    runs_ft: [r3(pair.runsMm[0] / 304.8), r3(pair.runsMm[1] / 304.8)], ridge_above_plate_in: r3(pair.ridgeAbovePlateMm / 25.4), tie_above_plate_in: r3(pair.tieAbovePlateMm / 25.4),
    rafter_spacing_in: r3(settings.spacingMm / 25.4), every: settings.rafterTies.every, ...(settings.collarTies ? { collar_every: settings.collarTies.every } : {}), ...(collarHeight !== undefined ? { collar_above_plate_in: collarHeight } : {}),
  };
}
