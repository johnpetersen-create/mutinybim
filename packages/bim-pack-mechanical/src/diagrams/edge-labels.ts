// SPDX-License-Identifier: Apache-2.0

/** Estimated width of one character of schematic edge-label text, mm (matches `one-line.ts`). */
export const EDGE_LABEL_CHAR_MM = 2.0;
/** Line pitch of stacked edge-label lines, mm (matches `ONE_LINE_TEXT_MM * 1.75` in `one-line.ts`). */
export const EDGE_LABEL_LINE_MM = 4.2;
/** Vertical offset of the bottom line's top (`at.y`) above a horizontal pipe/duct line, clearing chevrons. */
export const EDGE_LABEL_CLEARANCE_MM = 5.0;

/** Top `at.y` for a 1- or multi-line label sitting cleanly above a horizontal line at `lineY`. */
export function edgeLabelTopY(lineY: number, lineCount: number): number {
  return Math.round((lineY + EDGE_LABEL_CLEARANCE_MM + Math.max(0, lineCount - 1) * EDGE_LABEL_LINE_MM) * 100) / 100;
}

/**
 * Split an edge label into lines that each fit `maxWidthMm`, so a label never runs past the
 * segment it names into the equipment box at its end. Splits first at the " · " between label
 * and load, then at spaces; a size phrase (6" Sch 40, 8"Ø) stays on one line, and a single word
 * longer than the room stays whole.
 */
export function fitEdgeLabel(text: string, maxWidthMm: number): string[] {
  const room = Math.max(1, Math.floor(Math.max(maxWidthMm, 24) / EDGE_LABEL_CHAR_MM));
  if (text.length <= room) return [text];
  const lines: string[] = [];
  for (const part of text.split(" · ")) {
    let line = "";
    for (const word of sizePhrases(part.split(" "))) {
      const next = line ? `${line} ${word}` : word;
      if (next.length <= room || !line) line = next;
      else {
        lines.push(line);
        line = word;
      }
    }
    if (line) lines.push(line);
  }
  return lines;
}

/** Joins a size (a token with an inch mark) to the words after it up to a number: 6" Sch 40. */
function sizePhrases(words: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const next = words[i + 1];
    const afterNext = words[i + 2];
    if (w === undefined) break;
    if (!/["″]/.test(w) || next === undefined) {
      out.push(w);
    } else if (afterNext !== undefined && /^\d+$/.test(afterNext)) {
      out.push(`${w} ${next} ${afterNext}`);
      i += 2;
    } else {
      out.push(`${w} ${next}`);
      i += 1;
    }
  }
  return out;
}

export interface ObstacleBox {
  readonly id: string;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

/**
 * Finds an X coordinate for a vertical routing segment spanning `[y0, y1]` that does not cross
 * any equipment box outside `ignoreIds`. Starts from `preferredX` and steps outward past any
 * intersecting box in `direction` (+1 right, -1 left).
 */
export function findClearVerticalX(
  preferredX: number,
  y0: number,
  y1: number,
  obstacles: readonly ObstacleBox[],
  ignoreIds: ReadonlySet<string>,
  direction: 1 | -1 = 1,
  padMm = 4,
): number {
  const loY = Math.min(y0, y1);
  const hiY = Math.max(y0, y1);
  let x = preferredX;
  for (let guard = 0; guard < obstacles.length + 2; guard++) {
    let hit: ObstacleBox | null = null;
    for (const obs of obstacles) {
      if (ignoreIds.has(obs.id)) continue;
      if (hiY < obs.minY || loY > obs.maxY) continue;
      if (x >= obs.minX - padMm && x <= obs.maxX + padMm) {
        hit = obs;
        break;
      }
    }
    if (!hit) return Math.round(x * 100) / 100;
    x = direction > 0 ? hit.maxX + padMm + 1 : hit.minX - padMm - 1;
  }
  return Math.round(x * 100) / 100;
}
