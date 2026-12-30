import { elementsOfKind, isLiveElement, type BimElement, type PartInstance, type RunSegment, type Vec2 } from "@permitzip/bim-kernel";
import type { DiagramHints } from "@permitzip/bim-kernel";
import { PID_KIND, PID_RECORD, PID_VALUE } from "./ids";
import { namesIn, placeAt } from "./points";
import { fieldOf, recordsOn, valueOf, type Elements } from "./records";

/** One tag on a P&ID: its record, and the device it stands for when the model has one. */
export interface PlacedTag {
  readonly record: BimElement;
  readonly device: PartInstance | null;
  /** What prints: the device's own mark, else the tag the record was placed with. */
  readonly tag: string;
  /** Where its symbol sits now, a person's own move included (drawing mm, y up); null when its position doesn't read. */
  readonly at: Vec2 | null;
  /** Its position before that move. */
  readonly home: Vec2 | null;
}

/** One P&ID read from the model: its settings, its tags, and what doesn't match the model. */
export interface Pid {
  readonly name: string;
  readonly sheet: BimElement | undefined;
  readonly tags: readonly PlacedTag[];
  /** Construction stage id to the words that print beside work built in that stage. */
  readonly later: ReadonlyMap<string, string>;
  readonly quiet: boolean;
  /** Where the one symbol of this name sits: a record's id, else a tag. Null when none has the name, or several do. */
  symbolAt(name: string): Vec2 | null;
  /** Several symbols have this tag, so it can't say which one is meant. A record's id always can. */
  isShared(name: string): boolean;
  isClosed(device: BimElement): boolean;
  /** The pipe pieces that carry a line number. */
  pipesOf(line: string): readonly RunSegment[];
}

const list = (text: string): string[] => text.split(",").map((s) => s.trim()).filter(Boolean);
const listOr = (text: string, otherwise: string): string[] => (list(text).length > 0 ? list(text) : [otherwise]);

function grouped<T>(items: readonly T[], keysOf: (item: T) => readonly string[]): ReadonlyMap<string, readonly T[]> {
  const out = new Map<string, T[]>();
  for (const item of items) {
    for (const key of new Set(keysOf(item))) {
      if (key === "") continue;
      const group = out.get(key);
      if (group) group.push(item);
      else out.set(key, [item]);
    }
  }
  return out;
}

const PARTS_BY_MARK = new WeakMap<Elements, ReadonlyMap<string, readonly PartInstance[]>>();
function partsByMark(els: Elements): ReadonlyMap<string, readonly PartInstance[]> {
  const known = PARTS_BY_MARK.get(els) ?? grouped(elementsOfKind(els, "part").filter(isLiveElement), (p) => [p.mark]);
  PARTS_BY_MARK.set(els, known);
  return known;
}

/** The device a tag record is about: by element id, so a renamed device keeps its place, else by the one mark it was placed with. */
function deviceOf(els: Elements, record: BimElement): PartInstance | null {
  const of = fieldOf(record, "of");
  if (of !== "") {
    const el = els[of];
    return isLiveElement(el) && el.kind === "part" ? el : null;
  }
  const marked = partsByMark(els).get(fieldOf(record, "tag")) ?? [];
  return marked.length === 1 ? (marked[0] ?? null) : null;
}

export function readPid(els: Elements, name: string, pins: DiagramHints["pins"] = undefined): Pid {
  const sheet = recordsOn(els, PID_RECORD.sheet, name)[0];
  const positionKeys = listOr(fieldOf(sheet, "position_from"), PID_VALUE.normalPosition);
  const lineKeys = listOr(fieldOf(sheet, "line_from"), PID_VALUE.lineNumber);
  const tags = recordsOn(els, PID_RECORD.tag, name).map((record): PlacedTag => {
    const device = deviceOf(els, record);
    // A symbol's own position is a plain point: it can't lean on another symbol.
    const home = placeAt(fieldOf(record, "at"), () => null);
    const pin = pins?.[record.id] ?? (device ? pins?.[device.id] : undefined);
    return { record, device, tag: device?.mark || fieldOf(record, "tag"), home, at: home && pin ? { x: home.x + pin.dx, y: home.y + pin.dy } : home };
  });
  const byId = new Map<string, PlacedTag>(tags.map((t) => [t.record.id, t]));
  const byTag = grouped(tags, (t) => [fieldOf(t.record, "tag"), t.tag]);
  const symbolsNamed = (n: string): readonly PlacedTag[] => {
    const own = byId.get(n);
    return own ? [own] : (byTag.get(n) ?? []);
  };
  let pipes: ReadonlyMap<string, readonly RunSegment[]> | null = null;
  return {
    name,
    sheet,
    tags,
    later: new Map(fieldOf(sheet, "later").split(";").flatMap((pair) => {
      const at = pair.indexOf("=");
      return at > 0 ? [[pair.slice(0, at).trim(), pair.slice(at + 1).trim()] as const] : [];
    })),
    quiet: fieldOf(sheet, "missing") === "quiet",
    symbolAt(n) {
      const [only, another] = symbolsNamed(n);
      return only && !another ? only.at : null;
    },
    isShared: (n) => symbolsNamed(n).length > 1,
    isClosed: (device) => positionKeys.some((k) => /clos|^nc$/i.test(valueOf(device, k))),
    pipesOf(line) {
      pipes ??= grouped(elementsOfKind(els, "run_segment").filter(isLiveElement), (s) => lineKeys.map((k) => valueOf(s, k)));
      return pipes.get(line) ?? [];
    },
  };
}

