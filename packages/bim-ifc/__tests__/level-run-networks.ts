import type { BimElement, ElementId } from "@permitzip/bim-kernel";
import { join, port, segment, start, type P3, type Piece } from "./revit-mep-fixtures";

/**
 * Small made-up duct networks whose rises and gaps sit near the limits a level run and its joints are held to: runs
 * joined end to end, bends, takeoffs and taps, with openings that give a place and openings that don't.
 */

type Text = ReturnType<typeof start>;
type Section = { readonly w: number; readonly h: number } | { readonly r: number };
export const NETWORK_SUPPLY = { "System Classification": "Supply Air", "System Name": "Mechanical Supply Air 1" };

/** The same numbers for the same seed (mulberry32). */
function numbers(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const RISES = [0, 0, 0.005, 0.0098, 0.0101, 0.02, 0.05, 0.09, 0.0999, 0.11, 0.3];
const GAPS = [0, 0, 0.02, 0.03, 0.05, 0.1, 0.45, 0.5, 0.55, 0.8, 0.95, 1.05, 1.15];
const TOLERANCES = [0.5, 0.5, 0.1, 0.05, 0.03, 1.2];
const TRUNK: Section = { w: 400, h: 200 };

/** One network as an IFC file, and the join tolerance to import it with. */
export function levelRunNetwork(seed: number): { readonly text: string; readonly toleranceMm: number } {
  const next = numbers(seed);
  const pick = <T>(from: readonly T[]): T => from[Math.floor(next() * from.length)]!;
  const signed = (from: readonly number[]) => pick(from) * (next() < 0.5 ? -1 : 1);
  const t: Text = start();
  const members: number[] = [];
  const open = (owner: number, at: P3 | null = null, facing?: P3) => port(t, owner, "Port", at, facing);
  const add = (name: string, a: P3, b: P3, s: Section): Piece => {
    const made = segment(t, "IFCDUCTSEGMENT", name, a, b, s);
    members.push(made.id);
    return made;
  };
  const box = (name: string, at: P3, dx: number, dy: number, dz: number, type = "$") => {
    const id = t.product("Level 1", "IFCDUCTFITTING", name, [0, 0, 0], t.body([t.extrude(t.rect(dx, dy), dz, t.axis3(at))]), type);
    members.push(id);
    return id;
  };
  let at: P3 = [0, 0, 3000];
  let alongX = true;
  let section: Section = next() < 0.8 ? TRUNK : { r: 75 };
  let joinStart: ((port: number) => void) | null = null;
  const count = 2 + Math.floor(next() * 4);
  for (let i = 0; i < count; i++) {
    const length = pick([200, 600, 1500, 3000, 5000]);
    const rise = signed(RISES);
    const on = (s: number, side = 0, up = 0): P3 => [at[0] + (alongX ? s : side), at[1] + (alongX ? side : s), at[2] + (rise * s) / length + up];
    const run = add(`Run ${i}`, at, on(length), section);
    joinStart?.(run.ports[0]!);
    joinStart = null;
    const half = "r" in section ? { side: section.r, up: section.r } : { side: section.w / 2, up: section.h / 2 };
    if (length >= 1500 && next() < 0.5) {
      // A riser off its top: by a takeoff with no places, or a tap whose places leave a gap.
      const s = length * pick([0.2, 0.5, 0.8]);
      const face = on(s, 0, half.up);
      const gap = pick(GAPS);
      if (next() < 0.5) {
        const riser = add(`Riser ${i}`, [face[0], face[1], face[2] + 50 + gap], [face[0], face[1], 4500], { r: 50 });
        const id = box(`Takeoff up ${i}`, face, 100, 100, 50);
        join(t, open(run.id), open(id));
        join(t, riser.ports[0]!, open(id));
      } else {
        const foot: P3 = [face[0], face[1], face[2] + gap];
        const riser = add(`Riser ${i}`, foot, [face[0], face[1], 4500], { r: 50 });
        const id = box(`Tap ${i}`, face, 100, 100, 1, ".JUNCTION.");
        join(t, open(run.id, face, [0, 0, 1]), open(id, face, [0, 0, -1]));
        join(t, riser.ports[0]!, open(id, foot, [0, 0, 1]));
      }
    }
    if (i === count - 1) break;
    const how = pick(["joint", "bend", "bend", "takeoff", "takeoff"] as const);
    const gap = signed(GAPS);
    if (how === "joint") {
      const end = on(length);
      joinStart = (p) => join(t, run.ports[1]!, p);
      at = [end[0], end[1], end[2] + gap];
    } else if (how === "bend") {
      const [c, mid, from] = [on(length + 300), on(length + 150, 150, -half.up), on(length + 300, 300, gap)];
      const id = box(`Bend ${i}`, [mid[0], mid[1], c[2] - half.up], 320, 320, half.up * 2);
      join(t, run.ports[1]!, open(id));
      joinStart = (p) => join(t, p, open(id));
      at = from;
      alongX = !alongX;
    } else {
      const s = length * pick([0.3, 0.5, 0.9]);
      const mid = on(s, half.side + 25, -75);
      const id = box(`Takeoff ${i}`, mid, alongX ? 150 : 50, alongX ? 50 : 150, 150);
      join(t, open(run.id), open(id));
      joinStart = (p) => join(t, p, open(id));
      at = on(s, half.side + 50, gap);
      alongX = !alongX;
      section = { r: 75 };
    }
  }
  t.pset("Mechanical", members, NETWORK_SUPPLY);
  return { text: t.text(), toleranceMm: pick(TOLERANCES) };
}

const points = (e: BimElement) => (e.kind === "run_segment" ? [e.start, e.end] : e.kind === "run_fitting" ? [e.position] : []);
const joins = (e: BimElement): ElementId[] =>
  e.kind === "run_segment" ? [...[e.links.start, e.links.end].flatMap((l) => (l ? [l.elementId] : [])), ...e.branches]
    : e.kind === "run_fitting" ? [...e.ports.flatMap((p) => (p.link ? [p.link.elementId] : [])), ...(e.host ? [e.host.segmentId] : [])] : [];

/** What `had` holds that `now` lost, opened, or moved more than `mostMm`. A run drawn on along its own line hasn't moved. */
export function lostBetween(had: Readonly<Record<string, BimElement>>, now: Readonly<Record<string, BimElement>>, mostMm: number): string[] {
  const out: string[] = [];
  for (const [id, was] of Object.entries(had)) {
    if (was.kind !== "run_segment" && was.kind !== "run_fitting") continue;
    const is = now[id];
    if (!is) {
      out.push(`${id} is lost`);
      continue;
    }
    for (const other of joins(was)) if (!joins(is).includes(other)) out.push(`${id} no longer joins ${other}`);
    const [a, b] = points(is);
    for (const p of points(was)) {
      const from = { x: p.x - a!.x, y: p.y - a!.y, z: p.z - a!.z };
      const d = b ? { x: b.x - a!.x, y: b.y - a!.y, z: b.z - a!.z } : { x: 0, y: 0, z: 0 };
      const share = b ? (from.x * d.x + from.y * d.y + from.z * d.z) / (d.x ** 2 + d.y ** 2 + d.z ** 2) : 0;
      const off = Math.hypot(from.x - share * d.x, from.y - share * d.y, from.z - share * d.z);
      if (off > mostMm + 1e-6) out.push(`${id} moved ${off.toFixed(4)}`);
    }
  }
  return out;
}

/**
 * The runs of `had` whose ends aren't exactly where they were, though no run set level is joined to them, directly or
 * by one fitting. Setting other runs level must not touch these.
 */
export function movedUntouched(had: Readonly<Record<string, BimElement>>, now: Readonly<Record<string, BimElement>>, levelled: ReadonlySet<string>): string[] {
  return Object.entries(had).filter(([id, was]) => {
    const is = now[id];
    if (was.kind !== "run_segment" || is?.kind !== "run_segment") return false;
    const near = new Set<string>([id, ...joins(is)]);
    for (const other of [...near]) for (const next of now[other] ? joins(now[other]) : []) near.add(next);
    if ([...near].some((other) => levelled.has(other))) return false;
    return [[was.start, is.start], [was.end, is.end]].some(([a, b]) => a!.x !== b!.x || a!.y !== b!.y || a!.z !== b!.z);
  }).map(([id]) => id);
}
