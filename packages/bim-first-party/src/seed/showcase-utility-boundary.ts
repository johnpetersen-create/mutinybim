// SPDX-License-Identifier: Apache-2.0
import type { Command, HandoffSourceReceipt, HandoffValue, ModelState } from "@permitzip/bim-kernel";
import { utilityAmountText, utilityBoundaryReport, type UtilityBoundaryInput, type UtilityBoundaryReport } from "@permitzip/bim-pack-electrical";
import { FIRE_EVIDENCE_SHEET } from "./showcase-fire-evidence";

/**
 * G-942: engineering handoffs, third table: the utility service boundary (the script kit's
 * `electrical.utilityBoundary`, example `utility-boundary`).
 *
 * The main service lands on the line terminals of switchboard MDP, so the service point is MDP's feeder connector
 * and MDP is also the receiving equipment. The utility's service letter and the project's service estimate are pinned
 * to pages that are not linked, so both pins read as missing and the estimate's amount is not evidenced. No charge
 * issued by the utility is supplied, and two of the three listed inputs have no page yet. The table is the read itself,
 * run on the seeded model; `showcase-utility-boundary.test.ts` in the script kit runs the example on the Showcase and
 * fails when they disagree.
 */
export const UTILITY_BOUNDARY_TABLE = "sched-g942-utility-boundary";
/** The utility's service letter, not linked in the Showcase: a pin to it reads as missing. */
export const UTILITY_LETTER = "underlay-g942-utility-letter";
export const UTILITY_LETTER_DIGEST = `sha256:${"5e81".repeat(16)}`;
/** The project's service estimate, not linked either. */
export const UTILITY_ESTIMATE_PAGE = "underlay-g942-service-estimate";
export const UTILITY_ESTIMATE_DIGEST = `sha256:${"c07a".repeat(16)}`;

const letter = (locator: string) => ({ underlayId: UTILITY_LETTER, digest: UTILITY_LETTER_DIGEST, locator });

/** What the sheet and the `utility-boundary` example ask about. */
export const UTILITY_BOUNDARY_INPUT: UtilityBoundaryInput = {
  servicePoint: {
    identifier: "Main service at switchboard MDP",
    endpoint: { partId: "mdp", connectorId: "feeder" },
    utilitySide: "Pad transformer and service conductors up to the MDP line terminals",
    customerSide: "MDP from its line terminals, and everything downstream",
    source: letter("Service letter, point of delivery"),
  },
  receiving: { partId: "mdp", connectorId: "feeder" },
  estimate: {
    reference: "Service estimate EST-04",
    amount: { minor: 1_850_000, currency: "USD" },
    source: { underlayId: UTILITY_ESTIMATE_PAGE, digest: UTILITY_ESTIMATE_DIGEST, locator: "Estimate EST-04, service line" },
  },
  requiredInputs: [
    { id: "fault-current", description: "Available fault current at the service point, from the utility" },
    { id: "metering", description: "Meter location and type" },
    { id: "letter", description: "Signed service letter", source: letter("Service letter, signature block") },
  ],
};

const COLUMNS = [
  { key: "item", label: "ITEM", widthMm: 68 },
  { key: "model", label: "IN THE MODEL", widthMm: 76 },
  { key: "stated", label: "AS STATED, AND ITS PIN", widthMm: 196 },
  { key: "state", label: "STATE", widthMm: 36 },
] as const;

type TableRow = Record<(typeof COLUMNS)[number]["key"], string>;

const v = (x: HandoffValue | undefined) => (x ? `${x.value} ${x.unit}` : null);
const pinText = (r: HandoffSourceReceipt | null) => (r ? `pin ${r.status} (${r.locator})` : "no page given");
const endpointText = (e: UtilityBoundaryReport["receiving"]) => e.state !== "read" ? `${e.partId}: ${e.state.replace(/_/g, " ")}`
  : [`${e.mark ?? e.partId} connector ${e.connectorId}`, v(e.voltage), e.poles === undefined ? null : `${e.poles} poles`, e.levelId ? `on ${e.levelId}` : null]
    .filter(Boolean).join(", ");
const amountText = (a: UtilityBoundaryReport["estimate"]) => !a ? "none supplied"
  : `${a.amount ? utilityAmountText(a.amount) : "unusable amount"}, ${a.reference}. ${pinText(a.source)}`;

