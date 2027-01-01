// SPDX-License-Identifier: Apache-2.0
import { areaConvexPieces, ceilingHeightAtPoint, derivedId, elementsOfKind, recordsOfKinds, lengthText, layerBandsMm, levelOf, materialIn, planHostHoles, pointInPolygon, sampleWallProfileMm, convexIntersectionArea, type BimElement, type Command, type PartTypeDefinition, type Vec2 } from "@permitzip/bim-kernel";
import { codeRecordFor, codeRecordIds, type CodeRecordRead } from "../code-record";
import { inputDigest } from "../json-parts";
import { STRUCTURAL_MATERIAL } from "../materials";
import { floorFramingOf } from "../wood-floor/floor-framing-from-model";
import { isFloorFraming } from "../wood-floor/floor-framing-settings";
import { openingsOf, wallFramingOf, type PlacedMember, type WallFramingRead } from "../wood-framing/wall-framing-from-model";
import { isWallFraming } from "../wood-framing/wall-framing-settings";
import { roofFramingOf } from "../wood-roof/roof-framing-from-model";
import { isRoofFraming } from "../wood-roof/roof-framing-settings";
import { chimneyClearance, corniceCrossings, fireplaceClearance, holeRound, outlineGap, overlaps, ringArea, ringOf, stripOutside } from "./concealed-spaces";
import { FIRE_BLOCK_PART_KEYS, FIREBLOCK_MATERIALS, isFireBlocking, readFireBlockingSettings, savedValues, type FireBlockingDecision, type FireBlockingSettings } from "./fire-blocking-settings";
import { draftstopLayout, type Draftstop } from "./draftstops";
import { assemblyName, assemblyProblems, assemblyStale, coveredId } from "./listed-assemblies";
import { footprintsOver, placeStringerBlocks, stairFootprints, stairShapeOf, TREAD_MM } from "./stair-shape";
import { openPlateLengths, studBays, type StudBay } from "./stud-bays";
import { clipTo, GAP_MM, gapText, isPlainOpening, underStairRegions } from "./enclosure";
import { boardText, underStairCovers, underStairFaces, type DrawnFace, type FaceWall, type UnderStairRead } from "./under-stair";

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
 * (their stringers are not modeled; once stated, the blocks between them are
 * placed on the stair's own flights), what lines an enclosed space under a
 * stair that a door opens into (R302.7), a two-family cornice, a floor over
 * 1,000 sq ft whose ceiling isn't stated (draftstopping; once it is, the
 * engineer can have draftstops laid out beside the joists). Soffits,
 * stringers, chimneys, chases and the line between two dwelling units are
 * stated in `spaces` (concealed-spaces.ts) and measured against the framing. A
 * chimney is closed by noncombustible material only (R1003.19), never by the
 * lumber the other places take, and framing inside its clearance is reported
 * and left where it is. Openings around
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

