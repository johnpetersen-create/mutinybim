// SPDX-License-Identifier: Apache-2.0
import { type BimElement, type UnitSystem } from "@permitzip/bim-kernel";
import { connectorSetOf, connectorSets } from "../connectors/connectors-from-model";
import { hasFramingServices, serviceContactsOf, type ServiceContact, type ServiceContactClass } from "../framing-cuts/service-contacts";
import { inputDigest } from "../json-parts";
import { lumberOrderOf } from "../lumber-order/lumber-order-from-model";
import { lumberOrders } from "../lumber-order/lumber-order-settings";
import { woodDesignRecords, woodDesignState, type WoodDesignRecord } from "../wood-design/design-record";
import { readWoodPurchase, woodPurchases } from "../wood-purchase/purchase-settings";
import { isWoodFabrication, readWoodFabrication, woodFabrications, type WoodFabricationIssue, type WoodFabricationSettings } from "./fabrication-settings";
import type { PieceCuts } from "./piece-cuts";
import { longSide } from "./piece-words";
import { setPiecesOf } from "./set-cuts";

/**
 * The pieces a shop or a saw cuts for wood framing: one row for each distinct
 * piece, with its mark, cuts, wood, hardware and nailing, where it goes, what
 * its design says and whether it is what was last issued.
 *
 * Two members share a mark only when every cut on them is the same within a
 * sixteenth of an inch and a tenth of a degree. What another part of the
 * model owns (wood, hardware, nailing, holes, designs) is read from there and
 * said to be missing where it is not stated. Nothing is assumed.
 */
type Elements = Readonly<Record<string, BimElement>>;
const STEP = 25.4 / 16;

export type PieceDesign = "passes" | "fails" | "stale" | "open" | "none";
/** Against the last issue. `new`: not in it. `changed_count`: the same piece, another number of them. `changed_holes`: as many of the same piece, with another hole or notch in one. */
export type PieceRevision = "not_issued" | "issued" | "new" | "changed_count" | "changed_holes";
export interface PieceWhere { readonly set: string; readonly key: string }
/** Where the middle of a hole or notch is in its member, mm: along it from the end named in `fromEnd`, before any slanted cut there, and across its depth from the edge in `fromEdge` ("bottom", "low", or a side of the plan, with north up the page). */
export interface HolePlace { readonly fromEnd: string; readonly fromEdge: string; readonly shape: "hole" | "notch" | "cut_through"; readonly alongMm: number; readonly upMm: number; readonly lengthMm: number; readonly heightMm: number; /** Of a round hole bored square through. */ readonly diameterMm: number | null }
/** `place` is null where the service doesn't pass through: it stands in the member or runs along inside it. */
export interface PieceHole { readonly set: string; readonly member: string; readonly service: string; readonly class: ServiceContactClass; readonly place: HolePlace | null }
export interface FabricatedPiece {
  readonly mark: string;
  readonly digest: string;
  readonly role: string;
  readonly size: string;
  /** The built-up member it is a ply of ("2-2x10"). */
  readonly assembly: string | null;
  readonly count: number;
  readonly cuts: PieceCuts;
  /** Species, grade and treatment, as a lumber order states them. */
  readonly wood: string | null;
  readonly hardware: readonly string[];
  readonly nailing: readonly string[];
  readonly holes: readonly PieceHole[];
  /** A short digest of those holes, over all its members; null with none. */
  readonly holesDigest: string | null;
  /** Its holes aren't the ones issued. False where the issue kept none to compare. */
  readonly holesChanged: boolean;
  readonly design: PieceDesign;
  readonly designWhy: string;
  readonly revision: PieceRevision;
  readonly where: readonly PieceWhere[];
}
export interface FabricationFinding { readonly code: string; readonly severity: "error" | "warning" | "info"; readonly message: string; readonly ids: readonly string[] }
export interface FabricatedTruss { readonly mark: string; readonly supplier: string | null; readonly count: number; readonly spanMm: number; readonly plies: number; readonly parts: readonly string[] }
export interface WoodFabricationRead {
  readonly id: string;
  readonly settings: WoodFabricationSettings | null;
  readonly issued: WoodFabricationIssue | null;
  readonly pieces: readonly FabricatedPiece[];
  /** Marks that were issued and that the framing no longer has. */
  readonly gone: readonly { readonly mark: string; readonly count: number }[];
  readonly trusses: readonly FabricatedTruss[];
  readonly findings: readonly FabricationFinding[];
  readonly complete: boolean;
  /** Something issued is no longer what the framing needs. */
  readonly stale: boolean;
  readonly dependsOn: readonly string[];
}
export const WOOD_FABRICATION_NOT_COVERED = "Shop tolerances, how much a cut may vary, camber, drying and movement, field conditions, and anything a supplier details (trusses, engineered wood, connectors). Holes and notches are listed where a modelled service passes, the size of the service as drawn, and are not drawn on the piece: which clearance to drill, and services in linked files, are left out. Whether a notch or seat is strong enough is a design check, not this list.";

