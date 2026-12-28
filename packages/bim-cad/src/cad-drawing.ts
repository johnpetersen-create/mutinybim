import {
  BlockRecord,
  CadDocument,
  Color,
  Dimension,
  DimensionStyle,
  Insert,
  MText,
  TextEntity,
  Layer,
  LineType,
  LineTypeSegment,
  LineWeightType,
  MeasurementUnits,
  PlotStyleMode,
  RasterImage,
  TextStyle,
  UnitsType,
  WipeoutVariables,
  XY,
  XYZ,
  ACadVersion,
  type Entity,
} from "@node-projects/acad-ts";
import type { ExportUnit } from "@permitzip/bim-kernel/formats";
import type { Box } from "./cad-box";

/** Drawing units in one millimetre. */
export const UNIT_SCALE_FROM_MM: Readonly<Record<ExportUnit, number>> = {
  mm: 1,
  m: 0.001,
  in: 1 / 25.4,
  ft: 1 / 304.8,
};

const UNIT_TO_INSUNITS: Readonly<Record<ExportUnit, UnitsType>> = {
  in: UnitsType.Inches,
  ft: UnitsType.Feet,
  mm: UnitsType.Millimeters,
  m: UnitsType.Meters,
};

/** The lineweights a CAD file can hold, in hundredths of a millimetre. */
const LINEWEIGHTS = [5, 9, 13, 15, 18, 20, 25, 30, 35, 40, 50, 53, 60, 70, 80, 90, 100, 106, 120, 140, 158, 200, 211] as const;

/** The stored lineweight nearest a printed width. */
export function cadLineWeight(widthMm: number): LineWeightType {
  const want = widthMm * 100;
  let best: LineWeightType = LINEWEIGHTS[0];
  for (const w of LINEWEIGHTS) if (Math.abs(w - want) < Math.abs(best - want)) best = w;
  return best;
}

export type CadFace = "regular" | "bold" | "italic" | "boldItalic";
type FontFamily = "arial" | "courier";

/** The Windows font files behind each style. Arial has the widths of the font the sheets print in, so text keeps its length. */
const FONT_FILES: Readonly<Record<FontFamily, Readonly<Record<CadFace, string>>>> = {
  arial: { regular: "arial.ttf", bold: "arialbd.ttf", italic: "ariali.ttf", boldItalic: "arialbi.ttf" },
  courier: { regular: "cour.ttf", bold: "courbd.ttf", italic: "couri.ttf", boldItalic: "courbi.ttf" },
};
const FACE_WORDS: Readonly<Record<CadFace, string>> = { regular: "", bold: "-BOLD", italic: "-ITALIC", boldItalic: "-BOLD-ITALIC" };

/** Deterministic pseudo-GUID from a seed string so identical inputs emit byte-identical DWG/DXF files. */
function deterministicGuid(seed: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  let h3 = 0x85ebca6b;
  let h4 = 0xc2b2ae35;
  for (let i = 0; i < seed.length; i++) {
    const ch = seed.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (ch + i), 0x01000193) >>> 0;
    h3 = Math.imul(h3 ^ (ch * 31), 0x01000193) >>> 0;
    h4 = Math.imul(h4 ^ (ch + 17 * i), 0x01000193) >>> 0;
  }
  const hex = (n: number) => n.toString(16).padStart(8, "0").toUpperCase();
  const s = `${hex(h1)}${hex(h2)}${hex(h3)}${hex(h4)}`;
  return `{${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20, 32)}}`;
}

function safeTimestamp(iso: string): Date {
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? new Date("2026-01-01T00:00:00.000Z") : parsed;
}

export interface CadDrawingOptions {
  readonly format?: "dwg" | "dxf";
  readonly version: ACadVersion;
  readonly unit: ExportUnit;
  readonly timeStamp: string;
  readonly seed: string;
  /** False for a format too old to hold RGB colors: greys and inks take the nearest indexed color. */
  readonly trueColor: boolean;
}

/** Greys plotted with `acad.ctb`. The library's numbers for these are off. */
const PLOTTED_GREYS: Readonly<Record<number, number>> = { 8: 128, 9: 220, 250: 84, 251: 118, 252: 152, 253: 186, 254: 219, 255: 255 };

