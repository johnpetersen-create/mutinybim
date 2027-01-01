import type { Vec2 } from "@permitzip/bim-kernel";
import type { PlanGraphic, SectionGraphic, SectionGraphicsContext } from "@permitzip/bim-pack/runtime";
import { logText, plainNumber, type LogUnit } from "./log";
import type { LogReadout } from "./readout";

/** Paper sizes, mm. */
const COLUMN = 5;
const TEXT = 1.8;
const LINE = 2.7;
const RULE = 24;
const LABEL_CHARS = 60;
/** Two columns nearer than this on paper can't both be read. */
const CROWDED = COLUMN + 4;
/** The log is a record laid over the drawing: nothing nearer hides it. */
const ON_TOP = -1;
const ON_LINE_MM = 1;

const STOPPED: Readonly<Record<string, string>> = { target_depth: "TARGET DEPTH", refusal: "REFUSAL", obstruction: "OBSTRUCTION", other: "OTHER REASON", not_recorded: "REASON NOT RECORDED" };

type Cut = Pick<SectionGraphicsContext, "cutStart" | "axis" | "look" | "depthMm" | "cutLengthMm" | "scale">;
export interface HoleOnCut { readonly id: string; readonly name: string; readonly placed: boolean; readonly position: Vec2 }
/** A hole a section shows: how far along the cut it stands, how far square from it, and the holes it hides. */
export interface SeenHole { readonly u: number; readonly offset: number; readonly behind: readonly Hidden[] }
interface Hidden { readonly name: string; readonly offset: number; readonly placed: boolean }

/**
 * The holes a section draws. One in front of the cut, beyond the view or past
 * either end of the cut isn't seen. Of holes that would print over each other the
 * nearest that can be placed is drawn, and it names the others.
 */
export function holesOnSection(holes: readonly HoleOnCut[], cut: Cut): ReadonlyMap<string, SeenHole> {
  const seen = holes.flatMap((hole) => {
    const from = { x: hole.position.x - cut.cutStart.x, y: hole.position.y - cut.cutStart.y };
    const u = from.x * cut.axis.x + from.y * cut.axis.y;
    const offset = from.x * cut.look.x + from.y * cut.look.y;
    return u < -ON_LINE_MM || u > (cut.cutLengthMm ?? Infinity) + ON_LINE_MM || offset < -ON_LINE_MM || offset > cut.depthMm + ON_LINE_MM ? [] : [{ hole, u, offset, behind: [] as Hidden[] }];
  }).sort((a, b) => Number(b.hole.placed) - Number(a.hole.placed) || a.offset - b.offset || (a.hole.id < b.hole.id ? -1 : 1));
  // A printed column can only overlap a column in the same or an adjacent
  // interval. If two qualify, preserve the earlier (nearer) representative.
  const spacing = CROWDED * cut.scale;
  const representatives = new Map<number, number>();
  const drawn: typeof seen = [];
  for (const next of seen) {
    const slot = Math.floor(next.u / spacing);
    let first = Infinity;
    for (const neighbour of [slot - 1, slot, slot + 1]) {
      const i = representatives.get(neighbour);
      if (i === undefined || i >= first) continue;
      const candidate = drawn[i];
      if (candidate && Math.abs(candidate.u - next.u) < spacing) first = i;
    }
    const front = drawn[first];
    if (front) front.behind.push({ name: next.hole.name, offset: next.offset, placed: next.hole.placed });
    else {
      representatives.set(slot, drawn.length);
      drawn.push(next);
    }
  }
  return new Map(drawn.map(({ hole, u, offset, behind }) => [hole.id, { u, offset, behind }]));
}

const shorten = (text: string): string => (text.length > LABEL_CHARS ? `${text.slice(0, LABEL_CHARS - 1).trimEnd()}…` : text);

interface Label { readonly z: number; readonly text: string; readonly bold?: boolean }

