// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import {
  asElementId, draftElements, finish, guard, recordsOfKinds, refuse, TrackedReader,
  type BimElement, type ElementId, type ElementKindItem, type ElementKindValue, type PackParameter, type PackParameterSet, type ParamValue,
} from "@permitzip/bim-kernel";
import type { PackClass, PackCommandDef } from "@permitzip/bim-pack/runtime";

/**
 * Water, air, vapor and thermal control as records about elements that are
 * already in the model, in the way a control point is a record about a sensor.
 *
 *   architecture.barrier_piece  an element, one layer of a wall, roof or floor, or some bodies of a part, and what it keeps out
 *   architecture.barrier_lap    two pieces, which one goes over, and the lap length somebody requires (with who says so)
 *   architecture.barrier_end    how some edges of a piece stop: sealed to something, turned into a reglet, open to drain
 *
 * No record has a shape. The flashing, the wall and the frame keep the one
 * body they have, so sections, details and quantities need nothing new, and
 * every length a check compares is measured from those bodies (`solve.ts`).
 */

export const BARRIER_PIECE_KIND = "architecture.barrier_piece";
export const BARRIER_LAP_KIND = "architecture.barrier_lap";
export const BARRIER_END_KIND = "architecture.barrier_end";
export const BARRIER_KINDS = [BARRIER_PIECE_KIND, BARRIER_LAP_KIND, BARRIER_END_KIND] as const;
export const STATE_BARRIERS = "architecture.state_barriers";

export const BARRIER_CONTROLS = ["water", "air", "vapor", "thermal"] as const;
export type BarrierControl = (typeof BARRIER_CONTROLS)[number];

export const BARRIER_BONDS = ["adhered", "welded", "sealed", "fastened", "loose"] as const;
export type BarrierBond = (typeof BARRIER_BONDS)[number];
/** Bonds that stop air and standing water by themselves. */
export const SEALING_BONDS: ReadonlySet<string> = new Set(["adhered", "welded", "sealed"]);

export const BARRIER_ENDS = ["sealed", "welded", "termination_bar", "reglet", "under_cap", "end_dam", "continuous", "drip_edge", "open_to_drain"] as const;
export type BarrierEndKind = (typeof BARRIER_ENDS)[number];
/** Ends that are only an end if they reach something, so they name it. */
export const ENDS_THAT_REACH: ReadonlySet<string> = new Set(["sealed", "welded", "under_cap", "continuous"]);
/** Ends that let water out. Facing uphill they let it in. */
export const OPEN_ENDS: ReadonlySet<string> = new Set(["drip_edge", "open_to_drain"]);

export const BARRIER_EDGES = ["top", "bottom", "start", "end", "out", "in", "north", "south", "east", "west"] as const;
export type BarrierEdge = (typeof BARRIER_EDGES)[number];

const key = (name: string): string => `architecture.barrier_${name}`;
export const PIECE = { name: key("name"), element: key("element"), layer: key("layer"), body: key("body"), controls: key("controls"), substrate: key("substrate") } as const;
export const LAP = {
  over: key("over"), under: key("under"), required: key("required_lap"), basis: key("required_by"), bond: key("bond"),
  foldedBack: key("folded_back"), compatible: key("compatible"), compatibleBasis: key("compatible_by"),
} as const;
export const END = { piece: key("piece"), edges: key("edges"), opening: key("at_opening"), how: key("end"), to: key("end_to"), basis: key("end_by") } as const;

const text = (k: string, label: string, classes: readonly string[], description: string, maxLength = 200): PackParameter =>
  ({ key: k, label, classes: [...classes], valueType: "text", maxLength, group: "Barrier", description });

