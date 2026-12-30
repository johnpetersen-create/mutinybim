import {
  allUnderlays,
  type FlatLineworkSegment as Seg,
  lengthText,
  resolveUnderlayFrame,
  resolveUnderlayVectors,
  underlayPointToModel3d,
  unitSystemOf,
  type DrawingUnderlay,
  type ModelState,
  type UnderlayVectorData,
} from "@permitzip/bim-kernel";
import { fixtureSymbolsFromLinework, type FixtureSymbol } from "@permitzip/bim-calc";
import { measure } from "@permitzip/bim-units";
import { ScriptRunError } from "./context";
import type { PlanPoint } from "./kit-building";

/**
 * Reads from a linked drawing's stored vectors (`documents.linkCad`, or a
 * vector PDF or CAD file linked in the editor). They only read: they place
 * nothing and change nothing. Positions come back in model millimetres
 * through the drawing's own calibration and placement.
 */

/** A calibrated vector drawing on a level, and how its source points land in the model. */
export interface PlanUnderlay {
  readonly underlay: DrawingUnderlay;
  readonly vectors: UnderlayVectorData;
  readonly levelId: string;
  /** `"pdf-point"` for a vector PDF, the CAD drawing unit otherwise. */
  readonly sourceUnit: string;
  /** A source point (PDF points or CAD units) in model millimetres. */
  readonly toModel: (x: number, y: number) => { readonly x: number; readonly y: number };
  /** Whether a source layer index is one of the layers asked for (every layer when none were). */
  readonly onLayer: (layerIndex: number) => boolean;
  readonly layerName: (layerIndex: number) => string;
  /** A model length in the model's display units, for messages. */
  readonly length: (mm: number) => string;
}

/** Finds a linked drawing by id or name and checks that it is a calibrated vector drawing on a level. */
export function planUnderlay(model: ModelState, ref: string, layers: readonly string[] | undefined, helper: string): PlanUnderlay {
  const want = ref.trim().toLowerCase();
  const linked = allUnderlays(model.elements);
  // An exact id wins over a drawing whose source name happens to equal it.
  const u = linked.find((d) => d.id === ref) ?? linked.find((d) => d.source.name.trim().toLowerCase() === want);
  if (!u) throw new ScriptRunError(`${helper}: no linked drawing is called "${ref}". documents.underlays(ctx) lists them; link one with documents.linkCad.`);
  const resolved = resolveUnderlayVectors(model.elements, u);
  if (resolved.status === "missing") {
    throw new ScriptRunError(`${helper}: ${resolved.reason}`);
  }
  if (u.source.format === "image" || resolved.status === "none") {
    throw new ScriptRunError(`${helper}: "${u.source.name}" is a picture, not linework. Link the vector PDF or the CAD file instead.`);
  }
  const vectors = resolved.vectors;
  if (!u.calibration) {
    throw new ScriptRunError(`${helper}: "${u.source.name}" has no scale yet. Calibrate it, or link it with a paperScale, before reading positions from it.`);
  }
  if (u.placement && u.placement.kind !== "level") {
    throw new ScriptRunError(`${helper}: "${u.source.name}" is placed on a ${u.placement.kind.replace("_", " ")}, not a level. Read plans from a drawing linked onto a level.`);
  }
  const frame = resolveUnderlayFrame(model.elements, u);
  const levelId = u.placement?.levelId ?? u.levelId;
  if (!frame || model.elements[levelId]?.kind !== "level") {
    throw new ScriptRunError(`${helper}: the level "${u.source.name}" sits on is not in this script's reads. Add levels: true to the script's reads.`);
  }
  const names = vectors.layers.map((l) => l.name);
  let wanted: ReadonlySet<number> | null = null;
  if (layers && layers.length > 0) {
    const idx = new Set<number>();
    for (const name of layers) {
      const key = name.trim().toLowerCase();
      const hits = names.flatMap((n, i) => (n.trim().toLowerCase() === key ? [i] : []));
      if (hits.length === 0) throw new ScriptRunError(`${helper}: "${u.source.name}" has no layer "${name}". Its layers are ${names.map((n) => `"${n}"`).join(", ")}.`);
      for (const i of hits) idx.add(i);
    }
    wanted = idx;
  }
  const cal = u.calibration;
  const units = unitSystemOf(model);
  return {
    underlay: u,
    vectors,
    levelId,
    sourceUnit: u.source.format === "pdf" ? "pdf-point" : (vectors.cadUnit ?? "drawing unit"),
    toModel: (x, y) => {
      const p = underlayPointToModel3d(frame, cal, { x, y });
      return { x: Math.round(p.x * 10) / 10 + 0, y: Math.round(p.y * 10) / 10 + 0 };
    },
    onLayer: (i) => wanted === null || wanted.has(i),
    layerName: (i) => names[i] ?? String(i),
    length: (mm) => lengthText(mm, units),
  };
}

