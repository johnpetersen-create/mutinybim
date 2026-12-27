// SPDX-License-Identifier: Apache-2.0
import { fineLengthText, levelOf, organizationOf, phasesCoexist, runOuterSize, sizeHeight, sizeWidth, tradeSizeEnvelope, type BimElement, type UnitSystem, type Vec2 } from "@permitzip/bim-kernel";
import { codeRecordFor, codeRecordIds, type CodeRecordRead } from "../code-record";
import { floorFramingOf } from "../wood-floor/floor-framing-from-model";
import { isFloorFraming } from "../wood-floor/floor-framing-settings";
import { roofFramingOf } from "../wood-roof/roof-framing-from-model";
import { isRoofFraming } from "../wood-roof/roof-framing-settings";
import { wallFramingOf } from "../wood-framing/wall-framing-from-model";
import { isWallFraming } from "../wood-framing/wall-framing-settings";
import { cutsTooClose, judgeCut, SHIELD_EDGE_IN, type CutMember, type CutMemberKind, type CutStatus, type MemberCut } from "./cutting-rules";

/**
 * What the pipes, ducts and conduits cut out of a wood framing set: each run
 * against each stud, plate, joist and rafter it meets, by the members' real
 * boxes. Worked out on every read; nothing is stored, cut or moved.
 *
 * A run that only touches a member, or passes between two, cuts nothing. One
 * that crosses it makes a hole or a notch as big as the run itself (its
 * outside size, insulation included), so a real hole is a little bigger. One
 * that runs along inside a member, or down through its depth, is no hole at
 * all: that is always a clash.
 *
 * The engineer owns the member and the trade owns the run. Each cut lists
 * what either can do; neither element is changed.
 */
type Elements = Readonly<Record<string, BimElement>>;
type Run = Extract<BimElement, { kind: "run_segment" }>;
interface P3 { readonly x: number; readonly y: number; readonly z: number }
const IN = 25.4;
const RULE = "IRC cutting, boring and notching";
const IMPLEMENTED = [{ family: "irc", edition: "2021", rule: RULE }] as const;
/** Overlap below this is contact, mm. */
const CONTACT_MM = 1;
/** Below this share of its direction across the member's thickness, a run goes along the member's face, not through it. */
const THROUGH = 0.25;

/** A member's box: a corner and three square axes with their lengths, mm. `d` is its depth, the way the code measures a cut. */
export interface CutBox { readonly key: string; readonly role: string; readonly size: string; readonly kind: CutMemberKind; readonly bearing: CutMember["bearing"]; readonly corner: P3; readonly l: P3; readonly d: P3; readonly t: P3; readonly length: number; readonly depth: number; readonly thickness: number }
export interface FramingCut {
  readonly member: string;
  readonly role: string;
  readonly size: string;
  readonly shape: MemberCut["shape"] | "lengthwise";
  /** How much of the member's depth it takes, and how much wood is left at its nearer edge, mm. */
  readonly cutMm: number;
  readonly edgeMm: number;
  readonly depthMm: number;
  /** World place of the cut, mm. */
  readonly at: P3;
  /** `not_checked`: no confirmed IRC 2021 Code of Record, so only the size is given. */
  readonly status: CutStatus | "not_checked";
  readonly clause: string;
  readonly why: string;
  /** A pipe this near an edge needs a steel shield plate unless it is cast iron or galvanized steel (P2603.2.1). */
  readonly shieldPlate: boolean;
}
export interface FramingCutGroup {
  readonly runId: string;
  readonly systemId: string;
  readonly framingId: string;
  /** The worst of its cuts. */
  readonly status: FramingCut["status"];
  readonly cuts: readonly FramingCut[];
  /** What can be done, the trade's options first. */
  readonly options: readonly { readonly owner: "trade" | "structural"; readonly text: string }[];
}
export interface FramingCutsRead { readonly framingId: string; readonly record: CodeRecordRead; readonly groups: readonly FramingCutGroup[]; readonly dependsOn: readonly string[] }

const sub = (a: P3, b: P3): P3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const dot = (a: P3, b: P3) => a.x * b.x + a.y * b.y + a.z * b.z;
const unit = (a: P3): P3 => { const l = Math.hypot(a.x, a.y, a.z) || 1; return { x: a.x / l, y: a.y / l, z: a.z / l }; };
const cross = (a: P3, b: P3): P3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const UP: P3 = { x: 0, y: 0, z: 1 };
const flat = (a: Vec2, b: Vec2): P3 => unit({ x: b.x - a.x, y: b.y - a.y, z: 0 });
const ENGINEERED = new Set(["i_joist", "lvl", "lsl", "psl", "rim_board", "glulam"]);
const STUDS = new Set(["stud", "end_stud", "corner_stud", "king_stud", "jack_stud", "pack_stud", "pocket_stud", "cripple"]);

