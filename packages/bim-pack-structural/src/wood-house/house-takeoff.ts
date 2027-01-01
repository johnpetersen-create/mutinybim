// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, lengthText, measureElement, signedPolygonArea, type BimElement, type UnitSystem } from "@permitzip/bim-kernel";
import { connectorSetOf } from "../connectors/connectors-from-model";
import { isConnectorSet } from "../connectors/connector-settings";
import { fireBlockingOf } from "../fire-blocking/fire-blocking-from-model";
import { isFireBlocking } from "../fire-blocking/fire-blocking-settings";
import { lumberOrderOf } from "../lumber-order/lumber-order-from-model";
import { isLumberOrder } from "../lumber-order/lumber-order-settings";
import { floorFramingOf } from "../wood-floor/floor-framing-from-model";
import { isFloorFraming } from "../wood-floor/floor-framing-settings";
import { wallFramingOf } from "../wood-framing/wall-framing-from-model";
import { isWallFraming } from "../wood-framing/wall-framing-settings";
import { woodOrderOf } from "../wood-order/wood-order";
import { roofFramingOf } from "../wood-roof/roof-framing-from-model";
import { readRoofSettings } from "../wood-roof/roof-framing-settings";
import { readFramingSettings } from "../wood-framing/wall-framing-settings";
import { woodPanelsFor, woodPanelsOf } from "../wood-panels/panels-from-model";
import { isWoodPanels } from "../wood-panels/panel-settings";
import { fasteningForLists } from "../wood-purchase/fastening";
import { isWoodPurchase, readWoodPurchase } from "../wood-purchase/purchase-settings";
import { isWoodSet, type Elements } from "./house-scope";

/**
 * Everything a wood house is built from, in one list: lumber, engineered wood,
 * trusses, the faces to sheathe, connectors, anchors, fire blocking and
 * draftstopping. Each line counts what a set or the model already holds, so
 * nothing here is typed and nothing is planned twice: what lumber to buy is
 * the lumber order's own plan (../lumber-order), and only its totals are
 * repeated here.
 *
 * What can't be counted is listed under `missing` with what would supply it. A
 * line is never written as zero for want of knowing.
 */
export const TAKEOFF_GROUPS = ["lumber", "engineered_wood", "trusses", "sheathing", "panels", "fasteners", "connectors", "anchors", "fire_blocking"] as const;
export type TakeoffGroup = (typeof TAKEOFF_GROUPS)[number];
export const TAKEOFF_GROUP_LABELS: Readonly<Record<TakeoffGroup, string>> = {
  lumber: "Sawn lumber", engineered_wood: "Engineered wood", trusses: "Trusses", sheathing: "Faces to sheathe", panels: "Panels to buy", fasteners: "Fasteners", connectors: "Connectors", anchors: "Anchors in concrete", fire_blocking: "Fire blocking and draftstopping",
};
export interface TakeoffLine {
  readonly group: TakeoffGroup;
  readonly item: string;
  /** What tells it apart where `item` is not enough: a truss's mark, supplier, span and plies, the same in either unit system. */
  readonly key?: string;
  readonly unit: "ea" | "mm" | "mm2" | "bd ft";
  readonly quantity: number;
  /** The sets and elements it is counted from. */
  readonly from: readonly string[];
  /** What the quantity is, in words. */
  readonly basis: string;
  /** Engineered wood in a lumber order's cutting plan: lengths bought, not net. */
  readonly ordered?: boolean;
}
/** Nails and screws a connector's own schedule asks for, over every place it goes. */
export interface ConnectorFasteners { readonly type: string; readonly count: number; readonly with: string; readonly from: readonly string[] }
export interface WoodTakeoff {
  readonly lines: readonly TakeoffLine[];
  readonly connectorFasteners: readonly ConnectorFasteners[];
  readonly missing: readonly { readonly group: TakeoffGroup; readonly why: string }[];
  readonly dependsOn: readonly string[];
}
export const TAKEOFF_NOT_COVERED = "Prices (structural.woodPurchase has them), waste beyond the spare a lumber order or panel layout states, plates and nails of trusses, concrete, and anything saved as loose parts outside these sets.";

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