/** The indexed color that plots nearest an RGB one. */
function nearestIndex(r: number, g: number, b: number): number {
  let best = 255;
  let least = Infinity;
  for (let i = 1; i <= 255; i++) {
    // Black on white paper and white on a dark screen, so never a shade.
    if (i === 7) continue;
    const grey = PLOTTED_GREYS[i];
    const [x = 0, y = 0, z = 0] = grey === undefined ? Color.getIndexRGB(i) : [grey, grey, grey];
    const off = (x - r) ** 2 + (y - g) ** 2 + (z - b) ** 2;
    if (off < least) [best, least] = [i, off];
  }
  return best;
}

/** A CAD document being written, with its layers, linetypes and text styles defined on first use. */
export class CadDrawing {
  readonly doc: CadDocument;
  private readonly layers = new Map<string, Layer>();
  private readonly linetypes = new Map<string, LineType>();
  private readonly styles = new Map<string, TextStyle>();
  private readonly dimensionStyles = new Map<string, DimensionStyle>();
  private dimensionBlocks = 0;
  private symbolBlocks = 0;
  readonly trueColor: boolean;

  readonly supportsArcDimensions: boolean;
  private readonly groupGeometry: boolean;
  private modelEntities = 0;
  private geometryBlocks = 0;
  private currentBlock?: BlockRecord;

  constructor({ version, unit, timeStamp, seed, trueColor, format }: CadDrawingOptions) {
    this.supportsArcDimensions = version >= ACadVersion.AC1024;
    this.groupGeometry = format === "dwg";
    this.trueColor = trueColor;
    this.doc = new CadDocument(version);
    const dt = safeTimestamp(timeStamp);
    const { header, summaryInfo } = this.doc;
    if (header) {
      header.insUnits = UNIT_TO_INSUNITS[unit];
      // Choose the matching default library when a drafter adds hatches or linetypes.
      header.measurementUnits = unit === "in" || unit === "ft" ? MeasurementUnits.English : MeasurementUnits.Metric;
      header.createDateTime = dt;
      header.updateDateTime = dt;
      header.universalCreateDateTime = dt;
      header.universalUpdateDateTime = dt;
      header.fingerPrintGuid = deterministicGuid(`${seed}:fp`);
      header.versionGuid = deterministicGuid(`${seed}:ver`);
      // Open on the drawing. The library's default opens an empty layout. A sheet switches to its own.
      header.showModelSpace = true;
      // A cubic curve. The library's default of 0 is out of range, and a drawing audit reports it on every file.
      header.splineType = 6;
      // Plot by a color table (`monochrome.ctb`). In the other mode the plotter ignores the table a layout names, and plots layer colors.
      header.plotStyleMode = PlotStyleMode.ColorDependent;
    }
    if (summaryInfo) {
      summaryInfo.createdDate = dt;
      summaryInfo.modifiedDate = dt;
    }
    // Masks hide what is under them without an outline of their own.
    const masks = new WipeoutVariables();
    masks.name = "ACAD_WIPEOUT_VARS";
    masks.displayImageFrame = false;
    this.doc.rootDictionary?.add(masks);
    for (const existing of this.doc.layers ?? []) this.layers.set(existing.name.toUpperCase(), existing);
  }

  /** With no RGB, a black plot table would turn every grey black. A sheet then plots in its own colors, on layers that print black. */
  plotsInColor = false;

  get layerNames(): string[] {
    return [...(this.doc.layers ?? [])].map((l) => l.name);
  }

  layer(name: string, aci = 7, opts: { readonly plots?: boolean } = {}): Layer {
    const key = name.toUpperCase();
    const hit = this.layers.get(key);
    if (hit) return hit;
    const layer = new Layer(name);
    layer.color = new Color(this.plotsInColor ? 7 : aci);
    if (opts.plots === false) layer.plotFlag = false;
    this.doc.layers?.add(layer);
    this.layers.set(key, layer);
    return layer;
  }

  /** A dash pattern printed in mm, as a named linetype measured in `unitsPerMm` drawing units. */
  linetype(dash: readonly number[], unitsPerMm: number): LineType {
    // An odd pattern repeats with its marks and gaps swapped, as it prints.
    const pattern = dash.length % 2 === 1 ? [...dash, ...dash] : dash;
    const name = `DASH-${pattern.map((d) => Math.round(d * 100) / 100).join("-")}`;
    const hit = this.linetypes.get(name);
    if (hit) return hit;
    const linetype = new LineType(name);
    linetype.description = pattern.map((d, i) => (i % 2 === 1 ? " " : d <= 1 ? "." : d < 3 ? "_" : "___")).join("");
    pattern.forEach((d, i) => {
      const segment = new LineTypeSegment();
      segment.length = d * unitsPerMm * (i % 2 === 1 ? -1 : 1);
      linetype.addSegment(segment);
    });
    this.doc.lineTypes?.add(linetype);
    this.linetypes.set(name, linetype);
    return linetype;
  }

