// SPDX-License-Identifier: Apache-2.0
import { canonicalBytes, payloadDigest } from "../authorship/canonical";
import { PAPER_SIZES, type DrawingItem, type TitleBlockType, type Viewport } from "../documents";
import { asElementId, DEFAULT_SETTINGS, type BimElement, type Level, type ModelState, type Sheet, type Vec2, type ViewElement, type Wall, type WallRecess } from "../types";
import { issueHoldsForSheets } from "../questions/holds";
import { recessProblems } from "../hosting/recess-problems";
import { wallCutsOf } from "../hosting/wall-cuts";
import { wallBodyProfile } from "../placement/wall-span";
import { GLOBAL_PARTITION } from "../partition";
import { elementsOfKind } from "../store";
import { buildSheetSceneFor, visibleViewLevelElements } from "./views";

export interface IssueVariantViewSelection {
  readonly viewportId: string;
  /** Public title to draw. It is not inherited from the source view. */
  readonly title: string;
  readonly wallIds: readonly string[];
}

export interface IssueVariantSheetSelection {
  readonly sheetId: string;
  /** Only this public title and the chosen number go on the new page. */
  readonly title: string;
  readonly number: string;
  readonly views: readonly IssueVariantViewSelection[];
  /** Static paper notes only, by the source sheet's drawing item IDs. */
  readonly noteIds: readonly string[];
}

export interface IssueVariantSelection {
  /** Lowercase public file/directory label, not a local path. */
  readonly id: string;
  readonly name: string;
  readonly projectLabel: string;
  readonly monochrome: boolean;
  readonly sheets: readonly IssueVariantSheetSelection[];
}

export interface IssueVariantPlan {
  readonly id: string;
  readonly name: string;
  readonly monochrome: boolean;
  readonly sheets: readonly { readonly number: string; readonly title: string; readonly paperMm: Vec2; readonly viewCount: number; readonly wallCount: number; readonly noteCount: number; readonly appearanceDigest: string }[];
}

export interface ProjectedIssueVariant {
  readonly projectLabel: string;
  /** One projection per page keeps a wall chosen for one sheet out of every other sheet's model. */
  readonly pages: readonly { readonly model: ModelState; readonly sheetId: string }[];
  readonly plan: IssueVariantPlan;
}

const fail = (why: string): never => { throw new Error(why); };
const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const DOCUMENTS = { ...GLOBAL_PARTITION, level: "project", zone: "documents" } as const;
const word = (s: unknown): s is string => typeof s === "string" && s.length > 0 && s.length <= 160 && s === s.trim() && !/\p{Cc}/u.test(s);
function text(s: unknown, what: string): string {
  return word(s) ? s : fail(`Enter ${what} as one line of public text.`);
}

function xy(p: Vec2 | undefined): Vec2 {
  if (!p || !finite(p.x) || !finite(p.y)) return fail("A selected drawing point is not readable.");
  return { x: p.x, y: p.y };
}

function one<T>(values: readonly T[], max: number, kind: string): void {
  if (!Array.isArray(values) || values.length > max || new Set(values).size !== values.length) fail(`Select each ${kind} at most once and keep it within ${max} entries.`);
}

function placed<T extends BimElement["kind"]>(model: ModelState, id: string, kind: T): Extract<BimElement, { kind: T }> {
  text(id, `the ${kind} id`);
  if (!Object.hasOwn(model.elements, id)) return fail(`Selected ${kind} "${id}" is not in this snapshot.`);
  const el = model.elements[id];
  if (!el || el.kind !== kind || ("deleted" in el && el.deleted)) return fail(`Selected ${kind} "${id}" is not in this snapshot.`);
  return el as Extract<BimElement, { kind: T }>;
}

function meta(id: string) {
  return { id: asElementId(id), version: 1, authoredRev: {} };
}

