// SPDX-License-Identifier: Apache-2.0
import { areaConvexPieces, ceilingHeightAtPoint, derivedId, elementsOfKind, recordsOfKinds, lengthText, levelOf, pointInPolygon, type BimElement, type Command, type PartTypeDefinition, type Vec2 } from "@permitzip/bim-kernel";
import { codeRecordFor, codeRecordIds, type CodeRecordRead } from "../code-record";
import { inputDigest } from "../json-parts";
import { STRUCTURAL_MATERIAL } from "../materials";
import { floorFramingOf } from "../wood-floor/floor-framing-from-model";
import { isFloorFraming } from "../wood-floor/floor-framing-settings";
import { openingsOf, wallFramingOf, type PlacedMember, type WallFramingRead } from "../wood-framing/wall-framing-from-model";
import { isWallFraming } from "../wood-framing/wall-framing-settings";
import { isRoofFraming } from "../wood-roof/roof-framing-settings";
import { FIRE_BLOCK_PART_KEYS, FIREBLOCK_MATERIALS, isFireBlocking, readFireBlockingSettings, savedValues, type FireBlockingDecision, type FireBlockingSettings } from "./fire-blocking-settings";
import { draftstopLayout, type Draftstop } from "./draftstops";
import { openPlateLengths, studBays, type StudBay } from "./stud-bays";

/**
 * Fire blocking worked out from the framing, by IRC 2021 R302.11 and R302.12.
 *
 * What the model can settle:
 * - a stud wall's base and top: its plates close the stud spaces there, and a
 *   length with no plate is reported;
 * - a stud wall that runs past a framed floor beside it: a block in each stud
 *   space at the ceiling level (the joists' underside) and the floor level
 *   (their top), R302.11 item 1.1;
 * - studs the full depth of the wall close it horizontally in every space, so
 *   item 1.2's 10 ft is met without a block.
 *
 * What it can't settle is asked, never assumed: a ceiling hung below the plate
 * (does the wall board carry on up?), two rows of studs side by side, stairs
 * (their concealed spaces are not modeled), a two-family cornice, a floor over
 * 1,000 sq ft whose ceiling isn't stated (draftstopping; once it is, the
 * engineer can have draftstops laid out beside the joists). Openings around
 * services at floor and ceiling levels are the model check's, which reads the
 * services' bodies. Structural blocking is counted apart: it is not taken as
 * fire blocking. No fire-resistance rating is stated for anything.
 */

type Elements = Readonly<Record<string, BimElement>>;
export const IRC_RULE_EDITION = "2021";
const IRC_RULE = "R302.11 fireblocking and R302.12 draftstopping";
export const IRC_RULES = [{ family: "irc", edition: IRC_RULE_EDITION, rule: IRC_RULE }] as const;
/** R302.12: the concealed space is divided so no area is over this. */
export const DRAFTSTOP_FT2 = 1000;
const FT2 = 304.8 * 304.8;
const LUMBER_MM = 38.1;

