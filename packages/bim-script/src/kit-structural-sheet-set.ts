// SPDX-License-Identifier: Apache-2.0
/** Lay out a structural drawing set in its reading order. */
import { aabbOf, availableViewName, compareSheetNumbers, displayContextOf, documentIndex, elementsAabb, elementsOfKind, fitScale, gridArcOf, isLiveElement, isReadonlyArray, partitionOf, resolveLevelRef, resolveViewProps, sheetDrawingArea, sheetLayoutCommand, sheetNumberingScopeOf, sheetReferenceKey, VIEW_TITLE_BAND_MM, viewElementDisplay } from "@permitzip/bim-kernel";
import { planStructuralSheetSet, structuralElementIds, structureOnlyCategoryOverrides, structurePlanCategoryOverrides, type StructurePlanBackground, type StructuralSheetMaterial, type StructuralSheetPlanEntry } from "@permitzip/bim-pack-structural";
import { measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { documents } from "./kit-documents";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onCompleteWorking, onWorking, withWorkingEdits } from "./working";

export type { StructuralSheetMaterial };

export interface StructuralSheetSetSpec {
  /** Detail series to include: "concrete", "cmu", "cfs", "steel", "wood". Steel, CMU and CFS when left out. */
  readonly materials?: readonly StructuralSheetMaterial[];
  /** Plan segments, such as ["Area A", "Area B"]: each plan sheet is repeated per segment. */
  readonly areas?: readonly string[];
  readonly generalNotesSheets?: number;
  /** How new plans draw architecture and MEP (every other trade): "halftone" (when left out) or "hidden". */
  readonly background?: StructurePlanBackground;
  /** The levels that may get plans, by id or name. A level with no structure on it gets none. */
  readonly levels?: readonly string[];
}

export interface StructuralSheetSetResult {
  /** The whole set in reading order. `created` is false where a sheet already had that number: its saved number and title are returned. The kind and level describe the planned position. */
  readonly sheets: readonly (StructuralSheetPlanEntry & { readonly sheetId: string; readonly created: boolean; readonly viewId?: string })[];
  /** The structure-only 3D view placed on the new overall 3D sheet; null when that sheet already existed. */
  readonly view3dId: string | null;
  /** Levels left without a plan because nothing structural stands on them. */
  readonly skippedLevels: readonly string[];
  /** What the set left out or couldn't fit, and why. */
  readonly notes: readonly string[];
}

const VIEW_NAME = "3D Structural View";
const FOOT = 304.8;
/** The finest plan scale tried (1/4" = 1'-0") and the coarsest. */
const PLAN_SCALES = { finest: 48, coarsest: 384 } as const;
const BACKGROUND_OPTIONS = knownOptionKeys<StructurePlanBackground>({ architecture: true, mep: true });
const OPTIONS = knownOptionKeys<StructuralSheetSetSpec>({ materials: true, areas: true, generalNotesSheets: true, background: true, levels: true });

type PlanLevel = { readonly id: string; readonly name: string; readonly elevationMm: number };
type Span = { readonly min: { readonly x: number; readonly y: number }; readonly max: { readonly x: number; readonly y: number } };

/**
 * A level's view range: up to just under the level above, and down only far
 * enough for this level's own framing, so the floor below stays off the plan.
 * The foundation reaches 40 ft down for piers and footings, and the highest
 * level has no top.
 */
function viewRange(levels: readonly PlanLevel[], level: PlanLevel) {
  const at = levels.indexOf(level);
  const above = levels[at + 1];
  const mm = (value: number) => measure("length", value, "mm");
  return {
    ...(above ? { viewTop: mm(Math.max(above.elevationMm - level.elevationMm - FOOT, 5 * FOOT)) } : {}),
    // A plan stops at its own level unless told otherwise, which would leave out the footings under the foundation.
    viewBottom: mm(at > 0 ? -2 * FOOT : -40 * FOOT),
  };
}