function plainNote(source: DrawingItem, id: string, owner: Sheet, paper: Vec2, right: number): DrawingItem {
  const note = source.note;
  const box = note?.box;
  if (source.shape !== "text" || !note || !box || note.space !== "paper" || note.leader || note.leaders?.length || note.mask ||
      (box.rotation ?? 0) !== 0 || !finite(box.width) || box.width <= 0 ||
      (box.height !== null && (!finite(box.height) || box.height <= 0))) return fail("Selected notes must be static, unrotated paper text without leaders.");
  const anchor = xy(source.points[0]);
  if (anchor.x < 12.7 || anchor.y < 12.7 || anchor.x + note.box.width > right || anchor.y >= paper.y - 12.7) {
    fail("A selected note starts outside its printable sheet area.");
  }
  if (!finite(source.textSize) || source.textSize <= 0 || !finite(note.lineSpacing) || note.lineSpacing <= 0 ||
      !Array.isArray(note.paragraphs) || note.paragraphs.length === 0 || note.paragraphs.length > 150) fail("A selected paper note has unreadable text layout.");
  // Only painted text and basic font flags enter the projection. No links, attachments, IDs or hidden runs are transferred.
  const paragraphs = note.paragraphs.map(({ runs }) => ({ runs: runs.map((run) => {
    if (typeof run.text !== "string" || run.text.length > 4000 || /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/u.test(run.text)) fail("A selected note contains unreadable text.");
    return { text: run.text, ...(run.bold ? { bold: true } : {}), ...(run.italic ? { italic: true } : {}) };
  }) }));
  return { ...meta(id), kind: "drawing_item", shape: "text", ownerId: owner.id, partition: DOCUMENTS, points: [anchor], textSize: source.textSize,
    note: { space: "paper", box: { width: note.box.width, height: note.box.height, rotation: 0 }, paragraphs, lineSpacing: note.lineSpacing } };
}

/** Fingerprint the complete saved source. A script running on a slice cannot attest to this pin. */
export function issueVariantSnapshotPin(source: ModelState): string {
  return payloadDigest(canonicalBytes(source));
}

function usablePlan(view: ViewElement): string {
  const p = view.props;
  if (view.viewType !== "floor_plan" || !word(p?.level) || p?.viewTemplateId || p?.references && Object.keys(p.references).length ||
      p?.schedule || p?.diagram || p?.cropPolygon || p?.phaseId || p?.phaseFilterId || p?.workingAngleDeg ||
      (p?.orientation && p.orientation !== "plan_north")) {
    return fail("Use a plain level floor plan with a rectangular crop. Templates, links, phases, rotation, diagrams and schedules are not supported.");
  }
  return p.level;
}

function sourceLevel(source: ModelState, name: string): Level {
  const levels = elementsOfKind(source.elements, "level").filter((el) => el.name === name || el.id === name);
  return levels.length === 1 && levels[0] && finite(levels[0].elevationMm) ? levels[0] : fail("A plan does not name one readable model level.");
}

function safeWallRecesses(elements: ModelState["elements"], wall: Wall, projectedWallId: string): readonly WallRecess[] | undefined {
  if (wall.cuts === undefined) return undefined;
  const { recesses, unfit } = wallCutsOf(elements, wall);
  if (unfit.some((u) => u.reason === "unreadable" || u.reason === "unknown_kind") ||
      new Set(recesses.map((r) => r.id)).size !== recesses.length) {
    fail("A selected wall has a cut that can't be read, so its shape isn't known. Leave that wall out.");
  }
  if (unfit.some((u) => u.reason !== "framed")) {
    fail("A selected wall has a recess that does not fit cleanly. Fix the recess or leave that wall out.");
  }
  if (recesses.length === 0) return undefined;
  if (wallBodyProfile(wall) !== null || recessProblems(elements, wall).length > 0) {
    fail("A selected wall has a recess that does not fit cleanly. Fix the recess or leave that wall out.");
  }
  return recesses.map((r, i): WallRecess => ({
    id: `${projectedWallId}-recess-${i + 1}`,
    kind: "recess",
    face: r.side === 1 ? "left" : "right",
    fromMm: r.a,
    toMm: r.b,
    bottomMm: r.lo,
    topMm: r.hi,
    depthMm: r.depthMm,
  }));
}

