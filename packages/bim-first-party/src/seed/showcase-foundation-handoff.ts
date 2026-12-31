// SPDX-License-Identifier: Apache-2.0
import type { Command, HandoffSourceReceipt, ModelState } from "@permitzip/bim-kernel";
import { foundationHandoffReport, type FoundationHandoffInput, type FoundationHandoffReport } from "@permitzip/bim-pack-structural";
import { measure } from "@permitzip/bim-units";
import { FIRE_EVIDENCE_SHEET } from "./showcase-fire-evidence";

/**
 * G-942: engineering handoffs, sixth table: foundation / pad anchor handoff (the script kit's
 * `building.foundationHandoff`, example `foundation-anchor-handoff`).
 *
 * Reads pads FTG-1A, FTG-2A and S521-F1 (with modeled base plate & anchor assembly S521-BP1), includes site
 * coordinates because the Showcase site record names EPSG:2283 and NAVD88, preserves reaction signs including
 * negative uplift, and lists missing geotechnical and reaction source pins. The table is the read itself, run
 * on the seeded model; `showcase-handoff-roof-foundation.test.ts` runs the example on the Showcase and fails
 * when they disagree.
 */
export const FOUNDATION_HANDOFF_TABLE = "sched-g942-foundation-handoff";
/** Neither source PDF is linked in the Showcase: pins to them read as missing. */
export const FOUNDATION_REACTIONS_PAGE = "underlay-struct-reactions";
export const FOUNDATION_REACTIONS_DIGEST = `sha256:${"8e4d".repeat(16)}`;
export const FOUNDATION_GEOTECH_PAGE = "underlay-geotech-report";
export const FOUNDATION_GEOTECH_DIGEST = `sha256:${"1b7c".repeat(16)}`;

const reactionsDoc = (locator: string) => ({
  underlayId: FOUNDATION_REACTIONS_PAGE,
  digest: FOUNDATION_REACTIONS_DIGEST,
  locator,
});

/** What the sheet and the `foundation-anchor-handoff` example ask about. */
export const FOUNDATION_HANDOFF_INPUT: FoundationHandoffInput = {
  pads: ["ftg-1a", "ftg-2a", "s521-f1"],
  anchors: [
    {
      id: "ANCH-F1A",
      padId: "ftg-1a",
      offsets: [
        { x: measure("length", -5, "in"), y: measure("length", -3, "in") },
        { x: measure("length", 5, "in"), y: measure("length", -3, "in") },
        { x: measure("length", 5, "in"), y: measure("length", 3, "in") },
        { x: measure("length", -5, "in"), y: measure("length", 3, "in") },
      ],
      source: reactionsDoc("Anchor bolt plan, grid 1-A"),
    },
    {
      id: "ANCH-BP1",
      padId: "s521-f1",
      assemblyId: "s521-bp1",
    },
  ],
  reactions: [
    {
      id: "RX-1A-GRAV",
      padId: "ftg-1a",
      loadCase: "Service D+L",
      signConvention: "positive vertical downward, +X east, +Y north",
      vertical: measure("force", 42, "kip"),
      shearX: measure("force", 3.5, "kip"),
      momentY: measure("moment", -12, "kip.ft"),
      source: reactionsDoc("Column reaction schedule, F1A"),
    },
    {
      id: "RX-2A-UPLIFT",
      padId: "ftg-2a",
      loadCase: "0.6D + 0.6W (uplift)",
      signConvention: "positive vertical downward, negative vertical uplift",
      vertical: measure("force", -14.5, "kip"),
      shearY: measure("force", -6.2, "kip"),
      source: reactionsDoc("Column reaction schedule, F2A"),
    },
  ],
  basisInputs: [
    {
      id: "geotech",
      kind: "geotechnical",
      description: "Geotechnical report: allowable soil bearing pressure, frost depth and subgrade preparation",
      source: {
        underlayId: FOUNDATION_GEOTECH_PAGE,
        digest: FOUNDATION_GEOTECH_DIGEST,
        locator: "Geotech report, section 4.2",
      },
    },
  ],
};

const COLUMNS = [
  { key: "item", label: "ITEM", widthMm: 58 },
  { key: "model", label: "IN THE MODEL", widthMm: 112 },
  { key: "stated", label: "AS STATED, AND ITS PIN", widthMm: 170 },
  { key: "state", label: "STATE", widthMm: 36 },
] as const;