export type FirePlaceKind = "plates" | "wall_at_floor" | "wall_at_ceiling" | "dropped_ceiling" | "parallel_studs" | "stairs" | "cornice" | "draftstop";
export interface FirePlace {
  readonly key: string;
  readonly kind: FirePlaceKind;
  readonly section: string;
  /** met: the framing closes it. blocked: blocks are cut or counted here. input: the engineer has to say. noted: the engineer has. */
  readonly status: "met" | "blocked" | "input" | "noted";
  readonly text: string;
  readonly ids: readonly string[];
  readonly at: Vec2;
  /** World mm. */
  readonly z: number;
  /** Stud spaces to fill here. */
  readonly spaces: number;
}
export interface FireBlock {
  readonly id: string;
  readonly key: string;
  readonly place: string;
  readonly wallId: string;
  /** The studs' stock. */
  readonly size: string;
  readonly lengthMm: number;
  readonly outline: readonly Vec2[];
  /** World mm. */
  readonly z0: number;
  readonly z1: number;
}
export interface FireFinding { readonly code: string; readonly severity: "error" | "warning" | "info"; readonly message: string; readonly ids: readonly string[]; readonly at?: Vec2; readonly z?: number }
export interface FireWall { readonly set: BimElement; readonly read: WallFramingRead; readonly z: number }
export interface FireBlockingRead {
  readonly id: string;
  readonly settings: FireBlockingSettings;
  readonly record: CodeRecordRead;
  readonly places: readonly FirePlace[];
  readonly blocks: readonly FireBlock[];
  /** Draftstops laid out where the engineer asked for them (R302.12). */
  readonly draftstops: readonly (Draftstop & { readonly place: string; readonly under: number; readonly top: number })[];
  /** Face area of the material in each place, mm², where it is not cut as lumber. */
  readonly materialFaceMm2: number;
  /** Members the framing calls blocking, for load or stability: not taken as fire blocking. */
  readonly structuralBlocking: number;
  readonly walls: readonly FireWall[];
  readonly findings: readonly FireFinding[];
  readonly complete: boolean;
  readonly saved: boolean;
  readonly stale: boolean;
  readonly signature: string;
  readonly dependsOn: readonly string[];
}

const cache = new WeakMap<Elements, Map<string, FireBlockingRead | null>>();
export function fireBlockingOf(elements: Elements, el: BimElement): FireBlockingRead | null {
  if (!isFireBlocking(el)) return null;
  let by = cache.get(elements);
  if (!by) cache.set(elements, (by = new Map<string, FireBlockingRead | null>()));
  if (!by.has(el.id)) by.set(el.id, readSet(elements, el));
  return by.get(el.id) ?? null;
}
export const fireBlockingSets = (elements: Elements): BimElement[] => elementsOfKind(elements, "component").filter(isFireBlocking).sort((a, b) => a.id.localeCompare(b.id));

const toSegment = (p: Vec2, a: Vec2, b: Vec2): number => {
  const l2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
  const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / l2)) : 0;
  return Math.hypot(p.x - a.x - t * (b.x - a.x), p.y - a.y - t * (b.y - a.y));
};
/** A length in both units: the reading doesn't know the sheet's. */
const both = (mm: number): string => `${lengthText(mm, "imperial")} (${lengthText(mm, "metric")})`;
const nearEdge = (p: Vec2, ring: readonly Vec2[], near: number): boolean => ring.some((a, i) => toSegment(p, a, ring[(i + 1) % ring.length] ?? a) <= near);
/** Whether `p` is on an area, or this near its edge: a wall out in the middle of a stair hole is beside nothing. */
const beside = (p: Vec2, outline: readonly Vec2[], holes: readonly (readonly Vec2[])[], near: number): boolean => nearEdge(p, outline, near) || holes.some((h) => nearEdge(p, h, near)) || (pointInPolygon(p, outline) && !holes.some((h) => pointInPolygon(p, h)));

interface Frame { readonly origin: Vec2; readonly d: Vec2; readonly n: Vec2; readonly length: number }
/** The wall's own frame: the one its members' u and v are in. */
function frameOf(elements: Elements, read: WallFramingRead): Frame | null {
  const w = read.wallId ? elements[read.wallId] : undefined;
  if (w?.kind !== "wall") return null;
  const length = Math.hypot(w.end.x - w.start.x, w.end.y - w.start.y);
  if (!length) return null;
  const d = { x: (w.end.x - w.start.x) / length, y: (w.end.y - w.start.y) / length };
  return { origin: w.start, d, n: { x: -d.y, y: d.x }, length };
}
const world = (f: Frame, u: number, v: number): Vec2 => ({ x: f.origin.x + f.d.x * u + f.n.x * v, y: f.origin.y + f.d.y * u + f.n.y * v });

