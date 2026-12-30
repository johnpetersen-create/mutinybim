import { asElementId, constructionStageIdOf, elementsOfKind, isLiveElement, nominalSizeText, oneLineItemsExtent, type BimElement, type DiagramPieceRef, type ElementId, type OneLineItem, type UnitSystem, type Vec2 } from "@permitzip/bim-kernel";
import type { DiagramGraphDef, DiagramLayoutRow, DiagramNode } from "@permitzip/bim-pack/runtime";
import { PID_KIND, PID_RECORD } from "./ids";
import { PidPen, type Align, type Direction } from "./pen";
import { pidStatus, readPid, statusLines, type Pid, type PlacedTag } from "./pid";
import { placeAt, splitPlace, words } from "./points";
import { fieldOf, recordsOn, valueOf, type Elements } from "./records";
import { isPidSymbol, symbolFor, type PidSymbol } from "./symbols";

/** Lettering heights, in symbol units. */
const TEXT = { head: 7.9, title: 7.6, normal: 6.9, small: 6.55, bubble: 5.5, loop: 5.2 } as const;
const ROW = 1.74;
/** Millimetres for one symbol unit when a sheet doesn't say: small lettering prints 4 mm tall. */
const UNIT_MM = 0.615;
/** How far a pump's circle reaches from its middle, in symbol units. */
const SYMBOL_REACH = 12;
const NOT_IN_MODEL = "NOT IN MODEL";

const styleOf = (record: BimElement): ReadonlySet<string> => new Set(words(fieldOf(record, "style")));
const alignOf = (text: string | undefined, otherwise: Align): Align => (text === "start" || text === "middle" || text === "end" ? text : otherwise);
const directionOf = (text: string): Direction => (text === "l" || text === "u" || text === "d" ? text : "r");
const heading = (a: Vec2, b: Vec2): Direction => (Math.abs(b.x - a.x) >= Math.abs(b.y - a.y) ? (b.x < a.x ? "l" : "r") : b.y > a.y ? "u" : "d");
const numberOr = (text: string | undefined, otherwise: number): number => (text !== undefined && text.trim() !== "" && Number.isFinite(Number(text)) ? Number(text) : otherwise);

/** Every place in a field; null when one of them names a symbol that isn't here, so nothing is drawn to the wrong spot. */
function placesOf(pid: Pid, record: BimElement, field: string): { readonly at: Vec2; readonly option: string }[] | null {
  const out: { at: Vec2; option: string }[] = [];
  for (const token of words(fieldOf(record, field))) {
    const { place, option } = splitPlace(token);
    const at = placeAt(place, pid.symbolAt);
    if (!at) return null;
    out.push({ at, option });
  }
  return out;
}
const pointsOf = (pid: Pid, record: BimElement, field: string): Vec2[] => (placesOf(pid, record, field) ?? []).map((p) => p.at);

/** The point `by` millimetres before `to`, coming from `from`. */
function shortOf(from: Vec2, to: Vec2, by: number): Vec2 {
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  return length <= by ? to : { x: to.x - ((to.x - from.x) * by) / length, y: to.y - ((to.y - from.y) * by) / length };
}

/** An instrument bubble. `shared` adds the square of a shared display, `panel` only the panel line. */
function bubble(pen: PidPen, at: Vec2, tag: string, style: ReadonlySet<string>, dashed: boolean): void {
  if (style.has("shared")) pen.shape(at, [[-14, -14], [14, -14], [14, 14], [-14, 14]], { dashed });
  pen.circle(at, 13, { fill: "mask", dashed });
  const cut = tag.indexOf("-");
  pen.text({ x: at.x, y: at.y + 2.3 * pen.unit }, cut < 0 ? tag : tag.slice(0, cut), TEXT.bubble, "middle", { bold: true });
  if (cut >= 0) pen.text({ x: at.x, y: at.y - 8.8 * pen.unit }, tag.slice(cut + 1), TEXT.loop, "middle");
  if (style.has("shared") || style.has("panel")) pen.polyline([{ x: at.x - 13 * pen.unit, y: at.y }, { x: at.x + 13 * pen.unit, y: at.y }]);
}