const BARRIER_END_CLASS = "arch.barrier_end";
const BARRIER_LAP_CLASS = "arch.barrier_lap";
const BARRIER_PIECE_CLASS = "arch.barrier_piece";
/** The values a person edits. Which element a record is about is a reference, set by script, and nobody types an id into a cell. */
export const BARRIER_PARAMETER_SET: PackParameterSet = {
  id: "architecture.barriers",
  label: "Water, air, vapor and thermal control",
  parameters: [
    text(PIECE.name, "Barrier piece", [BARRIER_PIECE_CLASS], "What the piece is called (Sill pan, Head flashing).", 80),
    text(PIECE.controls, "Controls", [BARRIER_PIECE_CLASS], "What it keeps out or in: water, air, vapor, thermal, with a space between them.", 40),
    { key: LAP.required, label: "Required lap", classes: [BARRIER_LAP_CLASS], valueType: "quantity", kind: "length", unit: "mm", group: "Barrier", description: "The shortest lap somebody requires. The lap itself is measured from the two pieces." },
    text(LAP.basis, "Lap required by", [BARRIER_LAP_CLASS], "Where the required lap comes from (a product data sheet, a detail, a code section)."),
    { key: LAP.bond, label: "Bond", classes: [BARRIER_LAP_CLASS], valueType: "choice", choices: [...BARRIER_BONDS], group: "Barrier", description: "How the lap is held. A loose or fastened lap sheds water but does not stop air." },
    { key: LAP.foldedBack, label: "Folded back, closed later", classes: [BARRIER_LAP_CLASS], valueType: "boolean", group: "Barrier", description: "The upper piece is left loose and laid down after the lower one is in, as a wall sheet is over a head flashing." },
    { key: LAP.compatible, label: "Materials compatible", classes: [BARRIER_LAP_CLASS], valueType: "boolean", group: "Barrier", description: "Whether the two materials may touch, as somebody states it. Never worked out." },
    text(LAP.compatibleBasis, "Compatibility stated by", [BARRIER_LAP_CLASS], "Where that comes from (a compatibility chart, a letter)."),
    text(END.edges, "Edges", [BARRIER_END_CLASS], `The edges it is about, with a space between them: ${BARRIER_EDGES.join(", ")}.`, 80),
    { key: END.how, label: "Edge ends", classes: [BARRIER_END_CLASS], valueType: "choice", choices: [...BARRIER_ENDS], group: "Barrier", description: "How the edge stops." },
    text(END.basis, "End detail by", [BARRIER_END_CLASS], "Where the end detail comes from."),
  ],
};

const barrierClass = (id: string, kind: string, label: string, description: string): PackClass => ({ id, label, discipline: "architecture", recognize: { elementKinds: [kind] }, description });
export const BARRIER_CLASSES: readonly PackClass[] = [
  barrierClass(BARRIER_PIECE_CLASS, BARRIER_PIECE_KIND, "Barrier pieces", "An element, a layer of one or some bodies of a part that keeps water, air, vapor or heat out or in"),
  barrierClass(BARRIER_LAP_CLASS, BARRIER_LAP_KIND, "Barrier laps", "Which of two barrier pieces goes over the other, the lap required and how it is held"),
  barrierClass(BARRIER_END_CLASS, BARRIER_END_KIND, "Barrier edge ends", "How some edges of a barrier piece stop"),
];

export interface BarrierPiece {
  readonly id: string;
  readonly name: string;
  readonly elementId: string;
  /** A material id, or the layer's number from the outside or the top. */
  readonly layer?: string;
  readonly bodies: readonly string[];
  readonly controls: readonly string[];
  readonly substrateId?: string;
}
export interface BarrierLap {
  readonly id: string;
  readonly over: string;
  readonly under: string;
  readonly requiredMm: number | null;
  readonly basis: string;
  readonly bond: string;
  readonly foldedBack: boolean;
  readonly compatible: boolean | null;
  readonly compatibleBasis: string;
}
export interface BarrierEnd {
  readonly id: string;
  readonly piece: string;
  readonly edges: readonly string[];
  readonly openingId?: string;
  readonly how: string;
  readonly to?: string;
  readonly basis: string;
}

type Elements = Readonly<Record<string, BimElement>>;
type Values = Readonly<Record<string, unknown>>;