  textStyle(face: CadFace = "regular", fontFamily?: string): TextStyle {
    const family: FontFamily = /courier|mono/i.test(fontFamily ?? "") ? "courier" : "arial";
    const name = `${family.toUpperCase()}${FACE_WORDS[face]}`;
    const hit = this.styles.get(name);
    if (hit) return hit;
    const style = new TextStyle(name);
    // The file says bold or italic by itself. With the style's bold flag set too, the library names a font family after the file, which prevents font matching.
    style.filename = FONT_FILES[family][face];
    this.doc.textStyles?.add(style);
    this.styles.set(name, style);
    return style;
  }

  dimensionStyle(name: string, setUp: (style: DimensionStyle) => void): DimensionStyle {
    const hit = this.dimensionStyles.get(name);
    if (hit) return hit;
    const style = new DimensionStyle(name);
    setUp(style);
    this.doc.dimensionStyles?.add(style);
    this.dimensionStyles.set(name, style);
    return style;
  }

  symbolBlock(layer: string): BlockRecord {
    const block = new BlockRecord(`BIM-${layer}-${++this.symbolBlocks}`);
    this.doc.blockRecords?.add(block);
    return block;
  }

  /** A block for the next dimension's picture. */
  dimensionBlock(): BlockRecord {
    this.dimensionBlocks += 1;
    const block = new BlockRecord(`*D${this.dimensionBlocks}`);
    block.isAnonymous = true;
    this.doc.blockRecords?.add(block);
    return block;
  }

  /** An RGB color. Unlike an indexed one it keeps its shade under a monochrome plot style, as the sheet prints. */
  rgb(r: number, g: number, b: number): Color {
    return this.trueColor ? new Color(r, g, b) : new Color(nearestIndex(r, g, b));
  }

  /** A printed grey, 0 black to 1 white. Black follows the layer, so it stays readable on a dark screen. */
  grey(level: number): Color {
    if (level <= 0.02) return Color.byLayer;
    const v = Math.round(Math.min(1, level) * 255);
    return this.rgb(v, v, v);
  }

  /** A printed `#rrggbb` ink, or null for black and anything unreadable. */
  ink(hex: string | null | undefined): Color | null {
    const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex ?? "") ?? /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(hex ?? "");
    if (!m) return null;
    const [r = 0, g = 0, b = 0] = m.slice(1).map((h) => parseInt(h.length === 1 ? h + h : h, 16));
    return r + g + b < 24 ? null : this.rgb(r, g, b);
  }

  /** Open model space on what was drawn. */
  frameModel({ min, max }: Box): void {
    const { header, vPorts } = this.doc;
    const width = max.x - min.x;
    const height = max.y - min.y;
    if (!header || !(width > 0 || height > 0)) return;
    header.modelSpaceExtMin = new XYZ(min.x, min.y, 0);
    header.modelSpaceExtMax = new XYZ(max.x, max.y, 0);
    for (const active of vPorts ?? []) {
      active.center = new XY((min.x + max.x) / 2, (min.y + max.y) / 2);
      active.viewHeight = Math.max(height, width / active.aspectRatio) * 1.05;
    }
  }

  add(space: BlockRecord | null, entity: Entity, layer: Layer): void {
    entity.layer = layer;
    // Writing a DWG block header costs roughly the square of its entity count, even for model space.
    // Keep small drawings flat. Split dense geometry in drawing order, without moving it or changing
    // its layers. Leave annotations at the top level so they can still be edited directly.
    if (this.groupGeometry && space && space === this.doc.modelSpace && ++this.modelEntities > 2048) {
      if (entity instanceof RasterImage || entity instanceof Dimension || entity instanceof MText || entity instanceof TextEntity || entity instanceof Insert) {
        this.currentBlock = undefined;
      } else {
        if (!this.currentBlock || this.currentBlock.entities.count >= 1024) {
          const block = new BlockRecord(`BIM-GEOMETRY-${++this.geometryBlocks}`);
          this.doc.blockRecords?.add(block);
          const insert = new Insert(block);
          insert.layer = this.layer("0");
          space.entities.add(insert);
          this.currentBlock = block;
        }
        this.currentBlock.entities.add(entity);
        return;
      }
    }
    space?.entities.add(entity);
  }
}