const PREFIX: Readonly<Record<string, string>> = {
  rafter: "R", jack_rafter: "J", tail_rafter: "T", trimmer: "TR", header: "HD", hip_rafter: "H", valley_rafter: "V", valley_plate: "VP", purlin: "PU", rafter_tie: "RT", collar_tie: "CT", ridge_board: "RG", ridge_beam: "RB", post: "P", blocking: "BL",
  bottom_plate: "BP", top_plate: "TP", stud: "S", end_stud: "S", corner_stud: "S", tee_backing: "S", king_stud: "K", jack_stud: "JK", pack_stud: "PK", sill: "SL", cripple: "C", backing: "BK", pocket_stud: "PS",
  joist: "FJ", tail_joist: "FT", rim_joist: "RM", band_joist: "RM", girder: "G", bridging: "BR",
};
const prefixOf = (role: string) => PREFIX[role] ?? role.slice(0, 2).toUpperCase();
/** Seed old issues from their active marks and carry retired numbers forward.
 * Only one number per prefix is needed, regardless of the number of issues. */
function highestMarks(issued: WoodFabricationIssue | null, marks: WoodFabricationIssue["marks"] = []): Map<string, number> {
  const high = new Map(Object.entries(issued?.lastNumbers ?? {}));
  for (const [mark] of [...(issued?.marks ?? []), ...marks]) {
    const m = /^([A-Z]+)(\d+)$/.exec(mark);
    if (m?.[1]) high.set(m[1], Math.max(high.get(m[1]) ?? 0, Number(m[2])));
  }
  return high;
}

const r16 = (mm: number) => Math.round(mm / STEP);
const tenth = (deg: number) => Math.round(deg * 10);

/** What makes two pieces the same piece at the saw. */
export function pieceDigest(role: string, size: string, assembly: string | null, wood: string | null, c: PieceCuts): string {
  return inputDigest([role, size, assembly, wood, r16(c.longMm), r16(c.stickMm), c.ends.map((e) => [e.kind, tenth(e.faceDeg), tenth(e.tiltDeg), e.planes.map((p) => Math.sign(Math.round(p.nt * 1000) * Math.sign(p.ns)))]), c.seats.map((s) => [r16(s.atMm), r16(s.seatMm), r16(s.heelMm)]), r16(c.backing?.dropMm ?? 0)]);
}

const POINTS = ["east", "northeast", "north", "northwest", "west", "southwest", "south", "southeast"];
/** The end or edge an axis starts from. */
const startOf = (v: { readonly x: number; readonly y: number; readonly z: number }): string =>
  Math.abs(v.z) > 0.999 ? (v.z > 0 ? "bottom" : "top") : Math.abs(v.z) > 0.01 ? (v.z > 0 ? "low" : "high") : POINTS[(Math.round(Math.atan2(-v.y, -v.x) / (Math.PI / 4)) + 8) % 8] ?? "";