/** The clear openings in a wall, in its frame: the framing leaves these open and they are no concealed space. */
const clearOf = (elements: Elements, read: WallFramingRead, base: number): { u0: number; u1: number; z0: number; z1: number }[] => {
  const w = read.wallId ? elements[read.wallId] : undefined;
  return w?.kind !== "wall" ? [] : openingsOf(elements, w).map((o) => ({ u0: o.centerMm - o.widthMm / 2, u1: o.centerMm + o.widthMm / 2, z0: o.sillMm - base, z1: o.sillMm + o.heightMm - base }));
};

function readSet(elements: Elements, el: BimElement): FireBlockingRead {
  const { settings, problems } = readFireBlockingSettings(el);
  const findings: FireFinding[] = [];
  const find = (f: FireFinding) => { findings.push(f); };
  const record = codeRecordFor(elements, "irc", IRC_RULE, IRC_RULES);
  const deps = new Set<string>(codeRecordIds(elements, "irc"));
  const places: FirePlace[] = [];
  const blocks: FireBlock[] = [];
  const draftstops: FireBlockingRead["draftstops"][number][] = [];
  const walls: FireWall[] = [];
  let face = 0;
  let structuralBlocking = 0;
  for (const p of problems) find({ code: "unreadable", severity: "error", ids: [el.id], message: `${el.id}: ${p}. Restate it.` });
  const scope = settings.scope;
  if (!record.ok) find({ code: "no-code-record", severity: "error", ids: [el.id], message: `Fire blocking is not worked out: ${record.reason}` });
  if (scope && record.ok) {
    const decided = new Map(settings.decisions.map((d) => [d.at, d]));
    const used = new Set<string>();
    const decide = (key: string): FireBlockingDecision | undefined => { const d = decided.get(key); if (d) used.add(key); return d; };
    const put = (p: Omit<FirePlace, "status" | "spaces">, status: FirePlace["status"], spaces = 0) => { places.push({ ...p, status, spaces }); };
    /** A place the model can't settle. */
    const ask = (p: Omit<FirePlace, "status" | "spaces">, question: string): FireBlockingDecision | undefined => {
      const d = decide(p.key);
      if (d?.do === "noted") put({ ...p, text: `${p.text}: ${d.note} (${d.source})` }, "noted");
      else if (!d) { put(p, "input"); find({ code: `input-${p.kind}`, severity: "warning", ids: [el.id, ...p.ids], at: p.at, z: p.z, message: `${p.text}. ${question}` }); }
      return d;
    };

    const floors: { readonly set: BimElement; readonly read: NonNullable<ReturnType<typeof floorFramingOf>>; readonly outline: readonly Vec2[]; readonly holes: readonly (readonly Vec2[])[]; readonly top: number; readonly under: number }[] = [];
    let roofs = 0;
    for (const id of new Set(scope.framing)) {
      const set = elements[id];
      deps.add(id);
      const z = set ? levelOf(elements, set)?.elevationMm ?? 0 : 0;
      if (set && isWallFraming(set)) {
        const read = wallFramingOf(elements, set);
        if (!read) continue;
        for (const d of read.dependsOn) deps.add(d);
        if (!read.members.length || read.duplicateOf) { find({ code: "framing-incomplete", severity: "error", ids: [el.id, id], message: `Wall framing ${id} has no members to read${read.duplicateOf ? `: it repeats ${read.duplicateOf}` : ""}. Its stud spaces are not checked.` }); continue; }
        if (!read.complete) find({ code: "framing-incomplete", severity: "warning", ids: [el.id, id], message: `The framing of wall ${read.wallId} is incomplete: stud spaces where it is missing are not checked.` });
        walls.push({ set, read, z });
      } else if (set && isFloorFraming(set)) {
        const read = floorFramingOf(elements, set);
        const slab = read?.floorId ? elements[read.floorId] : undefined;
        if (!read || slab?.kind !== "slab" || read.joistTopMm === null || !read.members.length) { find({ code: "framing-incomplete", severity: "error", ids: [el.id, id], message: `Floor framing ${id} has no joists to read: the walls beside it are not checked at its level.` }); continue; }
        for (const d of read.dependsOn) deps.add(d);
        const joists = read.members.filter((m) => /joist/.test(m.role));
        structuralBlocking += read.members.filter((m) => m.role === "blocking" || m.role === "bridging").length;
        floors.push({ set, read, outline: slab.outline, holes: (slab.placement?.kind === "area" ? slab.placement.holes : undefined) ?? [], top: read.joistTopMm, under: Math.min(read.joistTopMm, ...joists.map((m) => z + m.zBottom)) });
      } else if (set && isRoofFraming(set)) roofs += 1;
      else find({ code: "framing-lost", severity: "error", ids: [el.id], message: `${id} is not a wall, floor or roof framing set in the model: nothing is checked for it.` });
    }

    const lumber = scope.material.kind === "lumber_2x";
    /** A block, or its material's face, in each of these stud spaces. */
    const fill = (w: FireWall, f: Frame, base: number, bays: readonly StudBay[], z0: number, place: string): number => {
      for (const b of bays) {
        face += (b.u1 - b.u0) * (b.v1 - b.v0);
        if (!lumber) continue;
        const key = `${place}/${b.key}`;
        const stud = w.read.members.find((m) => m.key === b.key.split(">")[0]);
        blocks.push({ id: derivedId(`${el.id}~${key}`), key, place, wallId: w.read.wallId ?? "", size: stud?.size ?? "2x", lengthMm: b.u1 - b.u0, outline: [world(f, b.u0, b.v0), world(f, b.u1, b.v0), world(f, b.u1, b.v1), world(f, b.u0, b.v1)], z0: base + z0, z1: base + z0 + LUMBER_MM });
      }
      return bays.length;
    };

    const levelsOfWalls = new Set<string>();
    const ceilings = elementsOfKind(elements, "ceiling");
    for (const w of walls) {
      const f = frameOf(elements, w.read);
      const wallId = w.read.wallId ?? "";
      const wall = elements[wallId];
      if (!f || wall?.kind !== "wall") continue;
      const level = levelOf(elements, w.set);
      if (level) levelsOfWalls.add(level.id);
      // zBottom is above the level's floor and z0 above the wall's base: one constant apart.
      const first = w.read.members[0] as PlacedMember;
      const base = w.z + first.zBottom - first.z0;
      const top = Math.max(...w.read.members.map((m) => m.z1));
      const clear = clearOf(elements, w.read, first.zBottom - first.z0);
      const mid = world(f, f.length / 2, 0);

      for (const [end, z] of [["bottom_plate", 0], ["top_plate", top]] as const) {
        const open = openPlateLengths(w.read.members, end, f.length, clear.filter((o) => o.z0 < 5));
        const what = end === "bottom_plate" ? "base" : "top";
        const place = { key: `${w.set.id}/${what}`, kind: "plates" as const, section: "R302.11(1.1)", ids: [wallId], at: mid, z: base + z };
        if (open <= 5) put({ ...place, text: `Wall ${wallId}, ${what}: closed by its ${end === "bottom_plate" ? "bottom" : "top"} plates` }, "met");
        else ask({ ...place, text: `Wall ${wallId}, ${what}: ${both(open)} of its length has no plate` }, "State how the stud spaces are closed there.");
      }

      for (const fl of floors) {
        const [lo, hi] = [fl.under - base, fl.top - base];
        // Only a wall that runs on past the floor, both ways, has a stud space from one storey into the next.
        if (lo < 300 || hi > top - 300) continue;
        for (const [kind, z0, word] of [["wall_at_ceiling", lo, "ceiling"], ["wall_at_floor", hi - LUMBER_MM, "floor"]] as const) {
          const bays = studBays(w.read.members, clear, z0, z0 + LUMBER_MM).filter((b) => beside(world(f, (b.u0 + b.u1) / 2, 0), fl.outline, fl.holes, wall.thickness / 2 + 50));
          if (!bays.length) continue;
          const key = `${w.set.id}/${fl.set.id}/${word}`;
          const m = bays[Math.floor(bays.length / 2)] as StudBay;
          const p = { key, kind, section: "R302.11(1.1)", ids: [wallId, fl.set.id], at: world(f, (m.u0 + m.u1) / 2, 0), z: base + z0, text: `Wall ${wallId} runs past floor framing ${fl.set.id}: ${bays.length} stud space${bays.length === 1 ? "" : "s"} open at its ${word} level` };
          const d = decide(key);
          if (d?.do === "noted") put({ ...p, text: `${p.text}: ${d.note} (${d.source})` }, "noted");
          else put(p, "blocked", fill(w, f, base, bays, z0, key));
        }
      }

      for (const c of ceilings) {
        if (c.kind !== "ceiling") continue;
        const cz = (levelOf(elements, c)?.elevationMm ?? 0) + Math.min(...c.outline.map((q) => ceilingHeightAtPoint(c, q))) - base;
        const plate = Math.min(top, ...w.read.members.filter((m) => m.role === "top_plate").map((m) => m.z0));
        if (cz < 300 || cz > plate - 50) continue;
        const bays = studBays(w.read.members, clear, cz, cz + LUMBER_MM).filter((b) => beside(world(f, (b.u0 + b.u1) / 2, 0), c.outline, [], wall.thickness / 2 + 100));
        // At a floor's own underside: that place already asks for these.
        if (!bays.length || floors.some((fl) => Math.abs(fl.under - base - cz) < 50 && fl.top - base < top - 300)) continue;
        deps.add(c.id);
        const p = { key: `${w.set.id}/${c.id}/ceiling`, kind: "dropped_ceiling" as const, section: "R302.11(2)", ids: [wallId, c.id], at: mid, z: base + cz, text: `Ceiling ${c.id} hangs ${both(plate - cz)} below the plate of wall ${wallId}: its ${bays.length} stud spaces may open into the space over it` };
        if (ask(p, "Say the wall board carries on up to the plate, or have blocks cut there.")?.do === "block") put(p, "blocked", fill(w, f, base, bays, cz, p.key));
      }
    }

    // Two rows of studs side by side: the 10 ft rule bites, and which spaces join isn't in the model.
    const framed = walls.flatMap((w) => { const f = frameOf(elements, w.read); const e = w.read.wallId ? elements[w.read.wallId] : undefined; return f && e?.kind === "wall" ? [{ w, f, half: e.thickness / 2 }] : []; });
    for (const [i, a] of framed.entries()) for (const b of framed.slice(i + 1)) {
      if (a.w.z !== b.w.z || Math.abs(a.f.d.x * b.f.d.y - a.f.d.y * b.f.d.x) > 0.02) continue;
      const along = (p: Vec2) => (p.x - a.f.origin.x) * a.f.d.x + (p.y - a.f.origin.y) * a.f.d.y;
      const gap = Math.abs((b.f.origin.x - a.f.origin.x) * a.f.n.x + (b.f.origin.y - a.f.origin.y) * a.f.n.y) - a.half - b.half;
      const ends = [along(b.f.origin), along(world(b.f, b.f.length, 0))].sort((x, y) => x - y) as [number, number];
      const lap = Math.min(a.f.length, ends[1]) - Math.max(0, ends[0]);
      if (gap > 300 || gap < -5 || lap < 600) continue;
      ask({ key: `${[a.w.set.id, b.w.set.id].sort().join("/")}/parallel`, kind: "parallel_studs", section: "R302.11(1.2)", ids: [a.w.read.wallId ?? "", b.w.read.wallId ?? ""], at: world(a.f, Math.max(0, ends[0]) + lap / 2, 0), z: a.w.z, text: `Walls ${a.w.read.wallId} and ${b.w.read.wallId} stand ${both(Math.max(0, gap))} apart: parallel rows of studs` }, "Say how the space between them is blocked at floor and ceiling levels and every 10 ft along.");
    }

    // Only what stands in this building: another one on the same level is not this set's to speak for.
    const near = [...floors.flatMap((fl) => [...fl.outline]), ...framed.flatMap((x) => [x.f.origin, world(x.f, x.f.length, 0)])];
    const [x0, x1, y0, y1] = [Math.min(...near.map((p) => p.x)) - 300, Math.max(...near.map((p) => p.x)) + 300, Math.min(...near.map((p) => p.y)) - 300, Math.max(...near.map((p) => p.y)) + 300];
    const inside = (p: Vec2) => p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1;
    for (const s of recordsOfKinds(elements, ["architecture.stair"])) {
      const from = "start" in s ? s.start : null;
      if (!levelsOfWalls.has(levelOf(elements, s)?.id ?? "") || (from && !inside(from))) continue;
      deps.add(s.id);
      ask({ key: `${s.id}/stairs`, kind: "stairs", section: "R302.11(3)", ids: [s.id], at: from ?? { x: 0, y: 0 }, z: levelOf(elements, s)?.elevationMm ?? 0, text: `Stair ${s.id}: the spaces between its stringers are not modeled` }, "Say how they are blocked at the top and bottom of the run.");
    }
    if (scope.dwelling.kind === "two_family" && roofs) ask({ key: "cornice", kind: "cornice", section: "R302.11(6)", ids: [], at: { x: 0, y: 0 }, z: 0, text: "Two-family dwelling: its cornice needs fireblocking at the line of the dwelling units' separation" }, "The units' line is not in the model: say how it is done.");

    for (const fl of floors) {
      const area = (areaConvexPieces(fl.outline, fl.holes) ?? []).reduce((s, p) => s + Math.abs(p.reduce((t, a, i) => { const b = p[(i + 1) % p.length] ?? a; return t + (a.x * b.y - b.x * a.y) / 2; }, 0)), 0) / FT2;
      if (area <= DRAFTSTOP_FT2) continue;
      const said = settings.floors.find((x) => x.framing === fl.set.id);
      const p = { key: `${fl.set.id}/draftstop`, kind: "draftstop" as const, section: "R302.12", ids: [fl.set.id], at: fl.outline[0] ?? { x: 0, y: 0 }, z: fl.top };
      if (said?.members === "solid" && said.ceiling === "direct") put({ ...p, text: `Floor framing ${fl.set.id}, ${Math.round(area)} sq ft: solid members with the ceiling fixed to them (${said.source}), so R302.12's two conditions are not met` }, "met");
      else if (said) {
        const why = `Floor framing ${fl.set.id}, ${Math.round(area)} sq ft, ${said.ceiling === "suspended" ? "ceiling suspended under it" : "open-web or perforated members"}`;
        const asked = { ...p, text: `${why}: draftstop its concealed space into at least ${Math.ceil(area / DRAFTSTOP_FT2)} about equal areas where there is usable space above and below` };
        if (ask(asked, "Say where they go, or have them laid out (block) beside its joists.")?.do !== "block") continue;
        const laid = draftstopLayout(fl.outline, fl.holes, fl.read.members.filter((m) => m.role === "joist").map((m) => m.outline), DRAFTSTOP_FT2 * FT2);
        if ("refused" in laid) { put(asked, "input"); find({ code: "input-draftstop", severity: "warning", ids: [el.id, fl.set.id], at: p.at, z: p.z, message: `${why}: draftstops are not laid out, because ${laid.refused}. Say where they go.` }); continue; }
        put({ ...p, text: `${why}: ${laid.stops.length} draftstop${laid.stops.length === 1 ? "" : "s"} beside its joists, areas of ${laid.areasMm2.map((v) => Math.round(v / FT2)).join(", ")} sq ft` }, "blocked");
        for (const d of laid.stops) draftstops.push({ ...d, place: p.key, under: fl.under, top: fl.top });
      }
      else ask({ ...p, text: `Floor framing ${fl.set.id} is ${Math.round(area)} sq ft` }, "Over 1,000 sq ft, draftstopping turns on its members and its ceiling: state both in floors.");
    }

    for (const d of settings.decisions) if (!used.has(d.at) && !d.at.startsWith("service:")) find({ code: "decision-lost", severity: "warning", ids: [el.id], message: `The decision at ${d.at} is about a place the model no longer has. Take it out, or restate it.` });
    if (!scope.amendments) find({ code: "amendments-unstated", severity: "info", ids: [el.id], message: "Local amendments to IRC R302.11 and R302.12 are not stated: only the model code's text is applied." });
    if (!walls.length) find({ code: "no-walls", severity: "warning", ids: [el.id], message: "No wall framing is listed: stud spaces are not checked." });
    // Walls of the same storeys with no framing listed: said, not looked into.
    const listed = new Set(walls.map((w) => w.read.wallId));
    const others = elementsOfKind(elements, "wall").filter((x) => !listed.has(x.id) && inside(x.start) && inside(x.end) && levelsOfWalls.has(levelOf(elements, x)?.id ?? "")).length;
    if (others) find({ code: "walls-not-listed", severity: "info", ids: [el.id], message: `${others} other wall${others === 1 ? "" : "s"} in the same house ${others === 1 ? "is" : "are"} not in this set: their stud spaces are not checked.` });
  }
  const signature = inputDigest([record.ok ? record.record.edition : null, scope?.material.kind, blocks.map((b) => [b.key, b.size, Math.round(b.z0), b.outline.map((p) => [Math.round(p.x), Math.round(p.y)])])]);
  const stale = settings.saved !== null && settings.saved.signature !== signature;
  if (stale) find({ code: "saved-stale", severity: "warning", ids: [el.id], message: "The fire blocks were saved as parts, and the framing, the code record or the material has changed since. Save them again to replace them." });
  else if (settings.saved) {
    const n = savedBlockIds(elements, el.id).length;
    if (n !== settings.saved.count) find({ code: "saved-missing", severity: "warning", ids: [el.id], message: `${settings.saved.count} fire blocks were saved as parts and ${n} are in the model. Save them again to replace them.` });
  }
  const rank = (s: FireFinding["severity"]) => (s === "error" ? 0 : s === "warning" ? 1 : 2);
  findings.sort((a, b) => rank(a.severity) - rank(b.severity));
  return {
    id: el.id, settings, record, places, blocks, draftstops, materialFaceMm2: face, structuralBlocking, walls, findings, saved: settings.saved !== null, stale, signature,
    complete: record.ok && scope !== null && !findings.some((f) => f.severity !== "info"), dependsOn: [...deps].filter((id) => id !== el.id && elements[id]).sort(),
  };
}