function rows(pen: PidPen, at: Vec2, lines: readonly string[], size: number, align: Align, look: { readonly bold?: boolean; readonly mask?: boolean } = {}): void {
  lines.forEach((text, i) => pen.text({ x: at.x, y: at.y - i * size * ROW * pen.unit }, text, size, align, look));
}

/** A pipe's label: `{line}` is its number, `{size}` the sizes modelled, and any other `{name}` a value its pipes carry. */
function lineLabel(pid: Pid, record: BimElement, units: UnitSystem | undefined): string {
  const line = fieldOf(record, "line");
  const pipes = pid.pipesOf(line);
  if (line !== "" && pipes.length === 0) return `${line} ${NOT_IN_MODEL}`;
  const said = (values: readonly string[]) => [...new Set(values.filter((v) => v !== ""))].join(" / ");
  return (fieldOf(record, "label") || "{size} {line}").replace(/\{([\w.]+)\}/g, (_all, name: string) => (name === "line" ? line : name === "size" ? said(pipes.map((p) => nominalSizeText(p.size, units))) : said(pipes.map((p) => valueOf(p, name))))).trim();
}

function drawLine(pen: PidPen, pid: Pid, record: BimElement, units: UnitSystem | undefined): void {
  const path = pointsOf(pid, record, "path");
  const weight = fieldOf(record, "pen");
  const later = fieldOf(record, "later") !== "";
  if (path.length > 1) pen.polyline(path, { weight: weight === "thin" || weight === "medium" || weight === "wide" ? weight : "heavy", ...(later ? { dashed: true } : {}) }, pen.under);
  for (const { at, option } of placesOf(pid, record, "arrows") ?? []) pen.arrow(at, directionOf(option));
  for (const at of pointsOf(pid, record, "dots")) pen.dot(at, 3);
  for (const { at, option } of placesOf(pid, record, "label_at") ?? []) pen.text(at, lineLabel(pid, record, units), TEXT.small, alignOf(option, "middle"));
}

function drawMarkup(pen: PidPen, pid: Pid, els: Elements, record: BimElement): void {
  const form = fieldOf(record, "form");
  const style = styleOf(record);
  const path = pointsOf(pid, record, "path");
  const [first, second] = path;
  const about = fieldOf(record, "of") === "" ? undefined : els[fieldOf(record, "of")];
  const mark = isLiveElement(about) && about.kind === "part" ? about.mark : NOT_IN_MODEL;
  const text = fieldOf(record, "text").replace(/\{tag\}/g, mark);
  const align: Align = style.has("end") ? "end" : style.has("middle") ? "middle" : "start";
  if (form === "signal" && path.length > 1) {
    const [from, middle] = path.slice(-2);
    // A signal that ends on a symbol's name stops at its edge, wherever somebody moves it.
    const to = from && middle && /^@[^,]+$/.test(words(fieldOf(record, "path")).at(-1) ?? "") ? shortOf(from, middle, SYMBOL_REACH * pen.unit) : middle;
    pen.polyline(to ? [...path.slice(0, -1), to] : path, { dashed: true }, pen.under);
    if (style.has("arrow") && from && to) {
      const way = heading(from, to);
      const back = 5 * pen.unit;
      // The point of the arrow, not its middle, ends the line.
      pen.arrow({ x: to.x + (way === "r" ? -back : way === "l" ? back : 0), y: to.y + (way === "u" ? -back : way === "d" ? back : 0) }, way);
    }
    if (style.has("dot") && first) pen.dot(first, 2.4);
  }
  if (form === "box" && first && second) pen.polyline([first, { x: second.x, y: first.y }, second, { x: first.x, y: second.y }, first], { weight: style.has("wide") ? "wide" : "medium", ...(style.has("dashed") ? { dashed: true } : {}) }, pen.under);
  if (form === "function" && first) bubble(pen, first, text, style, false);
  if (form === "interlock" && first) {
    const half = text.length > 4 ? 21 : 14;
    pen.shape(first, [[0, 13], [half, 0], [0, -13], [-half, 0]]);
    pen.text({ x: first.x, y: first.y - 2.9 * pen.unit }, text, TEXT.bubble, "middle", { bold: true });
  }
  if (form === "sheet_link" && first) {
    const left = style.has("left");
    pen.shape(first, left ? [[0, 0], [10, 11], [58, 11], [58, -11], [10, -11]] : [[0, 11], [48, 11], [58, 0], [48, -11], [0, -11]]);
    const number = isLiveElement(about) && about.kind === "sheet" ? about.number : fieldOf(record, "of") === "" ? text : "NO SHEET";
    pen.text({ x: first.x + (left ? 32 : 26) * pen.unit, y: first.y - 3.6 * pen.unit }, number, TEXT.normal, "middle", { bold: true });
  }
  if (form === "text" || form === "box") {
    const size = style.has("head") ? TEXT.head : style.has("title") ? TEXT.title : style.has("small") ? TEXT.small : TEXT.normal;
    for (const at of pointsOf(pid, record, "text_at")) rows(pen, at, text.split("|"), size, align, { bold: style.has("bold"), mask: style.has("mask") });
  }
}

