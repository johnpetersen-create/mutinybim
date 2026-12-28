// SPDX-License-Identifier: Apache-2.0
import type { BimElement, UnitSystem } from "@permitzip/bim-kernel";
import { lengthText } from "@permitzip/bim-kernel";
import { connectorSetOf, connectorSets } from "../connectors/connectors-from-model";
import { fireBlockingOf, fireBlockingSets } from "../fire-blocking/fire-blocking-from-model";
import { lateralSystemOf, lateralSystems } from "../lateral/lateral-from-model";
import { wallBracingOf, wallBracingSets } from "../wall-bracing/wall-bracing-from-model";
import { woodPanelSets } from "../wood-panels/panel-settings";
import { woodPanelsOf } from "../wood-panels/panels-from-model";
import { isWallFraming, readFramingSettings } from "../wood-framing/wall-framing-settings";
import { DESIGN_LABELS, REVISION_LABELS } from "./fabrication-labels";
import { woodFabricationOf } from "./fabrication-from-model";

/**
 * One register of everything drawn for wood framing, a row each: its name in
 * the model, how many, its size, what says so, what its design says and
 * whether what was recorded still holds. Every value is read from the set
 * that owns it, so this and that set's own sheet can't disagree.
 */
type Elements = Readonly<Record<string, BimElement>>;
export const WOOD_SCHEDULE_KINDS = ["member", "truss", "connection", "anchor", "shear_wall", "braced_line", "diaphragm", "panel", "fire_block", "penetration"] as const;
export type WoodScheduleKind = (typeof WOOD_SCHEDULE_KINDS)[number];
export const WOOD_SCHEDULE_LABELS: Readonly<Record<WoodScheduleKind, string>> = {
  member: "Members", truss: "Trusses", connection: "Connections", anchor: "Anchors", shear_wall: "Shear walls", braced_line: "Braced wall lines", diaphragm: "Diaphragms", panel: "Sheathing", fire_block: "Fire blocking", penetration: "Services through framing",
};
export interface WoodScheduleRow {
  readonly kind: WoodScheduleKind;
  /** The set it comes from. */
  readonly set: string;
  /** Its name there: a mark, a connection, a wall segment. */
  readonly id: string;
  readonly quantity: number;
  readonly size: string;
  /** What gives it: the framing, a product's report, the code. */
  readonly source: string;
  readonly design: string;
  readonly revision: string;
}
export interface WoodSchedules { readonly rows: readonly WoodScheduleRow[]; /** Kinds nothing in the model describes for this framing. */ readonly none: readonly WoodScheduleKind[]; readonly dependsOn: readonly string[] }

const NONE_RECORDED = "none recorded";
const worst = (l: readonly { readonly status: string }[]) => (l.some((c) => c.status === "over") ? "FAILS" : l.some((c) => c.status === "refused" || c.status === "not_stated") || l.length === 0 ? "OPEN" : "PASSES");

