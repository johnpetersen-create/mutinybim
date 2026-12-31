// SPDX-License-Identifier: Apache-2.0
import type { Command, HandoffSourceReceipt, ModelState } from "@permitzip/bim-kernel";
import { roofInterfaceReport, type RoofInterfaceInput, type RoofInterfaceReport } from "@permitzip/bim-pack-architecture";
import { measure } from "@permitzip/bim-units";
import { FIRE_EVIDENCE_SHEET } from "./showcase-fire-evidence";

/**
 * G-942: engineering handoffs, fifth table: rooftop equipment & roof interface (the script kit's
 * `building.roofInterface`, example `roof-interface`).
 *
 * Reads roof-east-flat (plan area minus its opening, 5 slope zones), access and service clearance reservations,
 * and RTU-1's footprint from part geometry, keeping what the model says apart from what a pinned source says and
 * what nobody has supplied yet. Neither submittal page is linked, so both pins read as missing and mass/curb stay
 * unverified. The table is the read itself, run on the seeded model; `showcase-handoff-roof-foundation.test.ts`
 * runs the example on the Showcase and fails when they disagree.
 */
export const ROOF_INTERFACE_TABLE = "sched-g942-roof-interface";
/** Neither page is linked in the Showcase: pins to them read as missing. */
export const ROOF_INTERFACE_SUBMITTAL = "underlay-roof-rtu-submittal";
export const ROOF_INTERFACE_SUBMITTAL_DIGEST = `sha256:${"3a9f".repeat(16)}`;
export const ROOF_INTERFACE_ACCESS_PLAN = "underlay-roof-access-plan";
export const ROOF_INTERFACE_ACCESS_DIGEST = `sha256:${"6c2b".repeat(16)}`;

const submittal = (locator: string) => ({
  underlayId: ROOF_INTERFACE_SUBMITTAL,
  digest: ROOF_INTERFACE_SUBMITTAL_DIGEST,
  locator,
});
const accessPlan = {
  underlayId: ROOF_INTERFACE_ACCESS_PLAN,
  digest: ROOF_INTERFACE_ACCESS_DIGEST,
  locator: "Roof access plan, east mechanical zone",
};

/** What the sheet and the `roof-interface` example ask about. */
export const ROOF_INTERFACE_INPUT: RoofInterfaceInput = {
  roofId: "roof-east-flat",
  reserve: [
    {
      id: "service-walkway",
      kind: "access",
      label: "Service walkway to RTU-1",
      area: measure("area", 45, "ft2"),
      source: accessPlan,
    },
    {
      id: "rtu-service-clearance",
      kind: "clearance",
      label: "48 in. front service clearance",
      outline: [
        { x: measure("length", 12500, "mm"), y: measure("length", 2500, "mm") },
        { x: measure("length", 15500, "mm"), y: measure("length", 2500, "mm") },
        { x: measure("length", 15500, "mm"), y: measure("length", 3700, "mm") },
        { x: measure("length", 12500, "mm"), y: measure("length", 3700, "mm") },
      ],
    },
  ],
  installations: [
    {
      id: "RTU-1",
      label: "East roof packaged DX rooftop unit",
      partId: "rtu-1",
      curb: {
        stated: "14 in. insulated roof curb per submittal",
        openingIndex: 0,
        source: submittal("Submittal RTU-1, curb detail"),
      },
      mass: {
        value: measure("mass", 1300, "lb"),
        source: submittal("Submittal RTU-1, operating weight table"),
      },
    },
  ],
};

const COLUMNS = [
  { key: "item", label: "ITEM", widthMm: 66 },
  { key: "model", label: "IN THE MODEL", widthMm: 106 },
  { key: "stated", label: "AS STATED, AND ITS PIN", widthMm: 168 },
  { key: "state", label: "STATE", widthMm: 36 },
] as const;

type TableRow = Record<(typeof COLUMNS)[number]["key"], string>;

const pinText = (r: HandoffSourceReceipt | null) => (r ? `pin ${r.status} (${r.locator})` : "no page given");

function roofModelText(roof: RoofInterfaceReport["roof"]): string {
  if (roof.state !== "read") return roof.state.replace(/_/g, " ");
  return [
    roof.levelId ? `${roof.levelId} top ${roof.topElevation ? `${roof.topElevation.value} ${roof.topElevation.unit}` : "?"}` : null,
    roof.grossPlanArea ? `gross ${roof.grossPlanArea.value.toFixed(2)} m²` : null,
    roof.openingsArea ? `openings ${roof.openingsArea.value.toFixed(2)} m² (${roof.openingCount})` : null,
    roof.netPlanArea ? `net ${roof.netPlanArea.value.toFixed(2)} m²` : null,
    roof.slopeZonesCount > 0 ? `${roof.slopeZonesCount} slope zones` : roof.slope ? `slope ${roof.slope.rise}` : null,
  ].filter(Boolean).join(", ");
}

function equipModelText(inst: RoofInterfaceReport["installations"][number]): string {
  const m = inst.modeled;
  if (m.state !== "read") return `${m.partId}: ${m.state.replace(/_/g, " ")}`;
  const power = m.electricalConnectors
    .filter((c) => c.voltage)
    .map((c) => `${c.voltage?.value} ${c.voltage?.unit}${c.poles ? ` ${c.poles}P` : ""}`)
    .join(", ");
  const weightNote = m.mass
    ? `mass ${m.mass.value.toFixed(2)} ${m.mass.unit}`
    : m.weight
      ? `weight ${m.weight.value.toFixed(2)} ${m.weight.unit}`
      : m.untypedWeightParams.length > 0
        ? `${m.untypedWeightParams.length} untyped weight notes only`
        : "no mass/weight";
  return [
    `${m.partId}${m.levelId ? ` on ${m.levelId}` : ""}`,
    m.footprintArea ? `footprint ${m.footprintArea.value.toFixed(2)} m² (${m.onRoofPlan.replace(/_/g, " ")})` : null,
    power || null,
    m.mca && m.mocp ? `MCA ${m.mca.value} A / MOCP ${m.mocp.value} A` : null,
    weightNote,
  ].filter(Boolean).join(", ");
}

