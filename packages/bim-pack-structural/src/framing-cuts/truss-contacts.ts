// SPDX-License-Identifier: Apache-2.0
import { areaConvexPieces, fineLengthText, levelOf, mountPoint, organizationOf, partToWorld, phasesCoexist, type BimElement, type UnitSystem, type Vec2 } from "@permitzip/bim-kernel";
import { aabbOfPoints, aabbOverlap, growAabb, loftConvex, measurePair, type Aabb, type Convex, type P3 } from "@permitzip/bim-pack/runtime";
import { readWoodTruss, trussDataText, trussSolidCount } from "../wood-truss-part";
import type { WoodTrussData } from "../wood-truss";
import { serviceBodyOf, type FramingService } from "./framing-cuts";

/**
 * Services through wood trusses: each one against the truss's own chords,
 * webs and connector plates, where they stand in the model. A truss member
 * is never cut, drilled or notched here, whatever the size: the supplier
 * designed it, so a contact names the supplier and the drawing. That is this
 * reader's own rule. No code clause is cited, since none could be read when
 * this was written.
 */
type Elements = Readonly<Record<string, BimElement>>;
type Part = Extract<BimElement, { kind: "part" }>;
const CONTACT_MM = 1;
/** Past this, a member is only "farther than that". */
const FAR_MM = 2000;

export interface TrussPiece { readonly id: string; readonly kind: "top_chord" | "bottom_chord" | "web" | "plate"; readonly size: string; readonly solids: readonly Convex[] }
export interface TrussContact {
  readonly serviceId: string;
  readonly systemId: string;
  /** Where it meets the truss, or passes nearest a member. */
  readonly at: P3;
  /** What it touches, or with `gapMm` the nearest member beside it. */
  readonly piece: Pick<TrussPiece, "id" | "kind" | "size">;
  /** Every other member or plate it touches. */
  readonly also: readonly string[];
  /** Null when it touches. */
  readonly gapMm: number | null;
  readonly depthMm: number;
  readonly approximation?: string;
}
export interface TrussContactsRead { readonly trussId: string; readonly mark: string; readonly supplier: string; readonly contacts: readonly TrussContact[] }

export const isWoodTruss = (elements: Elements, el: BimElement | undefined): el is Part => {
  const type = el?.kind === "part" ? elements[el.typeId] : undefined;
  return type?.kind === "part_type" && trussDataText(type.definition) !== undefined;
};
const supplierOf = (d: WoodTrussData) => d.supplier ? [`${d.supplier.name}`, [d.supplier.drawing ? `drawing ${d.supplier.drawing}` : "", d.supplier.revision ? `revision ${d.supplier.revision}` : ""].filter(Boolean).join(", ")].filter(Boolean).join(", ") : "the truss supplier (not stated on this truss)";

/** The truss's members and plates in the model, or why they can't be told apart. */
export function trussPiecesOf(elements: Elements, part: Part): { readonly pieces: readonly TrussPiece[]; readonly outline: readonly Convex[]; readonly data: WoodTrussData } | { readonly problem: string } {
  const type = elements[part.typeId];
  if (type?.kind !== "part_type") return { problem: "its type is missing" };
  const read = readWoodTruss(type.definition);
  if (!read.ok) return { problem: read.problem };
  const { data, shape } = read;
  if (type.definition.geometry.length !== trussSolidCount(data, shape)) return { problem: "its solids were redrawn, so they no longer match its shop drawing data" };
  const base = (levelOf(elements, part)?.elevationMm ?? 0) + part.offsetMm;
  const place = (p: Vec2, y: number): P3 => { const [a, b, z] = mountPoint(part.mount, [p.x, y, p.y]); const w = partToWorld(part, { x: a, y: b }); return { ...w, z: z + base }; };
  const solid = (outline: readonly Vec2[], y0: number, y1: number): Convex[] => (areaConvexPieces(outline, []) ?? [outline]).map((ring) => loftConvex(ring.map((p) => place(p, y0)), ring.map((p) => place(p, y1))));
  const half = (data.plies * data.plyThicknessMm) / 2;
  const pieces: TrussPiece[] = shape.members.map((m) => ({ id: m.id, kind: m.role, size: m.size, solids: solid(m.outline, -half, half) }));
  shape.plates.forEach((outline, i) => {
    const p = data.plates[i];
    if (!p) return;
    pieces.push({ id: `plate at ${p.at}`, kind: "plate", size: p.type ?? "", solids: [...(p.face !== "back" ? solid(outline, -half - p.thicknessMm, -half) : []), ...(p.face !== "front" ? solid(outline, half, half + p.thicknessMm) : [])] });
  });
  // The triangle the members enclose, as one solid: what passes it without touching a member goes through open web space.
  return { pieces, outline: [loftConvex(hull(shape.members.flatMap((m) => m.outline)).map((p) => place(p, -half)), hull(shape.members.flatMap((m) => m.outline)).map((p) => place(p, half)))], data };
}