/** The hole as the member has it, from the check that judges it. */
function holePlace(cut: ServiceContact["cut"]): HolePlace | null {
  if (!cut || cut.shape === "lengthwise" || cut.shape === "stands_in") return null;
  const { from, to, alongFrom, alongTo, bore } = cut.inMember;
  return { fromEnd: startOf(cut.axes.along), fromEdge: startOf(cut.axes.across), shape: cut.shape === "bore" ? "hole" : cut.shape === "notch" ? "notch" : "cut_through", alongMm: ((alongFrom + alongTo) / 2) * 25.4, upMm: ((from + to) / 2) * 25.4, lengthMm: (alongTo - alongFrom) * 25.4, heightMm: (to - from) * 25.4, diameterMm: cut.shape === "bore" && bore ? bore.diameterIn * 25.4 : null };
}
/** Track what the issued list says to drill in each member. A replacement service with the same cut makes no change. */
const holesDigest = (holes: readonly PieceHole[]): string | null => {
  if (!holes.length) return null;
  const rows = holes.map(({ set, member, place: p }) => JSON.stringify(p
    ? [set, member, p.shape, p.fromEnd, p.fromEdge, r16(p.alongMm), r16(p.upMm), r16(p.lengthMm), r16(p.heightMm), p.diameterMm === null ? null : r16(p.diameterMm)]
    : [set, member, "not through"]));
  return inputDigest(rows.sort());
};

const RANK: Readonly<Record<PieceDesign, number>> = { fails: 0, stale: 1, open: 2, none: 3, passes: 4 };
function designOf(elements: Elements, records: readonly (WoodDesignRecord & { readonly id: string })[], units: UnitSystem): (set: string, p: { readonly key: string; readonly role: string; readonly openingId?: string }) => readonly [PieceDesign, string] {
  const states = new Map(records.map((r) => {
    const now = woodDesignState(elements, r, units);
    const good = r.status === "passes" || r.status === "selected";
    const bad = r.status === "fails" || r.status === "none_passes";
    const say: readonly [PieceDesign, string] = now.stale ? ["stale", now.reasons[0] ?? "the model changed since its design"] : bad ? ["fails", r.governing ?? "its design fails"] : !good ? ["open", `its design is ${r.status}`] : now.applied === false ? ["open", `its design chose ${r.selected ?? "another size"}`] : ["passes", r.governing ?? "its design passes"];
    return [r.id, say] as const;
  }));
  const of = new Map<string, (readonly [PieceDesign, string])[]>();
  const put = (k: string, r: { readonly id: string }) => { const s = states.get(r.id); if (s) of.set(k, [...(of.get(k) ?? []), s]); };
  for (const r of records) {
    if (r.member === "stud") put(`${r.framingId}|stud`, r);
    else if (r.member === "header") put(`${r.framingId}|header|${r.openingId ?? ""}`, r);
    // A path design names the member by its set and key.
    else put(r.member === "path_member" ? (r.memberKey ?? "").replace(/^beam:/, "").replace("~", "|") : `${r.framingId}|${r.memberKey ?? ""}`, r);
  }
  return (set, p) => [...(of.get(`${set}|${p.key}`) ?? []), ...(p.role === "stud" ? of.get(`${set}|stud`) ?? [] : []), ...(p.role === "header" ? of.get(`${set}|header|${p.openingId ?? ""}`) ?? [] : [])].sort((a, b) => RANK[a[0]] - RANK[b[0]])[0] ?? ["none", "no design is saved for it"];
}

const near = (a: number, b: number, by: number) => Math.abs(a - b) <= by + 1e-6;
/** The same piece at the saw. Compared with one piece of the group, so lengths either side of a rounding step aren't split. */
function samePiece(a: PieceCuts, b: PieceCuts): boolean {
  return near(a.stickMm, b.stickMm, STEP) && near(a.longMm, b.longMm, STEP) && a.seats.length === b.seats.length && near(a.backing?.dropMm ?? 0, b.backing?.dropMm ?? 0, STEP)
    && a.seats.every((s, i) => { const o = b.seats[i]; return o !== undefined && near(s.atMm, o.atMm, STEP) && near(s.seatMm, o.seatMm, STEP) && near(s.heelMm, o.heelMm, STEP); })
    && a.ends.every((e, i) => { const o = b.ends[i as 0 | 1]; return e.kind === o.kind && near(e.faceDeg, o.faceDeg, 0.1) && near(e.tiltDeg, o.tiltDeg, 0.1) && longSide(e, i === 0) === longSide(o, i === 0); });
}

const cache = new WeakMap<Elements, Map<string, WoodFabricationRead | null>>();
export function woodFabricationOf(elements: Elements, el: BimElement, units: UnitSystem = "imperial"): WoodFabricationRead | null {
  if (!isWoodFabrication(el)) return null;
  let by = cache.get(elements);
  if (!by) cache.set(elements, (by = new Map<string, WoodFabricationRead | null>()));
  const key = `${el.id}|${units}`;
  const hit = by.get(key);
  if (hit) return hit;
  const made = read(elements, el, units);
  by.set(key, made);
  return made;
}