export const isWoodFramingSet = (el: BimElement): boolean => isWallFraming(el) || isFloorFraming(el) || isRoofFraming(el);

/** An upright box on a plan rectangle: along its longer side, or up it for a stud. */
function boxOf(outline: readonly Vec2[], z0: number, z1: number, upright: P3 | null): Pick<CutBox, "corner" | "l" | "d" | "t" | "length" | "depth" | "thickness"> | null {
  const [a, b, , d] = outline;
  if (!a || !b || !d) return null;
  const e1 = flat(a, b), e2 = flat(a, d);
  const n1 = Math.hypot(b.x - a.x, b.y - a.y), n2 = Math.hypot(d.x - a.x, d.y - a.y);
  const corner = { ...a, z: z0 };
  if (upright) {
    // `upright` is the way along the wall: a stud's thickness runs that way and its depth across.
    const first = Math.abs(dot(e1, upright)) >= Math.abs(dot(e2, upright));
    return { corner, l: UP, length: z1 - z0, ...(first ? { t: e1, thickness: n1, d: e2, depth: n2 } : { t: e2, thickness: n2, d: e1, depth: n1 }) };
  }
  if (Math.abs(dot(e1, e2)) > 1e-6) {
    // An end cut at an angle: the straight box around it, along its longer side.
    const l = n1 >= n2 ? e1 : e2;
    const side = n1 >= n2 ? e2 : e1;
    const t = unit(sub(side, { x: l.x * dot(side, l), y: l.y * dot(side, l), z: 0 }));
    const on = (e: P3) => outline.map((p) => (p.x - a.x) * e.x + (p.y - a.y) * e.y);
    const [ls, ts] = [on(l), on(t)];
    const [l0, t0] = [Math.min(...ls), Math.min(...ts)];
    return { corner: { x: a.x + l.x * l0 + t.x * t0, y: a.y + l.y * l0 + t.y * t0, z: z0 }, d: UP, depth: z1 - z0, l, length: Math.max(...ls) - l0, t, thickness: Math.max(...ts) - t0 };
  }
  return { corner, d: UP, depth: z1 - z0, ...(n1 >= n2 ? { l: e1, length: n1, t: e2, thickness: n2 } : { l: e2, length: n2, t: e1, thickness: n1 }) };
}

