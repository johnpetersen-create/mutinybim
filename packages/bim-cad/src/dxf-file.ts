import { ACadVersion, DwgWriter, DxfWriter, DxfWriterConfiguration, ImageDefinition, ImageDefinitionReactor, Dimension, DimensionArc, MText, TextEntity, type XYZ, type CadDocument } from "@node-projects/acad-ts";

/** One group of an ASCII DXF: its code and its value, each on a line. */
type Group = readonly [code: string, value: string];

/** The world's axes, which a viewport's own coordinate system starts from: origin, x and y. */
const VIEWPORT_AXES: Readonly<Record<string, readonly [string, string, string]>> = {
  "110": ["0.0", "0.0", "0.0"],
  "111": ["1.0", "0.0", "0.0"],
  "112": ["0.0", "1.0", "0.0"],
};

// Group 51 on a dimension is in degrees. The library writes and reads it as radians.
const horizontalDirection = (dimension: Dimension): Group => ["51", String(dimension.horizontalDirection * 180 / Math.PI)];

/**
 * These acad-ts 3.10.0 records can prevent a DXF from opening: a wipeout marked as a picture, a linear
 * dimension with its aligned half twice and its angle after both, and a viewport with no ID, or whose axes have one
 * number each in place of three. It also loses a viewport's turn. Its DWG files have none of these. Drop a case once a release writes it right:
 * `dxf-file.test.ts` fails then.
 */
type Repair = (groups: readonly Group[], doc?: CadDocument) => Group[];
const REPAIRS: Readonly<Record<string, Repair>> = {
  // The library writes only the common entity header for an arc dimension. Supply the two
  // missing subclasses, using the same measured points and picture block as the DWG.
  ARC_DIMENSION: (groups, doc) => {
    if (!doc || groups.some(([code, value]) => code === "100" && value === "AcDbArcDimension")) return [...groups];
    const handle = groups.find(([code]) => code === "5")?.[1];
    const arc = handle && doc.getCadObject(parseInt(handle, 16));
    if (!(arc instanceof DimensionArc) || !arc.block) throw new Error("Cannot write an arc dimension without its measurement and picture.");
    const point = (code: number, p: XYZ): Group[] => [[String(code), String(p.x)], [String(code + 10), String(p.y)], [String(code + 20), String(p.z)]];
    return [
      ...groups, ["100", "AcDbDimension"], ["2", arc.block.name], ...point(10, arc.definitionPoint), ...point(11, arc.textMiddlePoint),
      ["70", "37"], ["71", String(arc.attachmentPoint)], ["42", String(arc.measurement)], ["1", arc.text], horizontalDirection(arc), ["3", arc.style.name],
      ["100", "AcDbArcDimension"], ...point(13, arc.firstPoint), ...point(14, arc.secondPoint), ...point(15, arc.center),
      ["70", "0"], ["40", String(arc.startAngle)], ["41", String(arc.endAngle)], ["71", "0"], ...point(16, arc.firstPoint), ...point(17, arc.secondPoint),
    ];
  },
  // IMAGE points at a reactor, but the DXF writer leaves its handle dangling.
  IMAGEDEF: (groups, doc) => {
    const handle = groups.find(([code]) => code === "5")?.[1];
    const def = handle && doc?.getCadObject(parseInt(handle, 16));
    if (!(def instanceof ImageDefinition)) return [...groups];
    const result = groups.flatMap((g): Group[] => g[0] === "280" && !groups.some(([code]) => code === "11")
      ? [["11", String(def.defaultSize.x)], ["21", String(def.defaultSize.y)], g] : [g]);
    for (const reactor of def.reactors) {
      if (!(reactor instanceof ImageDefinitionReactor) || !reactor.image) continue;
      const image = reactor.image.handle.toString(16).toUpperCase();
      result.push(["0", "IMAGEDEF_REACTOR"], ["5", reactor.handle.toString(16).toUpperCase()], ["330", image],
        ["100", "AcDbRasterImageDefReactor"], ["90", "2"], ["330", image]);
    }
    return result;
  },
  WIPEOUT: (groups) => groups.map((g) => (g[0] === "100" && g[1] === "AcDbRasterImage" ? ["100", "AcDbWipeout"] : g)),
  DIMENSION: (groups, doc) => {
    const halves = groups.flatMap((g, i) => (g[0] === "100" && g[1] === "AcDbAlignedDimension" ? [i] : []));
    const kept = halves.length < 2 ? [...groups] : [...groups.slice(0, halves[0]), ...groups.slice(halves[1])];
    const handle = groups.find(([code]) => code === "5")?.[1];
    const dimension = handle && doc?.getCadObject(parseInt(handle, 16));
    const horizontal = kept.findIndex(([code]) => code === "51");
    if (horizontal >= 0 && dimension instanceof Dimension) kept[horizontal] = horizontalDirection(dimension);
    // The angle belongs to the aligned half, and the rotated half is only its name.
    const rotated = kept.findIndex((g) => g[0] === "100" && g[1] === "AcDbRotatedDimension");
    return rotated < 0 ? kept : [...kept.slice(0, rotated), ...kept.slice(rotated + 1), ...kept.slice(rotated, rotated + 1)];
  },
  VIEWPORT: (groups) => {
    const angle = (code: string) => groups.find((g) => g[0] === code)?.[1] ?? "0";
    const turn = Number(angle("51")) === 0 ? angle("50") : angle("51");
    return groups.flatMap((g, i): Group[] => {
      // The view's turn is code 51. The library writes it as 50, the angle of the snap grid.
      if (g[0] === "50") return [["50", "0"]];
      if (g[0] === "51") return [["51", turn]];
      if (g[0] === "68" && !groups.some(([code]) => code === "69")) return [g, ["69", g[1]]];
      const axis = VIEWPORT_AXES[g[0]];
      const second = String(Number(g[0]) + 10);
      if (!axis || groups[i + 1]?.[0] === second) return [g];
      return [[g[0], axis[0]], [second, axis[1]], [String(Number(g[0]) + 20), axis[2]]];
    });
  },
};

