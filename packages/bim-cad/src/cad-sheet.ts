import type { CadReferences } from "./cad-references";
import {
  AppId,
  ExtendedData,
  ExtendedDataInteger32,
  Layout,
  PlotFlags,
  PlotPaperUnits,
  PlotRotation,
  PlotType,
  ScaledType,
  Viewport,
  ViewportStatusFlags,
  XY,
  XYZ,
  type BlockRecord,
} from "@node-projects/acad-ts";
import {
  boxToPaper,
  clipSegment,
  frameForViewport,
  paperToModel,
  sheetViewports,
  type ModelState,
  type Primitive,
  type Sheet,
  type SheetImage,
  type SheetScene,
  type TextBlock,
  type Vec2,
  type ViewElement,
  type ViewFrame,
} from "@permitzip/bim-kernel";
import type { ExportUnit } from "@permitzip/bim-kernel/formats";
import { around, cornersOf, inkBox, meet, union, within, type Box } from "./cad-box";
import { UNIT_SCALE_FROM_MM, type CadDrawing } from "./cad-drawing";
import { DIMENSION_ARROW_MM } from "./cad-dimensions";
import { LAYERS } from "./cad-layers";
import { cadPaper } from "./cad-papers";
import { cadName } from "./dxf-file";
import { noCounts, SceneWriter, type CadCounts } from "./cad-scene";

/** Clear space kept between views that would sit on top of each other in model space, and the step they move by: 10 ft or 3 m, building mm. */
const STEP_MM = { imperial: 3048, metric: 3000 } as const;
/** Room around a view's linework inside its viewport, paper mm. */
const VIEWPORT_MARGIN_MM = 2;

const noteBox = (block: TextBlock): Box => {
  const { width, height } = block.layout;
  return around([{ x: 0, y: 0 }, { x: width, y: 0 }, { x: width, y: height }, { x: 0, y: height }].map((p) => boxToPaper(block, p)));
};

/** The paper everything a view draws takes up, and the part of it on the sheet. Null for a view that prints nothing. */
function viewBoxes(primitives: readonly Primitive[], notes: readonly TextBlock[], images: readonly SheetImage[], scene: SheetScene): Pick<PlacedView, "paper" | "drawn"> | null {
  const page: Box = { min: { x: 0, y: 0 }, max: scene.paper };
  const boxes = notes.map(noteBox);
  for (const { at, size, clip } of images) {
    const bounds = { min: at, max: { x: at.x + size.x, y: at.y + size.y } };
    boxes.push(clip?.length ? within(bounds, around(clip)) : bounds);
  }
  for (const prim of primitives) {
    const region = prim.clipId ? scene.clipRegions?.[prim.clipId] : undefined;
    const dimension = prim.source?.dimension;
    if (dimension && "kind" in dimension && (dimension.kind === "radial" || dimension.kind === "diameter")) {
      // CAD can move either arrow outside the rim and add a leader when it redraws a label.
      const { min, max } = inkBox(prim);
      const extra = 2 * DIMENSION_ARROW_MM;
      boxes.push({ min: { x: min.x - extra, y: min.y - extra }, max: { x: max.x + extra, y: max.y + extra } });
    } else if (!region) boxes.push(inkBox(prim));
    else if (prim.kind === "line") {
      const inside = clipSegment(prim.a, prim.b, region.min, region.max);
      if (inside) boxes.push(around(inside));
    } else boxes.push(within(inkBox(prim), region));
  }
  const seen = boxes.map((b) => within(b, page)).filter((b) => b.max.x >= b.min.x && b.max.y >= b.min.y);
  if (seen.length === 0) return null;
  const roomy = ({ min, max }: Box): Box => ({ min: { x: min.x - VIEWPORT_MARGIN_MM, y: min.y - VIEWPORT_MARGIN_MM }, max: { x: max.x + VIEWPORT_MARGIN_MM, y: max.y + VIEWPORT_MARGIN_MM } });
  return { paper: roomy(union(seen)), drawn: roomy(union(boxes)) };
}