export interface ReadDrawingTagsSpec {
  /**
   * Tag prefixes to read, as drawn before the number: `["WC", "LAV", "SK"]`
   * reads `WC-1`, `LAV 2` and `SK1`. Letters only.
   */
  readonly prefixes: readonly string[];
  /** Read text on these layers only (layer names as `documents.underlays` lists them). Default: every layer. */
  readonly layers?: readonly string[];
}

export interface DrawingTag {
  /** The tag as `PREFIX-NUMBER`, upper case: `"WC-1"`. */
  readonly mark: string;
  readonly prefix: string;
  /** The text exactly as the drawing holds it. */
  readonly text: string;
  /** Where the tag's text is anchored, in the model, on the drawing's level. */
  readonly at: PlanPoint;
  /** Where that position came from. Only the tag's own text so far: no fixture symbol was looked for. */
  readonly locatedBy: "tag_text";
  /** The text anchor in the drawing's own units (`sourceUnit` on the read). */
  readonly source: { readonly x: number; readonly y: number };
  readonly layer: string;
}

export interface DrawingTagRead {
  readonly underlayId: string;
  readonly underlayName: string;
  /** The level the drawing is on: place what the tags name there. */
  readonly levelId: string;
  readonly sourceUnit: string;
  /** Every tag read, sorted by mark, then left to right, then bottom to top. */
  readonly tags: readonly DrawingTag[];
  /** How many times each mark appears on the drawing. */
  readonly counts: readonly { readonly mark: string; readonly count: number }[];
  /** What was seen but not read, in plain words. */
  readonly notes: readonly string[];
}

const TAG_LIKE = /^([A-Z]{1,6})-(\d{1,4}[A-Z]?)$/;

function markOrder(a: string, b: string): number {
  const [pa = "", na = ""] = a.split("-");
  const [pb = "", nb = ""] = b.split("-");
  if (pa !== pb) return pa < pb ? -1 : 1;
  const d = parseInt(na, 10) - parseInt(nb, 10);
  if (d !== 0) return d;
  return na < nb ? -1 : na > nb ? 1 : 0;
}