export function woodSchedulesOf(elements: Elements, el: BimElement, units: UnitSystem = "imperial"): WoodSchedules | null {
  const made = woodFabricationOf(elements, el, units);
  if (!made) return null;
  const rows: WoodScheduleRow[] = [];
  const deps = new Set(made.dependsOn);
  const len = (mm: number) => lengthText(mm, units);
  const sets = made.settings?.framing ?? [];
  const mine = new Set(sets);
  const walls = new Set(sets.flatMap((id) => { const s = elements[id]; const wall = s && isWallFraming(s) ? readFramingSettings(s).wallId : null; return wall ? [wall] : []; }));
  const push = (from: string, r: Omit<WoodScheduleRow, "set">) => { deps.add(from); rows.push({ ...r, set: from }); };

  for (const p of made.pieces) {
    rows.push({ kind: "member", set: el.id, id: p.mark, quantity: p.count, size: `${p.size} ${p.role.replace(/_/g, " ")}, cut from ${len(p.cuts.stickMm)}`, source: p.wood ?? "wood not stated", design: DESIGN_LABELS[p.design], revision: REVISION_LABELS[p.revision] });
    const through = new Map<string, number>();
    for (const h of p.holes) through.set(`${h.service}|${h.class}`, (through.get(`${h.service}|${h.class}`) ?? 0) + 1);
    for (const [k, n] of through) { const [service = "", what = ""] = k.split("|"); push(service, { kind: "penetration", id: `${p.mark} / ${service}`, quantity: n, size: p.size, source: "modelled service", design: what.replace(/_/g, " ").toUpperCase(), revision: "read now" }); }
  }
  for (const t of made.trusses) rows.push({ kind: "truss", set: el.id, id: t.mark, quantity: t.count, size: `${len(t.spanMm)} span, ${t.plies} ply`, source: t.supplier ?? "supplier not stated", design: "BY SUPPLIER", revision: "read now" });

  for (const s of connectorSets(elements)) {
    const r = connectorSetOf(elements, s, units);
    if (!r) continue;
    const here = r.connections.filter((c) => c.points.some((p) => sets.some((x) => p.id.startsWith(`${x}/`)) || r.settings.scope.lateralSystem !== undefined && p.kind === "chord"));
    for (const c of here) push(s.id, {
      kind: "connection", id: c.id, quantity: c.points.length, size: c.product ? [c.product.maker, c.product.model].filter(Boolean).join(" ") : "no product chosen", source: c.product?.source ?? "-",
      design: c.overall === "ok" ? "PASSES" : c.overall === "over" ? "FAILS" : "OPEN", revision: c.choice === "none" || c.choice === "unrecorded" ? NONE_RECORDED : c.choice === "current" ? "as chosen" : "CHANGED",
    });
    const names = new Set(here.map((c) => c.id));
    for (const a of r.anchorages) if (a.connection === null || names.has(a.connection)) push(s.id, {
      kind: "anchor", id: a.id, quantity: a.connection === null ? a.segments.length : r.connections.find((c) => c.id === a.connection)?.points.length ?? 0, size: a.connection ? `under ${a.connection}` : `sill of ${a.segments.join(", ")}`, source: "stated anchors, struct.wood_anchorage",
      design: a.status === "passes" ? "PASSES" : a.status === "fails" ? "FAILS" : "OPEN", revision: a.state === "unrecorded" ? NONE_RECORDED : a.state === "current" ? "as checked" : "CHANGED",
    });
  }

  for (const s of lateralSystems(elements)) {
    const r = lateralSystemOf(elements, s, units);
    if (!r || !r.segments.some((g) => walls.has(g.wallId))) continue;
    const said = r.review.state === "none" ? NONE_RECORDED : r.review.state === "current" ? "as reviewed" : "CHANGED";
    for (const g of r.segments) if (g.counted && walls.has(g.wallId)) push(s.id, { kind: "shear_wall", id: g.id, quantity: 1, size: `${len(g.lengthMm)} long, ${len(g.heightMm)} high`, source: `type ${g.typeId}`, design: worst(r.capacity.filter((c) => c.subject === g.id || c.subject.startsWith(`${g.id}:`))), revision: said });
    for (const d of r.diaphragms) push(s.id, { kind: "diaphragm", id: d.id, quantity: 1, size: units === "metric" ? `${(d.areaMm2 / 1e6).toFixed(1)} m2 ${d.kind}` : `${Math.round(d.areaMm2 / 92903.04)} sq ft ${d.kind}`, source: d.distribution, design: worst(r.capacity.filter((c) => c.subject === d.id || c.subject.startsWith(`${d.id}:`))), revision: said });
  }
  for (const s of wallBracingSets(elements)) {
    const r = wallBracingOf(elements, s, units);
    if (!r || !r.lines.some((l) => l.panels.some((p) => [...walls].some((w) => p.key.startsWith(w))))) continue;
    for (const l of r.lines) push(s.id, { kind: "braced_line", id: l.id, quantity: l.panels.length, size: l.requiredFt === null ? "required length not worked out" : `${l.providedFt.toFixed(2)} ft of ${l.requiredFt.toFixed(2)} ft`, source: "IRC R602.10", design: l.status === "ok" ? "PASSES" : l.status === "short" ? "FAILS" : l.status === "engineered" ? "ENGINEERED" : "OPEN", revision: "read now" });
  }
  for (const s of woodPanelSets(elements)) {
    const r = woodPanelsOf(elements, s, units);
    for (const f of r?.faces ?? []) if (mine.has(f.set)) push(s.id, { kind: "panel", id: f.key, quantity: f.layout.panels.length, size: `${f.application.panel.name}, ${f.side}`, source: f.application.panel.source, design: f.layout.looseJointMm + f.layout.looseEdgeMm > 1 ? "OPEN EDGES" : "NO DESIGN", revision: "read now" });
  }
  for (const s of fireBlockingSets(elements)) {
    const r = fireBlockingOf(elements, s);
    if (!r || !r.walls.some((w) => mine.has(w.set.id))) continue;
    for (const p of r.places) push(s.id, { kind: "fire_block", id: p.key, quantity: p.status === "blocked" ? Math.max(1, p.spaces) : 1, size: p.closure.replace(/_/g, " "), source: `IRC ${p.section}`, design: p.status === "met" || p.status === "blocked" ? "CLOSED" : p.status === "noted" ? "AS STATED" : "OPEN", revision: r.stale ? "CHANGED" : r.saved ? "as saved" : NONE_RECORDED });
  }
  const order = (k: WoodScheduleKind) => WOOD_SCHEDULE_KINDS.indexOf(k);
  return { rows: rows.sort((a, b) => order(a.kind) - order(b.kind)), none: WOOD_SCHEDULE_KINDS.filter((k) => !rows.some((r) => r.kind === k)), dependsOn: [...deps].filter((d) => d !== el.id && elements[d]).sort() };
}