/** Labels down one side, each at its own height unless the one above is in the way, with a leader back to the height it speaks for. */
function labels(items: readonly Label[], edge: number, side: 1 | -1, scale: number, out: PlanGraphic[]): number {
  const x = edge + side * 3 * scale;
  let last = Infinity;
  for (const item of [...items].sort((a, b) => b.z - a.z)) {
    const z = Math.min(item.z, last - LINE * scale);
    last = z;
    out.push({ form: "line", a: { x: edge, y: item.z }, b: { x: x - side * 0.5 * scale, y: z }, pen: "thin" });
    out.push({ form: "text", at: { x, y: z - (TEXT / 2) * scale }, text: item.text, heightMm: TEXT, rotationDeg: 0, anchor: side === 1 ? "start" : "end", ...(item.bold ? { bold: true } : {}) });
  }
  return last;
}

/** Lines of text centred on the hole, stacked up from `z` or down from it, closed by a rule. The rule also keeps them inside a crop fitted to the linework. */
function stack(lines: readonly string[], u: number, z: number, way: 1 | -1, scale: number, out: PlanGraphic[], bold?: number): void {
  lines.forEach((text, i) => out.push({
    form: "text", at: { x: u, y: z + way * (i + (way === 1 ? 0.5 : 1.2)) * LINE * scale }, text, heightMm: TEXT, rotationDeg: 0, anchor: "middle", ...(i === bold ? { bold: true } : {}),
  }));
  const end = z + way * (lines.length + (way === 1 ? 0.5 : 0.7)) * LINE * scale;
  out.push({ form: "line", a: { x: u - (RULE / 2) * scale, y: end }, b: { x: u + (RULE / 2) * scale, y: end }, pen: "thin" });
}

function wrapped(text: string): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    if (line && line.length + word.length > LABEL_CHARS) { lines.push(line); line = ""; }
    line = line ? `${line} ${word}` : word;
  }
  return [...lines, line];
}

function coverText(mm: number, unit: LogUnit): string {
  const size = logText(Math.abs(mm), unit);
  return mm >= 0 || size === logText(0, unit) ? `COVER ${size}` : `${size} ABOVE PROPOSED GRADE`;
}