/** Every member of a framing set as a box to cut, world mm. Trusses have no members of their own here. */
export function cutBoxesOf(elements: Elements, el: BimElement, units?: UnitSystem): { readonly boxes: readonly CutBox[]; readonly dependsOn: readonly string[]; readonly wallId: string | null } {
  const base = levelOf(elements, el)?.elevationMm ?? 0;
  const boxes: CutBox[] = [];
  if (isWallFraming(el)) {
    const read = wallFramingOf(elements, el, units);
    const wall = read?.wallId ? elements[read.wallId] : undefined;
    if (!read || read.duplicateOf || wall?.kind !== "wall") return { boxes, dependsOn: read?.dependsOn ?? [], wallId: read?.wallId ?? null };
    const along = flat(wall.start, wall.end);
    const bearing = read.settings.settings.bearing ?? null;
    for (const m of read.members) {
      // A stud laid flat has no face the code's stud limits are measured on.
      const kind: CutMemberKind = STUDS.has(m.role) && m.u1 - m.u0 <= m.v1 - m.v0 ? "stud" : m.role === "top_plate" || m.role === "bottom_plate" ? m.role : m.role === "header" ? "joist" : "other";
      const made = boxOf(m.outline, base + m.zBottom, base + m.zTop, kind === "stud" ? along : null);
      if (!made) continue;
      // A plate lies flat: the code measures its cut across its width, and a riser goes through its thickness.
      const lies = kind === "top_plate" || kind === "bottom_plate" || m.role === "sill";
      boxes.push({ key: m.key, role: m.role, size: m.size, kind, bearing, ...made, ...(lies ? { d: made.t, depth: made.thickness, t: made.d, thickness: made.depth } : {}) });
    }
    return { boxes, dependsOn: read.dependsOn, wallId: read.wallId };
  }
  if (isFloorFraming(el)) {
    const read = floorFramingOf(elements, el, units);
    if (!read || read.duplicateOf) return { boxes, dependsOn: read?.dependsOn ?? [], wallId: null };
    const s = read.settings.settings;
    const kinds = new Map<string, string>([s.joist, s.rim].flatMap((x) => (x ? [[x.label, x.kind] as const] : [])));
    for (const m of read.members) {
      const made = m.role === "post" ? null : boxOf(m.outline, base + m.zBottom, base + m.zTop, null);
      if (!made) continue;
      const stock = kinds.get(m.size);
      boxes.push({ key: m.key, role: m.role, size: m.size, kind: m.role === "bridging" ? "other" : (stock ? ENGINEERED.has(stock) : !SAWN.test(m.size)) ? "engineered" : "joist", bearing: null, ...made });
    }
    return { boxes, dependsOn: read.dependsOn, wallId: null };
  }
  if (!isRoofFraming(el)) return { boxes, dependsOn: [], wallId: null };
  const read = roofFramingOf(elements, el, units);
  if (!read || read.duplicateOf) return { boxes, dependsOn: read?.dependsOn ?? [], wallId: null };
  for (const m of read.members) {
    if (m.role === "post") continue;
    const plan = flat(m.a, m.b);
    const l = unit({ x: plan.x, y: plan.y, z: m.slope });
    const t = unit(cross(UP, plan));
    const d = unit(cross(l, t));
    const dUp = d.z < 0 ? { x: -d.x, y: -d.y, z: -d.z } : d;
    const topA = m.top.z + (m.a.x - m.top.at.x) * m.top.rise.x + (m.a.y - m.top.at.y) * m.top.rise.y;
    const foot: P3 = { x: m.a.x - (t.x * m.widthMm) / 2 - dUp.x * m.depthMm, y: m.a.y - (t.y * m.widthMm) / 2 - dUp.y * m.depthMm, z: topA - dUp.z * m.depthMm };
    boxes.push({ key: m.key, role: m.role, size: m.size, kind: SAWN.test(m.size) ? "joist" : "engineered", bearing: null, corner: foot, l, d: dUp, t, length: m.lengthMm, depth: m.depthMm, thickness: m.widthMm });
  }
  return { boxes, dependsOn: read.dependsOn, wallId: null };
}
/** "2x10", "3-2x12", "6x6": sawn sizes. Anything else is a product's own label. */
const SAWN = /^(\d+-)?\d+x\d+$/;

interface RunLine { readonly a: P3; readonly b: P3; readonly dir: P3; readonly round: boolean; readonly w: number; readonly h: number }
function lineOf(elements: Elements, run: Run): RunLine | null {
  const z = levelOf(elements, run)?.elevationMm ?? 0;
  const a = { x: run.start.x, y: run.start.y, z: z + run.start.z }, b = { x: run.end.x, y: run.end.y, z: z + run.end.z };
  if (Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) < 1) return null;
  const trade = tradeSizeEnvelope(run.size);
  if (trade?.basis === "standard") return { a, b, dir: unit(sub(b, a)), round: true, w: trade.diameterMm, h: trade.diameterMm };
  const size = runOuterSize(run.size, run.insulation);
  return { a, b, dir: unit(sub(b, a)), round: size.shape === "round" || size.shape === "pipe", w: sizeWidth(size), h: sizeHeight(size) };
}