/** A valve body and what tells its type apart. A closed valve is black. */
function drawValve(pen: PidPen, at: Vec2, symbol: PidSymbol, turn: number, closed: boolean, dashed: boolean): void {
  const [c, s] = [Math.cos(turn), Math.sin(turn)];
  const turned = (points: readonly (readonly [number, number])[]) => points.map(([x, y]) => [x * c - y * s, x * s + y * c] as const);
  const stroke = (points: readonly (readonly [number, number])[]) => pen.polyline(turned(points).map(([x, y]) => ({ x: at.x + x * pen.unit, y: at.y + y * pen.unit })), { dashed });
  const body = { dashed, ...(closed ? { fill: "black" as const } : {}) };
  if (symbol === "check") {
    pen.shape(at, turned([[-8, 5.5], [6, 0], [-8, -5.5]]), body);
    stroke([[6, 6.5], [6, -6.5]]);
    return;
  }
  pen.shape(at, turned([[-8, 5.5], [8, -5.5], [8, 5.5], [-8, -5.5]]), body);
  if (symbol === "plug") pen.dot(at, 2.4);
  if (symbol === "globe") pen.circle(at, 2.4, { fill: closed ? "black" : "mask" });
  // The body's cross shows through the ball, which tells it from a globe valve.
  if (symbol === "ball") pen.circle(at, 3.6, closed ? { fill: "black" } : {});
  if (symbol === "butterfly") {
    stroke([[-3.5, -5], [3.5, 5]]);
    pen.dot(at, 1.6);
  }
  if (symbol === "knife") {
    stroke([[0, 0], [0, 12]]);
    stroke([[-4, 12], [4, 12]]);
  }
  if (symbol === "sample") {
    stroke([[0, 0], [0, -9]]);
    stroke([[-4, -9], [4, -9]]);
  }
  if (symbol === "solenoid" || symbol === "motor_valve") {
    // The operator stands off the pipe, above a level valve and beside an upright one, with its letter upright.
    const upright = Math.abs(s) > 0.5;
    const away = (d: number): Vec2 => (upright ? { x: at.x + d * pen.unit, y: at.y } : { x: at.x, y: at.y + d * pen.unit });
    pen.polyline([at, away(11)], { dashed });
    pen.shape(away(17), [[-6, -6], [6, -6], [6, 6], [-6, 6]], { dashed });
    const letter = away(17);
    pen.text({ x: letter.x, y: letter.y - 3 * pen.unit }, symbol === "solenoid" ? "S" : "M", TEXT.bubble, "middle");
  }
}

