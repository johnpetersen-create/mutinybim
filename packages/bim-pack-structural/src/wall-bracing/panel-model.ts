// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, levelOf, type BimElement, type Vec2 } from "@permitzip/bim-kernel";
import { elementTypeValue } from "@permitzip/bim-pack/runtime";
import { drawnFootingThicknessMm, footingPlanOutline, footingTopMm } from "../bodies";
import { connectorSetOf } from "../connectors/connectors-from-model";
import { FND_BARS, FND_KEYS } from "../foundation-types";
import { isWallFooting, overFooting } from "../stem-walls";
import { woodDesignRecords, woodDesignState } from "../wood-design/design-record";
import type { AnchorRead, FootingUnder, PanelAnchor } from "./panel-details";
import type { WallBracingSettings } from "./wall-bracing-settings";

/** What the model shows under and around a braced panel: its footing, the story below, its hold-down's anchorage and its header's design. */
type Elements = Readonly<Record<string, BimElement>>;
const IN = 25.4;
/** A footing's top this far under the wall's base still carries it, through a stem wall. */
const BELOW_MM = 3048;
const ON_MM = 51;
/** A connector this near a panel's end is that end's. */
const AT_END_MM = 305;

export const NO_ANCHOR: AnchorRead = { lb: null, text: "unresolved: no calculation is named", from: null, geometry: null };