/** A box as a 3D view takes it, with room around it. */
function region(box: Box) {
  const at = (p: Box["min"], grow: number) => ({ x: measure("length", p.x + grow, "mm"), y: measure("length", p.y + grow, "mm"), z: measure("length", p.z + grow, "mm") });
  return { min: at(box.min, -5 * FOOT), max: at(box.max, 5 * FOOT) };
}

/** The structural plan on a sheet, at one crop for every level so the plans line up and share a scale. */
function preparePlan(ctx: ScriptContext, sheetId: string, name: string, levels: readonly PlanLevel[], level: PlanLevel, crop: Span, background: StructurePlanBackground, notes: string[]) {
  const at = (p: { readonly x: number; readonly y: number }) => ({ x: measure("length", p.x, "mm"), y: measure("length", p.y, "mm") });
  const viewId = documents.planView(ctx, {
    level: level.id,
    name,
    discipline: "structure",
    scale: PLAN_SCALES.finest,
    crop: { from: at(crop.min), to: at(crop.max) },
    ...viewRange(levels, level),
    categoryOverrides: structurePlanCategoryOverrides(background),
    showLineCodes: false,
    // Only structural sections and elevations mark a structural plan.
    showReferenceDisciplines: ["structure"],
    hideDeviceMarks: true,
    showClearanceLabels: false,
  });
  const { scale, center } = onWorking(ctx, "structural.sheetSet", (model) => {
    const view = model.elements[viewId];
    const sheet = model.elements[sheetId];
    if (view?.kind !== "view" || sheet?.kind !== "sheet") throw new ScriptRunError("structural.sheetSet: the plan it just made is missing.");
    const area = sheetDrawingArea(sheet);
    const room = { x: area.max.x - area.min.x, y: area.max.y - area.min.y };
    const fitted = fitScale(model, view, PLAN_SCALES.finest, room, PLAN_SCALES.coarsest);
    if (fitted === null) notes.push(`${name} doesn't fit its sheet even at 1/32" = 1'-0". Crop the plan or split the building.`);
    return {
      scale: fitted ?? PLAN_SCALES.coarsest,
      // Center the frame and the title band that fitScale reserved below it.
      center: { x: (area.min.x + area.max.x) / 2, y: (area.min.y + area.max.y - VIEW_TITLE_BAND_MM) / 2 },
    };
  });
  return { sheetId, viewId, center: at(center), scale, level: level.name };
}

/** Grids that end together along the dimensioned side, so one building's string isn't stretched to another's. */
function gridChains(grids: readonly { readonly id: string; readonly end: number; readonly at: number }[]): readonly string[][] {
  const chains: { end: number; at: Set<number>; ids: string[] }[] = [];
  for (const g of [...grids].sort((a, b) => a.end - b.end || a.at - b.at)) {
    let chain = chains.find((c) => Math.abs(c.end - g.end) <= 15 * FOOT);
    if (!chain) chains.push((chain = { end: g.end, at: new Set(), ids: [] }));
    // Two grids on one line would dimension nothing.
    if (!chain.at.has(Math.round(g.at))) chain.ids.push(g.id);
    chain.at.add(Math.round(g.at));
  }
  return chains.map((c) => c.ids).filter((ids) => ids.length > 1);
}

/** Grid dimension strings. Members and footings keep the plan's own labels. */
function annotatePlan(ctx: ScriptContext, viewId: string, levelName: string, shown: ReadonlySet<string>, notes: string[]): void {
  const { across, up } = onWorking(ctx, "structural.sheetSet", (model) => {
    const grids = elementsOfKind(model.elements, "grid").filter((g) => shown.has(g.id) && !gridArcOf(g));
    const off = (g: (typeof grids)[number], axis: "x" | "y") => Math.abs(g.end[axis] - g.start[axis]);
    const level = grids.filter((g) => off(g, "y") <= off(g, "x") * 0.01);
    return {
      across: gridChains(grids.filter((g) => off(g, "x") <= off(g, "y") * 0.01).map((g) => ({ id: g.id, end: Math.max(g.start.y, g.end.y), at: g.start.x }))),
      up: gridChains(level.map((g) => ({ id: g.id, end: Math.max(g.start.x, g.end.x), at: g.start.y }))),
    };
  });
  for (const [chains, side] of [[across, "top"], [up, "right"]] as const) {
    for (const elements of chains) {
      try {
        // Leave room for the width of the overall text beside the right grid heads.
        const spacing = side === "right" ? { offset: measure("length", 13, "mm"), overallSpacing: measure("length", 7.5, "mm") } : {};
        documents.autoDimension(ctx, { view: viewId, elements, mode: "chain", side, ...spacing, overall: elements.length > 2 });
      } catch (error) {
        // One string that can't be placed shouldn't cost the whole set.
        if (!(error instanceof ScriptRunError)) throw error;
        notes.push(`${levelName}: ${error.message}`);
      }
    }
  }
}

