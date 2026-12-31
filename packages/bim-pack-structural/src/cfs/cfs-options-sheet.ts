// SPDX-License-Identifier: Apache-2.0
import { lengthText, unitSystemOf, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import type { BlockDependencyDef } from "@permitzip/bim-pack/runtime";
import { printableCalcText as print } from "../calc-words";
import { isCfsDeck } from "./cfs-deck-settings";
import { CFS_DECK_BLOCK_DEPENDENCY } from "./cfs-deck-views";
import { sheetClauses } from "./cfs-edition";
import { candidateId, choiceKey, cfsFramingKind, cfsKeptSearch } from "./cfs-search";
import { compareCfsFraming, firstCfsFraming, ratioText, type CfsFramingCandidate } from "./cfs-optimize";
import { CFS_WALL_BLOCK_DEPENDENCY } from "./cfs-wall-views";

/**
 * The choices compared for one set of steel framing, from the search kept on
 * it: what it had first, what it has now, the lightest that passes and those
 * near it, and why the others don't. Worked out again from the model each
 * time, so it can't say what is no longer so.
 */

export const CFS_OPTIONS_SHEET_ID = "struct.cfs_options";
const MOST = 14;
const SAID: Readonly<Record<CfsFramingCandidate["standing"], string>> = { feasible: "PASSES", incomplete: "INCOMPLETE", failed: "FAILS", unsupported: "NOT COVERED" };
const lb = (v: number | null) => (v === null ? "-" : `${Math.round(v).toLocaleString("en-US")} lb`);

function optionsSheet(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const el = request.subjectId ? model.elements[request.subjectId] : undefined;
  const kind = cfsFramingKind(el);
  if (!el || !kind) return { refused: "Pick steel wall, floor or roof framing for this block." };
  const units = unitSystemOf(model);
  const { kept, problems } = cfsKeptSearch(el);
  if (!kept) return { refused: problems[0] ? `The choices kept on this framing can't be read: ${problems[0]}.` : "This framing keeps no choices to compare. structural.keepSteelFramingSearch puts them on it." };
  const r = compareCfsFraming(model.elements, el, kept.search, units);
  if ("refused" in r) return { refused: r.refused };
  const first = firstCfsFraming(model.elements, el, kept, units);
  const same = (a: CfsFramingCandidate, b: CfsFramingCandidate) => Object.keys({ ...a.change, ...b.change }).every((k) => choiceKey(a.change[k] ?? "-") === choiceKey(b.change[k] ?? "-"));
  const now = r.candidates.find((c) => same(c, r.current));
  const row = (c: CfsFramingCandidate, as: readonly string[]): string[] => [
    print([...as, c.label].join(": ")), lb(c.amounts.weightLb), String(c.amounts.members), lengthText(c.amounts.cutLengthMm, units), c.governs ? `${ratioText(c.governs.ratio)}, ${print(c.governs.target)}: ${print(c.governs.check)}` : "-", SAID[c.standing],
  ];
  const marks = (c: CfsFramingCandidate) => [...(first && c.id === candidateId(first.change) ? ["AS FIRST DRAWN"] : []), ...(c === now ? ["IN THE MODEL"] : []), ...(c.id === r.recommended ? [r.searched.exhaustive ? "LIGHTEST THAT PASSES" : "LIGHTEST PASS CHECKED"] : [])];
  // What it had first and what it has now are always there, listed among the choices or not.
  const ends = [...(first && !r.candidates.some((c) => marks(c).includes("AS FIRST DRAWN")) ? [row(first, ["AS FIRST DRAWN"])] : []), ...(now ? [] : [row(r.current, ["IN THE MODEL"])])];
  const marked = r.candidates.filter((c) => marks(c).length);
  const others = r.candidates.filter((c) => !marks(c).length).slice(0, Math.max(0, MOST - ends.length - marked.length));
  const shown = r.candidates.filter((c) => marked.includes(c) || others.includes(c));
  const saved = first?.amounts.weightLb != null && r.current.amounts.weightLb != null ? r.current.amounts.weightLb - first.amounts.weightLb : null;
  const stands = !r.searched.exhaustive ? "partial search" : r.outcome === "change" ? "a lighter one passes, or this one doesn't" : r.outcome === "keep" ? "nothing listed that passes is lighter" : "nothing listed passes";
  const failing = shown.filter((c) => c.standing !== "feasible");
  return {
    template: CFS_OPTIONS_SHEET_ID,
    title: `Steel framing choices for ${kind} ${r.host}: ${stands}`,
    inputs: [{ key: "choices", label: "Combinations", unit: "1", bind: { from: "typed", value: r.searched.possible }, basis: "of the sections, spacings and other choices the engineer listed" }],
    lookups: [], steps: [], checks: [],
    citations: [
      { section: sheetClauses(r.editions, kind === "wall" ? "wall" : "deck"), note: `${r.strengthMethod}, ${r.method}. Each combination is laid out and checked as the framing itself is.` },
      { section: "Weight", note: "All of the steel laid out: studs, joists or rafters, tracks, headers, posts, bridging and straps. No clips, screws or waste." },
      { section: "Not covered", note: "Choices that weren't listed, other framing, and what this framing's reactions do to the walls and beams under it." },
    ],
    sections: [
      { title: r.searched.exhaustive ? "Choices, lightest that passes first" : "Checked choices, lightest pass first", headers: ["Framing", "Weight", "Pieces", "Total length", "Worst ratio", "Result"], rows: [...ends, ...shown.map((c) => row(c, marks(c)))] },
      ...(failing.length ? [{ title: "Why the others don't pass", headers: ["Framing", "Reason"], rows: failing.map((c) => [print(c.label), `${print((c.reasons[0] ?? "-").slice(0, 200))}${c.reasons.length > 1 ? ` (and ${c.reasons.length - 1} more)` : ""}`]) }] : []),
      { title: "What was looked at", headers: ["Item", "Said"], rows: [
        ["Search", print(r.searched.said)], ...(saved === null || !first || now === r.candidates.find((c) => same(c, first)) ? [] : [["Now, against first drawn", `${lb(Math.abs(saved))} ${saved <= 0 ? "less" : "more"} steel`]]),
        ...(shown.length < r.candidates.length ? [["Not listed here", `${r.candidates.length - shown.length} more that were looked at`]] : []),
        ...(marked[0] ?? r.current).carried.map((c) => ["On the engineer's word", print(c)]),
      ] },
    ],
    result: { key: "choices", label: "Combinations compared (a comparison, not a finding of compliance)" },
  };
}
export const CFS_OPTIONS_SHEET: CalcSheetTemplateRow = { id: CFS_OPTIONS_SHEET_ID, label: "Steel framing choices compared", discipline: "structure", subjectKinds: ["component"], build: optionsSheet };

/** It reads what the framing's own schedule reads. */
export const CFS_OPTIONS_BLOCK_DEPENDENCY: BlockDependencyDef = {
  id: CFS_OPTIONS_SHEET_ID,
  collect: (elements, id, out) => (isCfsDeck(elements[id]) ? CFS_DECK_BLOCK_DEPENDENCY : CFS_WALL_BLOCK_DEPENDENCY).collect(elements, id, out),
  couldRead: (elements, id, candidate) => (isCfsDeck(elements[id]) ? CFS_DECK_BLOCK_DEPENDENCY : CFS_WALL_BLOCK_DEPENDENCY).couldRead?.(elements, id, candidate) ?? true,
};
