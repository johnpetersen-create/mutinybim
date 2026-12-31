// SPDX-License-Identifier: Apache-2.0
import type { Command, HandoffSourceReceipt, ModelState } from "@permitzip/bim-kernel";
import { assemblyFireEvidenceReport, type AssemblyFireEvidenceInput, type AssemblyFireEvidenceRow, type RecordedFirePerformance } from "@permitzip/bim-pack-architecture";
import { measure } from "@permitzip/bim-units";

/**
 * G-942: engineering handoffs, first table: fire evidence for rated assemblies (the script kit's
 * `checks.assemblyFireEvidence`, example `fire-evidence`).
 *
 * A synthetic fire basis page, a vector PDF at 1:50, is linked on Level 2 well east of the building and shown only
 * in the sheet's own plan. Its saved digest is what the pins are checked against. Three rows: the east parapet wall
 * (requirement pinned, declared assembly, but its evidence pin names an earlier issue of the page), the parapet's join
 * to the east flat roof (requirement only), and the Level 2 floor (its requirement points at a revision that is not
 * linked). Every row stays unverified and lists what is missing: the sheet shows what an engineer would still ask for.
 * The table is the read itself, run on the seeded model; `showcase-fire-evidence.test.ts` in the script kit runs the
 * example on the Showcase and fails when they disagree.
 */
export const FIRE_EVIDENCE_SHEET = "sheet-g942-engineering-handoffs";
export const FIRE_EVIDENCE_PLAN = "view-g942-fire-basis";
export const FIRE_EVIDENCE_TABLE = "sched-g942-fire-evidence";
export const FIRE_EVIDENCE_UNDERLAY = "underlay-g942-fire-basis";
/** The saved digest of the linked fire basis page. */
export const FIRE_EVIDENCE_DIGEST = `sha256:${"4f1c".repeat(16)}`;
/** An earlier issue of the same page: an evidence pin to it reads as stale. */
export const FIRE_EVIDENCE_EARLIER_DIGEST = `sha256:${"9b2e".repeat(16)}`;
/** Where the page's PDF origin lands in the model, in millimetres. */
const AT = { x: 1_180_000, y: -640_000 } as const;

const basis = (locator: string) => ({ underlayId: FIRE_EVIDENCE_UNDERLAY, digest: FIRE_EVIDENCE_DIGEST, locator });
const resistance = (minutes: number) => ({ kind: "resistance" as const, duration: measure("time", minutes, "min"), criteria: "Example standard fire test" });

/** The rows the sheet and the `fire-evidence` example ask about. */
export const FIRE_EVIDENCE_ROWS: readonly AssemblyFireEvidenceInput[] = [
  {
    id: "W-1", role: "wall", participants: ["w-l2-para-e"],
    requirement: { fire: resistance(60), basis: basis("Fire basis, row W-1") },
    declaration: { fire: resistance(60), assemblyReference: "Listed design EX-W60" },
    evidence: [{ source: { underlayId: FIRE_EVIDENCE_UNDERLAY, digest: FIRE_EVIDENCE_EARLIER_DIGEST, locator: "Listing EX-W60" },
      coverage: "assembly", assemblyReference: "Listed design EX-W60", performanceKind: "resistance" }],
  },
  {
    id: "W-R1", role: "assembly_join", participants: ["w-l2-para-e", "roof-east-flat"],
    requirement: { fire: resistance(60), basis: basis("Fire basis, row W-R1") },
  },
  {
    id: "F-2", role: "floor", participants: ["slab-l2-main"],
    requirement: { fire: resistance(60), basis: { underlayId: "underlay-g942-fire-basis-rev-b", digest: FIRE_EVIDENCE_DIGEST, locator: "Fire basis rev B, row F-2" } },
  },
];

const PT_MM = (25.4 / 72) * 50;
const TEXTS = [
  "FIRE BASIS (SYNTHETIC, FOR THE SHOWCASE)",
  "W-1   EAST PARAPET WALL        60 MIN, EXAMPLE STANDARD FIRE TEST",
  "W-R1  PARAPET TO EAST FLAT ROOF  60 MIN, EXAMPLE STANDARD FIRE TEST",
  "NOT A CODE ANALYSIS. ONLY THE PAGE'S SAVED DIGEST IS CHECKED.",
];

const COLUMNS = [
  { key: "id", label: "ASSEMBLY", widthMm: 32 },
  { key: "members", label: "MODELED MEMBERS", widthMm: 38 },
  { key: "model", label: "RATING IN MODEL", widthMm: 34 },
  { key: "requirement", label: "STATED REQUIREMENT & PIN", widthMm: 74 },
  { key: "declared", label: "DECLARED ASSEMBLY & EVIDENCE", widthMm: 82 },
  { key: "state", label: "STATE", widthMm: 24 },
  { key: "missing", label: "STILL MISSING", widthMm: 92 },
] as const;

type TableRow = Record<(typeof COLUMNS)[number]["key"], string>;

const performanceText = (p: RecordedFirePerformance | null) => !p ? "not usable"
  : p.kind === "resistance" ? `${p.duration.value} min, ${p.criteria}` : `${p.classification} (${p.system})`;
const pinText = (r: HandoffSourceReceipt) => `${r.status} (${r.locator})`;