function drawMachine(pen: PidPen, at: Vec2, symbol: PidSymbol, turn: number, dashed: boolean): boolean {
  if (symbol === "pump") {
    const [c, s] = [Math.cos(turn), Math.sin(turn)];
    pen.circle(at, 12, { fill: "mask", dashed });
    pen.shape(at, ([[-5, 6], [7, 0], [-5, -6]] as const).map(([x, y]) => [x * c - y * s, x * s + y * c] as const), { fill: "black", weight: "thin" });
    return true;
  }
  if (symbol === "blower") {
    const d = 7 * pen.unit;
    pen.circle(at, 13, { fill: "mask", dashed });
    pen.polyline([{ x: at.x - d, y: at.y - d }, { x: at.x + d, y: at.y + d }], { dashed });
    pen.polyline([{ x: at.x - d, y: at.y + d }, { x: at.x + d, y: at.y - d }], { dashed });
    pen.dot(at, 2.5);
    return true;
  }
  if (symbol === "fan") {
    pen.circle(at, 13, { fill: "mask", dashed });
    for (const side of [-1, 1]) pen.shape(at, Array.from({ length: 16 }, (_v, i) => [side * 5.5 + 5.5 * Math.cos((i * Math.PI) / 8), 2.6 * Math.sin((i * Math.PI) / 8)] as const), { fill: "black", weight: "thin" });
    return true;
  }
  if (symbol === "device") {
    pen.shape(at, [[-13, -9], [13, -9], [13, 9], [-13, 9]], { dashed });
    return true;
  }
  return symbol === "label";
}

function symbolOf(els: Elements, tag: PlacedTag): PidSymbol {
  const chosen = fieldOf(tag.record, "symbol");
  if (isPidSymbol(chosen)) return chosen;
  const type = tag.device ? els[tag.device.typeId] : undefined;
  return (isLiveElement(type) && type.kind === "part_type" ? symbolFor(type.definition.familyName) : null) ?? "device";
}

function drawTag(pen: PidPen, pid: Pid, els: Elements, tag: PlacedTag): void {
  const { record, device, at, home } = tag;
  if (!at || !home) return;
  const style = styleOf(record);
  const symbol = symbolOf(els, tag);
  const stage = device ? constructionStageIdOf(device) : null;
  const later = stage === null ? undefined : pid.later.get(stage);
  const missing = !device && !(pid.quiet && fieldOf(record, "of") === "");
  const dashed = later !== undefined || missing;
  const closed = device ? pid.isClosed(device) : style.has("closed");
  const turn = (numberOr(fieldOf(record, "turn"), 0) * Math.PI) / 180;
  const notes = [...(later ? [later] : []), ...(missing ? [NOT_IN_MODEL] : [])];

  if (symbol === "flow_meter" || symbol === "instrument") {
    const stated = placeAt(fieldOf(record, "bubble"), pid.symbolAt);
    // The bubble keeps its distance when somebody moves the symbol.
    const centre = stated ? { x: stated.x + at.x - home.x, y: stated.y + at.y - home.y } : at;
    if (stated) pen.polyline([at, centre], {}, pen.under);
    if (symbol === "flow_meter" && stated) {
      pen.shape(at, [[-14, 8.1], [14, 8.1], [14, -8.1], [-14, -8.1]], { dashed });
      pen.text({ x: at.x, y: at.y - 3.25 * pen.unit }, "M", 6.2, "middle");
    }
    bubble(pen, centre, tag.tag, style, dashed);
    rows(pen, { x: centre.x, y: centre.y - 22 * pen.unit }, notes, TEXT.small, "middle");
    return;
  }
  if (!drawMachine(pen, at, symbol, turn, dashed)) drawValve(pen, at, symbol, turn, closed, dashed);

  const [dx, dy, align, clear] = fieldOf(record, "label").split(",");
  const bold = symbol === "pump" || style.has("bold");
  const size = style.has("head") ? TEXT.head : bold ? TEXT.title : TEXT.small;
  const under = symbol === "pump" || symbol === "blower" || symbol === "fan" || symbol === "device" ? 24 : 19;
  const down = numberOr(dy, under * pen.unit);
  // A label above its symbol grows upward, so an extra row never lands on the symbol.
  const lift = down < 0 && symbol !== "label" ? notes.length * size * ROW * pen.unit : 0;
  rows(pen, { x: at.x + numberOr(dx, 0), y: at.y - down + lift }, [`${tag.tag}${closed ? " NC" : ""}${fieldOf(record, "suffix")}`, ...notes], size, alignOf(align, "middle"), { bold, mask: clear === "mask" });
}

const diagramNode = (record: BimElement, elementId: ElementId | null, name: string): DiagramNode => ({ id: record.id, elementId, kind: "pid", labelKind: "equipment", name, lines: [], levelId: null, service: "process", children: [] });