/** The names a device may use for this P&ID: the P&ID's own, and the number its sheet has now, so a renumbered sheet keeps its devices. */
function namesOf(els: Elements, name: string): ReadonlySet<string> {
  const views = new Set(elementsOfKind(els, "view").filter((v) => isLiveElement(v) && v.props?.diagram?.kind === PID_KIND && v.props.diagram.hints?.systemScope === name).map((v) => v.id));
  const names = new Set([name]);
  for (const vp of elementsOfKind(els, "viewport")) {
    if (!isLiveElement(vp)) continue;
    const sheet = views.has(vp.viewId) ? els[vp.sheetId] : undefined;
    if (isLiveElement(sheet) && sheet.kind === "sheet") names.add(sheet.number);
  }
  return names;
}

export interface PidStatus {
  readonly pid: string;
  /** Devices in the model that name this P&ID and that nobody has placed on it or left out on purpose. */
  readonly notPlaced: readonly string[];
  /** Tags on the P&ID with no device in the model. */
  readonly notInModel: readonly string[];
  /** Tags that several devices in the model share, so the P&ID can't tell which one it shows. */
  readonly sharedTags: readonly string[];
  /** Line numbers on the P&ID that no pipe in the model carries. */
  readonly linesNotInModel: readonly string[];
  /** Symbols that a pipe or a note leans on and that aren't on the P&ID. */
  readonly missingSymbols: readonly string[];
  /** Names that a pipe or a note leans on and that several symbols on the P&ID share, so it follows none of them. */
  readonly sharedSymbols: readonly string[];
}

const sorted = (names: Iterable<string>): string[] => [...new Set(names)].sort();

/** What on a P&ID doesn't match the model now. Every list empty: they agree. */
export function pidStatus(els: Elements, name: string, pid: Pid = readPid(els, name)): PidStatus {
  const listedBy = listOr(fieldOf(pid.sheet, "listed_by"), PID_VALUE.drawnOn);
  const names = namesOf(els, name);
  const placed = new Set(pid.tags.map((t) => t.device?.id));
  const leftOut = new Set(list(fieldOf(pid.sheet, "left_out")));
  const shared = pid.tags.filter((t) => !t.device && fieldOf(t.record, "of") === "" && (partsByMark(els).get(t.tag)?.length ?? 0) > 1);
  const lines = recordsOn(els, PID_RECORD.line, name);
  const leaning = [...lines, ...recordsOn(els, PID_RECORD.markup, name)].flatMap((r) => ["path", "arrows", "dots", "label_at", "text_at"].flatMap((f) => namesIn(fieldOf(r, f))));
  for (const tag of pid.tags) leaning.push(...namesIn(fieldOf(tag.record, "bubble")));
  return {
    pid: name,
    notPlaced: sorted(elementsOfKind(els, "part").filter(isLiveElement).filter((p) => listedBy.some((k) => names.has(valueOf(p, k))) && !placed.has(p.id) && !leftOut.has(p.mark) && !shared.some((t) => t.tag === p.mark)).map((p) => p.mark || p.id)),
    notInModel: sorted(pid.tags.filter((t) => !t.device && !shared.includes(t)).map((t) => t.tag || t.record.id)),
    sharedTags: sorted(shared.map((t) => t.tag)),
    linesNotInModel: sorted(lines.map((r) => fieldOf(r, "line")).filter((line) => line !== "" && pid.pipesOf(line).length === 0)),
    missingSymbols: sorted(leaning.filter((n) => !pid.isShared(n) && pid.symbolAt(n) === null)),
    sharedSymbols: sorted(leaning.filter((n) => pid.isShared(n))),
  };
}

/** What the P&ID prints under itself, one line for each kind of mismatch; empty when it matches the model. */
export function statusLines(status: PidStatus): string[] {
  const line = (words: string, names: readonly string[]) => (names.length > 0 ? [`${words}: ${names.join(", ")}`] : []);
  return [
    ...line("IN THE MODEL FOR THIS P&ID, NOT PLACED YET", status.notPlaced),
    ...line("SEVERAL DEVICES SHARE THIS TAG", status.sharedTags),
    ...line("NO SYMBOL HERE FOR A LINE OR NOTE THAT FOLLOWS ONE", status.missingSymbols),
    ...line("SEVERAL SYMBOLS SHARE THIS NAME, SO NO LINE OR NOTE FOLLOWS IT", status.sharedSymbols),
  ];
}