function safeWall(elements: ModelState["elements"], wall: Wall, id: string, level: Level, projectedLevel: Level, view: ViewElement): Wall {
  const start = xy(wall.start);
  const end = xy(wall.end);
  if (wall.partition?.level !== level.name && wall.partition?.level !== String(level.id)) fail("A selected wall is not on its floor plan's own level.");
  if (!finite(wall.thickness) || wall.thickness <= 0 || !finite(wall.height) || wall.height <= 0 || wall.bodyProfile ||
      wall.placement?.kind === "path" || (start.x === end.x && start.y === end.y)) fail("Selected walls need straight, unprofiled geometry with a positive thickness and height.");
  const cuts = safeWallRecesses(elements, wall, id);
  const dx = end.x - start.x, dy = end.y - start.y;
  const length = Math.hypot(dx, dy), ox = wall.thickness / 2 * dy / length, oy = wall.thickness / 2 * dx / length;
  if (![start, end].every((p) => Math.min(p.x + ox, p.x - ox) >= view.cropMin.x && Math.max(p.x + ox, p.x - ox) <= view.cropMax.x &&
    Math.min(p.y + oy, p.y - oy) >= view.cropMin.y && Math.max(p.y + oy, p.y - oy) <= view.cropMax.y)) {
    fail("A selected wall crosses its plan crop. Expand the rectangular crop or change the wall inclusion list.");
  }
  return { ...meta(id), kind: "wall", start, end, thickness: wall.thickness, height: wall.height, wallType: "variant-plan-wall",
    ...(cuts ? { cuts } : {}),
    partition: { ...GLOBAL_PARTITION, level: projectedLevel.name, zone: "default" } };
}