/** What one straight run cuts out of one member, or null when they only touch or miss. */
export function cutOf(box: CutBox, run: RunLine): { readonly shape: FramingCut["shape"]; readonly cut: MemberCut; readonly at: P3 } | null {
  const rel = (p: P3) => { const q = sub(p, box.corner); return { l: dot(q, box.l), d: dot(q, box.d), t: dot(q, box.t) }; };
  const A = rel(run.a), B = rel(run.b);
  const dt = dot(run.dir, box.t);
  // The run's own cross axes, for a box section: level across it, and up.
  const side = Math.abs(run.dir.z) > 0.999 ? { x: 1, y: 0, z: 0 } : unit(cross(UP, run.dir));
  const top = unit(cross(run.dir, side));
  const reach = (u: P3) => run.round ? run.w / 2 : (Math.abs(dot(side, u)) * run.w + Math.abs(dot(top, u)) * run.h) / 2;
  const clip = (lo: number, hi: number): [number, number] | null => {
    const span = B.t - A.t;
    if (Math.abs(span) < 1e-9) return A.t > lo && A.t < hi ? [0, 1] : null;
    const s0 = (lo - A.t) / span, s1 = (hi - A.t) / span;
    const from = Math.max(0, Math.min(s0, s1)), to = Math.min(1, Math.max(s0, s1));
    return to > from ? [from, to] : null;
  };
  const place = (s: number): P3 => ({ x: run.a.x + (run.b.x - run.a.x) * s, y: run.a.y + (run.b.y - run.a.y) * s, z: run.a.z + (run.b.z - run.a.z) * s });
  if (Math.abs(dt) >= THROUGH) {
    const part = clip(CONTACT_MM, box.thickness - CONTACT_MM);
    if (!part) return null;
    // A plane square to the thickness cuts a slanting run in a longer shape: by its slant that way.
    const range = (from: number, to: number, u: P3): [number, number] => { const r = reach(u) * Math.hypot(1, dot(run.dir, u) / dt); return [Math.min(from, to) - r, Math.max(from, to) + r]; };
    const at = (k: "l" | "d", s: number) => A[k] + (B[k] - A[k]) * s;
    const [l0, l1] = range(at("l", part[0]), at("l", part[1]), box.l);
    const [d0, d1] = range(at("d", part[0]), at("d", part[1]), box.d);
    if (Math.min(l1, box.length) - Math.max(l0, 0) <= CONTACT_MM || Math.min(d1, box.depth) - Math.max(d0, 0) <= CONTACT_MM) return null;
    const low = d0 <= CONTACT_MM, high = d1 >= box.depth - CONTACT_MM;
    const cut: MemberCut = {
      shape: low && high ? "severed" : low || high ? "notch" : "bore", round: run.round, ...(low !== high ? { edge: low ? "bottom" as const : "top" as const } : {}),
      from: Math.max(0, d0) / IN, to: Math.min(box.depth, d1) / IN, alongFrom: Math.max(0, l0) / IN, alongTo: Math.min(box.length, l1) / IN,
    };
    return { shape: cut.shape, cut, at: place((part[0] + part[1]) / 2) };
  }
  // Along the member's face: it takes wood only where it is sunk into the thickness.
  const rt = reach(box.t);
  const part = clip(CONTACT_MM - rt, box.thickness - CONTACT_MM + rt);
  if (!part) return null;
  let [s0, s1] = part;
  for (const [k, r, size] of [["l", reach(box.l), box.length], ["d", reach(box.d), box.depth]] as const) {
    const span = B[k] - A[k];
    const lo = CONTACT_MM - r, hi = size - CONTACT_MM + r;
    if (Math.abs(span) < 1e-9) { if (A[k] <= lo || A[k] >= hi) return null; continue; }
    const x = (lo - A[k]) / span, y = (hi - A[k]) / span;
    s0 = Math.max(s0, Math.min(x, y)); s1 = Math.min(s1, Math.max(x, y));
  }
  if (s1 <= s0) return null;
  const ends = [s0, s1].map((s) => ({ l: A.l + (B.l - A.l) * s, d: A.d + (B.d - A.d) * s }));
  const [e0, e1] = ends as [{ l: number; d: number }, { l: number; d: number }];
  const rl = reach(box.l), rd = reach(box.d);
  return { shape: "lengthwise", at: place((s0 + s1) / 2), cut: { shape: "severed", round: run.round, from: Math.max(0, Math.min(e0.d, e1.d) - rd) / IN, to: Math.min(box.depth, Math.max(e0.d, e1.d) + rd) / IN, alongFrom: Math.max(0, Math.min(e0.l, e1.l) - rl) / IN, alongTo: Math.min(box.length, Math.max(e0.l, e1.l) + rl) / IN } };
}

const RANK: Record<FramingCut["status"], number> = { over: 4, review: 3, not_checked: 2, not_covered: 1, ok: 0 };