function read(elements: Elements, el: BimElement, units: UnitSystem): WoodFabricationRead {
  const { settings, issued, problems } = readWoodFabrication(el);
  const findings: FabricationFinding[] = [];
  const find = (code: string, severity: FabricationFinding["severity"], ids: readonly string[], message: string) => findings.push({ code, severity, ids: [el.id, ...ids], message });
  const deps = new Set<string>();
  for (const p of problems) find("unreadable", "error", [], `${el.id}: ${p}. State it again.`);
  if (!settings) {
    if (!problems.length) find("unstated", "error", [], `${el.id} names no framing.`);
    return { id: el.id, settings, issued, pieces: [], gone: [], trusses: [], findings, complete: false, stale: issued !== null, dependsOn: [] };
  }
  const dep = (list: readonly string[] | undefined) => { for (const d of list ?? []) deps.add(d); };

  const all: { readonly set: string; readonly p: NonNullable<ReturnType<typeof setPiecesOf>>["pieces"][number] }[] = [];
  const trusses = new Map<string, FabricatedTruss>();
  const sets: string[] = [];
  for (const id of settings.framing) {
    deps.add(id);
    const r = setPiecesOf(elements, id, units);
    if (!r) { find("set-lost", "error", [id], `${id} is not wood wall, floor or roof framing in the model: none of its pieces are listed.`); continue; }
    dep(r.dependsOn);
    if (r.duplicateOf) { find("set-duplicate", "warning", [id], `${id} frames what ${r.duplicateOf} already does, so it adds nothing.`); continue; }
    if (!r.complete) find("set-incomplete", "error", [id], `${id} is incomplete, so pieces are missing from this list. Finish its framing before cutting.`);
    if (r.stale) find("set-stale", "warning", [id], `${id} was saved as parts and has changed since. This lists the framing as it is now, not the saved parts.`);
    sets.push(id);
    for (const p of r.pieces) all.push({ set: id, p });
    for (const t of r.trusses) {
      const k = `${t.mark}|${t.supplier ?? ""}|${Math.round(t.spanMm)}|${t.plies}`;
      const had = trusses.get(k);
      trusses.set(k, { mark: t.mark, supplier: t.supplier, spanMm: t.spanMm, plies: t.plies, count: (had?.count ?? 0) + 1, parts: [...(had?.parts ?? []), t.partId] });
    }
  }
  const mine = new Set(sets);
  for (const other of woodFabrications(elements)) {
    const twice = other.id === el.id ? [] : (readWoodFabrication(other).settings?.framing ?? []).filter((x) => mine.has(x));
    if (twice.length) { deps.add(other.id); find("listed-twice", "warning", [other.id, ...twice], `${twice.slice(0, 3).join(", ")} ${twice.length === 1 ? "is" : "are"} also in piece list ${other.id}: the same pieces would be cut twice.`); }
  }

  const wood = new Map<string, string>();
  for (const o of lumberOrders(elements)) {
    const r = lumberOrderOf(elements, o, units);
    if (!r?.settings?.sets.some((s) => mine.has(s))) continue;
    deps.add(o.id);
    for (const g of r.groups) for (const p of g.pieces) if (!wood.has(`${p.set}|${p.member}`)) wood.set(`${p.set}|${p.member}`, [g.material.species, g.material.grade, g.material.treatment].filter(Boolean).join(", "));
  }
  const hardware = new Map<string, Set<string>>();
  for (const s of connectorSets(elements)) {
    const r = connectorSetOf(elements, s, units);
    for (const c of r?.connections ?? []) for (const p of c.points) {
      const set = sets.find((x) => p.id.startsWith(`${x}/`));
      if (!set) continue;
      deps.add(s.id);
      const k = `${set}|${p.id.slice(set.length + 1).replace(/\/(?:a|b|top|base)$/, "")}`;
      const at = hardware.get(k) ?? new Set<string>();
      at.add(c.product ? [c.product.maker, c.product.model].filter(Boolean).join(" ") : `${c.id}: no product chosen`);
      hardware.set(k, at);
    }
  }
  const schedule = woodPurchases(elements).flatMap((x) => {
    const s = readWoodPurchase(x).settings;
    if (!s?.framing.some((f) => mine.has(f))) return [];
    deps.add(x.id);
    return (s.fastening ?? []).map((row) => ({ row, framing: s.framing }));
  });
  const nailing = (set: string, role: string) => schedule.filter(({ row, framing }) => framing.includes(set) && row.roles.includes(role) && (!row.sets || row.sets.includes(set))).map(({ row }) => row.id);
  const holes = new Map<string, PieceHole[]>();
  if (hasFramingServices(elements)) {
    const c = serviceContactsOf(elements, sets, units);
    dep(c.dependsOn);
    for (const x of c.contacts) if (x.class !== "intended" && x.class !== "clearance") { const k = `${x.hostId}|${x.member}`; holes.set(k, [...(holes.get(k) ?? []), { set: x.hostId, member: x.member, service: x.serviceId, class: x.class, place: holePlace(x.cut) }]); }
  }
  const records = woodDesignRecords(elements).filter((r) => mine.has(r.framingId) || sets.some((s) => (r.memberKey ?? "").includes(`${s}~`)));
  for (const r of records) deps.add(r.id);
  const design = designOf(elements, records, units);

  interface Group { digest: string; first: (typeof all)[number]; wood: string | null; where: PieceWhere[]; hardware: Set<string>; nailing: Set<string>; holes: PieceHole[]; design: readonly [PieceDesign, string] }
  const alike = new Map<string, Group[]>();
  // Longest first, so a group is named by a piece that is there whatever order the framing lists them in.
  for (const x of [...all].sort((a, b) => b.p.cuts.stickMm - a.p.cuts.stickMm || (`${a.set}|${a.p.key}` < `${b.set}|${b.p.key}` ? -1 : 1))) {
    const k = `${x.set}|${x.p.key}`;
    const of = wood.get(k) ?? null;
    const kind = JSON.stringify([x.p.role, x.p.size, x.p.assembly ?? null, of]);
    const had = alike.get(kind) ?? [];
    alike.set(kind, had);
    let g = had.find((o) => samePiece(o.first.p.cuts, x.p.cuts));
    if (!g) had.push((g = { digest: pieceDigest(x.p.role, x.p.size, x.p.assembly ?? null, of, x.p.cuts), first: x, wood: of, where: [], hardware: new Set<string>(), nailing: new Set<string>(), holes: [], design: ["passes", ""] }));
    g.where.push({ set: x.set, key: x.p.key });
    for (const h of hardware.get(k) ?? []) g.hardware.add(h);
    for (const n of nailing(x.set, x.p.role)) g.nailing.add(n);
    g.holes.push(...(holes.get(k) ?? []));
    // The group is only as good as its worst member.
    const d = design(x.set, x.p);
    if (g.where.length === 1 || RANK[d[0]] < RANK[g.design[0]]) g.design = d;
  }
  const groups = [...alike.values()].flat();
  // The way an issued piece is told from another. Two groups never share one: the shorter would have joined the longer.
  const digests = new Set(groups.map((g) => g.digest));

  // An issued mark stays with its piece. A new piece takes the next number: a mark the shop holds is never given to another.
  const marks = new Map(issued?.marks.map(([mark, digest, count]) => [digest, { mark, count }] as const));
  const drilled = issued?.holes ? new Map(issued.holes) : null;
  const next = highestMarks(issued);
  const ordered = [...groups].sort((a, b) => prefixOf(a.first.p.role).localeCompare(prefixOf(b.first.p.role)) || a.first.p.size.localeCompare(b.first.p.size, "en", { numeric: true }) || b.first.p.cuts.longMm - a.first.p.cuts.longMm || (a.digest < b.digest ? -1 : 1));
  const pieces = ordered.map((g): FabricatedPiece => {
    const p = g.first.p;
    const had = marks.get(g.digest);
    const prefix = prefixOf(p.role);
    const n = (next.get(prefix) ?? 0) + 1;
    if (!had) next.set(prefix, n);
    const now = holesDigest(g.holes);
    const holesChanged = had !== undefined && drilled !== null && (drilled.get(had.mark) ?? null) !== now;
    return {
      mark: had?.mark ?? `${prefix}${n}`, digest: g.digest, role: p.role, size: p.size, assembly: p.assembly ?? null, count: g.where.length, cuts: p.cuts, wood: g.wood, hardware: [...g.hardware].sort(), nailing: [...g.nailing].sort(), holes: g.holes, holesDigest: now, holesChanged,
      design: g.design[0], designWhy: g.design[1], revision: !issued ? "not_issued" : !had ? "new" : had.count !== g.where.length ? "changed_count" : holesChanged ? "changed_holes" : "issued", where: g.where,
    };
  });
  const gone = (issued?.marks ?? []).filter(([, digest]) => !digests.has(digest)).map(([mark, , count]) => ({ mark, count }));
  const stale = issued !== null && (gone.length > 0 || pieces.some((p) => p.revision !== "issued"));

  const few = (l: readonly string[]) => `${l.slice(0, 6).join(", ")}${l.length > 6 ? ` and ${l.length - 6} more` : ""}`;
  if (stale && issued) {
    const added = pieces.filter((p) => p.revision === "new").map((p) => p.mark);
    const other = pieces.filter((p) => p.revision === "changed_count").map((p) => p.mark);
    const moved = pieces.filter((p) => p.holesChanged).map((p) => p.mark);
    find("issued-stale", "warning", [], `The framing changed since revision ${issued.revision} was issued on ${issued.date}. ${[added.length ? `New: ${few(added)}.` : "", other.length ? `Another number of: ${few(other)}.` : "", moved.length ? `Holes or notches changed in: ${few(moved)}.` : "", gone.length ? `No longer used: ${few(gone.map((g) => g.mark))}.` : ""].filter(Boolean).join(" ")} Tell whoever cuts from it.`);
  }
  if (issued && !issued.holes && pieces.some((p) => p.holes.length)) find("holes-not-issued", "info", [], `Revision ${issued.revision} was issued before holes were kept with the pieces, so a hole that moved since doesn't show. Issue the list again to keep them.`);
  const bare = pieces.filter((p) => p.wood === null).map((p) => p.mark);
  if (bare.length) find("wood-unstated", "warning", [], `No lumber order states the species and grade of ${few(bare)}.`);
  const plain = pieces.filter((p) => p.nailing.length === 0).map((p) => p.mark);
  if (plain.length) find("nailing-unstated", "info", [], `No fastening schedule names ${few(plain)}.`);
  const bad = pieces.filter((p) => p.design === "fails").map((p) => p.mark);
  if (bad.length) find("design-fails", "error", [], `The saved design of ${few(bad)} fails. Don't cut ${bad.length === 1 ? "it" : "them"} yet.`);
  const cut = pieces.filter((p) => p.holes.some((h) => h.class === "prohibited_cut" || h.class === "physical_clash")).map((p) => p.mark);
  if (cut.length) find("service-cuts", "error", [], `A service run, fitting or box cuts ${few(cut)} past what is allowed. Move it, or change the framing, before cutting.`);
  const open = [...new Set(pieces.flatMap((p) => p.cuts.open.map((t) => `${p.mark}: ${t}`)))];
  for (const t of open.slice(0, 12)) find("left-to-framer", "info", [], t);
  if (trusses.size) find("trusses", "info", [], `${[...trusses.values()].reduce((n, t) => n + t.count, 0)} trusses are cut and plated by their supplier: use the supplier's shop drawings.`);
  const order = { error: 0, warning: 1, info: 2 };
  return {
    id: el.id, settings, issued, pieces, gone, trusses: [...trusses.values()], findings: findings.sort((a, b) => order[a.severity] - order[b.severity]), complete: !findings.some((f) => f.severity === "error"), stale,
    dependsOn: [...deps].filter((d) => d !== el.id && elements[d]).sort(),
  };
}

/** What to store when the list is issued as it is now. */
export const issueOf = (r: WoodFabricationRead, as: Pick<WoodFabricationIssue, "revision" | "date" | "note">): WoodFabricationIssue => {
  const marks: WoodFabricationIssue["marks"] = r.pieces.map((p) => [p.mark, p.digest, p.count]);
  return { ...as, marks, holes: r.pieces.flatMap((p) => (p.holesDigest ? [[p.mark, p.holesDigest] as [string, string]] : [])), lastNumbers: Object.fromEntries(highestMarks(r.issued, marks)) };
};