export type FirePlaceKind = "plates" | "wall_at_floor" | "wall_at_ceiling" | "dropped_ceiling" | "parallel_studs" | "stairs" | "cornice" | "draftstop" | "under_stair" | "under_stair_enclosure" | "soffit" | "chimney" | "fireplace" | "chase";
/** What closes a place. They are not interchangeable: fireblocking and draftstopping are the IRC's own, a chimney's takes noncombustible material, and a rated shaft is a tested assembly nobody works out here. A lining is the gypsum board under a stair (R302.7): neither fireblocking nor a rating. */
export type FireClosure = "lining" | "fireblocking" | "draftstopping" | "noncombustible" | "rated";
export interface FirePlace {
  readonly key: string;
  readonly kind: FirePlaceKind;
  readonly closure: FireClosure;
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
  /** The wall it is in; none for a block between stringers. */
  readonly wallId: string;
  /** The stair whose stringers it is between. */
  readonly stairId?: string;
  /** The studs' or stringers' stock. */
  readonly size: string;
  readonly lengthMm: number;
  readonly outline: readonly Vec2[];
  /** World mm. */
  readonly z0: number;
  readonly z1: number;
}
/** The space round a chimney at one floor or ceiling, closed as stated. */
export interface ChimneyRing { readonly place: string; readonly areaMm2: number; readonly material: string }
/** A stated space's plan outline, for its own plan. */
export interface SpaceOutline { readonly word: string; readonly outline: readonly Vec2[]; readonly z: number }
export interface FireFinding { readonly code: string; readonly severity: "error" | "warning" | "info"; readonly message: string; readonly ids: readonly string[]; readonly at?: Vec2; readonly z?: number }
export interface FireWall { readonly set: BimElement; readonly read: WallFramingRead; readonly z: number }
export interface FireBlockingRead {
  readonly id: string;
  readonly settings: FireBlockingSettings;
  readonly record: CodeRecordRead;
  readonly places: readonly FirePlace[];
  readonly blocks: readonly FireBlock[];
  /** Each stated space under a stair: where R302.7 applies, what it covers and what covers it. */
  readonly underStairs: readonly UnderStairRead[];
  readonly chimneyRings: readonly ChimneyRing[];
  readonly outlines: readonly SpaceOutline[];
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
/** An area in both units. */
export const areaBoth = (mm2: number): string => `${(mm2 / FT2).toFixed(1)} sq ft (${(mm2 / 1e6).toFixed(2)} m²)`;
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

/** Board by its name, for a material with no gypsum category. The reading only ever contradicts what is stated: it passes nothing by itself. */
const GYPSUM_BOARD = /gypsum(?!\s+plaster)|drywall|plasterboard|\bGWB\b/i;
/** What a wall's own layers put on each face, where the model says which way they run. Read as a material and a thickness: never as a rating. */
function drawnFaces(elements: Elements, wall: BimElement & { kind: "wall" }): NonNullable<FaceWall["drawn"]> | null {
  const read = layerBandsMm(elements, wall, wall.thickness);
  const [first, last] = [read?.bands[0], read?.bands[read.bands.length - 1]];
  if (!read || !first || !last) return null;
  const ids = read.bands.map((b) => b.layer.materialId);
  const face = (bands: typeof read.bands): DrawnFace => {
    const gyp = (id: string) => { const m = materialIn(elements, id); return m?.category === "gypsum" || GYPSUM_BOARD.test(m?.name ?? ""); };
    const [outer] = bands;
    if (!outer) return { gypsum: false, thicknessMm: 0, name: "nothing" };
    let t = 0;
    // Two layers of board on one face are one covering.
    for (const b of bands) { if (gyp(b.layer.materialId) !== gyp(outer.layer.materialId) || (!gyp(outer.layer.materialId) && b !== outer)) break; t += b.layer.thicknessMm; }
    return { gypsum: gyp(outer.layer.materialId), thicknessMm: t, name: materialIn(elements, outer.layer.materialId)?.name ?? outer.layer.materialId };
  };
  // With no side stated, only layers that read the same from both faces say anything.
  if (!read.sided && ids.some((id, i) => id !== ids[ids.length - 1 - i])) return null;
  const [out, inn] = [face(read.bands), face([...read.bands].reverse())];
  return first.outerMm > last.innerMm ? { left: out, right: inn } : { left: inn, right: out };
}

/** Whether any of a stud space is behind a shape against either face of its wall, drawn to the face or a little off it. */
const behind = (f: Frame, b: StudBay, shape: readonly Vec2[], half: number): boolean => [1, -1].some((side) => Array.from({ length: 9 }, (_, i) => b.u0 + 1 + ((b.u1 - b.u0 - 2) * i) / 8).some((u) => pointInPolygon(world(f, u, side * (half + 60)), shape)));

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
  const underStairs: UnderStairRead[] = [];
  const chimneyRings: ChimneyRing[] = [];
  const outlines: SpaceOutline[] = [];
  let face = 0;
  let structuralBlocking = 0;
  for (const p of problems) find({ code: "unreadable", severity: "error", ids: [el.id], message: `${el.id}: ${p}. Restate it.` });
  const scope = settings.scope;
  if (!record.ok) find({ code: "no-code-record", severity: "error", ids: [el.id], message: `Fire blocking is not worked out: ${record.reason}` });
  if (scope && record.ok) {
    const decided = new Map(settings.decisions.map((d) => [d.at, d]));
    const used = new Set<string>();
    const decide = (key: string): FireBlockingDecision | undefined => { const d = decided.get(key); if (d) used.add(key); return d; };
    type Place = Omit<FirePlace, "status" | "spaces" | "closure"> & { readonly closure?: FireClosure };
    const put = (p: Place, status: FirePlace["status"], spaces = 0) => { places.push({ closure: "fireblocking", ...p, status, spaces }); };
    /** A place the model can't settle. */
    const ask = (p: Place, question: string, cuts = false): FireBlockingDecision | undefined => {
      const d = decide(p.key);
      if (d?.do === "noted") put({ ...p, text: `${p.text}: ${d.note} (${d.source})` }, "noted");
      else if (!d) { put(p, "input"); find({ code: `input-${p.kind}`, severity: "warning", ids: [el.id, ...p.ids], at: p.at, z: p.z, message: `${p.text}. ${question}` }); }
      else if (d.do === "block" && !cuts) { put(p, "input"); find({ code: `input-${p.kind}`, severity: "warning", ids: [el.id, ...p.ids], at: p.at, z: p.z, message: `${p.text}. No block is cut here from the model: decide it as noted. ${question}` }); }
      return d;
    };

    const floors: { readonly set: BimElement; readonly read: NonNullable<ReturnType<typeof floorFramingOf>>; readonly outline: readonly Vec2[]; readonly holes: readonly (readonly Vec2[])[]; readonly top: number; readonly under: number }[] = [];
    const roofs: { readonly id: string; readonly read: NonNullable<ReturnType<typeof roofFramingOf>> }[] = [];
    /** A wall or floor can take its fire rating from its type, so an edit there is read again. */
    const typeOf = (hostId: string | null): void => { const host = hostId ? elements[hostId] : undefined; if (host && "typeId" in host && host.typeId) deps.add(host.typeId); };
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
        typeOf(read.wallId);
        walls.push({ set, read, z });
      } else if (set && isFloorFraming(set)) {
        const read = floorFramingOf(elements, set);
        const slab = read?.floorId ? elements[read.floorId] : undefined;
        if (!read || slab?.kind !== "slab" || read.joistTopMm === null || !read.members.length) { find({ code: "framing-incomplete", severity: "error", ids: [el.id, id], message: `Floor framing ${id} has no joists to read: the walls beside it are not checked at its level.` }); continue; }
        for (const d of read.dependsOn) deps.add(d);
        const joists = read.members.filter((m) => /joist/.test(m.role));
        typeOf(slab.id);
        structuralBlocking += read.members.filter((m) => m.role === "blocking" || m.role === "bridging").length;
        floors.push({ set, read, outline: slab.outline, holes: planHostHoles(elements, slab), top: read.joistTopMm, under: Math.min(read.joistTopMm, ...joists.map((m) => z + m.zBottom)) });
      } else if (set && isRoofFraming(set)) { const read = roofFramingOf(elements, set); for (const d of read?.dependsOn ?? []) deps.add(d); if (read) roofs.push({ id, read }); }
      else find({ code: "framing-lost", severity: "error", ids: [el.id], message: `${id} is not a wall, floor or roof framing set in the model: nothing is checked for it.` });
    }

    const lumber = scope.material.kind === "lumber_2x";
    /** A block, or its material's face, in each of these stud spaces. */
    const filled = new Map<string, number[]>();
    const fill = (w: FireWall, f: Frame, base: number, bays: readonly StudBay[], z0: number, place: string): number => {
      for (const b of bays) {
        // Two places that meet at one height in one stud space take one block between them.
        const bay = `${w.set.id}|${b.key}`;
        const had = filled.get(bay) ?? [];
        if (had.some((z) => Math.abs(z - z0) < LUMBER_MM)) continue;
        filled.set(bay, [...had, z0]);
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
        if (ask(p, "Say the wall board carries on up to the plate, or have blocks cut there.", true)?.do === "block") put(p, "blocked", fill(w, f, base, bays, cz, p.key));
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

    const stated = new Set<FireBlockingSettings["spaces"][number]>();
    const assembliesUsed = new Set<string>();
    /** Every framing member listed, in world mm: what a chimney keeps clear of. */
    const combustible = [
      ...walls.flatMap((w) => w.read.members.map((m) => ({ id: w.read.wallId ?? w.set.id, role: m.role, outline: m.outline, z0: w.z + m.zBottom, z1: w.z + m.zTop }))),
      ...floors.flatMap((fl) => { const z = levelOf(elements, fl.set)?.elevationMm ?? 0; return fl.read.members.map((m) => ({ id: fl.set.id, role: m.role, outline: m.outline, z0: z + m.zBottom, z1: z + m.zTop })); }),
      ...roofs.flatMap((r) => r.read.members.map((m) => ({ id: r.id, role: m.role, outline: m.outline, z0: m.zMin, z1: m.zMax }))),
    ];
    /** Soffits, chimneys and chases: what is stated, against the framing it meets. */
    const readStated = (): void => {
      for (const s of settings.spaces) {
        if (s.kind === "stringers" || s.kind === "under_stair" || s.kind === "unit_separation") continue;
        const level = elements[s.level];
        if (level?.kind !== "level") continue;
        stated.add(s);
        deps.add(level.id);
        const shape = ringOf(s.outline);
        const at = shape[0] ?? { x: 0, y: 0 };
        const base = level.elevationMm;
        if (s.kind === "soffit") {
          const what = s.what === "dropped_ceiling" ? "Dropped ceiling" : s.what === "cove" ? "Cove ceiling" : "Soffit";
          outlines.push({ word: what.toUpperCase(), outline: shape, z: base });
          let met = 0;
          for (const w of walls) {
            const f = frameOf(elements, w.read);
            const wall = elements[w.read.wallId ?? ""];
            const first = w.read.members[0];
            if (!f || wall?.kind !== "wall" || !first) continue;
            const foot = w.z + first.zBottom - first.z0;
            const clear = clearOf(elements, w.read, first.zBottom - first.z0);
            const plate = Math.min(...w.read.members.filter((m) => m.role === "top_plate").map((m) => m.z0), Math.max(...w.read.members.map((m) => m.z1)));
            for (const [word, up] of [["underside", s.underMm], ["top", s.topMm]] as const) {
              const cz = up === undefined ? NaN : base + up - foot;
              if (!(cz > 300 && cz < plate - 50)) continue;
              const bays = studBays(w.read.members, clear, cz, cz + LUMBER_MM).filter((b) => behind(f, b, shape, wall.thickness / 2));
              if (!bays.length) continue;
              met += 1;
              const m = bays[Math.floor(bays.length / 2)] as StudBay;
              const p: Place = { key: `${w.set.id}/soffit:${s.id}/${word}`, kind: "soffit", section: "R302.11(2)", ids: [w.read.wallId ?? w.set.id], at: world(f, (m.u0 + m.u1) / 2, 0), z: foot + cz, text: `${what} ${s.id} meets wall ${w.read.wallId}: ${bays.length} stud space${bays.length === 1 ? "" : "s"} may open into it at its ${word}` };
              if (ask(p, "Say the wall board carries on behind it, or have blocks cut there.", true)?.do === "block") put(p, "blocked", fill(w, f, foot, bays, cz, p.key));
            }
          }
          if (!met) find({ code: "space-meets-nothing", severity: "warning", ids: [el.id], at, z: base + s.underMm, message: `${what} ${s.id} meets no stud space of a listed wall. Check its outline and heights, or list the framing of the walls beside it.` });
          continue;
        }
        const top = s.topMm === undefined ? Infinity : base + s.topMm;
        const passes = floors.filter((fl) => fl.top > base + 300 && fl.under < top && overlaps(shape, fl.outline)).sort((a, b) => a.top - b.top);
        // Two framed floors at one level that both reach the shape are one floor to close it at.
        const rises = passes.filter((fl, i) => !passes.slice(0, i).some((o) => Math.abs(o.top - fl.top) < 150));
        // On its own plan, and on the plan of each floor it passes through.
        const between = Number.isFinite(top) ? elementsOfKind(elements, "level").flatMap((l) => (l.kind === "level" && l.elevationMm > base && l.elevationMm < top - 300 ? [l.elevationMm] : [])) : [];
        for (const z of new Set([base, ...between, ...rises.map((fl) => levelOf(elements, fl.set)?.elevationMm ?? base)])) outlines.push({ word: s.kind.toUpperCase(), outline: shape, z });
        /** The ceilings it goes up through, but for one on the underside of a floor it is closed at already. */
        const ceilingsMet = elementsOfKind(elements, "ceiling").flatMap((c) => {
          if (c.kind !== "ceiling") return [];
          const z = (levelOf(elements, c)?.elevationMm ?? 0) + ceilingHeightAtPoint(c, at);
          if (z < base + 300 || z > top || !overlaps(shape, c.outline) || rises.some((fl) => Math.abs(fl.under - z) < 300)) return [];
          deps.add(c.id);
          return [{ c, z }];
        });
        if (s.kind === "chase") {
          const met = [
            ...rises.map((fl) => ({ id: fl.set.id, z: fl.under, text: `runs through floor framing ${fl.set.id}, ${areaBoth(ringArea(shape))} open from one story into the next` })),
            ...ceilingsMet.map(({ c, z }) => ({ id: c.id, z, text: `runs up through ceiling ${c.id}, ${areaBoth(ringArea(shape))} open into the space over it` })),
          ].sort((a, b) => a.z - b.z || (a.id < b.id ? -1 : 1));
          if (!met.length) find({ code: "space-meets-nothing", severity: "warning", ids: [el.id], at, z: base, message: `Chase ${s.id} passes through no listed floor framing or ceiling. Check its outline and height.` });
          for (const m of met) {
            const p: Place = { key: `chase:${s.id}/${m.id}`, kind: "chase", section: "R302.11(1.1)", ids: [m.id], at, z: m.z, text: `Chase ${s.id} ${m.text}` };
            if (s.rating) {
              const rated: Place = { ...p, closure: "rated", section: "R302.4", text: `${p.text}. The project rates it ${s.rating.text} (${s.rating.source})` };
              const a = settings.assemblies.find((x) => x.covers.includes(p.key) || x.covers.includes(`chase:${s.id}`));
              const open = a ? assemblyProblems(a, { kind: "shaft", host: "floor", rating: s.rating.text, sizeIn: null, ...(scope.asOf ? { asOf: scope.asOf } : {}) }) : ["no listed assembly is stated for it"];
              decide(p.key);
              if (a) assembliesUsed.add(a.id);
              // A note can't stand in for a listing: only a documented, compared assembly settles a rated shaft.
              if (a && !open.length) put({ ...rated, text: `${rated.text}: ${assemblyName(a)}, compared by ${a.matched?.source ?? "-"}. Limits: ${a.limits}` }, "noted");
              else { put(rated, "input"); find({ code: "input-chase", severity: "warning", ids: [el.id, m.id], at, z: m.z, message: `${rated.text}. A rated shaft is a tested assembly, not fireblocking, and is unverified: ${open.join("; ")}.` }); }
              continue;
            }
            if (ask(p, "Say how it is closed at the floor and ceiling levels, or have the material counted there.", true)?.do !== "block") continue;
            put(p, "blocked", 1);
            face += ringArea(shape);
          }
          continue;
        }
        if (s.kind === "fireplace") {
          const need = fireplaceClearance(s);
          const by = `${s.build === "masonry" ? "Masonry" : "Factory-built"} fireplace ${s.id}`;
          const p: Place = { key: `fireplace:${s.id}/clearance`, kind: "fireplace", closure: "noncombustible", section: s.build === "masonry" ? "R1001.11" : "R1004.1", ids: [], at, z: base, text: by };
          if (!need) { ask({ ...p, text: `${by} has no listing stated` }, "Its clearance to framing is its listing's (IRC R1004.1): state it. Nothing is checked until then."); continue; }
          const near = combustible.filter((m) => m.z1 > base && m.z0 < top).flatMap((m) => need.byEdgeMm.flatMap((mm, i) => {
            // The framing's nearest to this face, where it stands before it or at its corner.
            const gap = outlineGap([shape[i] ?? at, shape[(i + 1) % shape.length] ?? at, shape[(i + 1) % shape.length] ?? at], m.outline);
            const before = areaConvexPieces(m.outline, []) ?? [];
            const hit = overlaps(shape, m.outline) || (mm > 0 && gap < mm - 0.5 && before.some((x) => convexIntersectionArea(x, stripOutside(shape, i, mm)) > 1));
            return hit ? [{ ...m, gap: overlaps(shape, m.outline) ? 0 : gap, mm }] : [];
          })).sort((x, y) => y.mm - y.gap - (x.mm - x.gap));
          const [worst] = near;
          if (worst) ask({ ...p, ids: [...new Set(near.map((m) => m.id))], z: Math.max(base, worst.z0), text: `${by}: ${new Set(near.map((m) => m.outline)).size} framing member${new Set(near.map((m) => m.outline)).size === 1 ? "" : "s"} inside its clearance, a ${worst.role.replace(/_/g, " ")} of ${worst.id} at ${both(worst.gap)} where ${both(worst.mm)} is asked for (${need.section})` }, "Reframe round it. Nothing is moved.");
          else put({ ...p, text: `${by}: the listed framing is clear of it (${need.section}${s.listing ? `, ${s.listing.text}` : ": 2 in. at its front and sides, 4 in. at its back"})` }, "met");
          continue;
        }
        const need = chimneyClearance(s);
        const by = s.build === "masonry" ? "Masonry chimney" : "Factory-built chimney";
        if (!need) find({ code: "chimney-listing", severity: "warning", ids: [el.id], at, z: base, message: `${by} ${s.id} has no listing stated: its clearance to framing is its listing's (IRC R1005.1), so nothing is checked.` });
        else {
          const close = combustible.filter((m) => m.z1 > base && m.z0 < top).map((m) => ({ ...m, gap: outlineGap(shape, m.outline) })).filter((m) => m.gap < need.mm - 0.5).sort((x, y) => x.gap - y.gap);
          const worst = close[0];
          if (worst) find({ code: "chimney-clearance", severity: "warning", ids: [el.id, ...new Set(close.map((m) => m.id))], at, z: Math.max(base, worst.z0), message: `${by} ${s.id} needs ${both(need.mm)} clear of framing (${need.section}): ${close.length} member${close.length === 1 ? " is" : "s are"} nearer, a ${worst.role.replace(/_/g, " ")} of ${worst.id} at ${both(worst.gap)}. Nothing is moved.` });
        }
        const through: { id: string; what: string; z: number; hole: readonly Vec2[] | null }[] = rises.map((fl) => ({ id: fl.set.id, what: `floor framing ${fl.set.id}`, z: fl.under, hole: holeRound(fl.holes, shape) }));
        for (const { c, z } of ceilingsMet) through.push({ id: c.id, what: `ceiling ${c.id}`, z, hole: holeRound((c as { readonly holes?: readonly (readonly Vec2[])[] }).holes ?? [], shape) });
        if (!through.length && s.stands === "interior") find({ code: "space-meets-nothing", severity: "warning", ids: [el.id], at, z: base, message: `${by} ${s.id} passes through no listed floor framing or ceiling. Check its outline and height.` });
        for (const t of through) {
          const ring = t.hole ? ringArea(t.hole) - ringArea(shape) : null;
          if (ring === null) find({ code: "chimney-no-opening", severity: "warning", ids: [el.id, t.id], at, z: t.z, message: `${by} ${s.id} passes through ${t.what} where it has no opening round the whole chimney. Frame one, with its clearance.` });
          const p: Place = { key: `chimney:${s.id}/${t.id}`, kind: "chimney", closure: "noncombustible", section: s.build === "masonry" ? "R302.11(5), R1003.19" : "R302.11(5), R1005.1", ids: [t.id], at, z: t.z, text: `${by} ${s.id} through ${t.what}${ring === null ? "" : `, ${areaBoth(ring)} round it`}` };
          const c = s.closure;
          const fits = c && (s.build === "masonry" ? c.support !== "listed_part" || s.listing !== undefined : c.support === "listed_part" && s.listing !== undefined);
          if (c && fits) {
            put({ ...p, text: `${p.text}: ${c.material}, ${c.support === "self_supporting" ? "self-supporting" : c.support === "metal_strips" ? "on metal strips or lath" : "the listing's own part"} (${c.source})` }, "blocked", 1);
            chimneyRings.push({ place: p.key, areaMm2: ring ?? 0, material: c.material });
          } else ask(p, c ? "A factory-built chimney is closed with its listing's own part: state the listing and that part." : "State its closure in spaces: noncombustible material, never lumber, fastened, and what holds it up (IRC R1003.19).");
        }
      }
    };

    // Only what stands in this building: another one on the same level is not this set's to speak for.
    const near = [...floors.flatMap((fl) => [...fl.outline]), ...framed.flatMap((x) => [x.f.origin, world(x.f, x.f.length, 0)])];
    const [x0, x1, y0, y1] = [Math.min(...near.map((p) => p.x)) - 300, Math.max(...near.map((p) => p.x)) + 300, Math.min(...near.map((p) => p.y)) - 300, Math.max(...near.map((p) => p.y)) + 300];
    const inside = (p: Vec2) => p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1;
    /** The lining of the space under a stair (R302.7), told apart from the blocks between its stringers. */
    const readUnder = (s: BimElement, from: Vec2 | null): void => {
      const said = settings.spaces.find((x) => x.kind === "under_stair" && x.stair === s.id);
      const level = levelOf(elements, s);
      const shape = stairShapeOf(elements, s);
      const strings = settings.spaces.find((x) => x.kind === "stringers" && x.stair === s.id);
      const size = strings?.kind === "stringers" ? strings.size : null;
      const p: Place = { key: `${s.id}/under`, kind: "under_stair", closure: "lining", section: "R302.7", ids: [s.id], at: from ?? { x: 0, y: 0 }, z: level?.elevationMm ?? 0, text: `The space under stair ${s.id}` };
      if (said?.kind === "under_stair") stated.add(said);
      if (!shape || !level) { if (said) ask({ ...p, text: `${p.text}: the stair has no flight to read` }, "Give it a level to rise to."); return; }
      for (const l of elementsOfKind(elements, "level")) deps.add(l.id);
      const reach = stairFootprints(shape).flat();
      const [sx0, sx1, sy0, sy1] = [Math.min(...reach.map((q) => q.x)) - 1000, Math.max(...reach.map((q) => q.x)) + 1000, Math.min(...reach.map((q) => q.y)) - 1000, Math.max(...reach.map((q) => q.y)) + 1000];
      const within = said?.kind === "under_stair" && said.outline ? ringOf(said.outline) : undefined;
      const faceWalls = elementsOfKind(elements, "wall").flatMap((w): FaceWall[] => {
        if (w.kind !== "wall" || levelOf(elements, w)?.elevationMm !== shape.baseMm) return [];
        if (Math.max(w.start.x, w.end.x) < sx0 || Math.min(w.start.x, w.end.x) > sx1 || Math.max(w.start.y, w.end.y) < sy0 || Math.min(w.start.y, w.end.y) > sy1) return [];
        const drawn = drawnFaces(elements, w);
        return [{ id: w.id, start: w.start, end: w.end, thicknessMm: w.thickness, heightMm: w.height, spanAt: (at: number) => sampleWallProfileMm(w, at, w.height), ...(drawn ? { drawn } : {}), openings: openingsOf(elements, w) }];
      });
      const faces = underStairFaces(shape, faceWalls, size, within);
      for (const x of faces) { deps.add(x.wall); for (const o of faceWalls.find((w) => w.id === x.wall)?.openings ?? []) deps.add(o.id); }
      const ways = [...new Set(faces.flatMap((x) => x.access))];
      const regions = underStairRegions(shape, faceWalls, size, within);
      for (const r of regions) for (const id of r.walls) deps.add(id);
      const wayText = `${ways.length === 1 ? "opening" : "openings"} ${ways.join(", ")}`;
      const ids = [s.id, ...ways];
      if (said?.kind !== "under_stair") {
        // Nobody spoke of it: asked only where the model shows a way in under the stair.
        const closed = regions.filter((r) => r.gaps.every((g) => g.kind === "opening"));
        const into = regions.find((r) => r.doors.some((d) => ways.includes(d)) || r.gaps.some((g) => g.ids.some((id) => ways.includes(id))));
        const shown = !into ? "" : closed.includes(into) ? `. The model closes it in with ${into.walls.join(", ")}${into.gaps.length ? `, but ${into.gaps.map((g) => gapText(g, areaBoth, both)).join("; ")}` : ""}` : `. The model leaves it part open: ${into.gaps.map((g) => gapText(g, areaBoth, both)).join("; ")}`;
        for (const r of ways.length ? [] : closed) if (!r.gaps.length) find({ code: "under-stair-sealed", severity: "info", ids: [el.id, s.id, ...r.walls], at: p.at, z: p.z, message: `The space under stair ${s.id} is closed in by ${r.walls.join(", ")} with no door or access panel, and nobody has stated it. R302.7 asks for a lining once there is one.` });
        if (ways.length) ask({ ...p, ids, text: `${p.text} has ${wayText} into it${shown}` }, "State it in spaces (under_stair): whether it is enclosed, and what lines its walls and underside. Fireblocking alone does not protect it.");
        return;
      }
      // A ceiling the model hangs under the stair is one of R302.7's soffits.
      const soffits = said.space !== "accessed" ? [] : elementsOfKind(elements, "ceiling").flatMap((c) => {
        if (c.kind !== "ceiling") return [];
        const cz = (levelOf(elements, c)?.elevationMm ?? 0) + Math.min(...c.outline.map((q) => ceilingHeightAtPoint(c, q))) - shape.baseMm;
        if (cz <= 300) return [];
        const limits = within ? areaConvexPieces(within, []) ?? [] : null;
        const over = footprintsOver(shape, cz, size).flatMap((r) => (limits ? limits.map((l) => clipTo(r, l)) : [r])).filter((r) => r.length > 2);
        const areaMm2 = (areaConvexPieces(c.outline, []) ?? []).reduce((t, piece) => t + over.reduce((u, r) => u + convexIntersectionArea(piece, r), 0), 0);
        return areaMm2 > 1000 ? [{ id: c.id, areaMm2 }] : [];
      });
      for (const c of soffits) deps.add(c.id);
      const { requiredIn, covers } = underStairCovers(said, shape, faces, size, within, soffits);
      const applies = said.space === "accessed";
      const doors = ways.flatMap((id) => { const o = elements[id]; return o?.kind === "opening" && !isPlainOpening(String(o.openingType)) ? [{ id, areaMm2: o.width * o.height }] : []; });
      // The space spoken of: the one outlined, else the one its door opens into, else all of them.
      const doored = regions.filter((r) => r.doors.length > 0);
      const spoken = said.space === "open" ? [] : doored.length ? doored : regions;
      underStairs.push({ stair: s.id, applies, regions: spoken, doors, faces: said.space === "open" ? [] : faces, requiredIn, covers: applies ? covers : [], footprints: within ? [within] : stairFootprints(shape), z: shape.baseMm });
      if (said.space !== "open") {
        const gaps = spoken.flatMap((r) => r.gaps);
        const e: Place = { ...p, key: `${s.id}/enclosure`, kind: "under_stair_enclosure", ids: [s.id, ...new Set(gaps.flatMap((g) => g.ids))] };
        if (gaps.length) ask({ ...e, text: `${p.text} is stated as enclosed (${said.source}), and the model leaves ${gaps.length} gap${gaps.length === 1 ? "" : "s"} over ${both(GAP_MM)}: ${gaps.map((g) => gapText(g, areaBoth, both)).join("; ")}` }, "Close it in the model, outline the space where its walls stand, or say as noted what closes it.");
        else if (spoken.length) put({ ...e, text: `${p.text} is closed in by ${[...new Set(spoken.flatMap((r) => r.walls))].join(", ")}, with no gap over ${both(GAP_MM)}` }, "met");
      }
      if (!applies) {
        if (ways.length) ask({ ...p, ids, text: `${p.text} is stated ${said.space === "open" ? "open" : "sealed, with no way in"} (${said.source}), and the model has ${wayText} into it` }, "Restate the space, or say what the opening is.");
        else put({ ...p, text: `${p.text}: ${said.space === "open" ? "not enclosed" : "enclosed with no door or access panel"} (${said.source}), so R302.7 asks for no lining` }, "met");
        return;
      }
      if (!ways.length) find({ code: "access-lost", severity: "warning", ids: [el.id, s.id], at: p.at, z: p.z, message: `The space under stair ${s.id} is stated to have a door or panel into it, and the model shows none in a wall beside it. Model the opening, or restate the space.` });
      if (!faces.length) find({ code: "under-stair-walls", severity: "warning", ids: [el.id, s.id], at: p.at, z: p.z, message: `The space under stair ${s.id} is stated as enclosed, and no wall on its level faces it. Its walls are not measured.` });
      if (doors.length) find({ code: "under-stair-door", severity: "info", ids: [el.id, s.id, ...doors.map((d) => d.id)], at: p.at, z: p.z, message: `${doors.map((d) => d.id).join(", ")} into the space under stair ${s.id}: R302.7 names the walls, the stair's underside and soffits, and asks nothing of the door or panel itself. ${areaBoth(doors.reduce((t, d) => t + d.areaMm2, 0))} of it is left out of the lining.` });
      const bareWays = covers.filter((c) => c.attachment.startsWith("fastening not stated"));
      if (bareWays.length) find({ code: "lining-fastening", severity: "info", ids: [el.id, s.id], at: p.at, z: p.z, message: `How the gypsum board under stair ${s.id} is fastened is not stated (${bareWays.map((c) => c.surface).join(", ")}). R302.7 doesn't ask; R702.3.5 has its own rule for all interior gypsum board.` });
      const bad = covers.filter((c) => c.problem !== null);
      const what = `${p.text}, enclosed with ${ways.length ? wayText : "a door or panel"} into it`;
      if (bad.length) ask({ ...p, ids, text: `${what}: ${bad.map((c) => `${c.surface}, ${c.problem ?? ""}`).join("; ")}` }, `State ${boardText(requiredIn)} on the enclosed side of each${said.amended ? ` (${said.amended.text})` : ""}, or the approved alternative as noted.`);
      else put({ ...p, ids, text: `${what}: ${covers.map((c) => `${c.surface}, ${c.by ?? ""}`).join("; ")}` }, "met");
    };
    for (const s of recordsOfKinds(elements, ["architecture.stair"])) {
      const from = "start" in s ? s.start : null;
      if (!levelsOfWalls.has(levelOf(elements, s)?.id ?? "") || (from && !inside(from))) continue;
      deps.add(s.id);
      const p = { key: `${s.id}/stairs`, kind: "stairs" as const, section: "R302.11(3)", ids: [s.id], at: from ?? { x: 0, y: 0 }, z: levelOf(elements, s)?.elevationMm ?? 0 };
      readUnder(s, from);
      const said = settings.spaces.find((x) => x.kind === "stringers" && x.stair === s.id);
      if (said?.kind !== "stringers") { ask({ ...p, text: `Stair ${s.id}: the spaces between its stringers are not modeled` }, "State its stringers in spaces, or say how they are blocked at the top and bottom of the run."); continue; }
      stated.add(said);
      if (said.underside === "open") { put({ ...p, text: `Stair ${s.id}: open under its ${said.count} stringers, so the spaces between them are not concealed (${said.source})` }, "met"); continue; }
      const shape = stairShapeOf(elements, s);
      const laid = shape ? placeStringerBlocks(shape, said.count, said.size) : { refused: "it has no flight to read: give it a level to rise to" };
      if ("refused" in laid) { ask({ ...p, text: `Stair ${s.id}, ${said.count} ${said.size} stringers: ${laid.refused}` }, "State its stringers again."); continue; }
      const runs = shape?.flights.length ?? 1;
      for (const l of elementsOfKind(elements, "level")) deps.add(l.id);
      put({ ...p, text: `Stair ${s.id}: ${laid.blocks.length} spaces between ${said.count} ${said.size} stringers, at the top and bottom of ${runs === 1 ? "its run" : `each of its ${runs} runs`} (${said.source}), treads taken ${both(TREAD_MM)} thick` }, "blocked", laid.blocks.length);
      for (const b of laid.blocks) {
        face += b.lengthMm * (b.z1 - b.z0);
        const key = `${p.key}/${b.key}`;
        if (lumber) blocks.push({ ...b, id: derivedId(`${el.id}~${key}`), key, place: p.key, wallId: "", stairId: s.id, size: said.size });
      }
    }
    readStated();
    const line = settings.spaces.find((x) => x.kind === "unit_separation");
    if (scope.dwelling.kind === "two_family" && line?.kind === "unit_separation") {
      stated.add(line);
      const [from, to] = ringOf([line.from, line.to]) as [Vec2, Vec2];
      const under = framed.map((x) => ({ a: x.f.origin, b: world(x.f, x.f.length, 0), half: x.half }));
      let met = 0;
      for (const r of roofs) {
        const roof = r.read.roofId ? elements[r.read.roofId] : undefined;
        const edge = roof && "outline" in roof ? (roof.outline as readonly Vec2[]) : [];
        for (const [i, c] of corniceCrossings(edge, from, to, under).entries()) {
          met += 1;
          ask({ key: `cornice:${r.read.roofId}/${i + 1}`, kind: "cornice", section: "R302.11(6)", ids: [r.read.roofId ?? r.id], at: c.at, z: levelOf(elements, elements[r.id] as BimElement)?.elevationMm ?? 0,
            text: `The dwelling units' separation leaves roof ${r.read.roofId} here: its cornice, ${c.overhangMm === null ? "with no listed wall under it" : `${both(c.overhangMm)} past the wall`}` }, "Say how the cornice is fireblocked on that line.");
        }
      }
      if (!met) find({ code: "space-lost", severity: "warning", ids: [el.id], message: "The dwelling units' separation line doesn't cross the edge of a listed roof: draw it from outside the roof to outside it." });
    } else if (scope.dwelling.kind === "two_family" && roofs.length) ask({ key: "cornice", kind: "cornice", section: "R302.11(6)", ids: [], at: { x: 0, y: 0 }, z: 0, text: "Two-family dwelling: its cornice needs fireblocking at the line of the dwelling units' separation" }, "State the units' line in spaces (unit_separation), or say how it is done.");

    for (const fl of floors) {
      const area = (areaConvexPieces(fl.outline, fl.holes) ?? []).reduce((s, p) => s + Math.abs(p.reduce((t, a, i) => { const b = p[(i + 1) % p.length] ?? a; return t + (a.x * b.y - b.x * a.y) / 2; }, 0)), 0) / FT2;
      if (area <= DRAFTSTOP_FT2) continue;
      const said = settings.floors.find((x) => x.framing === fl.set.id);
      const p = { key: `${fl.set.id}/draftstop`, kind: "draftstop" as const, closure: "draftstopping" as const, section: "R302.12", ids: [fl.set.id], at: fl.outline[0] ?? { x: 0, y: 0 }, z: fl.top };
      if (said?.members === "solid" && said.ceiling === "direct") put({ ...p, text: `Floor framing ${fl.set.id}, ${Math.round(area)} sq ft: solid members with the ceiling fixed to them (${said.source}), so R302.12's two conditions are not met` }, "met");
      else if (said) {
        const why = `Floor framing ${fl.set.id}, ${Math.round(area)} sq ft, ${said.ceiling === "suspended" ? "ceiling suspended under it" : "open-web or perforated members"}`;
        const asked = { ...p, text: `${why}: draftstop its concealed space into at least ${Math.ceil(area / DRAFTSTOP_FT2)} about equal areas where there is usable space above and below` };
        if (ask(asked, "Say where they go, or have them laid out (block) beside its joists.", true)?.do !== "block") continue;
        const made = said.draftstop;
        const least = made?.material === "gypsum_board" ? 0.5 : made?.material === "wood_structural_panel" ? 0.375 : 0;
        if (made && made.thicknessIn < least - 1e-6) { put(asked, "input"); find({ code: "input-draftstop", severity: "warning", ids: [el.id, fl.set.id], at: p.at, z: p.z, message: `${why}: its draftstops are ${both(made.thicknessIn * 25.4)} ${made.material.replace(/_/g, " ")}, under the ${both(least * 25.4)} of R302.12.1.` }); continue; }
        if (!made) find({ code: "draftstop-material", severity: "info", ids: [el.id, fl.set.id], at: p.at, z: p.z, message: `What the draftstops in floor framing ${fl.set.id} are made of is not stated. R302.12.1: 1/2 in. gypsum board, 3/8 in. wood structural panel or another approved material, adequately supported.` });
        const laid = draftstopLayout(fl.outline, fl.holes, fl.read.members.filter((m) => m.role === "joist").map((m) => m.outline), DRAFTSTOP_FT2 * FT2);
        if ("refused" in laid) { put(asked, "input"); find({ code: "input-draftstop", severity: "warning", ids: [el.id, fl.set.id], at: p.at, z: p.z, message: `${why}: draftstops are not laid out, because ${laid.refused}. Say where they go.` }); continue; }
        put({ ...p, text: `${why}: ${laid.stops.length} draftstop${laid.stops.length === 1 ? "" : "s"} beside its joists, areas of ${laid.areasMm2.map((v) => Math.round(v / FT2)).join(", ")} sq ft${made ? `, of ${both(made.thicknessIn * 25.4)} ${made.text ?? made.material.replace(/_/g, " ")} (${made.source})` : ""}` }, "blocked");
        for (const d of laid.stops) draftstops.push({ ...d, place: p.key, under: fl.under, top: fl.top });
      }
      else ask({ ...p, text: `Floor framing ${fl.set.id} is ${Math.round(area)} sq ft` }, "Over 1,000 sq ft, draftstopping turns on its members and its ceiling: state both in floors.");
    }

    // Floors framed apart at one level, side by side: their joist spaces may be one concealed space.
    const sizes = floors.map((fl) => ({ fl, ft2: (areaConvexPieces(fl.outline, fl.holes) ?? []).reduce((t, p) => t + ringArea(p), 0) / FT2 }));
    const joined = new Set<(typeof floors)[number]>();
    for (const { fl } of sizes) {
      if (joined.has(fl)) continue;
      const group = [fl];
      for (const g of group) for (const o of floors) if (!group.includes(o) && Math.abs(o.top - g.top) < 150 && outlineGap(o.outline, g.outline) <= 150) group.push(o);
      for (const g of group) joined.add(g);
      const mine = sizes.filter((x) => group.includes(x.fl));
      const total = mine.reduce((t, x) => t + x.ft2, 0);
      if (group.length < 2 || total <= DRAFTSTOP_FT2) continue;
      const names = group.map((g) => g.set.id).sort();
      const p: Place = { key: `${names.join("+")}/draftstop`, kind: "draftstop", closure: "draftstopping", section: "R302.12", ids: names, at: fl.outline[0] ?? { x: 0, y: 0 }, z: fl.top, text: `Floor framings ${names.join(", ")} stand side by side, ${Math.round(total)} sq ft together` };
      // The same two conditions as one floor's: with none of them met anywhere in the group, nothing is asked for.
      if (group.every((g) => { const said = settings.floors.find((x) => x.framing === g.set.id); return said?.members === "solid" && said.ceiling === "direct"; })) { put({ ...p, text: `${p.text}: all solid members with the ceiling fixed to them, so R302.12's two conditions are not met` }, "met"); continue; }
      ask(p, "Say what divides the joist spaces between them, or why R302.12 doesn't ask for draftstops there.");
    }

    for (const s of settings.spaces) if (!stated.has(s)) find({ code: "space-lost", severity: "warning", ids: [el.id], message: s.kind === "stringers" || s.kind === "under_stair" ? `${s.kind === "stringers" ? "Stringers are" : "The space under it is"} stated for stair ${s.stair}, which is not in this house.` : s.kind === "unit_separation" ? "A dwelling units' separation is stated, and the dwelling is not two-family: R302.11 item 6 doesn't apply." : `The ${s.kind === "soffit" ? s.what.replace("_", " ") : s.kind} ${s.id} is stated on ${s.level}, which is not a level in the model.` });
    for (const d of settings.decisions) if (!used.has(d.at) && !d.at.startsWith("service:")) find({ code: "decision-lost", severity: "warning", ids: [el.id], message: `The decision at ${d.at} is about a place the model no longer has. Take it out, or restate it.` });
    // One for a service is matched by the model check, which reads the services' bodies.
    for (const a of settings.assemblies) if (!assembliesUsed.has(a.id) && !a.covers.some((c) => elements[coveredId(c)])) find({ code: "assembly-lost", severity: "warning", ids: [el.id], message: `Listed assembly ${a.id} covers ${a.covers.slice(0, 3).join(", ")}, which is not a rated chase of this set or an element in the model. Restate it.` });
    // A rated chase says so at its own place. This is for the ones that cover services.
    for (const a of settings.assemblies) if (!assembliesUsed.has(a.id)) for (const why of assemblyStale(a, scope.asOf)) find({ code: "assembly-stale", severity: "warning", ids: [el.id, ...a.covers.map(coveredId).filter((c) => elements[c])], message: `Listed assembly ${a.id} (${a.design}) is out of date: ${why}.` });
    if (!scope.amendments) find({ code: "amendments-unstated", severity: "info", ids: [el.id], message: "Local amendments to IRC R302.7, R302.11 and R302.12 are not stated: only the model code's text is applied." });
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
    id: el.id, settings, record, places, blocks, underStairs, chimneyRings, outlines, draftstops, materialFaceMm2: face, structuralBlocking, walls, findings, saved: settings.saved !== null, stale, signature,
    complete: record.ok && scope !== null && !findings.some((f) => f.severity !== "info"), dependsOn: [...deps].filter((id) => id !== el.id && elements[id]).sort(),
  };
}