const valuesOf = (el: object): Values => {
  const v: unknown = "values" in el ? el.values : undefined;
  return typeof v === "object" && v !== null ? { ...v } : {};
};
const reader = (el: object) => {
  const v = valuesOf(el);
  const str = (k: string): string => {
    const x = v[k];
    return typeof x === "string" ? x.trim() : "";
  };
  return {
    id: "id" in el && typeof el.id === "string" ? el.id : "",
    str,
    list: (k: string): string[] => str(k).split(/\s+/).filter(Boolean),
    num: (k: string): number | null => {
      const x = v[k];
      return typeof x === "number" && Number.isFinite(x) ? x : null;
    },
    flag: (k: string): boolean | null => {
      const x = v[k];
      return typeof x === "boolean" ? x : null;
    },
  };
};

/** One stored piece, or null when it names no element. Words this release doesn't know are kept. */
export function readBarrierPiece(el: object): BarrierPiece | null {
  const r = reader(el);
  const elementId = r.str(PIECE.element);
  if (!r.id || !elementId) return null;
  const layer = r.str(PIECE.layer), substrateId = r.str(PIECE.substrate);
  return { id: r.id, name: r.str(PIECE.name), elementId, bodies: r.list(PIECE.body), controls: r.list(PIECE.controls), ...(layer ? { layer } : {}), ...(substrateId ? { substrateId } : {}) };
}

export function readBarrierLap(el: object): BarrierLap | null {
  const r = reader(el);
  const [over, under] = [r.str(LAP.over), r.str(LAP.under)];
  if (!r.id || !over || !under) return null;
  return {
    id: r.id, over, under, requiredMm: r.num(LAP.required), basis: r.str(LAP.basis), bond: r.str(LAP.bond),
    foldedBack: r.flag(LAP.foldedBack) === true, compatible: r.flag(LAP.compatible), compatibleBasis: r.str(LAP.compatibleBasis),
  };
}

export function readBarrierEnd(el: object): BarrierEnd | null {
  const r = reader(el);
  const [piece, how] = [r.str(END.piece), r.str(END.how)];
  if (!r.id || !piece || !how) return null;
  const openingId = r.str(END.opening), to = r.str(END.to);
  return { id: r.id, piece, how, edges: r.list(END.edges), basis: r.str(END.basis), ...(openingId ? { openingId } : {}), ...(to ? { to } : {}) };
}

/** Every whole record, in id order. */
export function readBarriers(elements: Elements): { readonly pieces: readonly BarrierPiece[]; readonly laps: readonly BarrierLap[]; readonly ends: readonly BarrierEnd[] } {
  const all = <T extends { readonly id: string }>(kind: string, read: (el: object) => T | null): T[] =>
    recordsOfKinds(elements, [kind]).flatMap((el) => read(el) ?? []).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { pieces: all(BARRIER_PIECE_KIND, readBarrierPiece), laps: all(BARRIER_LAP_KIND, readBarrierLap), ends: all(BARRIER_END_KIND, readBarrierEnd) };
}

/** Which kinds of element have layers a piece can name. */
const LAYERED: ReadonlySet<string> = new Set(["wall", "slab", "architecture.roof"]);

function wordsProblem(what: string, words: readonly string[], known: readonly string[]): string | null {
  const odd = words.find((w) => !known.includes(w));
  if (words.length === 0) return `${what} needs at least one of ${known.join(", ")}`;
  return odd === undefined ? null : `"${odd}" is not one of ${what}: ${known.join(", ")}`;
}

function pieceProblem(p: BarrierPiece | null, elements: Elements): string | null {
  if (!p) return "A barrier piece needs the element it is";
  const el = elements[p.elementId];
  if (!el) return `${p.elementId} is not in this model. Name a wall, roof, floor, sweep or placed part`;
  if ((BARRIER_KINDS as readonly string[]).includes(el.kind)) return `${p.elementId} is a barrier record. Name the element it is about`;
  if (p.layer !== undefined && !LAYERED.has(el.kind)) return `Only a wall, a floor or a roof has layers to name. ${p.elementId} is a ${el.kind.replace(/^.*\./, "").replaceAll("_", " ")}`;
  if (p.bodies.length > 0 && el.kind !== "part") return `Only a placed part has bodies to name. For a wall, a floor or a roof, name its layer`;
  if (p.substrateId !== undefined && !elements[p.substrateId]) return `${p.substrateId}, the element it is put on, is not in this model`;
  return wordsProblem("What a piece controls", p.controls, BARRIER_CONTROLS);
}