/** One hole as a vertical log at its own place along the cut. `noteZ`: where a hole that can't be placed says so. */
export function boringSection(b: LogReadout, seen: SeenHole, scale: number, noteZ: number): readonly SectionGraphic[] {
  const { u } = seen;
  const s = scale;
  const place = (graphics: readonly PlanGraphic[]): SectionGraphic[] => graphics.map((graphic) => ({ graphic, depthMm: ON_TOP }));
  const [deep, high] = [b.depthUnit, b.collar.unit];
  const offsetText = (mm: number) => (mm <= ON_LINE_MM ? "ON THE SECTION LINE" : `OFFSET ${logText(mm, deep)} FROM SECTION LINE`);
  // Read from the top down.
  const head = [offsetText(seen.offset), ...seen.behind.map((h) => `${h.name} STANDS ${h.offset < seen.offset ? "IN FRONT OF" : "BEHIND"} IT, NOT DRAWN${h.placed ? "" : " (ITS ELEVATIONS CAN'T BE COMPARED)"}. ${offsetText(h.offset)}`)];
  const graphics: PlanGraphic[] = [];

  if (b.overlay.status === "blocked") {
    stack([`${b.name} NOT DRAWN`, ...head, ...wrapped(b.overlay.reason)], u, noteZ, -1, s, graphics, 0);
    return place(graphics);
  }

  const { elevationsIn, collarElevationMm } = b.overlay;
  const top = b.intervals[0]?.topModelZMm ?? null;
  const end = b.intervals.at(-1)?.bottomModelZMm ?? null;
  if (top === null || end === null) return [];
  const half = (COLUMN / 2) * s;
  const [left, right] = [u - half, u + half];
  const across = (z: number, reach = 0): PlanGraphic => ({ form: "line", a: { x: left - reach, y: z }, b: { x: right + reach, y: z }, pen: "medium" });
  const rightLabels: Label[] = [];
  const leftLabels: Label[] = [];

  for (const i of b.intervals) {
    const z0 = i.topModelZMm;
    const z1 = i.bottomModelZMm;
    if (z0 === null || z1 === null) continue;
    const middle = (z0 + z1) / 2;
    const dash = i.kind === "gap" ? { dash: "dashed" } : {};
    if (i.kind === "layer") graphics.push({ form: "polyline", closed: true, pen: "none", fill: "#ffffff", points: [{ x: left, y: z0 }, { x: right, y: z0 }, { x: right, y: z1 }, { x: left, y: z1 }] });
    graphics.push({ form: "line", a: { x: left, y: z0 }, b: { x: left, y: z1 }, pen: "medium", ...dash }, { form: "line", a: { x: right, y: z0 }, b: { x: right, y: z1 }, pen: "medium", ...dash });
    rightLabels.push({ z: middle, text: i.kind === "layer" ? shorten(i.code ? `${i.code}: ${i.description}` : i.description) : "NOT LOGGED" });
  }
  // Every end of a logged layer is a solid line. Only where two layers meet is it a contact, and it reaches past the column.
  const met = new Set(b.contacts.map((c) => c.depth));
  for (const i of b.intervals) if (i.topModelZMm !== null) graphics.push(across(i.topModelZMm, met.has(i.top) ? 1.5 * s : 0));
  graphics.push(across(end));
  for (const c of b.contacts) {
    if (c.modelZMm === null || c.elevationMm === null) continue;
    rightLabels.push({ z: c.modelZMm, bold: true, text: [`${b.name} CONTACT ${logText(c.elevationMm, high)}`, ...(c.coverMm === null ? [] : [coverText(c.coverMm, deep)])].join(", ") });
  }
  const dry: string[] = [];
  for (const w of b.water) {
    if (w.modelZMm === null || w.depth === null) {
      dry.push(`NO WATER SEEN ${w.date}, ${shorten(w.method)}`);
      continue;
    }
    const t = 0.9 * s;
    graphics.push({ form: "polyline", closed: true, pen: "thin", points: [{ x: left - t * 0.2, y: w.modelZMm }, { x: left - t * 2.2, y: w.modelZMm + t * 0.8 }, { x: left - t * 2.2, y: w.modelZMm - t * 0.8 }] });
    leftLabels.push({ z: w.modelZMm, text: `${b.name} WATER ${plainNumber(w.depth)} ${deep} DEEP, ${w.date}, ${shorten(w.method)}` });
  }

  const overhead: string[] = [];
  const grade = b.grade.status === "read" ? b.grade.elevationMm - collarElevationMm + top : null;
  if (grade !== null && b.grade.status === "read") {
    graphics.push({ form: "line", a: { x: left - 3 * s, y: grade }, b: { x: right + 3 * s, y: grade }, pen: "wide" });
    const words = `PROPOSED GRADE ${logText(b.grade.elevationMm, high)}`;
    if (grade < top) leftLabels.push({ z: grade, text: words });
    else overhead.push(words);
    if (grade > top) graphics.push({ form: "line", a: { x: u, y: top }, b: { x: u, y: grade }, pen: "thin", dash: "dotted" });
  }
  const lowest = Math.min(end, labels(rightLabels, right, 1, s, graphics), labels(leftLabels, left, -1, s, graphics));
  const title = [...overhead, `COLLAR ${logText(collarElevationMm, high)} ${elevationsIn === "project" ? "PROJECT ELEVATION" : elevationsIn}`, ...[...head].reverse(), b.name];
  stack(title, u, Math.max(top, grade ?? top), 1, s, graphics, title.length - 1);
  stack([
    `END OF HOLE ${plainNumber(b.totalDepth)} ${deep}: ${STOPPED[b.stopped.reason] ?? b.stopped.reason.replace(/_/g, " ").toUpperCase()}`, ...dry,
    ...(b.grade.status === "read" ? [] : wrapped(`COVER NOT KNOWN. ${b.grade.reason}`)),
  ], u, lowest, -1, s, graphics);
  return place(graphics);
}
