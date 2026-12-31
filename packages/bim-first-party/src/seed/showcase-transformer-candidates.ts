// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState } from "@permitzip/bim-kernel";
import { transformerCandidatesRead, type CandidateCheck, type TransformerComparison } from "@permitzip/bim-pack-electrical";
import { FIRE_EVIDENCE_SHEET } from "./showcase-fire-evidence";

/**
 * G-942: engineering handoffs, fourth table: library transformers compared with what LP-1 needs (the script kit's
 * `electrical.transformerCandidates`, example `transformer-candidates`). The rows are the read itself, run on the seeded
 * model; `showcase-transformer-candidates.test.ts` in the script kit fails when the sheet and the example disagree.
 */
export const TRANSFORMER_CANDIDATES_TABLE = "sched-g942-transformers";
export const TRANSFORMER_CANDIDATES_INPUT = {
  panel: "LP-1", source: "MDP", nec_edition: "2023",
  type_ids: ["45kva-square-d-exn45t3h", "75kva-square-d-exn75t3h", "112_5kva-square-d-exn112t3h"].map((s) => `builtin:transformer-${s}@1`),
};

const COLUMNS = [
  { key: "name", label: "TRANSFORMER", widthMm: 74 },
  { key: "voltage", label: "PRIMARY / SECONDARY", widthMm: 52 },
  { key: "loading", label: "LOADING", widthMm: 36 },
  { key: "amps", label: "FULL-LOAD AMPS", widthMm: 42 },
  { key: "impedance", label: "%Z", widthMm: 16 },
  { key: "fault", label: "FAULT AT SECONDARY", widthMm: 44 },
  { key: "result", label: "RESULT", widthMm: 112 },
] as const;

const WORDS: Record<CandidateCheck, string> = { matches: "matches what was checked", differs: "doesn't match", not_known: "not known" };
const amps = (a: number): string => `${a.toLocaleString("en-US")} A`;

export function transformerCandidateRows(report: Pick<TransformerComparison, "candidates">): Record<(typeof COLUMNS)[number]["key"], string>[] {
  return report.candidates.map((c) => ({
    name: c.name,
    voltage: `${c.primary ?? "not given"} / ${c.secondary ?? "not given"}`,
    loading: c.loadingPercent === null ? "not known" : `${c.loadingPercent}% of ${c.kva} kVA`,
    amps: c.fullLoadA ? `${amps(c.fullLoadA.primary)} / ${amps(c.fullLoadA.secondary)}` : "not known",
    impedance: c.impedancePercent === null ? "not given" : `${c.impedancePercent}%`,
    fault: c.secondaryFaultA === null ? "not known" : amps(c.secondaryFaultA),
    result: [WORDS[c.result], ...c.reasons].join(". "),
  }));
}

/** G-942's transformer table, read on the saved model. Run after `showcaseUtilityBoundaryTable`. */
export function showcaseTransformerCandidates(model: ModelState): readonly Command[] {
  const report = transformerCandidatesRead(model, TRANSFORMER_CANDIDATES_INPUT);
  if ("refused" in report) throw new Error(`G-942 can't compare transformers: ${report.refused}`);
  return [
    {
      type: "create_view", viewId: TRANSFORMER_CANDIDATES_TABLE, name: "Transformer candidates for LP-1", viewType: "schedule",
      props: {
        discipline: "electrical",
        scheduleV2: {
          name: "TRANSFORMERS COMPARED FOR LP-1 (electrical.transformerCandidates)",
          source: { kind: "static", columns: COLUMNS.map((c) => ({ ...c })), rows: transformerCandidateRows(report) },
          columns: COLUMNS.map((c) => ({ id: c.key, kind: "field" as const, path: c.key, heading: c.label, widthMm: c.widthMm })),
          filters: [], sort: [], groups: [], grandTotals: false, itemize: true,
          presentation: { kind: "list" },
          display: { textSizeMm: 1.9, emptyText: "—" },
          footerNotes: [
            `LP-1 needs ${(report.basis.demandVa / 1000).toFixed(1)} kVA at ${report.basis.system}, fed from MDP. Smallest first; none is picked.`,
            "Not settled here: overcurrent protection, inrush, spare capacity and phase balance. Run the transformer-candidates example.",
          ],
        },
      },
    },
    { type: "place_viewport", viewportId: "vp-g942-transformers", sheetId: FIRE_EVIDENCE_SHEET, viewId: TRANSFORMER_CANDIDATES_TABLE, center: { x: 602, y: 50 }, title: "none" },
  ] as Command[];
}