/** Every run's cuts in one framing set. Sentences print in `units`. Give `runs` to look at only those; otherwise every pipe, duct and conduit in the model. */
export function framingCutsOf(elements: Elements, set: BimElement, units: UnitSystem = "imperial", runs?: readonly Run[]): FramingCutsRead | null {
  if (!isWoodFramingSet(set)) return null;
  const { boxes, dependsOn } = cutBoxesOf(elements, set, units);
  const record = codeRecordFor(elements, "irc", RULE, IMPLEMENTED);
  const words = (mm: number) => fineLengthText(mm, units);
  // The clauses' own inches, or the model's millimetres.
  const say = units === "imperial" ? undefined : (inches: number) => words(inches * IN);
  const org = organizationOf({ elements, connections: [] });
  const found: { run: Run; box: CutBox; hit: NonNullable<ReturnType<typeof cutOf>> }[] = [];
  const list = runs ?? Object.values(elements).filter((e): e is Run => e.kind === "run_segment");
  for (const run of list) {
    if (run.flex || !phasesCoexist(org, set, run)) continue;
    const line = lineOf(elements, run);
    if (!line) continue;
    for (const box of boxes) { const hit = cutOf(box, line); if (hit) found.push({ run, box, hit }); }
  }
  const groups: FramingCutGroup[] = [];
  for (const run of [...new Set(found.map((f) => f.run))]) {
    const mine = found.filter((f) => f.run === run);
    const bands: { diameterIn: number; from: number; to: number; stud: boolean }[] = [];
    const cuts = mine.map(({ box, hit }): FramingCut => {
      const { cut } = hit;
      const member: CutMember = { kind: box.kind, bearing: box.bearing, depthIn: box.depth / IN, thicknessIn: box.thickness / IN, lengthIn: box.length / IN };
      const verdict = judgeCut(member, cut, say);
      if (verdict.allowed) bands.push({ ...verdict.allowed, stud: box.kind === "stud" });
      const near = found.filter((o) => o.run !== run && o.box === box && o.hit.shape !== "lengthwise").map((o) => cutsTooClose(box.kind, cut, o.hit.cut, say)).find((x) => x !== null);
      const lengthwise = hit.shape === "lengthwise";
      const deep = lengthwise && cut.alongTo - cut.alongFrom < cut.to - cut.from + 1;
      const edgeIn = Math.min(cut.from, member.depthIn - cut.to);
      const judged = lengthwise
        ? { status: "over" as const, clause: box.kind === "stud" ? "R602.6" : "R502.8.1", why: deep ? "it runs down through the member's depth, not across it" : "it runs along inside the member" }
        : !record.ok ? { status: hit.shape === "severed" && box.kind !== "bottom_plate" && box.kind !== "top_plate" ? "over" as const : "not_checked" as const, clause: "", why: hit.shape === "severed" ? "it cuts the member right through" : `not judged: ${record.reason}` }
        : near ? { status: "over" as const, clause: verdict.clause, why: near } : verdict;
      return {
        member: box.key, role: box.role, size: box.size, shape: hit.shape, cutMm: (cut.to - cut.from) * IN, edgeMm: Math.max(0, edgeIn) * IN, depthMm: box.depth, at: hit.at,
        status: judged.status, clause: judged.clause, why: judged.why, shieldPlate: record.ok && !lengthwise && box.kind !== "other" && run.size.shape === "pipe" && edgeIn < SHIELD_EDGE_IN - 0.01,
      };
    }).sort((a, b) => RANK[b.status] - RANK[a.status] || (a.member < b.member ? -1 : 1));
    const [worst] = cuts;
    if (!worst) continue;
    const options: { owner: "trade" | "structural"; text: string }[] = [];
    if (worst.status === "over" || worst.status === "review") {
      const mixed = new Set(bands.map((b) => b.stud)).size > 1;
      const from = Math.max(...bands.map((b) => b.from)), to = Math.min(...bands.map((b) => b.to)), most = Math.min(...bands.map((b) => b.diameterIn));
      const wide = Math.max(...cuts.map((c) => c.cutMm)) / IN;
      if (worst.shape !== "lengthwise" && bands.length && !mixed && wide <= most + 0.01 && to >= from) options.push({ owner: "trade", text: to - from < 0.05 ? `keep its center at the middle of the member's depth` : `keep its center ${words(from * IN)} to ${words(to * IN)} from the member's ${bands[0]?.stud ? "face" : "bottom"}` });
      if (worst.shape !== "lengthwise" && bands.length && !mixed && wide > most + 0.01 && most > 0) options.push({ owner: "trade", text: `use a run ${words(most * IN)} or less across, or route it clear of the framing` });
      if (options.length === 0) options.push({ owner: "trade", text: "route it between the members, or clear of the framing" });
      options.push({ owner: "structural", text: isWallFraming(set) ? "deepen or double the studs, or frame an opening for it" : isFloorFraming(set) ? "frame an opening with headers and trimmers, deepen the joists, or design the member with the cut in it" : "frame an opening for it, or design the member with the cut in it" });
    }
    if (cuts.some((c) => c.shieldPlate)) options.push({ owner: "trade", text: "fit steel shield plates (0.0575 in, 16 ga) unless the pipe is cast iron or galvanized steel (P2603.2.1)" });
    groups.push({ runId: run.id, systemId: run.systemId, framingId: set.id, status: worst.status, cuts, options });
  }
  groups.sort((a, b) => RANK[b.status] - RANK[a.status] || (a.runId < b.runId ? -1 : 1));
  return { framingId: set.id, record, groups, dependsOn: [...dependsOn, ...codeRecordIds(elements, "irc")] };
}