export function woodTakeoffOf(elements: Elements, framing: readonly string[], units: UnitSystem = "imperial"): WoodTakeoff {
  const ids = [...new Set(framing)];
  const deps = new Set<string>(ids);
  const lines: TakeoffLine[] = [];
  const missing: { group: TakeoffGroup; why: string }[] = [];
  const dep = (list: readonly string[] | undefined) => { for (const d of list ?? []) deps.add(d); };
  const house = new Set(ids);
  const faces: Record<"wall" | "floor" | "roof", { ids: string[]; mm2: number }> = { wall: { ids: [], mm2: 0 }, floor: { ids: [], mm2: 0 }, roof: { ids: [], mm2: 0 } };
  const trusses = new Map<string, { n: number; item: string; from: Set<string> }>();
  const placedTrusses = new Set<string>();
  const seen = new Set<string>();

  const face = (kind: keyof typeof faces, hostId: string | null, key: string) => {
    const host: BimElement | undefined = hostId === null ? undefined : elements[hostId];
    if (!hostId || !host || seen.has(hostId)) return;
    seen.add(hostId);
    house.add(hostId);
    deps.add(hostId);
    const m2 = measureElement(elements, host)?.values[key];
    if (m2 === undefined) { missing.push({ group: "sheathing", why: `The area of ${hostId} can't be measured.` }); return; }
    faces[kind].ids.push(hostId);
    faces[kind].mm2 += m2 * 1e6;
  };
  for (const id of ids) {
    const el = elements[id];
    if (!isWoodSet(el)) { missing.push({ group: "lumber", why: `${id} is not wood framing in the model now.` }); continue; }
    const wall = isWallFraming(el) ? wallFramingOf(elements, el, units) : null;
    const floor = isFloorFraming(el) ? floorFramingOf(elements, el, units) : null;
    const roof = wall || floor ? null : roofFramingOf(elements, el, units);
    const read = wall ?? floor ?? roof;
    dep(read?.dependsOn);
    if (!read || read.duplicateOf) { missing.push({ group: "lumber", why: read?.duplicateOf ? `${id} repeats ${read.duplicateOf} and is not counted twice.` : `${id} can't be read.` }); continue; }
    if (wall) face("wall", wall.wallId, "qto.area_net");
    if (floor) face("floor", floor.floorId, "qto.area");
    if (roof) {
      face("roof", roof.roofId, "qto.area_surface");
      for (const t of roof.trusses) {
        placedTrusses.add(t.partId);
        const who = `${t.mark}, ${t.supplier ?? "no supplier stated"}`, plies = plural(t.plies, "ply").replace("plys", "plies");
        const k = JSON.stringify([who, Math.round(t.spanMm), t.plies]);
        const row = trusses.get(k) ?? { n: 0, item: `${who}, span ${lengthText(t.spanMm, units)}, ${plies}`, from: new Set<string>() };
        row.n += 1; row.from.add(id); trusses.set(k, row);
      }
    }
  }
  const sets = <T extends { readonly dependsOn: readonly string[] }>(is: (el: BimElement) => boolean, read: (el: BimElement) => T | null): { readonly id: string; readonly r: T }[] =>
    elementsOfKind(elements, "component").filter(is).sort((a, b) => (a.id < b.id ? -1 : 1)).flatMap((el) => {
      const r = read(el);
      if (!r?.dependsOn.some((d) => house.has(d))) return [];
      deps.add(el.id); dep(r.dependsOn);
      return [{ id: el.id, r }];
    });

  // Fire blocks are cut from lumber: the framing's cut list takes them with the rest.
  const fire = sets(isFireBlocking, (el) => fireBlockingOf(elements, el));
  const cut = woodOrderOf(elements, [...ids, ...fire.map((f) => f.id)]);
  dep(cut.dependsOn);
  for (const n of cut.notes) if (/incomplete/.test(n)) missing.push({ group: "lumber", why: n });
  const scope = new Set([...ids, ...fire.map((f) => f.id)]);
  const bought = new Set<string>();
  // A yard order can list more than one house or repeat some framing on a second
  // order. Re-cut only the selected sets, and report any overlap instead of buying twice.
  const orders = sets(isLumberOrder, (el) => lumberOrderOf(elements, el, units)).flatMap(({ id, r }) => {
    const all = r.settings?.sets ?? [];
    const own = all.filter((key) => scope.has(key));
    const selected = new Set(own.filter((key) => !bought.has(key)));
    if (selected.size < own.length) missing.push({ group: "lumber", why: `Order ${id} repeats framing from another order. Each set is counted once, in the first order by ID.` });
    const order = elements[id];
    if (!selected.size || !order) return [];
    for (const key of selected) bought.add(key);
    const scoped = selected.size === all.length ? r : lumberOrderOf(elements, order, units, selected);
    return scoped ? [{ id, r: scoped }] : [];
  });
  if (orders.length === 0) {
    const size = new Map<string, { n: number; mm: number }>();
    for (const c of cut.cuts) { const s = size.get(c.size) ?? { n: 0, mm: 0 }; s.n += c.count; s.mm += c.count * c.lengthMm; size.set(c.size, s); }
    for (const [k, s] of size) lines.push({ group: "lumber", item: k, unit: "mm", quantity: s.mm, from: ids, basis: `cut length of ${plural(s.n, "piece")}, with no saw cuts or offcuts` });
    if (size.size) missing.push({ group: "lumber", why: "No lumber order lists this framing, so its species, grade and the lengths to buy are not stated. The lengths above are net." });
  }
  const planned = new Set<string>();
  for (const { id, r } of orders) {
    for (const g of r.groups) {
      const bought = `${g.buy.reduce((n, b) => n + b.count + b.spare, 0)} sticks to buy for ${g.pieces.length} pieces, spare included`;
      const lengths = `${g.buy.map((b) => `${b.count + b.spare} at ${(b.stockMm / 304.8).toFixed(b.stockMm % 304.8 < 0.5 ? 0 : 2)} ft`).join(", ")}`;
      const item = `${g.size} ${g.material.species} ${g.material.grade}${g.material.treatment ? `, ${g.material.treatment}` : ""}`;
      if (g.orderedBoardFeet !== null) lines.push({ group: "lumber", item, unit: "bd ft", quantity: g.orderedBoardFeet, from: [id], basis: `nominal, ${bought}` });
      else { for (const p of g.pieces) planned.add(`${p.set}|${p.member}`); lines.push({ group: "engineered_wood", item, unit: "mm", quantity: g.buy.reduce((n, b) => n + b.stockMm * (b.count + b.spare), 0), from: [id], basis: `to buy: ${lengths}`, ordered: true }); }
    }
    if (r.count.leftOut) missing.push({ group: "lumber", why: `${r.count.leftOut} of ${r.count.framing} members are left out of lumber order ${id}.` });
  }
  const lost = ids.filter((id) => !bought.has(id));
  if (lost.length && orders.length) missing.push({ group: "lumber", why: `No lumber order lists ${lost.slice(0, 4).join(", ")}${lost.length > 4 ? " and others" : ""}.` });
  const made = new Map<string, { n: number; mm: number }>();
  const sawn = new Set(cut.cuts.map((c) => c.size));
  for (const p of cut.pieces) if (!sawn.has(p.size) && !planned.has(`${p.source}|${p.key}`)) { const s = made.get(p.size) ?? { n: 0, mm: 0 }; s.n += 1; s.mm += p.lengthMm; made.set(p.size, s); }
  for (const [k, s] of made) lines.push({ group: "engineered_wood", item: k, unit: "mm", quantity: s.mm, from: ids, basis: `net length of ${plural(s.n, "piece")}` });
  for (const [k, t] of trusses) lines.push({ group: "trusses", item: t.item, key: k, unit: "ea", quantity: t.n, from: [...t.from], basis: "placed trusses. Their supplier lists the lumber and plates" });

  const where = { wall: ["Framed walls", "one face, less doors and windows"], floor: ["Framed floors", "plan area, less openings"], roof: ["Framed roofs", "along the slope, less openings"] } as const;
  for (const k of ["wall", "floor", "roof"] as const) if (faces[k].ids.length) lines.push({ group: "sheathing", item: where[k][0], unit: "mm2", quantity: faces[k].mm2, from: faces[k].ids, basis: where[k][1] });
  const fasteners = new Map<string, { n: number; from: Set<string>; where: Set<string> }>();
  const nail = (name: string, n: number, where: string, from: readonly string[]) => { if (n <= 0) return; const f = fasteners.get(name) ?? { n: 0, from: new Set<string>(), where: new Set<string>() }; f.n += n; f.where.add(where); for (const x of from) f.from.add(x); fasteners.set(name, f); };
  const laid = new Set<string>();
  const listed = new Set(ids);
  const layouts = woodPanelsFor(elements, sets(isWoodPanels, (el) => woodPanelsOf(elements, el, units)).flatMap(({ id }) => elements[id] ?? []), listed, units);
  for (const { id, r, repeats } of layouts) {
    if (repeats.length) missing.push({ group: "panels", why: `${id} lays panels an earlier layout already lays on ${repeats.slice(0, 3).join(", ")}${repeats.length > 3 ? ` and ${repeats.length - 3} more` : ""}. They are counted once, in the first layout by ID.` });
    for (const f of r.faces) laid.add(f.host);
    for (const b of r.buy) lines.push({ group: "panels", item: [b.panel.name, b.panel.grade, b.panel.treatment, `${b.panel.thicknessIn} x ${b.panel.widthIn} x ${b.panel.lengthIn} in.`].filter(Boolean).join(", "), unit: "ea", quantity: b.sheets + b.spare, from: [id], basis: `cutting plan of ${plural(b.pieces, "piece")}, ${b.spare ? `${b.spare} spare included` : "no spare stated"}` });
    for (const n of r.nails) nail(n.fastener, n.edge + n.boundary + n.field, "panels", [id]);
    const open = r.findings.filter((f) => f.severity === "error").length;
    if (open) missing.push({ group: "panels", why: `${id} has ${plural(open, "open item")}: ${r.findings[0]?.message ?? ""}` });
  }
  const bare = [...seen].filter((h) => !laid.has(h));
  if (bare.length) missing.push({ group: "panels", why: `No panel layout covers ${bare.slice(0, 4).join(", ")}${bare.length > 4 ? ` and ${bare.length - 4} more` : ""} (structural.woodPanels). The areas above are of the faces, not of panels to buy.` });

  const connected = sets(isConnectorSet, (el) => connectorSetOf(elements, el, units));
  const connectorFasteners: ConnectorFasteners[] = [];
  const products = new Map<string, { n: number; from: Set<string>; what: string }>();
  let anchors = 0;
  // A connector set can serve framing this list doesn't have. What stands on other framing is that list's to count.
  const others = elementsOfKind(elements, "component").filter((el) => isWoodSet(el) && !listed.has(el.id));
  const elsewhere = new Set(others.flatMap((el) => [el.id, ...(isWallFraming(el) ? [readFramingSettings(el).wallId ?? ""] : isFloorFraming(el) ? [] : readRoofSettings(el).settings.trusses)]).filter((x) => x && !house.has(x) && !placedTrusses.has(x)));
  const here = (p: { readonly host: string }) => !elsewhere.has(p.host);
  const spotOf = (p: { readonly kind: string; readonly id: string; readonly at: { readonly x: number; readonly y: number }; readonly z: number }) => `${p.kind}|${p.id}|${Math.round(p.at.x)}|${Math.round(p.at.y)}|${Math.round(p.z)}`;
  const anchored = new Map<string, string>();
  // Two sets can hold the same joist end or chord, to check it another way: one piece of hardware goes there.
  const placed = new Map<string, { readonly set: string; readonly model: string }>();
  for (const { id, r } of connected) {
    for (const c of r.connections) {
      const points = c.points.filter(here);
      if (c.points.length && !points.length) continue;
      if (!c.product || !c.productId) { missing.push({ group: "connectors", why: `No product is chosen for ${c.id} in ${id} (${plural(points.length, "place")}).` }); continue; }
      const { model } = c.product;
      const fresh = points.filter((p) => {
        const at = spotOf(p);
        const had = placed.get(at);
        if (had && had.model !== model) missing.push({ group: "connectors", why: `${p.label} has ${had.model} in ${had.set} and ${model} in ${id}: only the first is counted.` });
        if (!had) placed.set(at, { set: id, model });
        return !had;
      });
      if (fresh.length === 0) continue;
      const k = [c.product.maker, c.product.model].filter(Boolean).join(" ");
      const p = products.get(k) ?? { n: 0, from: new Set<string>(), what: c.product.origin === "manufacturer" ? c.product.source : `engineer-defined: ${c.product.source}` };
      p.n += fresh.length; p.from.add(id); products.set(k, p);
      // What the drawings specify for this connection goes over the product's own schedule.
      const own = r.settings.connections.find((x) => x.id === c.id)?.fasteners ?? c.product.fasteners;
      if (own.length === 0) missing.push({ group: "fasteners", why: `${k} at ${c.id} in ${id} states no fasteners.` });
      for (const f of own) { connectorFasteners.push({ type: f.type, count: f.count * fresh.length, with: k, from: [id] }); nail(f.type, f.count * fresh.length, "connectors", [id]); }
    }
    const open = r.unconnected.filter((x) => !elsewhere.has(x.slice(0, x.indexOf("/")))).length;
    if (open) missing.push({ group: "connectors", why: `${open} hung ends or lifted chords have no connection in ${id}.` });
    for (const a of r.anchorages) {
      const i = a.input;
      const at = r.connections.find((c) => c.id === a.connection)?.points;
      const mine = at?.filter(here);
      if (at?.length && !mine?.length) continue;
      anchors += 1;
      // One group of anchors goes at a chord, however many sets check it.
      const held = [...new Set((mine ?? []).flatMap((p) => { const had = anchored.get(spotOf(p)); return had && had !== a.id ? [had] : []; }))];
      const fresh = (mine ?? []).filter((p) => { const spot = spotOf(p); if (anchored.has(spot)) return false; anchored.set(spot, a.id); return true; });
      if (mine && fresh.length < mine.length) {
        missing.push({ group: "anchors", why: `${a.id} in ${id} anchors ${plural(mine.length - fresh.length, "place")} already anchored${held.length ? ` by ${held.join(", ")}` : ""}: counted once, as first listed.` });
        if (!fresh.length) continue;
      }
      const groups = a.connection === null ? 1 : fresh.length;
      if (!i || !groups) { missing.push({ group: "anchors", why: `${a.id}'s anchors are not fully stated, or have no place in the model.` }); continue; }
      const each = (i.anchors.along?.count ?? 1) * (i.anchors.across?.count ?? 1);
      lines.push({ group: "anchors", item: `${i.anchors.diameter_in} in. anchor, embedded ${i.anchors.embedment_in} in.`, unit: "ea", quantity: each * groups, from: [id], basis: a.connection === null ? `${a.id}: as stated for its sill` : `${a.id}: ${each} at each of ${plural(groups, "place")}` });
    }
  }
  for (const [k, p] of products) lines.push({ group: "connectors", item: k, unit: "ea", quantity: p.n, from: [...p.from], basis: p.what });
  if (connected.length === 0) missing.push({ group: "connectors", why: "No connector set lists this framing, so no hanger, strap, tie or hold-down is counted." });
  if (anchors === 0) missing.push({ group: "anchors", why: "No anchorage is stated on a connector set, so no anchor bolt is counted." });

  const lists = elementsOfKind(elements, "component").filter(isWoodPurchase).sort((a, b) => (a.id < b.id ? -1 : 1)).flatMap((el) => { const s = readWoodPurchase(el).settings; return s && s.framing.some((x) => house.has(x)) ? [{ id: el.id, s }] : []; });
  for (const { id } of lists) deps.add(id);
  const { read, repeats, byList } = fasteningForLists(elements, lists.map(({ id, s }) => ({ id, s: { ...s, framing: s.framing.filter((x) => scope.has(x)) } })), units);
  dep(read.dependsOn);
  for (const id of repeats) missing.push({ group: "fasteners", why: `${id} states nailing for a joint which another purchase list already does. The first list by ID supplies the count for that joint, framing set and role.` });
  for (const { id, entry } of byList) nail(entry.row.fastener, entry.count, "framing", [id]);
  for (const u of read.unstated) missing.push({ group: "fasteners", why: `No list states fastening for ${u.members} ${u.role.replace(/_/g, " ")}.` });
  if (lists.length === 0) missing.push({ group: "fasteners", why: "No purchase list states the nailing between framing members (structural.woodPurchase)." });
  for (const [k, f] of [...fasteners].sort((a, b) => (a[0] < b[0] ? -1 : 1))) lines.push({ group: "fasteners", item: k, unit: "ea", quantity: f.n, from: [...f.from], basis: `counted one by one in ${[...f.where].sort().join(", ")}; no allowance` });

  for (const { id, r } of fire) {
    const area = (item: string, mm2: number, basis: string) => { if (mm2 > 0) lines.push({ group: "fire_blocking", item, unit: "mm2", quantity: mm2, from: [id], basis }); };
    if (r.blocks.length) lines.push({ group: "fire_blocking", item: "Fire blocks", unit: "ea", quantity: r.blocks.length, from: [id], basis: "cut from the sawn lumber above, and not extra to it" });
    // The set's area is of every place filled. What its blocks fill is lumber, counted above.
    const lumber = r.blocks.reduce((s, b) => s + (b.stairId ? b.lengthMm * (b.z1 - b.z0) : Math.abs(signedPolygonArea(b.outline))), 0);
    const rest = r.materialFaceMm2 - lumber;
    area("Fireblocking material, where it is not cut from lumber", rest > 100 ? rest : 0, "face area of the places it fills");
    area("Draftstopping", r.draftstops.reduce((s, d) => s + d.lengthMm * Math.max(0, d.top - d.under), 0), `${plural(r.draftstops.length, "draftstop")}, length times height`);
    for (const m of new Set(r.chimneyRings.map((c) => c.material))) area(`${m} round chimneys`, r.chimneyRings.filter((c) => c.material === m).reduce((s, c) => s + c.areaMm2, 0), "plan area of the space at each floor and ceiling");
    for (const s of r.underStairs) for (const c of s.applies ? s.covers : []) {
      if (c.areaMm2 === null) missing.push({ group: "fire_blocking", why: `The area of the ${c.surface} under stair ${s.stair} is not known.` });
      else area(`Gypsum board under stair ${s.stair}: ${c.surface}`, c.areaMm2, "area the board has to cover, as the model draws it");
    }
    const open = r.places.filter((p) => p.status === "input").length;
    if (open) missing.push({ group: "fire_blocking", why: `${open} places in ${id} wait for the engineer's decision.` });
  }
  if (fire.length === 0) missing.push({ group: "fire_blocking", why: "No fire blocking set lists this framing." });

  const g = (x: { readonly group: TakeoffGroup }) => TAKEOFF_GROUPS.indexOf(x.group);
  return { lines: lines.map((l, i) => ({ l, i })).sort((a, b) => g(a.l) - g(b.l) || a.i - b.i).map((x) => x.l), connectorFasteners, missing: missing.sort((a, b) => g(a) - g(b)), dependsOn: [...deps].filter((id) => elements[id]).sort() };
}