/** Schedules, charts and diagrams have no size in the building, so they are drawn on the sheet itself. */
const isTable = (view: ViewElement) => view.viewType === "schedule" || view.viewType === "chart" || Boolean(view.props?.diagram);
const isPlan = (view: ViewElement) => view.viewType === "floor_plan" || view.viewType === "ceiling_plan";

/** One view of the sheet: what it prints, where that is on paper, and where it goes in model space. */
interface PlacedView {
  readonly frame: ViewFrame;
  readonly primitives: readonly Primitive[];
  readonly notes: readonly TextBlock[];
  readonly images: readonly SheetImage[];
  /** What its viewport shows. */
  readonly paper: Box;
  /** All it draws. More than `paper` when it runs off the sheet. */
  readonly drawn: Box;
  /** How far it moved from its own coordinates to stand clear of the others, building mm. */
  readonly shift: Vec2;
}

function groupBy<T>(items: readonly T[], keyOf: (item: T) => string | undefined): Map<string | undefined, T[]> {
  const out = new Map<string | undefined, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const list = out.get(key);
    if (list) list.push(item);
    else out.set(key, [item]);
  }
  return out;
}

/**
 * Lay the sheet's views out in one model space at full size. The first plan keeps the building's own coordinates, and so
 * does any view clear of it. A view that would land on another moves right, by whole steps.
 */
function placeViews(views: ReadonlyArray<Omit<PlacedView, "shift"> & { readonly view: ViewElement }>, step: number): PlacedView[] {
  const taken: Box[] = [];
  const plansFirst = [...views.filter((v) => isPlan(v.view)), ...views.filter((v) => !isPlan(v.view))];
  return plansFirst.map(({ view: _view, ...placed }) => {
    const own = around(cornersOf(placed.drawn).map((p) => paperToModel(placed.frame, p)));
    let x = 0;
    const at = (): Box => ({ min: { x: own.min.x + x, y: own.min.y }, max: { x: own.max.x + x, y: own.max.y } });
    for (let hit = taken.find((b) => meet(at(), b, step)); hit; hit = taken.find((b) => meet(at(), b, step))) {
      // At least one step on, whatever the rounding of a large coordinate says.
      x = Math.max(x + step, Math.ceil((hit.max.x + step - own.min.x) / step) * step);
    }
    taken.push(at());
    return { ...placed, shift: { x, y: 0 } };
  });
}