/** Reads tags such as `WC-1` or `LAV-2` from a linked drawing's text, each with where it sits in the model. */
export function readDrawingTags(model: ModelState, ref: string, spec: ReadDrawingTagsSpec): DrawingTagRead {
  const helper = "documents.readDrawingTags";
  const prefixes = [...new Set(spec.prefixes.map((p) => p.trim().toUpperCase()))];
  if (prefixes.length === 0) throw new ScriptRunError(`${helper}: give the tag prefixes to read, for example prefixes: ["WC", "LAV", "SK"].`);
  const bad = prefixes.find((p) => !/^[A-Z]{1,6}$/.test(p));
  if (bad !== undefined) throw new ScriptRunError(`${helper}: "${bad}" is not a tag prefix. Give the letters before the number, one to six of them ("WC", not "WC-").`);
  const plan = planUnderlay(model, ref, spec.layers, helper);
  const asked = new RegExp(`^(${prefixes.join("|")})[- ]?(\\d{1,4}[A-Z]?)$`);
  const tags: DrawingTag[] = [];
  const unasked = new Map<string, string[]>();
  for (const t of plan.vectors.texts ?? []) {
    if (!plan.onLayer(t.layerIndex)) continue;
    const text = t.text.trim().replace(/\s+/g, " ").toUpperCase();
    const [, hitPrefix, hitNumber] = asked.exec(text) ?? [];
    if (hitPrefix && hitNumber) {
      const p = plan.toModel(t.x, t.y);
      tags.push({
        mark: `${hitPrefix}-${hitNumber}`,
        prefix: hitPrefix,
        text: t.text,
        at: { x: measure("length", p.x, "mm"), y: measure("length", p.y, "mm") },
        locatedBy: "tag_text",
        source: { x: t.x, y: t.y },
        layer: plan.layerName(t.layerIndex),
      });
      continue;
    }
    const like = TAG_LIKE.exec(text);
    const likePrefix = like?.[1];
    if (likePrefix) unasked.set(likePrefix, [...(unasked.get(likePrefix) ?? []), text]);
  }
  tags.sort((a, b) => markOrder(a.mark, b.mark) || a.source.x - b.source.x || a.source.y - b.source.y);
  const counts = new Map<string, number>();
  for (const t of tags) counts.set(t.mark, (counts.get(t.mark) ?? 0) + 1);
  const name = plan.underlay.source.name;
  const notes: string[] = [];
  for (const p of prefixes) {
    if (!tags.some((t) => t.prefix === p)) notes.push(`No ${p} tags were read on "${name}". Check the prefix as drawn, or the layers read.`);
  }
  for (const [p, texts] of [...unasked].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const seen = [...new Set(texts)].sort(markOrder);
    const one = texts.length === 1;
    notes.push(`${texts.length} tag${one ? "" : "s"} with the prefix ${p} (${seen.slice(0, 3).join(", ")}${seen.length > 3 ? ", ..." : ""}) ${one ? "was" : "were"} not read. Add "${p}" to prefixes to read ${one ? "it" : "them"}.`);
  }
  return {
    underlayId: plan.underlay.id,
    underlayName: name,
    levelId: plan.levelId,
    sourceUnit: plan.sourceUnit,
    tags,
    counts: [...counts].sort(([a], [b]) => markOrder(a, b)).map(([mark, count]) => ({ mark, count })),
    notes,
  };
}

export interface ReadFixtureSymbolsSpec {
  /** Read linework on these layers only (the fixture layer, say). Default: every layer. */
  readonly layers?: readonly string[];
}

export type { FixtureSymbol } from "@permitzip/bim-calc";

export interface FixtureSymbolRead {
  readonly underlayId: string;
  readonly underlayName: string;
  readonly levelId: string;
  readonly sourceUnit: string;
  /** Every symbol read, left to right, then bottom to top. */
  readonly symbols: readonly FixtureSymbol[];
  /** Outlines seen but not read as a known symbol, in plain words. Nothing is guessed. */
  readonly notes: readonly string[];
}

/**
 * Reads plumbing fixture and locker symbols from a linked drawing's linework.
 * The fixture-symbols convention includes a sink (an outline holding one to three drain
 * circles, one per bowl) and a locker bank (an outline split by full-depth
 * lines into three or more equal leaves, with no drain). Anything else of
 * that size is listed in `notes`.
 */
export function readFixtureSymbols(model: ModelState, ref: string, spec: ReadFixtureSymbolsSpec = {}): FixtureSymbolRead {
  const helper = "plumbing.readFixtureSymbols";
  const plan = planUnderlay(model, ref, spec.layers, helper);
  const raw: Seg[] = [];
  for (const [ax, ay, bx, by, layer] of plan.vectors.segments) {
    if (!plan.onLayer(layer)) continue;
    const a = plan.toModel(ax, ay);
    const b = plan.toModel(bx, by);
    raw.push({ ax: a.x, ay: a.y, bx: b.x, by: b.y });
  }
  const { symbols, notes } = fixtureSymbolsFromLinework(raw, plan.length);
  return { underlayId: plan.underlay.id, underlayName: plan.underlay.source.name, levelId: plan.levelId, sourceUnit: plan.sourceUnit, symbols, notes };
}