type Box = NonNullable<ReturnType<typeof elementsAabb>>;

/** Structure this close in plan belongs to one building. */
const SAME_BUILDING_MM = 50 * FOOT;

/**
 * The largest group of structure standing together. A yard wall or a stray
 * member far off would otherwise stretch every plan until nothing is readable.
 */
function mainGroup(model: Parameters<typeof elementsAabb>[0], ids: readonly string[], grids: readonly Box[], levels: ReadonlySet<string>) {
  type Group = { ids: string[]; box: Box; score: number; requested: boolean };
  const groups = new Set<Group>();
  const near = (a: Box, b: Box, margin: number) => a.min.x <= b.max.x + margin && b.min.x <= a.max.x + margin &&
    a.min.y <= b.max.y + margin && b.min.y <= a.max.y + margin;
  for (const id of ids) {
    const el = model.elements[id];
    const box = elementsAabb(model, [id]);
    if (!el || !box) continue;
    // Prefer a building framed on grids. Read each member's solid just once.
    let joined: Group = { ids: [id], box, score: grids.some(g => near(g, box, FOOT)) ? 1 : 0, requested: levels.has(partitionOf(el).level) };
    // Growing the bounds can bring more groups within reach. Append to the
    // larger group so adding one column never copies an entire building.
    let grew = true;
    while (grew) {
      grew = false;
      for (const group of groups) {
        if (!near(group.box, joined.box, SAME_BUILDING_MM)) continue;
        groups.delete(group);
        const smaller = joined.ids.length >= group.ids.length ? group : joined;
        if (smaller === joined) joined = group;
        for (const member of smaller.ids) joined.ids.push(member);
        joined.box = aabbOf([joined.box.min, joined.box.max, smaller.box.min, smaller.box.max]);
        joined.score += smaller.score;
        joined.requested ||= smaller.requested;
        grew = true;
      }
    }
    groups.add(joined);
  }
  return [...groups].filter(g => g.requested).sort((a, b) => b.score - a.score || b.ids.length - a.ids.length)[0] ?? null;
}