const isPiece = (elements: Elements, id: string): boolean => elements[id]?.kind === (BARRIER_PIECE_KIND as string);

function lapProblem(l: BarrierLap | null, elements: Elements): string | null {
  if (!l) return "A lap needs the piece that goes over and the piece under it";
  const missing = [l.over, l.under].find((id) => !isPiece(elements, id));
  if (missing !== undefined) return `${missing} is not a barrier piece in this model. Make one with barriers.piece and pass its id`;
  if (l.over === l.under) return "A piece can't lap itself";
  if (l.requiredMm !== null && !(l.requiredMm > 0)) return "The required lap is a length above 0";
  if (l.requiredMm !== null && !l.basis) return "Say where the required lap comes from (a data sheet, a detail, a code section)";
  if (l.bond && !(BARRIER_BONDS as readonly string[]).includes(l.bond)) return `The bond is one of ${BARRIER_BONDS.join(", ")}`;
  if (l.compatible !== null && !l.compatibleBasis) return "Say who states whether the two materials are compatible";
  return null;
}

/** Two records about one pair of pieces: the same lap twice, or one that says the opposite. */
function lapStatedAlready(l: BarrierLap, laps: readonly BarrierLap[]): string | null {
  const other = laps.find((o) => o.id !== l.id && [o.over, o.under].sort().join("\n") === [l.over, l.under].sort().join("\n"));
  if (!other) return null;
  return other.over === l.over ? `${other.id} already states this lap. Change that one` : `${other.id} says the other piece goes over. If each is over in a different place, make each place its own piece`;
}

function endProblem(e: BarrierEnd | null, elements: Elements): string | null {
  if (!e) return "An edge end needs the piece and how its edge stops";
  if (!isPiece(elements, e.piece)) return `${e.piece} is not a barrier piece in this model. Make one with barriers.piece and pass its id`;
  const edges = wordsProblem("The edges", e.edges, BARRIER_EDGES);
  if (edges) return edges;
  if (!(BARRIER_ENDS as readonly string[]).includes(e.how)) return `An edge ends as one of ${BARRIER_ENDS.join(", ")}`;
  if (ENDS_THAT_REACH.has(e.how) && !e.to) return `Name what the edge is ${e.how === "under_cap" ? "under" : e.how === "continuous" ? "continuous with" : `${e.how} to`} (a piece or an element), so the check can measure whether it gets there`;
  if (e.to !== undefined && !elements[e.to]) return `${e.to} is not in this model`;
  if (e.openingId !== undefined && elements[e.openingId]?.kind !== "opening") return `${e.openingId} is not a door, a window or an opening in this model`;
  return null;
}

function recordProblem(el: BimElement, elements: Elements): string | null {
  switch (el.kind as string) {
    case BARRIER_PIECE_KIND: return pieceProblem(readBarrierPiece(el), elements);
    case BARRIER_LAP_KIND: return lapProblem(readBarrierLap(el), elements);
    default: return endProblem(readBarrierEnd(el), elements);
  }
}

const TEXT_LIMIT: ReadonlyMap<string, number> = new Map(BARRIER_PARAMETER_SET.parameters.flatMap((p) => (p.maxLength ? [[p.key, p.maxLength] as const] : [])));

function validateValues(el: BimElement, incoming: Readonly<Record<string, ParamValue | null>>, elements: Elements): string | null {
  for (const [k, v] of Object.entries(incoming)) {
    const max = TEXT_LIMIT.get(k);
    if (max !== undefined && typeof v === "string" && v.length > max) return `Keep that to ${max} characters`;
  }
  const values: Record<string, unknown> = { ...valuesOf(el) };
  for (const [k, v] of Object.entries(incoming)) {
    if (v === null) delete values[k];
    else values[k] = v;
  }
  const next: object = { ...el, values };
  const changed = next as BimElement; // an add-on's kind: the kernel stores it without naming it
  const lap = readBarrierLap(changed);
  return recordProblem(changed, elements) ?? (lap ? lapStatedAlready(lap, readBarriers(elements).laps) : null);
}

