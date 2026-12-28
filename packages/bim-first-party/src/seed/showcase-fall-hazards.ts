// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState } from "@permitzip/bim-kernel";
import { fallHazards, type FallHazardReport } from "@permitzip/bim-pack-architecture";

/**
 * A-1081: a fall-hazard design review of the main building's Level 2 floor,
 * south terrace and east roof. The guard height (42 in) and the drop (30 in)
 * are the sheet's supplied numbers. The east roof's parapets stand lower
 * than the guard height above the roof, and the rooftop unit and its
 * disconnect sit near those edges; the terrace's glass guard and the floor's
 * walls guard theirs. The plan marks each unguarded run (FH-n) and each
 * opening (FO-n). A design review of what is modelled, not a code check or a
 * safety certification.
 */
const FT = 304.8;
const IN = 25.4;
const VIEW = "view-a1081-fall-hazards";
const SHEET = "sheet-a1081-fall-hazards";
export const SHOWCASE_FALL_HAZARD_IDS = ["slab-l2-main", "slab-l2-terrace", "deck-roof-east", "roof-east-flat"] as const;
export const SHOWCASE_FALL_HAZARD_SPEC = { guardHeightMm: 42 * IN, minDropMm: 30 * IN, nearMm: 10 * FT, minOpeningMm: 12 * IN } as const;

// A note is stored as text, so print both systems even after a project unit switch.
const dimension = (mm: number): string => `${Math.round(mm)} mm (${Math.round(mm / IN * 10) / 10} in)`;

/** The read the sheet prints: the same call as `checks.fallHazards` with the same numbers. */
export function showcaseFallHazardReport(model: ModelState): FallHazardReport {
  return fallHazards(model, { ...SHOWCASE_FALL_HAZARD_SPEC, ids: SHOWCASE_FALL_HAZARD_IDS });
}

/** The sheet, its plan marks and its note, all worked out from the model. */
export function showcaseFallHazardSheet(model: ModelState): readonly Command[] {
  const r = showcaseFallHazardReport(model);
  const edgeRows = r.edges.map((e) => {
    const near = e.nearby.filter((n) => n.kind === "part").map((n) => `${n.id} ${dimension(n.distanceMm)}`);
    const guard = e.guard === "low" ? `guard ${dimension(e.guardMm ?? 0)} above the surface (${e.guardIds.join(", ")})` : "no guard";
    return `${e.tag}  ${e.surfaceId} edge ${e.edge}: ${dimension(e.lengthMm)} long, drop ${dimension(e.dropMm)}, ${guard}${near.length ? `; near ${near.join(", ")}` : ""}.`;
  });
  const openingRows = r.openings.map((o) =>
    `${o.tag}  ${o.surfaceId} opening ${o.opening}: ${dimension(o.widthMm)} x ${dimension(o.depthMm)}, drop ${dimension(o.dropMm)}, ${o.covered ? `covered by ${o.coverIds.join(", ")}` : "open"}, guard ${o.guarded.replace("_", " ")}${o.hazard ? " - HAZARD" : ""}.`);
  const surfaceRows = r.surfaces.map((s) => `${s.id}: ${dimension(s.guardedMm)} guarded, ${dimension(s.unguardedMm)} unguarded${s.guardIds.length ? ` (guards: ${s.guardIds.slice(0, 6).join(", ")}${s.guardIds.length > 6 ? ", ..." : ""})` : ""}.`);
  const marks: Command[] = [];
  // A deck and its roof can have different openings but share a perimeter.
  // Mark the line once and list every measured height under its own tag.
  const byRun = new Map<string, typeof r.edges[number][]>();
  for (const e of r.edges) {
    const key = [e.from, e.to].map(p => [p.x, p.y].join(",")).sort().join(";");
    const group = byRun.get(key) ?? [];
    group.push(e);
    byRun.set(key, group);
  }
  for (const group of byRun.values()) {
    const e = group[0];
    if (!e) continue;
    marks.push({ type: "add_drawing_item", itemId: `a1081-run-${e.tag}`, ownerId: VIEW, shape: "line", points: [e.from, e.to], lineStyle: { weight: "heavy", pattern: "dashed" } });
    // The tag sits just outside the run's middle.
    const mid = { x: (e.from.x + e.to.x) / 2, y: (e.from.y + e.to.y) / 2 };
    const len = Math.hypot(e.to.x - e.from.x, e.to.y - e.from.y) || 1;
    const out = { x: (e.to.y - e.from.y) / len, y: -(e.to.x - e.from.x) / len };
    marks.push({ type: "add_drawing_item", itemId: `a1081-tag-${e.tag}`, ownerId: VIEW, shape: "text", points: [{ x: Math.round(mid.x + out.x * 650), y: Math.round(mid.y + out.y * 1500 + out.x * 900) }], text: group.map(run => run.tag).join(" / "), textSize: 2.4 });
  }
  for (const o of r.openings) {
    marks.push({ type: "add_drawing_item", itemId: `a1081-tag-${o.tag}`, ownerId: VIEW, shape: "text", points: [{ x: Math.round(o.center.x), y: Math.round(o.center.y) }], text: o.tag, textSize: 2.4 });
  }
  return [
    {
      type: "create_view", viewId: VIEW, name: "Level 2 fall-hazard review", viewType: "floor_plan",
      crop: { min: { x: -500, y: -3000 }, max: { x: 20500, y: 10500 } },
      props: { level: "Level 2", discipline: "architecture", scale: 128, showLineCodes: false, showClearanceLabels: false, categoryOverrides: {
        part_marks: { visible: false }, run_labels: { visible: false }, space_labels: { visible: false }, opening_tags: { visible: false },
      } },
    },
    ...marks,
    {
      type: "create_sheet", sheetId: SHEET, number: "A-1081", name: "FALL HAZARD REVIEW", discipline: "architecture",
      group: "Architectural", sortOrder: 1081, titleBlock: "ansi_b_mutinybim",
    },
    {
      type: "create_text_note", itemId: "note-a1081-fall-hazards", ownerId: SHEET, at: { x: 19, y: 20 },
      width: 137, textSize: 2.3,
      paragraphs: [
        { runs: [{ text: "FALL-HAZARD DESIGN REVIEW: LEVEL 2 AND EAST ROOF", bold: true }] },
        { runs: [{ text: `Supplied numbers: a guard ${dimension(r.basis.guardHeightMm)} high where the drop is over ${dimension(r.basis.minDropMm)}; parts listed within ${dimension(r.basis.nearMm ?? 0)}. Read with checks.fallHazards, which walks each edge with the guard rule's scan.` }] },
        { runs: [{ text: "UNGUARDED EDGES", bold: true }] },
        ...(edgeRows.length ? edgeRows : ["None."]).map((text) => ({ runs: [{ text }] })),
        { runs: [{ text: "OPENINGS", bold: true }] },
        ...(openingRows.length ? openingRows : ["None."]).map((text) => ({ runs: [{ text }] })),
        { runs: [{ text: "GUARDED LENGTH", bold: true }] },
        ...surfaceRows.map((text) => ({ runs: [{ text }] })),
        ...r.skipped.map((s) => ({ runs: [{ text: `Not walked: ${s.id}. ${s.reason}` }] })),
        { runs: [{ text: "This is not a code compliance check, a site safety plan or a safety certification. Temporary edges during construction are not read." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-a1081-fall-hazards", sheetId: SHEET, viewId: VIEW, center: { x: 255, y: 150 }, scale: 128, title: "none" },
  ];
}