function sheetSet(ctx: ScriptContext, spec: StructuralSheetSetSpec = {}): StructuralSheetSetResult {
  const helper = "structural.sheetSet";
  if (!spec || typeof spec !== "object" || isReadonlyArray(spec)) throw new ScriptRunError(`${helper}: give the options as an object.`);
  assertKnownOptions(spec, OPTIONS, helper);
  const background = spec.background === undefined ? {} : spec.background;
  if (!background || typeof background !== "object" || isReadonlyArray(background)) throw new ScriptRunError(`${helper}: give background as an object.`);
  assertKnownOptions(background, BACKGROUND_OPTIONS, helper + ".background");
  const { architecture, mep } = background;
  for (const mode of [architecture, mep]) {
    if (mode !== undefined && mode !== "halftone" && mode !== "hidden") throw new ScriptRunError(`${helper}: choose halftone or hidden for each background trade.`);
  }
  const materials = spec.materials === undefined ? ["cmu", "cfs", "steel"] as const : spec.materials;
  const found = onCompleteWorking(ctx, helper, (model) => {
    const live = elementsOfKind(model.elements, "level").filter(isLiveElement);
    const asked = spec.levels === undefined ? live : [];
    if (spec.levels !== undefined) {
      if (!isReadonlyArray(spec.levels)) throw new ScriptRunError(`${helper}: give levels as a list of ids or names.`);
      const seen = new Set<string>();
      for (const ref of spec.levels) {
        if (typeof ref !== "string" || !ref.trim()) throw new ScriptRunError(`${helper}: give every level an id or a name.`);
        const resolved = resolveLevelRef(live, ref);
        if (!resolved.ok) throw new ScriptRunError(`${helper}: ${resolved.message}`);
        if (seen.has(resolved.level.id)) throw new ScriptRunError(`${helper}: level "${resolved.level.name}" is listed twice.`);
        seen.add(resolved.level.id);
        asked.push(resolved.level);
      }
    }
    // Only what a new plan would draw: not demolished work, or a later phase's.
    const plain = { viewType: "floor_plan", props: { discipline: "structure" } } as const;
    const shows = viewElementDisplay(model, displayContextOf(plain), plain);
    const structure = structuralElementIds(model.elements).filter((id) => {
      const el = model.elements[id];
      return el !== undefined && shows(el).visible;
    });
    const gridBoxes = elementsOfKind(model.elements, "grid").flatMap(g => {
      const box = isLiveElement(g) && shows(g).visible ? elementsAabb(model, [g.id]) : null;
      return box ? [{ id: g.id, box }] : [];
    });
    const main = mainGroup(model, structure, gridBoxes.map(g => g.box), new Set(asked.map(l => l.name)));
    const ids = main?.ids ?? [];
    const carries = new Set(ids.flatMap((id) => {
      const el = model.elements[id];
      return el ? [partitionOf(el).level] : [];
    }));
    const margin = 6 * FOOT;
    const box = main?.box;
    // Grid lines that reach this building, so their bubbles are inside the crop.
    const grids = gridBoxes.filter(({ box: own }) => box && (["x", "y"] as const).every(axis => own.min[axis] <= box.max[axis] + margin && own.max[axis] >= box.min[axis] - margin));
    const framed = box ? aabbOf([box.min, box.max, ...grids.flatMap(g => [g.box.min, g.box.max])]) : null;
    const docs = documentIndex(model);
    const viewsById = new Map(docs.views.map(view => [view.id, view]));
    return {
      levels: asked.filter((l) => carries.has(l.name)).map((l) => ({ id: l.id, name: l.name, elevationMm: l.elevationMm })).sort((a, b) => a.elevationMm - b.elevationMm || a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
      skippedLevels: asked.filter((l) => !carries.has(l.name)).map((l) => l.name),
      main: box ?? null,
      apart: structure.length - ids.length,
      grids: new Set(grids.map((g) => g.id)),
      crop: framed ? { min: { x: framed.min.x - margin, y: framed.min.y - margin }, max: { x: framed.max.x + margin, y: framed.max.y + margin } } : null,
      views: new Set(docs.views.map((v) => sheetReferenceKey(v.name))),
      // This generator creates unscoped sheets. Never reuse a different package's plan.
      existing: new Map(docs.sheets.filter(s => sheetNumberingScopeOf(s) === null).map(s => [sheetReferenceKey(s.number), s])),
      used: new Set([...docs.viewportsBySheet.keys(), ...docs.itemsByOwner.keys()]),
      /** Only the intended structural plan can satisfy a repeat request. */
      plans: new Map(docs.sheets.map(sheet => [sheet.id, (docs.viewportsBySheet.get(sheet.id) ?? []).flatMap(v => {
        const view = viewsById.get(v.viewId);
        if (view?.viewType !== "floor_plan") return [];
        const { props } = resolveViewProps(model.elements, view);
        return props.discipline === "structure" ? [{ id: view.id, level: props.level }] : [];
      })])),
    };
  });
  const { levels, skippedLevels } = found;
  let plan: readonly StructuralSheetPlanEntry[];
  try {
    plan = planStructuralSheetSet({ levels, materials, areas: spec.areas, generalNotesSheets: spec.generalNotesSheets });
  } catch (error) {
    throw new ScriptRunError(`${helper}: ${error instanceof Error ? error.message : String(error)}`);
  }
  // A segment's plan needs its own crop, which only the person can choose.
  const segmented = (spec.areas?.length ?? 0) > 0;

  // All or nothing: a title refused halfway leaves no sheets behind for a script that catches the error.
  return withWorkingEdits(ctx, helper, () => {
    let view3dId: string | null = null;
    const notes: string[] = [];
    if (found.apart > 0) notes.push(`${found.apart} structural elements stand more than 50 ft from the main group, so the plans don't frame them.`);
    if (segmented) notes.push("Plan sheets for areas start empty: crop a plan to each area and place it.");
    const views = new Set(found.views);
    const viewName = (wanted: string, number: string): string => {
      const base = views.has(sheetReferenceKey(wanted)) ? `${wanted} (${number})` : wanted;
      const name = availableViewName(base, views);
      if (!name) throw new ScriptRunError(`${helper}: no view can be named "${base}". Shorten the level's name, or rename a view, and try again.`);
      views.add(sheetReferenceKey(name));
      return name;
    };
    const pending: ReturnType<typeof preparePlan>[] = [];
    const sheets = [...plan].sort(compareSheetNumbers).map((entry) => {
      const level = levels.find((l) => l.id === entry.levelId);
      const taken = found.existing.get(sheetReferenceKey(entry.number));
      // An empty plan sheet with this title, from an earlier run, still gets its plan.
      const blankPlan = taken && entry.kind === "plan" && !segmented && taken.title === entry.name && !taken.viewIds.length && !found.used.has(taken.id) && (!taken.props?.discipline || taken.props.discipline === "structure");
      if (taken && !blankPlan) {
        const viewId = entry.kind === "plan" && level ? found.plans.get(taken.id)?.find(v => v.level === level.name || v.level === level.id)?.id : undefined;
        return { ...entry, number: taken.number, name: taken.title, sheetId: taken.id, created: false, ...(viewId ? { viewId } : {}) };
      }
      const sheetId = taken?.id ?? documents.sheet(ctx, { number: entry.number, name: entry.name, discipline: "structure" });
      const row = { ...entry, sheetId, created: !taken };
      if (entry.kind === "overall_3d") {
        const name = viewName(VIEW_NAME, entry.number);
        view3dId = documents.view3d(ctx, { name, projection: "orthographic", lookFrom: "south_west", ...(found.main ? { fitRegion: region(found.main) } : {}) });
        documents.setView(ctx, view3dId, { discipline: "structure", categoryOverrides: structureOnlyCategoryOverrides() });
        documents.place(ctx, sheetId, view3dId, { x: measure("length", 407, "mm"), y: measure("length", 297, "mm") });
        const { layout, command } = onWorking(ctx, helper, (model) => sheetLayoutCommand(model, sheetId, { mode: "pack", fitScales: true }));
        const [unplaced] = layout.unplaced;
        if (unplaced) throw new ScriptRunError(`${helper}: cannot place "${name}" on ${entry.number}. ${unplaced.reason}`);
        if (command) ctx.editSteps(command);
      }
      if (entry.kind !== "plan" || segmented || !level || !found.crop) return row;
      const prepared = preparePlan(ctx, sheetId, viewName(entry.name, entry.number), levels, level, found.crop, { architecture, mep }, notes);
      pending.push(prepared);
      return { ...row, viewId: prepared.viewId };
    });
    // An empty sheet from an earlier run can have a smaller drawing area.
    // Use the coarsest required scale for the whole set of new plans.
    const scale = pending.reduce<number>((largest, p) => Math.max(largest, p.scale), PLAN_SCALES.finest);
    for (const p of pending) {
      documents.place(ctx, p.sheetId, p.viewId, p.center, scale);
      annotatePlan(ctx, p.viewId, p.level, found.grids, notes);
    }
    return { sheets, view3dId, skippedLevels, notes };
  });
}

export const structuralSheetSet = Object.freeze({ sheetSet });