/** The parts saved from this set: the ones tagged with its id, and no others. */
export function savedBlockIds(elements: Elements, setId: string): string[] {
  return elementsOfKind(elements, "part").filter((p) => (p.values as Readonly<Record<string, unknown>> | undefined)?.[FIRE_BLOCK_PART_KEYS.set] === setId).map((p) => p.id).sort();
}

export interface FireBlockCut { readonly size: string; readonly lengthMm: number; readonly count: number }
export function fireBlockCuts(blocks: readonly Pick<FireBlock, "size" | "lengthMm">[]): FireBlockCut[] {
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
    const typeId = derivedId(`${el.id}~type~${b.size}-${du}x${dv}${b.stairId ? `x${dz}` : ""}`);
    const first = !types.has(typeId) && elements[typeId] === undefined;
    types.add(typeId);
    commands.push({
      type: "place_part", partId: b.id, typeId, levelId: level.id, position: { x: r1((p.x + r.x) / 2), y: r1((p.y + r.y) / 2) }, rotationDeg: Math.round(((Math.atan2(q.y - p.y, q.x - p.x) * 180) / Math.PI) * 1e6) / 1e6, offsetMm: r1(b.z0 - level.elevationMm), mark: "FB",
      ...(first ? { partType: {
        familyName: "Fire block", typeName: `${b.size}, ${both(du)}`, category: "generic", hosting: "free", description: `A ${b.size} fire block between ${b.stairId ? "stringers, ripped to fit" : "studs"}, saved from fire blocking.`, typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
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
