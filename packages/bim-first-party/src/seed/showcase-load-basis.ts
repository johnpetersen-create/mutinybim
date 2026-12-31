// SPDX-License-Identifier: Apache-2.0
import type { Command, HandoffSourceReceipt, HandoffValue, ModelState } from "@permitzip/bim-kernel";
import { loadBasisReport, type LoadBasisConsumerInput, type LoadBasisReport } from "@permitzip/bim-pack-electrical";
import { measure } from "@permitzip/bim-units";
import { FIRE_EVIDENCE_SHEET } from "./showcase-fire-evidence";

/**
 * G-942: engineering handoffs, second table: the electrical load basis (the script kit's `electrical.loadBasis`,
 * example `electrical-load-basis`).
 *
 * Three consumers. Receptacle R-04 is read from its part and connector: 180 VA at 120 V, and nothing else in the
 * model. A pump is declared on a consumer schedule page that is not linked, so its pin is missing and none of its
 * values is counted. A future process line is listed and left out of the subtotals with its reason. The table is the
 * read itself, run on the seeded model; `showcase-load-basis.test.ts` in the script kit runs the example on the
 * Showcase and fails when they disagree.
 */
export const LOAD_BASIS_TABLE = "sched-g942-load-basis";
/** A consumer schedule page that is not linked in the Showcase: a pin to it reads as missing. */
export const LOAD_BASIS_SCHEDULE = "underlay-g942-consumer-schedule";
export const LOAD_BASIS_SCHEDULE_DIGEST = `sha256:${"7d3a".repeat(16)}`;

/** The consumers the sheet and the `electrical-load-basis` example list. */
export const LOAD_BASIS_ROWS: readonly LoadBasisConsumerInput[] = [
  { id: "R-04", label: "Wall receptacle, Level 1 east wall", native: { partId: "rec-110", connectorId: "power" } },
  {
    id: "P-01", label: "Booster pump (schedule only)",
    declared: {
      source: { underlayId: LOAD_BASIS_SCHEDULE, digest: LOAD_BASIS_SCHEDULE_DIGEST, locator: "Consumer schedule, row P-01" },
      facts: {
        connectedW: measure("power_real", 2, "kW"), connectedVa: measure("power_apparent", 2.5, "kVA"), frequency: measure("frequency", 60, "Hz"),
        coincidence: measure("ratio", 0.8, "1"), inrush: measure("current", 18, "A"), phase: "three_phase",
      },
    },
  },
  { id: "FUT-1", label: "Future process line", exclusion: "Outside this handoff; a later phase" },
];

const COLUMNS = [
  { key: "id", label: "CONSUMER", widthMm: 46 },
  { key: "model", label: "IN THE MODEL", widthMm: 56 },
  { key: "declared", label: "DECLARED AND ITS PIN", widthMm: 86 },
  { key: "counted", label: "COUNTED", widthMm: 56 },
  { key: "state", label: "STATE", widthMm: 26 },
  { key: "missing", label: "STILL MISSING", widthMm: 106 },
] as const;

type TableRow = Record<(typeof COLUMNS)[number]["key"], string>;

const v = (x: HandoffValue | undefined) => (x ? `${x.value} ${x.unit}` : null);
const pinText = (r: HandoffSourceReceipt) => `${r.status} (${r.locator})`;
const valuesText = (values: LoadBasisReport["rows"][number]["modeled"]) =>
  [v(values.connectedW), v(values.connectedVa), v(values.frequency), values.coincidence ? `coincidence ${values.coincidence.value}` : null, v(values.inrush), values.phase?.replace("_", " ") ?? null]
    .filter((s): s is string => s !== null).join(", ");

/** One table row per report row, in words, and a last row with the subtotals and how many rows fed them. */
export function loadBasisTableRows(report: LoadBasisReport): TableRow[] {
  const rows = report.rows.map((r) => ({
    id: `${r.id}: ${r.label}`,
    model: !r.native ? "not modeled" : r.native.state !== "read" ? `${r.native.partId}: ${r.native.state.replace("_", " ")}`
      : [`${r.native.partId} ${r.native.connectorId}`, v(r.native.voltage), valuesText(r.modeled) || "no load values"].filter(Boolean).join(", "),
    declared: r.source ? `${valuesText(r.declared)}. Pin ${pinText(r.source)}` : "none declared",
    counted: [v(r.counted.connectedW), v(r.counted.connectedVa)].filter(Boolean).join(", ") || (r.excluded ? `left out: ${r.excluded}` : "nothing"),
    state: r.state.replace(/_/g, " "),
    missing: r.missing.join(" "),
  }));
  const s = report.connectedSubtotals;
  return [...rows, {
    id: "CONNECTED SUBTOTALS",
    model: "",
    declared: "",
    counted: `${v(s.real ?? undefined) ?? "no real power"} from ${s.realRows} of ${s.includedRows} rows; ${v(s.apparent ?? undefined) ?? "no apparent power"} from ${s.apparentRows} of ${s.includedRows} rows`,
    state: "",
    missing: "Connected load only: not a demand, a service size or a utility answer.",
  }];
}

/** G-942's load basis table and its note, read on the saved model. Run after `showcaseFireEvidencePlate`. */
export function showcaseLoadBasisTable(model: ModelState): readonly Command[] {
  const report = loadBasisReport(model, LOAD_BASIS_ROWS);
  return [
    {
      type: "create_view", viewId: LOAD_BASIS_TABLE, name: "Electrical load basis for the handoff", viewType: "schedule",
      props: {
        discipline: "electrical",
        scheduleV2: {
          name: "ELECTRICAL LOAD BASIS BY CONSUMER (electrical.loadBasis)",
          source: { kind: "static", columns: COLUMNS.map((c) => ({ ...c })), rows: loadBasisTableRows(report) },
          columns: COLUMNS.map((c) => ({ id: c.key, kind: "field" as const, path: c.key, heading: c.label, widthMm: c.widthMm })),
          filters: [], sort: [], groups: [], grandTotals: false, itemize: true,
          presentation: { kind: "list" },
          display: { textSizeMm: 1.9, emptyText: "—" },
          footerNotes: [
            "Read-only on the saved model. Real power, apparent power, frequency, coincidence and inrush stay separate; none is worked out from another.",
            "Declared values count only while their pin matches the digest saved on a linked page. The page itself is never opened.",
          ],
        },
      },
    },
    {
      type: "create_text_note", itemId: "note-g942-load-basis", ownerId: FIRE_EVIDENCE_SHEET, at: { x: 22, y: 232 }, width: 376,
      paragraphs: [
        { runs: [{ text: "ELECTRICAL LOADS: WHAT AN ELECTRICAL ENGINEER WOULD STILL ASK FOR", bold: true }] },
        { runs: [{ text: "Receptacle R-04 is read from its part: 180 VA at 120 V and nothing more. The pump's schedule page is not linked, so its pin is missing and none of its values is counted. The future line is listed and left out." }] },
        { runs: [{ text: "Run the electrical-load-basis script example to get the same report. Nothing is edited." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g942-load-basis", sheetId: FIRE_EVIDENCE_SHEET, viewId: LOAD_BASIS_TABLE, center: { x: 210, y: 294 }, title: "none" },
  ] as Command[];
}