/** A paper view is rebuilt from the stated positive list. No source model records are copied into the package. */
export function projectIssueVariant(source: ModelState, input: IssueVariantSelection): ProjectedIssueVariant {
  if (typeof input.id !== "string" || !/^[a-z][a-z0-9-]{1,39}$/.test(input.id) || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/.test(input.id)) {
    fail("Use a lowercase, path-safe variant id (such as owner or submission).");
  }
  const name = text(input.name, "the variant name");
  const projectLabel = text(input.projectLabel, "the public project label");
  if (typeof input.monochrome !== "boolean") fail("Explicitly choose monochrome or standard plotting for this variant.");
  if (!Array.isArray(input.sheets)) fail("List the exact sheets for this variant.");
  one(input.sheets.map((s) => s.sheetId), 32, "sheet");
  one(input.sheets.map((s) => text(s.number, "a public sheet number").toUpperCase()), 32, "public sheet number");
  if (!input.sheets.length) fail("Select at least one sheet. An empty list never means every sheet.");
  const held = issueHoldsForSheets(source, input.sheets.map((sheet) => asElementId(sheet.sheetId)));
  if (held.message) fail(held.message);
  const pages: { model: ModelState; sheetId: string }[] = [];
  const sheets: IssueVariantPlan["sheets"][number][] = [];
  const viewportIds: string[] = [];
  let serial = 0;
  const next = (kind: string) => kind + "-" + (++serial);
  for (const select of input.sheets) {
    const elements: Record<string, BimElement> = {};
    const model: ModelState = { modelId: "issue-variant-preview", revision: source.revision, settings: DEFAULT_SETTINGS, connections: [], elements };
    const sourceSheet = placed(source, select.sheetId, "sheet");
    const number = text(select.number, "the public page number");
    const title = text(select.title, "the public page title");
    const titleBlock: TitleBlockType = sourceSheet.props?.titleBlock ?? "arch_d_mutinybim";
    if (sourceSheet.props?.titleBlockRow || !Object.hasOwn(PAPER_SIZES, titleBlock)) fail("This variant can use only a built-in paper size and title block.");
    const paper = PAPER_SIZES[titleBlock];
    const right = paper.x - 12.7 - (paper.x < 600 ? 70 : 100);
    one(select.noteIds, 64, "paper note");
    if (!Array.isArray(select.views)) fail("List the exact selected viewports.");
    if (select.views.length > 1 || select.views.length + select.noteIds.length === 0) fail("Each selected page can include at most one plan and needs a plan or paper note.");
    one(select.views.map((v) => v.viewportId), 1, "viewport");
    let wallCount = 0;
    const projectedViewIds: Sheet["viewIds"][number][] = [];
    const sheet: Sheet = { ...meta(next("sheet")), kind: "sheet", number, title, props: { titleBlock }, viewIds: projectedViewIds, partition: DOCUMENTS };
    elements[sheet.id] = sheet;
    for (const chosen of select.views) {
      viewportIds.push(chosen.viewportId);
      const old = placed(source, chosen.viewportId, "viewport");
      if (old.sheetId !== sourceSheet.id) fail("A selected viewport belongs to a different source sheet.");
      const actualView = placed(source, old.viewId, "view");
      const level = sourceLevel(source, usablePlan(actualView));
      const projectedLevel: Level = { ...meta(next("level")), kind: "level", name: next("Floor").replace("-", " "), elevationMm: level.elevationMm };
      elements[projectedLevel.id] = projectedLevel;
      const cutHeightMm = actualView.props?.cutHeightMm;
      if (cutHeightMm !== undefined && (!finite(cutHeightMm) || cutHeightMm < 0)) fail("The selected plan does not have a readable cut height.");
      const view: ViewElement = { ...meta(next("view")), kind: "view", name: text(chosen.title, "the public plan title"), viewType: "floor_plan",
        cropMin: xy(actualView.cropMin), cropMax: xy(actualView.cropMax),
        props: { level: projectedLevel.name, levelElevationMm: level.elevationMm, ...(cutHeightMm !== undefined ? { cutHeightMm } : {}) }, partition: DOCUMENTS };
      elements[view.id] = view;
      projectedViewIds.push(view.id);
      if (!finite(old.scale) || old.scale <= 0) fail("The selected viewport does not have a readable scale.");
      const frame = xy(old.size);
      const center = xy(old.center);
      if (view.cropMax.x <= view.cropMin.x || view.cropMax.y <= view.cropMin.y || frame.x <= 0 || frame.y <= 0 ||
          center.x - frame.x / 2 < 12.7 || center.x + frame.x / 2 > right ||
          center.y - frame.y / 2 < 12.7 || center.y + frame.y / 2 > paper.y - 12.7) fail("The selected plan doesn't fit inside its printed sheet frame.");
      const vp: Viewport = { ...meta(next("viewport")), kind: "viewport", sheetId: sheet.id, viewId: view.id,
        center, size: frame, scale: old.scale, northArrow: false, partition: DOCUMENTS };
      elements[vp.id] = vp;
      one(chosen.wallIds, 500, "wall per plan");
      if (!chosen.wallIds.length) fail("Select the walls that belong in this plan. No walls are included automatically.");
      wallCount += chosen.wallIds.length;
      for (const id of chosen.wallIds) {
        const wall = safeWall(source.elements, placed(source, id, "wall"), next("wall"), level, projectedLevel, view);
        elements[wall.id] = wall;
      }
    }
    for (const id of select.noteIds) {
      const row = placed(source, id, "drawing_item");
      if (row.ownerId !== sourceSheet.id) fail("A selected note belongs to a different source sheet.");
      const note = plainNote(row, next("note"), sheet, paper, right);
      elements[note.id] = note;
    }
    pages.push({ model, sheetId: sheet.id });
    const drawnWalls = projectedViewIds.flatMap((id) => visibleViewLevelElements(model, elements[id] as ViewElement).filter((el) => el.kind === "wall"));
    if (drawnWalls.length !== wallCount) fail(`Page ${number} did not draw all its selected walls.`);
    // Compare the actual rendered scene, not layer visibility or a proposed page count.
    const scene = buildSheetSceneFor(model, sheet.id, { projectName: projectLabel });
    if (scene.details.length !== 0 || scene.tags.length !== 0 || scene.schedule.length !== 0 || (scene.images?.length ?? 0) !== 0 ||
        (scene.textBlocks?.length ?? 0) !== select.noteIds.length) {
      fail(`Page ${number} did not render its exact supported content. Expected ${select.noteIds.length} notes, got ${scene.textBlocks?.length ?? 0}, with ${scene.tags.length} tags and ${scene.details.length + scene.schedule.length + (scene.images?.length ?? 0)} unsupported items.`);
    }
    const appearanceDigest = payloadDigest(canonicalBytes(scene));
    sheets.push({ number, title, paperMm: paper, wallCount, viewCount: projectedViewIds.length, noteCount: select.noteIds.length, appearanceDigest });
  }
  one(viewportIds, 32, "viewport across the variant");
  return { pages, plan: { id: input.id, name, monochrome: input.monochrome, sheets }, projectLabel };
}