/** A layout's name can't hold these, and "Model" is taken. */
function layoutName(sheet: Sheet): string {
  const name = sheet.number.replace(/[<>/\\":;?*|,=`]+/g, "-").trim().slice(0, 200);
  return name === "" || name.toLowerCase() === "model" ? "Sheet" : name;
}

/** The library makes the two layouts of a new drawing but leaves them out of the layout list, and without it a CAD program falls back to a default page. */
function registerLayouts(drawing: CadDrawing, name: string): { readonly layout: Layout; readonly space: BlockRecord } {
  const { doc } = drawing;
  doc.updateCollections(true, true);
  const space = doc.paperSpace;
  const layout = space?.layout;
  if (!space || !layout) throw new Error("The CAD writer made a drawing with no paper space");
  layout.name = name;
  for (const each of [doc.modelSpace?.layout, layout]) if (each && !doc.layouts?.containsKey(each.name)) doc.layouts?.add(each);
  return { layout, space };
}

/** A page setup that plots the sheet full size on its own paper, in black, with the lineweights drawn. */
function setUpPage(layout: Layout, paper: Vec2, unitsPerMm: number, inches: boolean, plotsInColor: boolean): readonly string[] {
  const named = cadPaper(paper);
  layout.pageName = "";
  layout.systemPrinterName = "DWG To PDF.pc3";
  layout.styleSheet = plotsInColor ? "acad.ctb" : "monochrome.ctb";
  if (named) layout.paperSize = named.name;
  layout.paperWidth = named?.widthMm ?? paper.x;
  layout.paperHeight = named?.heightMm ?? paper.y;
  layout.paperRotation = named?.turned ? PlotRotation.Degrees90 : PlotRotation.NoRotation;
  layout.paperUnits = inches ? PlotPaperUnits.Inches : PlotPaperUnits.Millimeters;
  // "Layout" and "1:1" as the file stores them. The library's own names for these two values are off.
  layout.plotType = 5 satisfies PlotType.Display;
  // SAFETY: Group 75 stores 16 for 1:1. The exported enum omits it. Both file readers verify the stored code.
  layout.scaledFit = 16 as ScaledType;
  layout.standardScale = 1;
  layout.numeratorScale = 1;
  layout.denominatorScale = 1;
  layout.flags = PlotFlags.PrintLineweights | PlotFlags.PlotPlotStyles | PlotFlags.UseStandardScale | PlotFlags.DrawViewportsFirst;
  // The page setup's "Plot transparency" box. AutoCAD keeps it only here, and by default plots glass solid without it.
  layout.extendedData.addByAppId(new AppId("PLOTTRANSPARENCY"), new ExtendedData([new ExtendedDataInteger32(1)]));
  const width = paper.x * unitsPerMm;
  const height = paper.y * unitsPerMm;
  layout.minLimits = new XY(0, 0);
  layout.maxLimits = new XY(width, height);
  layout.minExtents = new XYZ(0, 0, 0);
  layout.maxExtents = new XYZ(width, height, 0);
  if (named) return [];
  return [`The sheet is ${Math.round(paper.x)} × ${Math.round(paper.y)} mm, which has no matching PDF paper size. Pick a paper in Page Setup before you plot.`];
}

function viewport(center: Vec2, size: Vec2): Viewport {
  const vp = new Viewport();
  vp.center = new XYZ(center.x, center.y, 0);
  vp.width = size.x;
  vp.height = size.y;
  vp.viewDirection = new XYZ(0, 0, 1);
  vp.status = ViewportStatusFlags.CurrentlyAlwaysEnabled;
  return vp;
}

/**
 * A sheet as a CAD layout: the title block, schedules and sheet notes in paper space at their printed size, and each view
 * at full size in model space behind a viewport at the view's scale. Measuring in a viewport gives building distances.
 * Without `viewports` the views are drawn on the sheet too, at their printed size.
 */
export function writeSheet(model: ModelState, sheet: Sheet, scene: SheetScene, unit: ExportUnit, drawing: CadDrawing, opts: { readonly viewports: boolean; readonly references?: CadReferences | undefined } = { viewports: true }): { readonly counts: CadCounts & { viewports: number }; readonly warnings: readonly string[] } {
  const inches = unit === "in" || unit === "ft";
  const paperUnit = UNIT_SCALE_FROM_MM[inches ? "in" : "mm"];
  const modelUnit = UNIT_SCALE_FROM_MM[unit];
  drawing.plotsInColor = !drawing.trueColor;
  const { layout, space } = registerLayouts(drawing, cadName(drawing.doc, layoutName(sheet)));
  const warnings = [...setUpPage(layout, scene.paper, paperUnit, inches, drawing.plotsInColor)];
  if (!opts.viewports) warnings.push("The AC1015 DWG writer can't save this sheet's viewports, so its views are drawn on the sheet at their printed size. Export version AC1018 or later to get them full size in model space.");
  const onPaper = (p: Vec2): Vec2 => ({ x: p.x * paperUnit, y: (scene.paper.y - p.y) * paperUnit });

  const images = groupBy(opts.references ? scene.images ?? [] : [], image => opts.viewports ? image.viewportId : undefined);
  const placed = opts.references?.place(images.get(undefined) ?? [], { space, mapPt: onPaper }, inches ? "in" : "mm") ?? [];
  const primitives = groupBy(scene.primitives, (p) => p.source?.viewportId);
  const notes = groupBy(scene.textBlocks ?? [], (b) => b.viewportId);
  const counts = { ...noCounts(), viewports: 0 };
  const writer = new SceneWriter(model, drawing, scene.clipRegions ?? {}, counts, scene.fonts);
  const sheetPlace = { space, mapPt: onPaper, unitsPerMm: paperUnit, paperUnitsPerMm: paperUnit, dashUnitsPerMm: paperUnit, scale: 1 };

  const views: Array<Omit<PlacedView, "shift"> & { readonly view: ViewElement }> = [];
  for (const { viewport: vp, view } of sheetViewports(model, sheet)) {
    const own = { primitives: primitives.get(vp.id) ?? [], notes: notes.get(vp.id) ?? [], images: images.get(vp.id) ?? [] };
    if (isTable(view)) {
      writer.write(own.primitives, own.notes, { ...sheetPlace, unclaimed: "table" });
      continue;
    }
    const boxes = viewBoxes(own.primitives, own.notes, own.images, scene);
    if (!boxes) continue;
    const frame = frameForViewport(model, vp, view);
    if (opts.viewports) views.push({ view, frame, ...boxes, ...own });
    else writer.write(own.primitives, own.notes, { ...sheetPlace, unitsPerMm: paperUnit / frame.scale, unclaimed: "view" });
  }

  // Paper space plots last so sheet notes stay legible over the views.
  for (const { name, at, size } of placed) {
    const bounds = { min: at, max: { x: at.x + size.x, y: at.y + size.y } };
    if (views.some(({ paper }) => meet(bounds, paper, 0))) {
      warnings.push(`"${name}" overlaps a viewport and may cover its linework when plotted. Move the attachment clear of the viewport and check the plot preview.`);
    }
  }

  // The first viewport of a layout is the paper itself.
  const width = scene.paper.x * paperUnit;
  const height = scene.paper.y * paperUnit;
  const page = viewport({ x: width / 2, y: height / 2 }, { x: width * 1.05, y: height * 1.05 });
  page.viewCenter = new XY(width / 2, height / 2);
  page.viewHeight = height * 1.05;
  layout.addViewport(page);
  page.layer = drawing.layer("0");

  const viewportLayer = drawing.layer(LAYERS.viewports.name, LAYERS.viewports.aci, { plots: false });
  const inModel: Box[] = [];
  for (const { frame, shift, paper, drawn, ...own } of placeViews(views, STEP_MM[inches ? "imperial" : "metric"])) {
    const intoModel = (p: Vec2): Vec2 => {
      const q = paperToModel(frame, p);
      return { x: (q.x + shift.x) * modelUnit, y: (q.y + shift.y) * modelUnit };
    };
    opts.references?.place(own.images, { space: drawing.doc.modelSpace, mapPt: intoModel });
    writer.write(own.primitives, own.notes, {
      space: drawing.doc.modelSpace,
      mapPt: intoModel,
      unitsPerMm: modelUnit,
      paperUnitsPerMm: modelUnit,
      // A viewport shows dashes at their paper size whatever its scale (PSLTSCALE).
      dashUnitsPerMm: paperUnit,
      scale: frame.scale,
      unclaimed: "view",
    });
    inModel.push(around(cornersOf(drawn).map(intoModel)));
    const middle = { x: (paper.min.x + paper.max.x) / 2, y: (paper.min.y + paper.max.y) / 2 };
    const size = { x: (paper.max.x - paper.min.x) * paperUnit, y: (paper.max.y - paper.min.y) * paperUnit };
    const vp = viewport(onPaper(middle), size);
    const twist = ((frame.rotationDeg ?? 0) * Math.PI) / 180;
    const target = intoModel(middle);
    vp.twistAngle = twist;
    // A turned viewport's centre is given in its own turned axes.
    vp.viewCenter = new XY(target.x * Math.cos(twist) - target.y * Math.sin(twist), target.x * Math.sin(twist) + target.y * Math.cos(twist));
    vp.viewHeight = (paper.max.y - paper.min.y) * frame.scale * modelUnit;
    vp.status |= ViewportStatusFlags.ViewportZoomLocking;
    layout.addViewport(vp);
    vp.layer = viewportLayer;
    counts.viewports += 1;
  }

  writer.write(primitives.get(undefined) ?? [], notes.get(undefined) ?? [], { ...sheetPlace, unclaimed: "sheet" });
  if (inModel.length > 0) drawing.frameModel(union(inModel));
  const { header } = drawing.doc;
  if (header) {
    // Open on the sheet.
    header.showModelSpace = false;
    header.paperSpaceExtMin = new XYZ(0, 0, 0);
    header.paperSpaceExtMax = new XYZ(width, height, 0);
  }
  return { counts, warnings };
}