function equipSuppliedText(inst: RoofInterfaceReport["installations"][number]): string {
  const s = inst.supplied;
  const parts: string[] = [];
  if (s.curb) {
    const opening = s.curb.openingIndex !== null ? ` [opening #${s.curb.openingIndex} ${s.curb.openingMatchesModel ? "in model" : "missing"}]` : "";
    parts.push(`Curb: ${s.curb.stated ?? "unspecified"}${opening}, ${pinText(s.curb.source)}`);
  }
  if (s.mass) {
    parts.push(`Mass: ${s.mass.value ? `${s.mass.value.value.toFixed(2)} ${s.mass.value.unit}` : "unusable"}, ${pinText(s.mass.source)}`);
  }
  if (s.weight) {
    parts.push(`Weight: ${s.weight.value ? `${s.weight.value.value.toFixed(2)} ${s.weight.value.unit}` : "unusable"}, ${pinText(s.weight.source)}`);
  }
  if (s.powerBasis) {
    parts.push(`Power: ${s.powerBasis.note}, ${pinText(s.powerBasis.source)}`);
  }
  return parts.join("; ") || "none supplied";
}

/** One table row per part of the roof interface report, in words, and a last row with totals and what is missing. */
export function roofInterfaceTableRows(report: RoofInterfaceReport): TableRow[] {
  const s = report.summary;
  return [
    {
      item: `ROOF: ${report.roof.id}`,
      model: roofModelText(report.roof),
      stated: report.roof.source ? pinText(report.roof.source) : "no roof basis page pinned",
      state: report.roof.state.replace(/_/g, " "),
    },
    ...report.reservations.map((res) => ({
      item: `RESERVE ${res.id} (${res.kind})`,
      model: res.outline ? `${res.outline.length}-pt plan outline` : "declared area only",
      stated: `${res.label}${res.area ? ` (${res.area.value.toFixed(2)} m²)` : ""}. ${pinText(res.source)}`,
      state: res.evidenced ? "evidenced" : "not evidenced",
    })),
    ...report.installations.map((inst) => ({
      item: `EQUIP ${inst.id}: ${inst.label}`,
      model: equipModelText(inst),
      stated: equipSuppliedText(inst),
      state: inst.state.replace(/_/g, " "),
    })),
    {
      item: "SUMMARY & STILL MISSING",
      model: `net ${s.netRoofPlanArea ? `${s.netRoofPlanArea.value.toFixed(2)} m²` : "—"}, reserved ${s.reservedPlanArea.value.toFixed(2)} m², equip ${s.equipmentFootprintArea.value.toFixed(2)} m²; evidenced mass ${s.evidencedMassTotal ? `${s.evidencedMassTotal.value.toFixed(2)} kg` : "none"}, weight ${s.evidencedWeightTotal ? `${s.evidencedWeightTotal.value.toFixed(2)} kN` : "none"}`,
      stated: report.missing.join(" ") || "nothing missing",
      state: report.state.replace(/_/g, " "),
    },
  ];
}

/** G-942's roof interface table and its note, read on the saved model. Run after `showcaseTransformerCandidates`. */
export function showcaseRoofInterfaceTable(model: ModelState): readonly Command[] {
  const report = roofInterfaceReport(model, ROOF_INTERFACE_INPUT);
  return [
    {
      type: "create_view", viewId: ROOF_INTERFACE_TABLE, name: "Roof equipment interface for the handoff", viewType: "schedule",
      props: {
        discipline: "architecture",
        scheduleV2: {
          name: "ROOF EQUIPMENT INTERFACE (building.roofInterface)",
          source: { kind: "static", columns: COLUMNS.map((c) => ({ ...c })), rows: roofInterfaceTableRows(report) },
          columns: COLUMNS.map((c) => ({ id: c.key, kind: "field" as const, path: c.key, heading: c.label, widthMm: c.widthMm })),
          filters: [], sort: [], groups: [], grandTotals: false, itemize: true,
          presentation: { kind: "list" },
          display: { textSizeMm: 1.9, emptyText: "—" },
          footerNotes: [
            "Read-only on the saved model. Mass (kg) and gravity weight (kN) stay separate; untyped weight parameters are never promoted to typed mass.",
            "Curb, mass and reservation inputs count only while their pin matches a linked page's saved digest. Not a structural load or capacity check.",
          ],
        },
      },
    },
    {
      type: "create_text_note", itemId: "note-g942-roof-interface", ownerId: FIRE_EVIDENCE_SHEET, at: { x: 414, y: 102 }, width: 376,
      paragraphs: [
        { runs: [{ text: "ROOF INTERFACE: WHAT ARCHITECTURAL & STRUCTURAL REVIEWERS STILL ASK FOR", bold: true }] },
        { runs: [{ text: "Reads roof-east-flat (net area less its opening, 5 slope zones), two access/clearance reservations and RTU-1's geometry footprint. Neither submittal page is linked, so mass and curb pins read as missing and stay unverified. Run the roof-interface example." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g942-roof-interface", sheetId: FIRE_EVIDENCE_SHEET, viewId: ROOF_INTERFACE_TABLE, center: { x: 602, y: 170 }, title: "none" },
  ] as Command[];
}