type TableRow = Record<(typeof COLUMNS)[number]["key"], string>;

const pinText = (r: HandoffSourceReceipt | null) => (r ? `pin ${r.status} (${r.locator})` : "no page given");
const signed = (v: number) => `${v >= 0 ? "+" : ""}${v.toFixed(2)}`;

function padModelText(pad: FoundationHandoffReport["pads"][number]): string {
  if (pad.state !== "read") return pad.state.replace(/_/g, " ");
  const d = pad.dimensions;
  const dims = d.width && d.depth && d.thickness
    ? `${d.width.value}×${d.depth.value}×${d.thickness.value} mm`
    : null;
  const area = d.bearingArea ? `${d.bearingArea.value.toFixed(2)} m²` : null;
  const pos = pad.sitePosition
    ? `site E ${pad.sitePosition.eastWest.value}, N ${pad.sitePosition.northSouth.value}, Z ${pad.sitePosition.elevation.value} mm`
    : pad.localPosition
      ? `local (${pad.localPosition.x.value}, ${pad.localPosition.y.value}, zTop ${pad.localPosition.zTop.value} mm)`
      : null;
  const anchors = pad.modeledAnchorAssemblies.map((a) =>
    `${a.mark ?? a.id}: ${a.plateWidth?.value ?? "?"}×${a.plateDepth?.value ?? "?"}×${a.plateThickness?.value ?? "?"} mm plate, ${a.rodCount}×${a.rodDiameter?.value ?? "?"} mm rods`,
  ).join("; ");
  return [dims, area, pos, anchors || "no modeled anchors"].filter(Boolean).join(", ");
}

function reactionText(rx: FoundationHandoffReport["reactions"][number]): string {
  const vals = [
    rx.values.vertical ? `V=${signed(rx.values.vertical.value)} ${rx.values.vertical.unit}` : null,
    rx.values.shearX ? `Vx=${signed(rx.values.shearX.value)} ${rx.values.shearX.unit}` : null,
    rx.values.shearY ? `Vy=${signed(rx.values.shearY.value)} ${rx.values.shearY.unit}` : null,
    rx.values.momentX ? `Mx=${signed(rx.values.momentX.value)} ${rx.values.momentX.unit}` : null,
    rx.values.momentY ? `My=${signed(rx.values.momentY.value)} ${rx.values.momentY.unit}` : null,
  ].filter(Boolean).join(", ");
  return `${rx.id} (${rx.loadCase}): ${vals}, ${pinText(rx.source)}`;
}

function padSuppliedText(padId: string, report: FoundationHandoffReport): string {
  const parts: string[] = [];
  for (const a of report.anchors.filter((x) => x.padId === padId)) {
    if (a.assemblyId) {
      parts.push(`Anchor ${a.id}: ${a.assemblyId} (${a.assemblyState.replace(/_/g, " ")})`);
    } else {
      parts.push(`Anchor ${a.id}: ${a.declaredOffsets?.length ?? 0} offsets, ${pinText(a.source)}`);
    }
  }
  for (const rx of report.reactions.filter((x) => x.padId === padId)) {
    parts.push(`Rx ${reactionText(rx)}`);
  }
  return parts.join("; ") || "none supplied";
}

function missingSummaryText(report: FoundationHandoffReport): string {
  if (report.missing.length === 0) return "nothing missing";
  const parts: string[] = [];
  const unpinnedAnchors = report.anchors.filter((a) => !a.evidenced).map((a) => a.id);
  if (unpinnedAnchors.length) parts.push(`Unpinned anchors: ${unpinnedAnchors.join(", ")}.`);
  const unpinnedRx = report.reactions.filter((r) => !r.evidenced).map((r) => r.id);
  if (unpinnedRx.length) parts.push(`Unpinned reactions: ${unpinnedRx.join(", ")}.`);
  const outstandingBasis = report.basisInputs.filter((b) => b.status !== "supplied").map((b) => b.id);
  if (outstandingBasis.length) parts.push(`Outstanding basis: ${outstandingBasis.join(", ")} (bearing capacity not assumed).`);
  const unverifiedPads = report.pads.filter((p) => p.readiness !== "ready_for_review").map((p) => p.mark ?? p.id);
  if (unverifiedPads.length) parts.push(`Unverified pads: ${unverifiedPads.join(", ")} (${report.missing.length} open items).`);
  return parts.join(" ") || `${report.missing.length} open items.`;
}