const labels: ReadonlyMap<string, string> = new Map(BARRIER_PARAMETER_SET.parameters.map((p) => [p.key, p.label]));
const listed = (k: string, label = labels.get(k) ?? k): ElementKindValue => ({ key: k, label, unit: k === LAP.required ? "mm" : "", authored: true });
const refs = (el: object, keys: readonly string[]): string[] => keys.map((k) => reader(el).str(k)).filter(Boolean);

function row(kind: string, label: string, about: readonly string[], values: readonly ElementKindValue[], whole: (el: object) => boolean, words: (el: object) => string | null): ElementKindItem {
  return {
    kind, label, nature: "record", upgrade: { newForOlderPeers: true }, play: false, values,
    read: (record) => (whole(record) ? { ok: true } : { ok: false, reason: `This ${label.toLowerCase()} doesn't say what it is about.` }),
    tagText: words,
    describes: (el) => refs(el, about),
    validateValues,
  };
}

export const BARRIER_KIND_ROWS: readonly ElementKindItem[] = [
  row(BARRIER_PIECE_KIND, "Barrier piece", [PIECE.element, PIECE.substrate],
    [listed(PIECE.name), listed(PIECE.controls), listed(PIECE.element, "Element"), listed(PIECE.layer, "Layer"), listed(PIECE.body, "Bodies"), listed(PIECE.substrate, "Put on")],
    (el) => readBarrierPiece(el) !== null, (el) => { const p = readBarrierPiece(el); return p ? p.name || p.id : null; }),
  row(BARRIER_LAP_KIND, "Barrier lap", [LAP.over, LAP.under],
    [listed(LAP.required), listed(LAP.over, "Goes over"), listed(LAP.under, "Goes under"), ...[LAP.basis, LAP.bond, LAP.foldedBack, LAP.compatible, LAP.compatibleBasis].map((k) => listed(k))],
    (el) => readBarrierLap(el) !== null, (el) => { const l = readBarrierLap(el); return l ? `${l.over} over ${l.under}` : null; }),
  row(BARRIER_END_KIND, "Barrier edge end", [END.piece, END.to, END.opening],
    [listed(END.how), listed(END.edges), listed(END.piece, "Piece"), listed(END.opening, "At opening"), listed(END.to, "Ends at"), listed(END.basis)],
    (el) => readBarrierEnd(el) !== null, (el) => { const e = readBarrierEnd(el); return e ? `${e.edges.join(", ")} ${e.how.replaceAll("_", " ")}` : null; }),
];

const id = z.string().trim().min(1).max(120);
const words = (max: number) => z.string().trim().min(1).max(max);
const bodyId = z.string().regex(/^\S{1,80}$/, "a body id has no spaces");
export const barrierPieceSchema = z.strictObject({
  id, element: id, layer: words(120).optional(), body: z.array(bodyId).min(1).max(12).optional(),
  controls: z.array(z.enum(BARRIER_CONTROLS)).min(1).max(4), substrate: id.optional(), name: words(80).optional(),
});
export const barrierLapSchema = z.strictObject({
  id, over: id, under: id, requiredMm: z.number().positive().max(10_000).optional(), basis: words(200).optional(), bond: z.enum(BARRIER_BONDS).optional(),
  foldedBack: z.boolean().optional(), compatible: z.boolean().optional(), compatibleBasis: words(200).optional(),
});
export const barrierEndSchema = z.strictObject({
  id, piece: id, edges: z.array(z.enum(BARRIER_EDGES)).min(1).max(BARRIER_EDGES.length), opening: id.optional(), end: z.enum(BARRIER_ENDS), to: id.optional(), basis: words(200).optional(),
});
const LIST = 500;
const commandSchema = z.strictObject({
  type: z.literal(STATE_BARRIERS),
  pieces: z.array(barrierPieceSchema).max(LIST).optional(),
  laps: z.array(barrierLapSchema).max(LIST).optional(),
  ends: z.array(barrierEndSchema).max(LIST).optional(),
});
export type StateBarriers = z.infer<typeof commandSchema>;