export const PID_GRAPH: DiagramGraphDef = {
  kind: PID_KIND,
  ui: { emptyMessage: "nothing is placed on this P&ID yet. Place tags, lines and notes on it with a script; the add-on's README shows how." },
  build(els, hints) {
    const pid = readPid(els, hints.systemScope ?? "", hints.pins);
    const others = [PID_RECORD.sheet, PID_RECORD.line, PID_RECORD.markup].flatMap((kind) => recordsOn(els, kind, pid.name));
    // An edit can make an unlisted part or pipe join this diagram. The status
    // also follows sheet numbers through their views and viewports.
    const reads = new Set(others.map((record) => record.id));
    for (const tag of pid.tags) {
      reads.add(tag.record.id);
      if (tag.device) reads.add(tag.device.typeId);
    }
    for (const el of elementsOfKind(els, "part", "run_segment", "view", "viewport", "sheet")) reads.add(el.id);
    return {
      // A tag with no device answers to its own record, so it can still be moved.
      roots: [...pid.tags.map((t) => diagramNode(t.record, t.device?.id ?? t.record.id, t.tag)), ...others.map((r) => diagramNode(r, null, fieldOf(r, "line") || r.id))],
      warnings: [],
      reads: [...reads].sort(),
    };
  },
};

const DRAWN_FROM_MODEL = "A P&ID is drawn from the model, so it has no drawing of its own to store.";

export const PID_LAYOUT: DiagramLayoutRow = {
  kind: PID_KIND,
  label: "P&ID",
  serviceSections: false,
  check: () => DRAWN_FROM_MODEL,
  layout: () => ({ refused: DRAWN_FROM_MODEL }),
  layoutGraph({ elements: els, hints, units }) {
    const pid = readPid(els, hints.systemScope ?? "", hints.pins);
    const scale = numberOr(fieldOf(pid.sheet, "unit"), UNIT_MM);
    const pen = new PidPen(scale > 0 ? scale : UNIT_MM);
    const pieces: Record<string, DiagramPieceRef> = {};
    const [width, height, margin] = fieldOf(pid.sheet, "paper").split(",").map((v) => numberOr(v, 0));
    if (pid.sheet && width && height && margin !== undefined) {
      // Specks at two corners of the paper. A viewport is placed by its drawing's middle, so without them a longer label would shift every symbol.
      pen.owner = pid.sheet.id;
      for (const [x, y] of [[margin, -margin], [width - margin - 1, margin - height]] as const) pen.polyline([{ x, y }, { x: x + 1, y }], { weight: "thin" }, pen.under);
    }
    for (const record of recordsOn(els, PID_RECORD.line, pid.name)) {
      pen.owner = record.id;
      drawLine(pen, pid, record, units);
      const pipes = pid.pipesOf(fieldOf(record, "line"));
      const first = pipes[0];
      if (first) pieces[record.id] = { elementId: first.id, elementIds: pipes.map((p) => p.id), name: fieldOf(record, "line") };
    }
    for (const record of recordsOn(els, PID_RECORD.markup, pid.name)) {
      pen.owner = record.id;
      drawMarkup(pen, pid, els, record);
    }
    for (const tag of pid.tags) {
      pen.owner = tag.record.id;
      drawTag(pen, pid, els, tag);
    }
    if (!pid.quiet) {
      const problems = statusLines(pidStatus(els, pid.name, pid));
      const drawn = oneLineItemsExtent([...pen.under, ...pen.over]);
      pen.owner = pid.sheet?.id ?? asElementId(`${pid.name}~status`);
      rows(pen, { x: drawn.min.x, y: drawn.min.y - 13 * pen.unit }, problems, TEXT.small, "start", { bold: true });
    }
    const items: OneLineItem[] = [...pen.under, ...pen.over];
    return {
      items,
      extent: items.length > 0 ? oneLineItemsExtent(items) : { min: { x: 0, y: 0 }, max: { x: 0, y: 0 } },
      nodes: pid.tags.flatMap((t) => (t.home ? [{ id: t.record.id, name: t.tag, center: t.home, depth: 0, kind: symbolOf(els, t) }] : [])),
      pieces,
    };
  },
};