function hull(points: readonly Vec2[]): Vec2[] {
  const p = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const turn = (o: Vec2, a: Vec2, b: Vec2) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const half = (q: readonly Vec2[]) => q.reduce<Vec2[]>((h, c) => { while (h.length > 1 && turn(h[h.length - 2] ?? c, h[h.length - 1] ?? c, c) <= 0) h.pop(); return [...h, c]; }, []).slice(0, -1);
  return [...half(p), ...half([...p].reverse())];
}

const centre = (b: Aabb): P3 => ({ x: (b.min.x + b.max.x) / 2, y: (b.min.y + b.max.y) / 2, z: (b.min.z + b.max.z) / 2 });
const shared = (a: Aabb, b: Aabb): Aabb => ({ min: { x: Math.max(a.min.x, b.min.x), y: Math.max(a.min.y, b.min.y), z: Math.max(a.min.z, b.min.z) }, max: { x: Math.min(a.max.x, b.max.x), y: Math.min(a.max.y, b.max.y), z: Math.min(a.max.z, b.max.z) } });

/** Every service that touches the truss or passes through its open web space. Give `services` to look at only those. */
export function trussContactsOf(elements: Elements, truss: BimElement, services?: readonly FramingService[]): TrussContactsRead | { readonly problem: string } | null {
  if (!isWoodTruss(elements, truss)) return null;
  const read = trussPiecesOf(elements, truss);
  if ("problem" in read) return { problem: `${truss.mark ?? truss.id}: ${read.problem}` };
  const org = organizationOf({ elements, connections: [] });
  const list = services ?? Object.values(elements).filter((e): e is FramingService => e.kind === "run_segment" || e.kind === "run_fitting" || e.kind === "part");
  const boxes = read.pieces.map((p) => aabbOfPoints(p.solids.flatMap((s) => s.points)));
  const outline = read.outline.map((o) => aabbOfPoints(o.points))[0];
  const contacts: TrussContact[] = [];
  for (const service of outline ? list : []) {
    if (service.id === truss.id || !phasesCoexist(org, truss, service)) continue;
    const body = serviceBodyOf(elements, service);
    if (!body || !outline || !aabbOverlap(growAabb(outline, 50), body.box)) continue;
    const solids = body.pieces();
    const measured = read.pieces.map((piece, i) => ({ piece, box: boxes[i] ?? outline, m: measurePair(solids, piece.solids, FAR_MM) }));
    const hits = measured.flatMap((x) => (x.m.kind === "overlap" && x.m.depthMm > CONTACT_MM ? [{ ...x, depthMm: x.m.depthMm }] : [])).sort((a, b) => b.depthMm - a.depthMm);
    const common = { serviceId: service.id, systemId: body.systemId, ...(body.approximation ? { approximation: body.approximation } : {}) };
    const [first, ...rest] = hits;
    if (first) { contacts.push({ ...common, at: centre(shared(first.box, body.box)), piece: first.piece, also: rest.map((h) => h.piece.id), gapMm: null, depthMm: first.depthMm }); continue; }
    if (measurePair(solids, read.outline, 1).kind !== "overlap") continue;
    const near = measured.flatMap((x) => [{ piece: x.piece, gapMm: x.m.kind === "gap" ? x.m.gapMm : 0 }]).sort((a, b) => a.gapMm - b.gapMm)[0];
    if (near) contacts.push({ ...common, at: centre(shared(outline, body.box)), piece: near.piece, also: [], gapMm: near.gapMm, depthMm: 0 });
  }
  return { trussId: truss.id, mark: read.data.mark, supplier: supplierOf(read.data), contacts };
}

export const trussPieceWords = (p: TrussContact["piece"], units: UnitSystem, gapMm: number | null): string => {
  const what = p.kind === "plate" ? `the connector ${p.id}` : `${p.kind.replace("_", " ")} ${p.id}`;
  return gapMm === null ? what : `${what}, ${fineLengthText(gapMm, units)} away`;
};