/** Bar numbers as a type writes them ("#4", "(2) No. 5 CONT."): the smallest, or null when it names none. */
export function barNumber(text: unknown): number | null {
  if (typeof text !== "string") return null;
  const found = [...text.matchAll(/(?:#|\bNo\.?\s*)\s*(\d{1,2})\b/gi)].map((m) => Number(m[1])).filter((v) => v >= 3 && v <= 18);
  return found.length ? Math.min(...found) : null;
}
/** As the schedule prints it: what is typed in the cell, else the structured bar. */
const barOf = (elements: Elements, f: BimElement, literal: string, bar: string): number | null => {
  const typed = elementTypeValue(elements, f, literal);
  return barNumber(typeof typed === "string" && typed.trim() ? typed : elementTypeValue(elements, f, bar));
};

/** Across a wall's line, from a point to the outline's nearest side. */
function edgeMm(outline: readonly Vec2[], p: Vec2, v: Vec2): number {
  const hits: number[] = [];
  for (const [i, a] of outline.entries()) {
    const b = outline[(i + 1) % outline.length] ?? a;
    const e = { x: b.x - a.x, y: b.y - a.y };
    const det = v.x * -e.y + v.y * e.x;
    if (Math.abs(det) < 1e-9) continue;
    const w = { x: a.x - p.x, y: a.y - p.y };
    const t = (w.x * -e.y + w.y * e.x) / det;
    const s = (v.x * w.y - v.y * w.x) / det;
    if (s >= -1e-9 && s <= 1 + 1e-9) hits.push(Math.abs(t));
  }
  return hits.length ? Math.min(...hits) : 0;
}
/** Across a wall's line, the outline's width there. */
function widthMm(outline: readonly Vec2[], v: Vec2): number {
  const at = outline.map((q) => q.x * v.x + q.y * v.y);
  return Math.max(...at) - Math.min(...at);
}

/** The model's wall footings, found once a read and only when a panel asks. */
export function footingFinder(elements: Elements): (base: number, along: { readonly a: Vec2; readonly b: Vec2 }, openings: readonly { readonly a: Vec2; readonly b: Vec2 }[], v: Vec2, reads: string[]) => FootingUnder | null {
  let all: { readonly el: BimElement; readonly outline: readonly Vec2[]; readonly topMm: number }[] | null = null;
  return (base, panel, openings, v, reads) => {
    all ??= elementsOfKind(elements, "component").filter(isWallFooting).flatMap((el) => { const outline = footingPlanOutline(el); const topMm = footingTopMm(elements, el); return outline && topMm !== null ? [{ el, outline, topMm }] : []; });
    const near = all.filter((f) => f.topMm <= base + ON_MM && f.topMm >= base - BELOW_MM);
    const points = (s: { readonly a: Vec2; readonly b: Vec2 }) => [0.02, 0.5, 0.98].map((t) => ({ x: s.a.x + (s.b.x - s.a.x) * t, y: s.a.y + (s.b.y - s.a.y) * t }));
    // A footing that only crosses this wall's end is another wall's: one counts here when most of the panel, or of an opening, is on it.
    const own0 = near.filter((f) => [panel, ...openings].some((s) => points(s).filter((p) => overFooting(f.outline, p)).length >= 2));
    if (!own0.length) return null;
    const under = (p: Vec2) => near.filter((f) => overFooting(f.outline, p)).sort((p1, p2) => p2.topMm - p1.topMm)[0];
    const [here, there] = [points(panel).map(under), openings.flatMap(points).map(under)];
    const used = [...new Set([...here, ...there].filter((f) => f !== undefined))];
    if (!used.length) return null;
    for (const f of used) { reads.push(f.el.id); const t = "typeId" in f.el ? f.el.typeId : undefined; if (typeof t === "string") reads.push(t); }
    const deep = used.map((f) => drawnFootingThicknessMm(elements, f.el));
    const least = (v0: readonly (number | null)[]) => (v0.some((x) => x === null) ? null : Math.min(...v0.map((x) => x ?? 0)));
    const middle = { x: (panel.a.x + panel.b.x) / 2, y: (panel.a.y + panel.b.y) / 2 };
    const own = here[1];
    const depth = least(deep);
    return {
      ids: used.map((f) => f.el.id), widthIn: Math.min(...used.map((f) => widthMm(f.outline, v))) / IN, depthIn: depth === null ? null : depth / IN,
      topBar: least(used.map((f) => barOf(elements, f.el, FND_KEYS.topReinf, FND_BARS.top.bar))), bottomBar: least(used.map((f) => barOf(elements, f.el, FND_KEYS.bottomReinf, FND_BARS.bottom.bar))),
      underPanel: here.every((f) => f !== undefined), underOpening: there.every((f) => f !== undefined), edgeIn: own ? edgeMm(own.outline, middle, v) / IN : 0,
    };
  };
}

/** A wall of the set's lines on a lower story that runs under the point: the panel stands on it, not on its footing. */
export function wallBelow(elements: Elements, settings: WallBracingSettings, levelId: string | null, p: Vec2): string | null {
  const here = levelId ? elements[levelId] : undefined;
  if (here?.kind !== "level") return null;
  for (const id of new Set(settings.lines.flatMap((l) => l.walls.map((w) => w.wall)))) {
    const w = elements[id];
    if (w?.kind !== "wall") continue;
    const level = levelOf(elements, w);
    if (!level || level.elevationMm >= here.elevationMm - 1) continue;
    const e = { x: w.end.x - w.start.x, y: w.end.y - w.start.y };
    const len2 = e.x * e.x + e.y * e.y || 1;
    const t = Math.max(0, Math.min(1, ((p.x - w.start.x) * e.x + (p.y - w.start.y) * e.y) / len2));
    if (Math.hypot(p.x - w.start.x - e.x * t, p.y - w.start.y - e.y * t) <= w.thickness) return id;
  }
  return null;
}

/** An anchor's strength: stated from a calculation, or read from a connector set's connection, which has to hold as it is now. */
export function anchorRead(elements: Elements, a: PanelAnchor | undefined, ends: readonly Vec2[], reads: string[]): AnchorRead {
  const open = (why: string): AnchorRead => ({ ...NO_ANCHOR, text: `unresolved: ${why}` });
  if (!a) return NO_ANCHOR;
  if ("allowableLb" in a) return { lb: a.allowableLb, text: a.source, from: "stated", geometry: a };
  reads.push(a.connectors);
  const el = elements[a.connectors];
  const set = el ? connectorSetOf(elements, el) : null;
  const c = set?.connections.find((x) => x.id === a.connection);
  if (!set || !c) return open(`the model has no connection ${a.connection} in ${a.connectors}`);
  reads.push(...set.dependsOn);
  const said = set.settings.connections.find((x) => x.id === a.connection)?.anchorage;
  if (!ends.length || !ends.every((e) => c.points.some((p) => Math.hypot(p.at.x - e.x, p.at.y - e.y) <= AT_END_MM))) return open(`connection ${a.connection} isn't at each hold-down of this panel`);
  // Over, incomplete or chosen for other loads: its strength isn't one to lean on.
  if (c.status !== "ok" || c.choice === "stale") return open(`connection ${a.connection} is ${c.choice === "stale" ? "chosen for other loads" : c.status === "over" ? "overloaded" : "incomplete"}`);
  if (said?.basis !== "asd" || said.up === undefined) return open(`connection ${a.connection} states no allowable (ASD) uplift for its anchorage`);
  return { lb: said.up, text: `connection ${a.connection} of ${a.connectors} (${said.source})`, from: "model", geometry: null };
}

/** The header design saved for an opening of a framing set. */
export function headerDesignOf(elements: Elements, framingId: string, openingId: string, reads: string[]): { readonly ok: boolean; readonly text: string } | null {
  const r = woodDesignRecords(elements, framingId).find((x) => x.member === "header" && x.openingId === openingId);
  if (!r) return null;
  reads.push(r.id, r.codeOfRecord.determinationId);
  const s = woodDesignState(elements, r);
  if (s.stale) return { ok: false, text: "out of date: run it again" };
  if (r.status !== "selected") return { ok: false, text: "no size passes" };
  return s.applied === false ? { ok: false, text: `for ${r.framingSize ?? r.selected ?? "another size"}, and ${s.currentSize ?? "no header"} is framed` } : { ok: true, text: `${r.framingSize ?? r.selected ?? "selected"}, current` };
}