/** One table row per report row, in words. */
export function fireEvidenceTableRows(rows: readonly AssemblyFireEvidenceRow[]): TableRow[] {
  return rows.map((r) => ({
    id: `${r.id} (${r.role.replace("_", " ")})`,
    members: r.participants.map((p) => `${p.id}${p.kind ? "" : " (not in model)"}`).join(", "),
    model: r.participants.map((p) => p.modelValue ? `${p.modelValue.duration.value} min (${p.modelValue.source})` : "none written").join("; "),
    requirement: r.requirement ? `${performanceText(r.requirement.fire)}. Pin ${pinText(r.requirement.basis)}` : "none stated",
    declared: [
      r.declaration ? `${r.declaration.assemblyReference}: ${performanceText(r.declaration.fire)}` : "none declared",
      ...r.evidence.map((e) => `${e.coverage === "assembly" ? "assembly" : "product only"} evidence ${pinText(e.source)}`),
    ].join(". "),
    state: r.state,
    missing: r.missing.join(" "),
  }));
}

/** Sheet G-942: the linked fire basis page, the plan it is shown in, and what the read returns on the saved model. */
export function showcaseFireEvidencePlate(model: ModelState, run: (m: ModelState, commands: readonly Command[]) => ModelState): ModelState {
  const width = 460, height = 120;
  const linked = run(model, [
    {
      type: "create_view", viewId: FIRE_EVIDENCE_PLAN, name: "Linked fire basis page", viewType: "floor_plan",
      crop: { min: { x: AT.x - 500, y: AT.y - 500 }, max: { x: AT.x + width * PT_MM + 500, y: AT.y + height * PT_MM + 500 } },
      props: { level: "Level 2", discipline: "architecture", scale: 48 },
    },
    {
      type: "place_underlay", underlayId: FIRE_EVIDENCE_UNDERLAY, levelId: "L2",
      source: { format: "pdf", provider: "local.cad", ref: "showcase/G-942 Fire basis (synthetic).pdf", page: 1, name: "G-942 Fire basis (synthetic).pdf", sourceDigest: FIRE_EVIDENCE_DIGEST },
      placement: { kind: "level", levelId: "L2" }, viewOnlyId: FIRE_EVIDENCE_PLAN, displayMode: "background", colorMode: "preserve",
      calibration: { method: "stated_scale", scale: "1:50" }, modelAt: { ...AT },
      vectors: {
        layers: [{ name: "G-ANNO" }],
        segments: [[0, 0, width, 0, 0], [width, 0, width, height, 0], [width, height, 0, height, 0], [0, height, 0, 0, 0], [0, height - 28, width, height - 28, 0]],
        texts: TEXTS.map((text, i) => ({ x: 12, y: height - 18 - i * 26, text, height: i === 0 ? 10 : 8, layerIndex: 0 })),
        bounds: { minX: 0, minY: 0, maxX: width, maxY: height },
      },
      opacityPct: 90, locked: true,
    },
  ] as Command[]);
  const report = assemblyFireEvidenceReport(linked, FIRE_EVIDENCE_ROWS);
  return run(linked, [
    {
      type: "create_view", viewId: FIRE_EVIDENCE_TABLE, name: "Fire evidence for the handoff", viewType: "schedule",
      props: {
        discipline: "architecture",
        scheduleV2: {
          name: "FIRE EVIDENCE BY ASSEMBLY (checks.assemblyFireEvidence)",
          source: { kind: "static", columns: COLUMNS.map((c) => ({ ...c })), rows: fireEvidenceTableRows(report.rows) },
          columns: COLUMNS.map((c) => ({ id: c.key, kind: "field" as const, path: c.key, heading: c.label, widthMm: c.widthMm })),
          filters: [], sort: [], groups: [], grandTotals: false, itemize: true,
          presentation: { kind: "list" },
          display: { textSizeMm: 1.9, emptyText: "—" },
          footerNotes: [
            "Read-only on the saved model. What the model says, what a source says and what nobody has supplied yet stay in separate columns.",
            "A pin is checked against the digest saved on the linked page, never the file's contents. A row is at most ready for review; it never passes.",
          ],
        },
      },
    },
    { type: "create_sheet", sheetId: FIRE_EVIDENCE_SHEET, number: "G-942", name: "ENGINEERING HANDOFFS", discipline: "general", group: "Coordination", sortOrder: 942 },
    {
      type: "create_text_note", itemId: "note-g942-engineering-handoffs", ownerId: FIRE_EVIDENCE_SHEET, at: { x: 22, y: 22 }, width: 376,
      paragraphs: [
        { runs: [{ text: "FIRE-RATED ASSEMBLIES: WHAT A FIRE ENGINEER WOULD STILL ASK FOR", bold: true }] },
        { runs: [{ text: "The east parapet wall, its join to the east flat roof and the Level 2 floor, read on the saved model. The linked fire basis page (plan, below the table) is synthetic. Its requirement pins match its saved digest. The wall's listing pin names an earlier issue, so it is stale, and the floor's basis points at a revision that is not linked." }] },
        { runs: [{ text: "Run the fire-evidence script example to get the same report. Nothing is edited, so there is nothing to approve. This is not a fire rating or code verdict." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g942-fire-basis", sheetId: FIRE_EVIDENCE_SHEET, viewId: FIRE_EVIDENCE_PLAN, center: { x: 118, y: 174 }, scale: 48 },
    { type: "place_viewport", viewportId: "vp-g942-fire-evidence", sheetId: FIRE_EVIDENCE_SHEET, viewId: FIRE_EVIDENCE_TABLE, center: { x: 210, y: 84 }, title: "none" },
  ] as Command[]);
}
