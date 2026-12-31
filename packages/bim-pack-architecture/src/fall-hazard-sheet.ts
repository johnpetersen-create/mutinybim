// SPDX-License-Identifier: Apache-2.0
import { elementLevel, elementsOfKind, lengthText, recordsOfKinds, unitSystemOf, type Command, type ModelState, type Slab, type Vec2 } from "@permitzip/bim-kernel";
import { slabRings } from "./building-code-geometry";
import { fallHazards, type FallHazardReport, type FallHazardSpec } from "./fall-hazards";
import { asRoof, ROOF_KIND } from "./kinds";

/**
 * Per-level fall-hazard plan sheet builder shared by `documents.fallHazardSheet`
 * and Showcase. Marks every unguarded outer-edge run (`FH-n`: heavy dashed for
 * permanent, heavy dotted for construction-only) and every listed opening
 * (`FO-n`) on a cropped floor plan view of the level, beside a structured review
 * note listing unguarded edges, openings, 4D per-stage exposure, guarded lengths,
 * skipped/unstaged surfaces, and the design-review disclaimer.
 */

const STANDARD_SCALES = [48, 64, 96, 128, 192, 256, 384, 512] as const;

export type FallHazardSheetTitleBlock = NonNullable<Extract<Command, { type: "create_sheet" }>["titleBlock"]>;

export interface FallHazardPlanSheetOptions {
  readonly sheetId: string;
  readonly viewId: string;
  readonly viewportId: string;
  readonly noteId: string;
  /** Prefix for drawing items on the view (`${markPrefix}-run-FH-1`, `${markPrefix}-tag-FH-1`). */
  readonly markPrefix: string;
  readonly number: string;
  readonly name: string;
  readonly levelId: string;
  readonly levelName: string;
  readonly discipline?: string;
  readonly group?: string;
  readonly sortOrder?: number;
  readonly titleBlock?: FallHazardSheetTitleBlock;
  /** Explicit floor plan view name; defaults to `${number}: ${levelName} fall-hazard review`. */
  readonly viewName?: string;
  /** Explicit view crop in model mm; when omitted, derived tightly from the walked surfaces on this level. */
  readonly crop?: { readonly min: Vec2; readonly max: Vec2 };
  /** Explicit view scale denominator; when omitted, chosen from standard scales to fit the ANSI B sheet viewport. */
  readonly scale?: number;
  /** Heading for the sheet note. */
  readonly heading?: string;
  readonly spec: Omit<FallHazardSpec, "levelIds" | "byStage" | "atStage">;
  /** Include the 4D per-stage exposure section when the model has construction stages (default true). */
  readonly byStage?: boolean;
}

export interface FallHazardPlanSheetBuild {
  readonly report: FallHazardReport;
  readonly commands: readonly Command[];
  readonly crop: { readonly min: Vec2; readonly max: Vec2 };
  readonly scale: number;
}

function surfaceBoundsOnLevel(model: ModelState, checkedIds: readonly string[]): { readonly min: Vec2; readonly max: Vec2 } | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const include = (pts: readonly Vec2[]) => {
    for (const p of pts) {
      x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y);
    }
  };
  for (const id of checkedIds) {
    const el = model.elements[id];
    if (!el) continue;
    if (el.kind === "slab") include(slabRings(el as Slab).outline);
    else if (String(el.kind) === ROOF_KIND) {
      const roof = asRoof(el);
      if (roof) include(roof.outline);
    }
  }
  if (!Number.isFinite(x0) || !Number.isFinite(y0)) return null;
  const pad = Math.max(1500, Math.round(Math.max(x1 - x0, y1 - y0) * 0.14));
  return { min: { x: Math.round(x0 - pad), y: Math.round(y0 - pad) }, max: { x: Math.round(x1 + pad), y: Math.round(y1 + pad) } };
}

function chooseScale(crop: { readonly min: Vec2; readonly max: Vec2 }): number {
  const spanX = Math.max(1000, crop.max.x - crop.min.x);
  const spanY = Math.max(1000, crop.max.y - crop.min.y);
  // Fit cleanly inside the right half of an ANSI B sheet (~210 mm wide x ~220 mm tall).
  const minScale = Math.max(spanX / 210, spanY / 220);
  return STANDARD_SCALES.find((s) => s >= minScale) ?? Math.ceil(minScale / 64) * 64;
}