/** Only what was given, so an absent value stays absent and is reported as not stated. */
function given(values: Readonly<Record<string, ParamValue | undefined>>): Record<string, ParamValue> {
  const out: Record<string, ParamValue> = {};
  for (const [k, v] of Object.entries(values)) if (v !== undefined) out[k] = v;
  return out;
}

/** Each new record: its id, its kind, the element or piece whose level and discipline it shares, and its values. */
function newRecords(c: StateBarriers): { id: string; kind: string; about: string; values: Record<string, ParamValue> }[] {
  return [
    ...(c.pieces ?? []).map((p) => ({
      id: p.id, kind: BARRIER_PIECE_KIND, about: p.element,
      values: given({ [PIECE.element]: p.element, [PIECE.layer]: p.layer, [PIECE.body]: p.body?.join(" "), [PIECE.controls]: [...new Set(p.controls)].join(" "), [PIECE.substrate]: p.substrate, [PIECE.name]: p.name }),
    })),
    ...(c.laps ?? []).map((l) => ({
      id: l.id, kind: BARRIER_LAP_KIND, about: l.over,
      values: given({
        [LAP.over]: l.over, [LAP.under]: l.under, [LAP.required]: l.requiredMm, [LAP.basis]: l.basis, [LAP.bond]: l.bond,
        [LAP.foldedBack]: l.foldedBack, [LAP.compatible]: l.compatible, [LAP.compatibleBasis]: l.compatibleBasis,
      }),
    })),
    ...(c.ends ?? []).map((e) => ({
      id: e.id, kind: BARRIER_END_KIND, about: e.piece,
      values: given({ [END.piece]: e.piece, [END.edges]: [...new Set(e.edges)].join(" "), [END.opening]: e.opening, [END.how]: e.end, [END.to]: e.to, [END.basis]: e.basis }),
    })),
  ];
}

export const STATE_BARRIERS_COMMAND: PackCommandDef = {
  type: STATE_BARRIERS,
  schema: commandSchema,
  execute(model, command) {
    return guard(() => {
      const parsed = commandSchema.safeParse(command);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        refuse("invalid_value", `${STATE_BARRIERS}: ${issue ? `${issue.path.join(".")}: ${issue.message}` : "name the pieces, laps or edge ends to state"}`);
      }
      const records = newRecords(parsed.data);
      if (records.length === 0) refuse("invalid_value", "Name at least one piece, lap or edge end.");
      const tracked = new TrackedReader(model);
      const working = draftElements(model.elements);
      const ids: ElementId[] = [];
      const stated = [...readBarriers(model.elements).laps];
      // In order: a lap can name a piece this same command makes.
      for (const r of records) {
        const recordId = asElementId(r.id);
        if (working[recordId]) refuse("already_exists", `${r.id} already exists. Choose another id`, [recordId]);
        const about = working[r.about] ?? tracked.get(asElementId(r.about));
        for (const other of Object.values(r.values)) if (typeof other === "string" && model.elements[other]) tracked.find(asElementId(other));
        const record: object = { id: recordId, kind: r.kind, version: 0, authoredRev: {}, partition: about.partition, values: r.values };
        const el = record as BimElement; // the kernel stores an add-on's kind without naming it
        const lap = readBarrierLap(el);
        const why = recordProblem(el, working) ?? (lap ? lapStatedAlready(lap, stated) : null);
        if (why) refuse("invalid_value", why, model.elements[r.about] ? [asElementId(r.about)] : []);
        working[recordId] = el;
        ids.push(recordId);
        if (lap) stated.push(lap);
      }
      const count = (n: number, one: string, many: string) => (n === 0 ? [] : [`${n} ${n === 1 ? one : many}`]);
      const { pieces = [], laps = [], ends = [] } = parsed.data;
      return finish(tracked, working, ids, [], () => [], { summary: [`Stated ${[...count(pieces.length, "barrier piece", "barrier pieces"), ...count(laps.length, "lap", "laps"), ...count(ends.length, "edge end", "edge ends")].join(", ")}`] });
    });
  },
};