/** One table row per part of the foundation handoff report, in words, and a last row with totals and what is missing. */
export function foundationHandoffTableRows(report: FoundationHandoffReport): TableRow[] {
  const s = report.summary;
  const site = report.site;
  return [
    {
      item: "SITE DATUM",
      model: site.coordinatesIncluded
        ? `${site.crsCode}, ${site.verticalDatum} (site coords included)`
        : `${site.state} (site coords withheld)`,
      stated: [
        site.crsLabel,
        site.horizontalDatum ? `horiz ${site.horizontalDatum}` : null,
        site.verticalDatum ? `vert ${site.verticalDatum}` : null,
        site.trueNorthDeg !== null ? `true north ${site.trueNorthDeg}°` : null,
      ].filter(Boolean).join(", ") || "no CRS/datum defined",
      state: site.state,
    },
    ...report.pads.map((pad) => ({
      item: `PAD ${pad.mark ?? pad.id} (${pad.id})`,
      model: padModelText(pad),
      stated: padSuppliedText(pad.id, report),
      state: pad.readiness.replace(/_/g, " "),
    })),
    ...report.basisInputs.map((b) => ({
      item: `BASIS ${b.id} (${b.kind})`,
      model: "",
      stated: `${b.description}. ${pinText(b.source)}`,
      state: b.status,
    })),
    {
      item: "SUMMARY & STILL MISSING",
      model: `${s.readPadCount}/${s.padCount} pads read, bearing ${s.totalBearingArea ? `${s.totalBearingArea.value.toFixed(2)} m²` : "—"}, ${s.modeledAnchorAssemblyCount} modeled anchor, ${s.evidencedReactionCount}/${s.reactionCount} evidenced reactions`,
      stated: missingSummaryText(report),
      state: report.state.replace(/_/g, " "),
    },
  ];
}

/** G-942's foundation handoff table and its note, read on the saved model. Run after `showcaseRoofInterfaceTable`. */
export function showcaseFoundationHandoffTable(model: ModelState): readonly Command[] {
  const report = foundationHandoffReport(model, FOUNDATION_HANDOFF_INPUT);
  return [
    {
      type: "create_view", viewId: FOUNDATION_HANDOFF_TABLE, name: "Foundation / pad anchor handoff", viewType: "schedule",
      props: {
        discipline: "structure",
        scheduleV2: {
          name: "FOUNDATION / PAD ANCHOR HANDOFF (building.foundationHandoff)",
          source: { kind: "static", columns: COLUMNS.map((c) => ({ ...c })), rows: foundationHandoffTableRows(report) },
          columns: COLUMNS.map((c) => ({ id: c.key, kind: "field" as const, path: c.key, heading: c.label, widthMm: c.widthMm })),
          filters: [], sort: [], groups: [], grandTotals: false, itemize: true,
          presentation: { kind: "list" },
          display: { textSizeMm: 1.9, emptyText: "—" },
          footerNotes: [
            "Read-only on the saved model. Reaction signs are preserved as supplied (negative vertical = uplift). Site coords emit only when CRS and vertical datum are defined.",
            "Reactions, declared offsets and geotech inputs count only while their pin matches a linked page's saved digest. Not a bearing or anchor design check.",
          ],
        },
      },
    },
    {
      type: "create_text_note", itemId: "note-g942-foundation-handoff", ownerId: FIRE_EVIDENCE_SHEET, at: { x: 414, y: 256 }, width: 376,
      paragraphs: [
        { runs: [{ text: "FOUNDATION & ANCHOR HANDOFF: WHAT STRUCTURAL & GEOTECH REVIEWERS STILL ASK FOR", bold: true }] },
        { runs: [{ text: "Reads pads F1A, F2A and AF-1 (with modeled anchor assembly BP1) and includes EPSG:2283 / NAVD88 site coordinates. Reaction signs (including uplift) are preserved; reaction and geotech PDFs are not linked, so all pads stay unverified. Run foundation-anchor-handoff." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g942-foundation-handoff", sheetId: FIRE_EVIDENCE_SHEET, viewId: FOUNDATION_HANDOFF_TABLE, center: { x: 602, y: 348 }, title: "none" },
  ] as Command[];
}
