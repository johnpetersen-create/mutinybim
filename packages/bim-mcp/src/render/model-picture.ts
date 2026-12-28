// SPDX-License-Identifier: Apache-2.0
import { buildSheetSceneFor, buildViewScene, clipPolygonToPieces, compareViews, decomposePolygonConvex, documentIndex, estimatedTextBox, projectModelForAudience, sheetsByNumber, type ModelState, type Primitive, type SheetImage, type SheetScene } from "@permitzip/bim-kernel";
import { padBox, unionBoxes, type PaperBox } from "./scene-image";

/** The drawings a model's picture can be, in the words of the model: a view type, or a sheet. */
export type ModelPictureKind = "three_d" | "floor_plan" | "sheet";

export interface ModelPicture {
  readonly scene: SheetScene;
  /** The part of the paper to show. */
  readonly region: PaperBox;
  readonly penScale: number;
}

/** The thinnest pen (0.18 mm) is drawn about this wide, however big the drawing. */
const THIN_PX = 0.8;
const THIN_MM = 0.18;
const BLANK: Pick<SheetScene, "paper" | "primitives" | "tags" | "dimensions" | "details" | "schedule"> = {
  paper: { x: 150, y: 100 }, primitives: [], tags: [], dimensions: [], details: [], schedule: [],
};

/**
 * The drawing that stands for a model where its name alone doesn't say enough:
 * the first of `choices` with something in it. Among views of one type, or
 * sheets, "first" is the model's own order, the same for everyone: a person's
 * grouping or sorting in the editor can put another on top. It is cut to what
 * is drawn, since a saved 3D view's paper can be many times the size of its
 * building, and its lines are widened to read at `maxPx`. A model with nothing
 * to show is a blank sheet.
 *
 * It is kept and shown to everyone who can open the model, so it is drawn from
 * what all of them may see: no private notes, no review markups, and nobody's own
 * working 3D view, which the editor lists for that person alone.
 */
export function modelPicture(source: ModelState, choices: readonly ModelPictureKind[], maxPx: number): ModelPicture {
  const model = projectModelForAudience(source);
  const { views, sheets } = documentIndex(model);
  for (const choice of choices) {
    if (choice === "sheet") {
      const [sheet] = sheetsByNumber(sheets);
      if (!sheet) continue;
      const scene = buildSheetSceneFor(model, sheet.id, { projectName: "", includeMarkups: false });
      return framed(scene, { min: { x: 0, y: 0 }, max: scene.paper }, maxPx);
    }
    for (const view of views.filter((v) => v.viewType === choice && !v.props?.workingFor).sort(compareViews(model))) {
      const { scene } = buildViewScene(model, view.id);
      const ink = inkOf(scene.primitives);
      if (ink) return framed(scene, ink, maxPx);
      // An aerial may be all this plan shows. Keep the plan frame and its credit.
      if (scene.images?.some(visibleAerial)) return framed(scene, { min: { x: 0, y: 0 }, max: scene.paper }, maxPx);
    }
  }
  const scene = { ...BLANK, revision: model.revision };
  return { scene, region: { min: { x: 0, y: 0 }, max: scene.paper }, penScale: 1 };
}

function framed(scene: SheetScene, box: PaperBox, maxPx: number): ModelPicture {
  const long = Math.max(box.max.x - box.min.x, box.max.y - box.min.y);
  // The rasterizer requires at least 1 mm in both directions after clipping
  // to the paper. A short horizontal or vertical line has no extent on one axis.
  const region = padBox(box, Math.max(1, long * 0.02));
  return { scene, region, penScale: Math.max(1, (THIN_PX * long) / maxPx / THIN_MM) };
}

/** The box round everything drawn, or null when nothing is. Words alone are not a picture of a building. */
function inkOf(primitives: readonly Primitive[]): PaperBox | null {
  let ink: PaperBox | null = null;
  for (const p of primitives) {
    const box = boxOf(p);
    if (box) ink = ink ? unionBoxes([ink, box]) : box;
  }
  // A mark can sit just outside its host. Fit the whole printed label once
  // geometry qualifies this view, without letting words alone select a view.
  if (!ink) return null;
  for (const p of primitives) {
    if (p.kind !== "text" || !p.text.trim()) continue;
    const label = unionBoxes(estimatedTextBox(p).map((at) => ({ min: at, max: at })));
    if (label) ink = unionBoxes([ink, label]) ?? ink;
  }
  return ink;
}

/** Only embedded pictures can stand alone here. A turned image's bounding
 * box can overlap the crop even when all its pixels lie outside it. */
function visibleAerial({ uri, at, size, corners, clip }: SheetImage): boolean {
  if (!uri?.startsWith("data:image/")) return false;
  if (!clip) return true;
  const { tl, tr, bl } = corners ?? { tl: at, tr: { x: at.x + size.x, y: at.y }, bl: { x: at.x, y: at.y + size.y } };
  const br = { x: tr.x + bl.x - tl.x, y: tr.y + bl.y - tl.y };
  return clipPolygonToPieces([tl, tr, br, bl], decomposePolygonConvex(clip)).length > 0;
}

function boxOf(p: Primitive): PaperBox | null {
  switch (p.kind) {
    case "line": return unionBoxes([{ min: p.a, max: p.a }, { min: p.b, max: p.b }]);
    case "rect": return { min: p.at, max: { x: p.at.x + p.size.x, y: p.at.y + p.size.y } };
    case "circle": return { min: { x: p.at.x - p.r, y: p.at.y - p.r }, max: { x: p.at.x + p.r, y: p.at.y + p.r } };
    case "fill":
    case "stroke": return unionBoxes(p.points.map((at) => ({ min: at, max: at })));
    case "text": return null;
  }
}