/** Build the drawing mark, floor plan view, sheet, note and viewport commands for one level's fall-hazard plan sheet. */
export function fallHazardPlanSheetCommands(model: ModelState, options: FallHazardPlanSheetOptions): FallHazardPlanSheetBuild {
  const wantStages = options.byStage !== false && options.spec.stages !== false;
  const report = fallHazards(model, {
    ...options.spec,
    levelIds: [options.levelId],
    ...(wantStages ? { byStage: true } : {}),
  });
  const crop = options.crop ?? surfaceBoundsOnLevel(model, report.checked) ?? { min: { x: -1000, y: -1000 }, max: { x: 10000, y: 10000 } };
  const scale = options.scale ?? chooseScale(crop);
  const units = unitSystemOf(model);
  const dimension = (mm: number): string => lengthText(mm, units);

  const edgeRows = report.edges.map((e) => {
    const near = e.nearby.filter((n) => n.kind === "part").map((n) => `${n.id} ${dimension(n.distanceMm)}`);
    const guard = e.guard === "low" ? `guard ${dimension(e.guardMm ?? 0)} above the surface (${e.guardIds.join(", ")})` : "no guard";
    const timing = e.openWhile ? `CONSTRUCTION ONLY: open from "${e.openWhile.from.name}" until "${e.openWhile.until.name}" puts up ${e.openWhile.laterIds.join(", ")}` : "PERMANENT";
    return `${e.tag}  ${e.surfaceId} edge ${e.edge}: ${timing}; ${dimension(e.lengthMm)} long, drop ${dimension(e.dropMm)}, ${guard}${near.length ? `; near ${near.join(", ")}` : ""}.`;
  });
  const openingRows = report.openings.map((o) =>
    `${o.tag}  ${o.surfaceId} opening ${o.opening}: ${dimension(o.widthMm)} x ${dimension(o.depthMm)}, drop ${dimension(o.dropMm)}, ${o.covered ? `covered by ${o.coverIds.join(", ")}` : "open"}, guard ${o.guarded.replace("_", " ")}${o.hazard ? " - HAZARD" : ""}${o.openWhile ? ` - OPEN DURING CONSTRUCTION until "${o.openWhile.until.name}"` : ""}.`);
  const surfaceRows = report.surfaces.map((s) =>
    `${s.id}: ${dimension(s.guardedMm)} guarded, ${dimension(s.unguardedMm)} unguarded, ${dimension(s.constructionOnlyMm)} open only during construction${s.guardIds.length ? ` (guards: ${s.guardIds.slice(0, 6).join(", ")}${s.guardIds.length > 6 ? ", ..." : ""})` : ""}.`);

  const stageRows = (report.stages ?? [])
    .filter((st) => st.checked.length > 0)
    .map((st) => `${st.stage.name}: ${st.summary.runs} open run${st.summary.runs === 1 ? "" : "s"} (${dimension(st.summary.unguardedMm)}), ${st.summary.openingHazards} opening hazard${st.summary.openingHazards === 1 ? "" : "s"}${st.summary.constructionOnlyRuns > 0 ? ` (${st.summary.constructionOnlyRuns} closed in a later stage)` : ""}.`);

  const marks: Command[] = [];
  // A deck and its roof can have different openings but share a perimeter.
  // Mark the line once and list every measured height under its own tag.
  const byRun = new Map<string, (typeof report.edges)[number][]>();
  for (const e of report.edges) {
    const key = [e.from, e.to].map((p) => [p.x, p.y].join(",")).sort().join(";");
    const group = byRun.get(key) ?? [];
    group.push(e);
    byRun.set(key, group);
  }
  const offsetOut = Math.round(scale * 5);
  for (const group of byRun.values()) {
    const e = group[0];
    if (!e) continue;
    const pattern = group.some((run) => run.timing === "permanent") ? "dashed" : "dotted";
    marks.push({ type: "add_drawing_item", itemId: `${options.markPrefix}-run-${e.tag}`, ownerId: options.viewId, shape: "line", points: [e.from, e.to], lineStyle: { weight: "heavy", pattern } });
    const mid = { x: (e.from.x + e.to.x) / 2, y: (e.from.y + e.to.y) / 2 };
    const len = Math.hypot(e.to.x - e.from.x, e.to.y - e.from.y) || 1;
    const out = { x: (e.to.y - e.from.y) / len, y: -(e.to.x - e.from.x) / len };
    marks.push({
      type: "add_drawing_item",
      itemId: `${options.markPrefix}-tag-${e.tag}`,
      ownerId: options.viewId,
      shape: "text",
      points: [{ x: Math.round(mid.x + out.x * offsetOut), y: Math.round(mid.y + out.y * Math.round(offsetOut * 2.1) + out.x * Math.round(offsetOut * 1.2)) }],
      text: group.map((run) => run.tag).join(" / "),
      textSize: 2.4,
    });
  }
  for (const o of report.openings) {
    marks.push({ type: "add_drawing_item", itemId: `${options.markPrefix}-tag-${o.tag}`, ownerId: options.viewId, shape: "text", points: [{ x: Math.round(o.center.x), y: Math.round(o.center.y) }], text: o.tag, textSize: 2.4 });
  }

  const nearText = report.basis.nearMm !== undefined ? ` Parts within ${dimension(report.basis.nearMm)}.` : "";
  const paragraphs = [
    { runs: [{ text: options.heading ?? `FALL-HAZARD DESIGN REVIEW: ${options.levelName.toUpperCase()}`, bold: true }] },
    { runs: [{ text: `checks.fallHazards: guard ${dimension(report.basis.guardHeightMm)} for drops over ${dimension(report.basis.minDropMm)}.${nearText}` }] },
    { runs: [{ text: "PERMANENT (dashed): still open at completion. CONSTRUCTION ONLY (dotted): the guard follows the surface in a later stage." }] },
    { runs: [{ text: "UNGUARDED EDGES", bold: true }] },
    ...(edgeRows.length ? edgeRows : ["None."]).map((text) => ({ runs: [{ text }] })),
    { runs: [{ text: "OPENINGS", bold: true }] },
    ...(openingRows.length ? openingRows : ["None."]).map((text) => ({ runs: [{ text }] })),
    ...(stageRows.length > 0 ? [
      { runs: [{ text: "4D STAGE EXPOSURE", bold: true }] },
      ...stageRows.map((text) => ({ runs: [{ text }] })),
    ] : []),
    { runs: [{ text: "GUARDED LENGTH", bold: true }] },
    ...(surfaceRows.length ? surfaceRows : ["No slabs or roofs walked on this level."]).map((text) => ({ runs: [{ text }] })),
    ...report.skipped.map((s) => ({ runs: [{ text: `Not walked: ${s.id}. ${s.reason}` }] })),
    ...report.unstaged.map((id) => ({ runs: [{ text: `In no construction stage: ${id}. Its construction-only edges are not read.` }] })),
    { runs: [{ text: "Construction-only edges follow the order of the construction stages, not site records. This is not a code compliance check, a site safety plan or a safety certification." }] },
  ];

  const commands: Command[] = [
    {
      type: "create_view",
      viewId: options.viewId,
      name: options.viewName ?? `${options.number}: ${options.levelName} fall-hazard review`,
      viewType: "floor_plan",
      crop,
      props: {
        level: options.levelName,
        discipline: options.discipline ?? "architecture",
        scale,
        showLineCodes: false,
        showClearanceLabels: false,
        categoryOverrides: {
          part_marks: { visible: false },
          run_labels: { visible: false },
          space_labels: { visible: false },
          opening_tags: { visible: false },
        },
      },
    },
    ...marks,
    {
      type: "create_sheet",
      sheetId: options.sheetId,
      number: options.number,
      name: options.name,
      discipline: options.discipline ?? "architecture",
      group: options.group ?? "Architectural",
      ...(options.sortOrder !== undefined ? { sortOrder: options.sortOrder } : {}),
      titleBlock: options.titleBlock ?? "ansi_b_mutinybim",
    },
    {
      type: "create_text_note",
      itemId: options.noteId,
      ownerId: options.sheetId,
      at: { x: 19, y: 20 },
      width: 137,
      textSize: 2.0,
      paragraphs,
    },
    {
      type: "place_viewport",
      viewportId: options.viewportId,
      sheetId: options.sheetId,
      viewId: options.viewId,
      center: { x: 255, y: 150 },
      scale,
      title: "none",
    },
  ];

  return { report, commands, crop, scale };
}

/** Levels in elevation order that hold at least one slab or roof (optionally restricted to `ids`). */
export function levelsWithWalkableSurfaces(model: ModelState, ids?: readonly string[]): readonly { readonly id: string; readonly name: string }[] {
  const wanted = ids ? new Set(ids) : null;
  const levelIds = new Set<string>();
  for (const el of recordsOfKinds(model.elements, ["slab", ROOF_KIND])) {
    if (wanted && !wanted.has(el.id)) continue;
    const lv = el.kind === "slab"
      ? elementLevel(model.elements, el)?.id
      : (() => { const r = asRoof(el); return r && model.elements[r.levelId]?.kind === "level" ? r.levelId : undefined; })();
    if (lv) levelIds.add(lv);
  }
  return elementsOfKind(model.elements, "level")
    .filter((l) => levelIds.has(l.id))
    .slice()
    .sort((a, b) => a.elevationMm - b.elevationMm || a.name.localeCompare(b.name))
    .map((l) => ({ id: l.id, name: l.name }));
}