/** Repairs the entities named in `REPAIRS` and leaves every other line as it was. */
export function repairDxf(dxf: string, doc?: CadDocument): string {
  const eol = dxf.includes("\r\n") ? "\r\n" : "\n";
  // The drawing can have millions of groups. Copy unmodified ranges intact and only
  // split the few records we repair. Scan in code/value pairs, since a value can be "0".
  const parts: string[] = [];
  let copyFrom = 0;
  let setting = -1;
  let hasPlotMode = false;
  let broken: { readonly repair: Repair; readonly groups: Group[] } | undefined;
  for (let i = 0; i < dxf.length;) {
    const codeEnd = dxf.indexOf(eol, i);
    if (codeEnd < 0) break;
    const start = codeEnd + eol.length;
    const end = dxf.indexOf(eol, start);
    const next = end < 0 ? dxf.length : end + eol.length;
    const code = dxf.slice(i, codeEnd).trim();
    if (code === "0" && broken) {
      for (const [c, v] of broken.repair(broken.groups, doc)) parts.push(c.padStart(3), eol, v, eol);
      copyFrom = i;
      broken = undefined;
    }
    if (broken || code === "0" || code === "9") {
      const value = dxf.slice(start, end < 0 ? dxf.length : end);
      const repair = code === "0" && Object.hasOwn(REPAIRS, value) && REPAIRS[value];
      if (repair) {
        parts.push(dxf.slice(copyFrom, i));
        broken = { repair, groups: [] };
      }
      if (code === "9") {
        if (value === "$PSTYLEMODE") hasPlotMode = true;
        if (value === "$PSLTSCALE") setting = i;
      }
      broken?.groups.push([code, value]);
    }
    i = next;
  }
  parts.push(dxf.slice(copyFrom));
  const repaired = parts.join("");
  // Settings are in HEADER, before every repaired entity. A note mentioning one is text.
  if (hasPlotMode || setting < 0) return repaired;
  return repaired.slice(0, setting) + ["  9", "$PSTYLEMODE", "290", "1", ""].join(eol) + repaired.slice(setting);
}

/** Both formats became Unicode in R2007. Before that, a character outside what they hold is written by its number. */
const isUnicode = (doc: CadDocument) => !doc.header || doc.header.version >= ACadVersion.AC1021;
const byNumber = (ch: string) => `\\U+${ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}`;
const NOT_ASCII = /[^\0-\x7f]/g;
/** An older DWG holds the Windows Western characters. */
const NOT_WESTERN = /[^\0-\x7f\xa0-\xff€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]/g;

/** A name CAD looks things up by, which can't hold a character by its number. */
export const cadName = (doc: CadDocument, name: string): string => (isUnicode(doc) ? name : name.replace(NOT_WESTERN, "-"));

/** Before writing, so a long note is cut into lines the format allows by its written length. */
function writeWordsByNumber(doc: CadDocument, foreign: RegExp): void {
  if (isUnicode(doc)) return;
  for (const block of doc.blockRecords ?? []) {
    for (const entity of block.entities) {
      if (entity instanceof TextEntity || entity instanceof MText) entity.value = entity.value.replace(foreign, byNumber);
      else if (entity instanceof Dimension && entity.text) entity.text = entity.text.replace(foreign, byNumber);
    }
  }
}

export function writeDwgBytes(doc: CadDocument): Uint8Array {
  writeWordsByNumber(doc, NOT_WESTERN);
  return DwgWriter.writeToBuffer(doc);
}

export function writeDxfBytes(doc: CadDocument): Uint8Array {
  const decoder = new TextDecoder();
  const parts: string[] = [];
  const stream = {
    write(data: string | Uint8Array): void {
      parts.push(typeof data === "string" ? data : decoder.decode(data, { stream: true }));
    },
  };
  writeWordsByNumber(doc, NOT_ASCII);
  const config = new DxfWriterConfiguration();
  // The default DXF header omits which space opens, so a sheet would open on model space.
  config.addHeaderVariable("$TILEMODE");
  // It also omits the model bounds used by Zoom Extents.
  const header = doc.header;
  if (header && (header.modelSpaceExtMax.x > header.modelSpaceExtMin.x || header.modelSpaceExtMax.y > header.modelSpaceExtMin.y)) {
    config.addHeaderVariable("$EXTMIN");
    config.addHeaderVariable("$EXTMAX");
  }
  DxfWriter.writeToStream(stream, doc, false, config);
  const dxf = repairDxf(parts.join(""), doc);
  return new TextEncoder().encode(isUnicode(doc) ? dxf : dxf.replace(NOT_ASCII, byNumber));
}