/** One table row per part of the report, in words, and a last row with everything still missing. */
export function utilityBoundaryTableRows(report: UtilityBoundaryReport): TableRow[] {
  const p = report.servicePoint;
  return [
    { item: `SERVICE POINT: ${p.identifier}`, model: endpointText(p.endpoint), stated: pinText(p.source), state: p.endpoint.state.replace(/_/g, " ") },
    { item: "UTILITY SIDE PROVIDES", model: "", stated: p.utilitySide, state: "as stated" },
    { item: "CUSTOMER SIDE PROVIDES", model: "", stated: p.customerSide, state: "as stated" },
    {
      item: "RECEIVING EQUIPMENT",
      model: report.sameEquipment ? `${endpointText(report.receiving)}: the service point is on it` : endpointText(report.receiving),
      stated: report.feeder ? `feeder ${report.feeder.id}: ${report.feeder.state.replace(/_/g, " ")}` : "no feeder named",
      state: report.receiving.state.replace(/_/g, " "),
    },
    { item: "PROJECT ESTIMATE", model: "", stated: amountText(report.estimate), state: report.estimate?.evidenced ? "evidenced" : "not evidenced" },
    {
      item: "CHARGE ISSUED BY THE UTILITY", model: "",
      stated: report.utilityCharge ? `${amountText(report.utilityCharge)}. Issued by ${report.utilityCharge.issuedBy}` : "none supplied",
      state: report.utilityCharge?.evidenced ? "evidenced" : "not evidenced",
    },
    ...report.requiredInputs.map((r) => ({ item: `INPUT ${r.id}`, model: "", stated: `${r.description}. ${pinText(r.source)}`, state: r.status })),
    { item: "STILL MISSING", model: "", stated: report.missing.join(" "), state: report.state.replace(/_/g, " ") },
  ];
}

/** G-942's utility boundary table and its note, read on the saved model. Run after `showcaseLoadBasisTable`. */
export function showcaseUtilityBoundaryTable(model: ModelState): readonly Command[] {
  const report = utilityBoundaryReport(model, UTILITY_BOUNDARY_INPUT);
  return [
    {
      type: "create_view", viewId: UTILITY_BOUNDARY_TABLE, name: "Utility service boundary for the handoff", viewType: "schedule",
      props: {
        discipline: "electrical",
        scheduleV2: {
          name: "UTILITY SERVICE BOUNDARY (electrical.utilityBoundary)",
          source: { kind: "static", columns: COLUMNS.map((c) => ({ ...c })), rows: utilityBoundaryTableRows(report) },
          columns: COLUMNS.map((c) => ({ id: c.key, kind: "field" as const, path: c.key, heading: c.label, widthMm: c.widthMm })),
          filters: [], sort: [], groups: [], grandTotals: false, itemize: true,
          presentation: { kind: "list" },
          display: { textSizeMm: 1.9, emptyText: "—" },
          footerNotes: [
            "Read-only on the saved model. The estimate and the utility's charge stay separate amounts in their own currency: never converted, added or compared.",
            "An amount or input counts only while its pin matches the digest saved on a linked page. Not a service size, an availability answer or a cost.",
          ],
        },
      },
    },
    {
      type: "create_text_note", itemId: "note-g942-utility-boundary", ownerId: FIRE_EVIDENCE_SHEET, at: { x: 22, y: 356 }, width: 376,
      paragraphs: [
        { runs: [{ text: "UTILITY SERVICE: WHAT AN ELECTRICAL ENGINEER WOULD STILL ASK FOR", bold: true }] },
        { runs: [{ text: "The service point is the feeder connector of switchboard MDP, read from the model: 480 V, 3 poles. The service letter and the estimate are pinned to pages that are not linked, so neither is evidenced. No charge from the utility is supplied, and the fault current and metering inputs have no page yet." }] },
        { runs: [{ text: "Run the utility-boundary script example to get the same report. Nothing is edited." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g942-utility-boundary", sheetId: FIRE_EVIDENCE_SHEET, viewId: UTILITY_BOUNDARY_TABLE, center: { x: 210, y: 454 }, title: "none" },
  ] as Command[];
}