/** The parts saved from this set: the ones tagged with its id, and no others. */
export function savedBlockIds(elements: Elements, setId: string): string[] {
  return elementsOfKind(elements, "part").filter((p) => (p.values as Readonly<Record<string, unknown>> | undefined)?.[FIRE_BLOCK_PART_KEYS.set] === setId).map((p) => p.id).sort();
}

export interface FireBlockCut { readonly size: string; readonly lengthMm: number; readonly count: number }
export function fireBlockCuts(blocks: readonly FireBlock[]): FireBlockCut[] {
  const rows = new Map<string, FireBlockCut>();
  for (const b of blocks) { const l = Math.round(b.lengthMm); const k = `${b.size}|${l}`; rows.set(k, { size: b.size, lengthMm: l, count: (rows.get(k)?.count ?? 0) + 1 }); }
  return [...rows.values()].sort((a, b) => a.size.localeCompare(b.size) || b.lengthMm - a.lengthMm);
}

/** The commands that save the blocks as parts, replacing the ones this set saved before and nothing else. */
export function planFireBlockingSave(elements: Elements, el: BimElement): { readonly ok: true; readonly commands: readonly Command[]; readonly placed: readonly string[] } | { readonly ok: false; readonly reason: string } {
  const read = fireBlockingOf(elements, el);
  const level = levelOf(elements, el);
  if (!read || !level) return { ok: false, reason: `${el.id} is not a fire blocking set on a level.` };
  const errors = read.findings.filter((f) => f.severity === "error");
  if (errors.length) return { ok: false, reason: errors.map((f) => f.message).join(" ") };
  if (!read.blocks.length) return { ok: false, reason: `There are no blocks to save${read.settings.scope?.material.kind === "lumber_2x" ? "" : `: ${FIREBLOCK_MATERIALS[read.settings.scope?.material.kind ?? "lumber_2x"]} is counted by area, not cut into members`}.` };
  const commands: Command[] = [];
  const old = savedBlockIds(elements, el.id);
  if (old.length) commands.push({ type: "delete_elements", ids: old, policy: "disconnect" } as Command);
  const types = new Set<string>();
  const r1 = (v: number) => Math.round(v * 10) / 10;
  for (const b of read.blocks) {
    const [p, q, r] = b.outline as [Vec2, Vec2, Vec2];
    const [du, dv, dz] = [r1(b.lengthMm), r1(Math.hypot(r.x - q.x, r.y - q.y)), r1(b.z1 - b.z0)];
    const typeId = derivedId(`${el.id}~type~${b.size}-${du}x${dv}`);
    const first = !types.has(typeId) && elements[typeId] === undefined;
    types.add(typeId);
    commands.push({
      type: "place_part", partId: b.id, typeId, levelId: level.id, position: { x: r1((p.x + r.x) / 2), y: r1((p.y + r.y) / 2) }, rotationDeg: Math.round(((Math.atan2(q.y - p.y, q.x - p.x) * 180) / Math.PI) * 1e6) / 1e6, offsetMm: r1(b.z0 - level.elevationMm), mark: "FB",
      ...(first ? { partType: {
        familyName: "Fire block", typeName: `${b.size}, ${both(du)}`, category: "generic", hosting: "free", description: `A ${b.size} fire block between studs, saved from fire blocking.`, typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
        geometry: [{ kind: "extrusion", profile: [[-du / 2, -dv / 2], [du / 2, -dv / 2], [du / 2, dv / 2], [-du / 2, dv / 2]], z: 0, height: dz, material: STRUCTURAL_MATERIAL.framingLumber }], symbol: [{ kind: "rect", pen: "thin", center: [0, 0], size: [du, dv] }], tagFields: [], source: { kind: "script" },
      } as PartTypeDefinition } : {}),
    } as Command);
  }
  const placed = read.blocks.map((b) => b.id);
  for (let i = 0; i < placed.length; i += 500) commands.push({ type: "set_element_class", elementIds: placed.slice(i, i + 500), classId: "struct.framing_part" } as Command);
  for (const b of read.blocks) commands.push({ type: "set_element_values", elementIds: [b.id], values: { [FIRE_BLOCK_PART_KEYS.set]: el.id, [FIRE_BLOCK_PART_KEYS.block]: b.key.slice(0, 300) } } as Command);
  commands.push({ type: "set_element_values", elementIds: [el.id], values: savedValues({ signature: read.signature, count: placed.length }) } as Command);
  return { ok: true, commands, placed };
}
export function planFireBlockingUnsave(elements: Elements, el: BimElement): Command[] {
  const ids = savedBlockIds(elements, el.id);
  return [...(ids.length ? [{ type: "delete_elements", ids, policy: "disconnect" } as Command] : []), { type: "set_element_values", elementIds: [el.id], values: savedValues(null) } as Command];
}
