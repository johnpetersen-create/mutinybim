// SPDX-License-Identifier: Apache-2.0
import {
  hostSolidBlocks, hostVoidsOf, layerBandsMm, layerSetOf, layerStackMm, levelOf, lineJoinsOf, materialIn, resolveElementMaterial, tiltedZ, wallBaseAtMm, wallBodyProfile, wallCutsOf,
  type BimElement, type MaterialLayer, type PartInstance, type Wall,
} from "@permitzip/bim-kernel";
import {
  aabbOfPoints, backedSide, elementName, elementShape, freeEdges, loftConvex, measuredOnOutline, openSide, p3, panelOfBody, pointsInBand, sheetPanel,
  type Aabb, type Convex, type P3, type SheetEdge, type SheetPanel,
} from "@permitzip/bim-lint";
import type { BarrierEdge, BarrierPiece } from "./records";

/** What a barrier piece is in space: read from the body its element already has. World millimetres. */

type Elements = Readonly<Record<string, BimElement>>;

/** An edge of a piece, named for the side it is on. */
export interface NamedEdge extends SheetEdge {
  readonly side: BarrierEdge;
  /** The door, window or opening whose edge in a wall this is. */
  readonly openingId?: string;
  /** The side of a bent piece its panel stands at: an end dam's top edge is on a panel at the start or the end. */
  readonly leaf?: BarrierEdge;
}

export interface PieceShape {
  readonly piece: BarrierPiece;
  readonly element: BimElement | null;
  /** Its name, or the element and layer it is. */
  readonly label: string;
  /** What it is made of, as its layer, its bodies or its element say. Empty when nothing does. */
  readonly material: string;
  readonly thicknessMm: number | null;
  readonly bodies: readonly Convex[];
  readonly box: Aabb | null;
  /** Flat panels, turned to the weather where something says which side that is. */
  readonly panels: readonly SheetPanel[];
  readonly edges: readonly NamedEdge[];
  readonly weatherKnown: boolean;
  /** For a layer: a point in the middle of what the wall stands on, when its layers name a structure. */
  readonly coreAt?: P3;
  /** Why it has no shape to measure. */
  readonly problem?: string;
}

const dot2 = (a: { readonly x: number; readonly y: number }, b: { readonly x: number; readonly y: number }): number => a.x * b.x + a.y * b.y;
const levelNamed = (elements: Elements) => (name: string): number | null => {
  for (const el of Object.values(elements)) if (el.kind === "level" && el.name === name) return el.elevationMm;
  return null;
};

/** An element's own body as convex pieces, its level found on the element first. Null when it has none. */
export function bodiesOf(elements: Elements, el: BimElement): readonly Convex[] | null {
  const own = levelOf(elements, el);
  const shape = elementShape(elements, el, (name) => (own ? own.elevationMm : levelNamed(elements)(name)));
  return shape?.pieces() ?? null;
}

/** A strip of wall this narrow only keeps two openings apart in the model. Nothing is flashed to it. */
const LEAST_STRIP_MM = 3;
/** A piece of the wall that only touches a layer is not part of it: the wall behind a recess stands in slices. */
const TOUCH_MM = 0.01;

type WallFrame = { readonly wall: Wall; readonly u: { readonly x: number; readonly y: number }; readonly left: { readonly x: number; readonly y: number }; readonly floorMm: number };

function frameOf(elements: Elements, el: BimElement | undefined): WallFrame | null {
  if (el?.kind !== "wall") return null;
  const length = Math.hypot(el.end.x - el.start.x, el.end.y - el.start.y);
  if (!(length > 0)) return null;
  const u = { x: (el.end.x - el.start.x) / length, y: (el.end.y - el.start.y) / length };
  return { wall: el, u, left: { x: -u.y, y: u.x }, floorMm: levelOf(elements, el)?.elevationMm ?? 0 };
}

/** A wall with its ends joined and its openings cut out: what a sheet on it can lie on. */
function wallBodies(elements: Elements, { wall, floorMm }: WallFrame): Convex[] {
  const blocks = hostSolidBlocks(elements, wall, wall.height, wallBodyProfile(wall));
  if (blocks) {
    return blocks.map((b) => loftConvex(b.outline.map((q) => p3(q.x, q.y, floorMm + tiltedZ(b.z0, b.tilt0, q))), b.outline.map((q) => p3(q.x, q.y, floorMm + tiltedZ(b.z1, b.tilt1, q)))));
  }
  const outline = lineJoinsOf(elements, wall.id)?.outline;
  return outline ? [loftConvex(outline.map((q) => p3(q.x, q.y, floorMm)), outline.map((q) => p3(q.x, q.y, floorMm + wall.height)))] : [];
}

/** 1 when a wall's exterior is on its left, -1 on its right, 0 when neither the wall nor its type says. */
function exteriorSide(elements: Elements, wall: Wall): 1 | 0 | -1 {
  const bands = layerBandsMm(elements, wall, wall.thickness);
  const first = bands?.sided ? bands.bands[0] : undefined;
  return first ? (first.outerMm > 0 ? 1 : -1) : 0;
}

/** The layer a piece names, by its number from the outside or the top, or by its material. A string says why there isn't one. */
function layerNamed<T extends { readonly layer: MaterialLayer }>(layers: readonly T[], name: string): T | string {
  const numbered = /^\d+$/.test(name) ? layers[Number(name) - 1] : undefined;
  if (numbered) return numbered;
  const same = layers.filter((l) => l.layer.materialId === name);
  const [only] = same;
  if (same.length > 1) return `it has ${same.length} layers of ${name}. Name one by its number, 1 for the outside or top layer`;
  return only ?? `it has no layer "${name}". Its layers are ${layers.map((l) => l.layer.materialId).join(", ")}`;
}

interface Found {
  readonly bodies: readonly Convex[];
  readonly panels: readonly SheetPanel[];
  readonly layer?: MaterialLayer;
  readonly coreAt?: P3;
}

function wallLayer(elements: Elements, frame: WallFrame, name: string | undefined): Found | string {
  const { wall, left, u } = frame;
  let outerMm = wall.thickness / 2, innerMm = -wall.thickness / 2;
  let layer: MaterialLayer | undefined;
  const side = exteriorSide(elements, wall);
  let core: number | null = null;
  if (name !== undefined) {
    const read = layerBandsMm(elements, wall, wall.thickness);
    if (!read) return layerSetOf(elements, wall) ? "its layers don't add up to its thickness, or nothing says which face the first one is on" : "it has no layers";
    const found = layerNamed(read.bands, name);
    if (typeof found === "string") return found;
    ({ outerMm, innerMm, layer } = found);
    const structure = read.bands.filter((b) => b.layer.function === "structure").flatMap((b) => [b.outerMm, b.innerMm]);
    if (structure.length > 0) core = (Math.min(...structure) + Math.max(...structure)) / 2;
  }
  // A layer with a hole part way through it is no flat sheet.
  if (wallCutsOf(elements, wall).recesses.some((r) => Math.max(r.side * outerMm, r.side * innerMm) > wall.thickness / 2 - r.depthMm + TOUCH_MM)) {
    return `a recess is cut into ${name === undefined ? "it" : "that layer"}, and a sheet with a recess can't be measured yet`;
  }
  const mid = (outerMm + innerMm) / 2, thickness = Math.abs(outerMm - innerMm);
  const across = (p: P3) => dot2({ x: p.x - wall.start.x, y: p.y - wall.start.y }, left) - mid;
  const sign = side === 0 ? 1 : side;
  const panels = wallBodies(elements, frame).flatMap((body) => sheetPanel(pointsInBand(body, across, thickness / 2, TOUCH_MM), p3(left.x * sign, left.y * sign, 0), thickness) ?? [])
    .filter(({ ring }) => [ring.map((p) => p.x * u.x + p.y * u.y), ring.map((p) => p.z)].every((at) => Math.max(...at) - Math.min(...at) > LEAST_STRIP_MM));
  const coreAt = core === null ? undefined : p3(wall.start.x + left.x * core, wall.start.y + left.y * core, frame.floorMm);
  return panels.length > 0 ? { panels, bodies: panels.map((p) => p.solid), ...(layer ? { layer } : {}), ...(coreAt ? { coreAt } : {}) } : "it has no body to measure";
}

/** A layer of a floor or a roof, on each of its planes. Depths run down from the top face, in proportion where a slope stands thicker plumb than square. */
function flatLayer(elements: Elements, el: BimElement, name: string | undefined): Found | string {
  const bodies = bodiesOf(elements, el);
  if (!bodies?.length) return "it has no body to measure";
  const thickness = "thickness" in el && typeof el.thickness === "number" ? el.thickness : "thicknessMm" in el && typeof el.thicknessMm === "number" ? el.thicknessMm : 0;
  let from = 0, to = 1;
  let layer: MaterialLayer | undefined;
  if (name !== undefined) {
    const stack = layerStackMm(elements, el, thickness);
    if (!stack) return layerSetOf(elements, el) ? "its layers don't add up to its thickness" : "it has no layers";
    const total = stack.reduce((sum, l) => sum + l.thicknessMm, 0);
    let depth = 0;
    const placed = stack.map((l) => {
      const at = { layer: l, from: depth / total, to: (depth + l.thicknessMm) / total };
      depth += l.thicknessMm;
      return at;
    });
    const found = layerNamed(placed, name);
    if (typeof found === "string") return found;
    ({ from, to, layer } = found);
  }
  const panels = bodies.flatMap((body) => {
    const face = body.normals.reduce<P3 | null>((best, n) => (best && Math.abs(best.z) >= Math.abs(n.z) ? best : n), null);
    if (!face || face.z === 0) return [];
    const n = face.z > 0 ? face : p3(-face.x, -face.y, -face.z);
    const depths = body.points.map((p) => p.x * n.x + p.y * n.y + p.z * n.z);
    const top = Math.max(...depths), deep = top - Math.min(...depths);
    const mid = top - deep * (from + to) / 2, half = deep * (to - from) / 2;
    return sheetPanel(pointsInBand(body, (p) => p.x * n.x + p.y * n.y + p.z * n.z - mid, half, 0), n, 2 * half) ?? [];
  });
  return panels.length > 0 ? { panels, bodies: panels.map((p) => p.solid), ...(layer ? { layer } : {}) } : "it has no body to measure";
}

/** A placed part, or only the bodies of it a piece names. */
function partShape(elements: Elements, part: PartInstance, names: readonly string[]): Found | string {
  let read = elements;
  const type = elements[part.typeId];
  if (names.length > 0) {
    const model = type?.kind === "part_type" ? type.definition.model : undefined;
    if (type?.kind !== "part_type" || !model) return "its type has no bodies with ids. Draw each with an id (box, extrude), or leave body out";
    const missing = names.find((n) => !model.features.some((f) => f.id === n));
    if (missing !== undefined) return `its type has no body "${missing}". It has ${model.features.map((f) => f.id).join(", ")}`;
    const only = { ...type, definition: { ...type.definition, model: { ...model, features: model.features.filter((f) => names.includes(f.id)) } } } as typeof type;
    const level = elements[part.levelId];
    // Only the part's type and level place it, so the rest of the model is not copied.
    read = { [type.id]: only, ...(level ? { [level.id]: level } : {}) };
  }
  const bodies = bodiesOf(read, part);
  if (!bodies?.length) return part.planned !== undefined ? "it isn't placed yet" : "it has no body to measure";
  if (measuredOnOutline(bodies)) return "its body is only known as an outline box here, which is bigger than it is";
  return { bodies, panels: bodies.flatMap((b) => panelOfBody(b) ?? []) };
}

/** What the bodies of a part are drawn in, else what the part is made of. */
function partMaterial(elements: Elements, part: PartInstance, names: readonly string[]): string | undefined {
  const type = elements[part.typeId];
  const features = type?.kind === "part_type" ? (type.definition.model?.features ?? []) : [];
  const said = features.flatMap((f) => ("material" in f && f.material && (names.length === 0 || names.includes(f.id)) ? [materialIn(elements, f.material)?.name ?? f.material] : []));
  return said.length > 0 ? [...new Set(said)].join(", ") : resolveElementMaterial({ elements }, part)?.name;
}

const COMPASS = [["east", 1, 0], ["west", -1, 0], ["north", 0, 1], ["south", 0, -1]] as const;

/** The side an edge faces: along, across or up a wall, else up, down or by the model's compass. */
function sideOf(out: P3, frame: WallFrame | null, outward: number): BarrierEdge {
  const upright: [BarrierEdge, number][] = [["top", out.z], ["bottom", -out.z]];
  const level: [BarrierEdge, number][] = frame
    ? [["end", dot2(out, frame.u)], ["start", -dot2(out, frame.u)], ["out", dot2(out, frame.left) * outward], ["in", -dot2(out, frame.left) * outward]]
    : COMPASS.map(([name, x, y]) => [name, out.x * x + out.y * y]);
  return [...upright, ...level].reduce((best, next) => (next[1] > best[1] + 1e-9 ? next : best))[0];
}

/** An opening's own edges in a wall, with a little either side for what the two bodies round to. */
const AT_OPENING_MM = 3;

function openingAt(elements: Elements, frame: WallFrame, edge: SheetEdge): string | undefined {
  const mid = { x: (edge.from.x + edge.to.x) / 2 - frame.wall.start.x, y: (edge.from.y + edge.to.y) / 2 - frame.wall.start.y };
  const s = dot2(mid, frame.u);
  return hostVoidsOf(elements, frame.wall.id).find((v) => {
    const xs = v.profile.map((p) => p.x), ys = v.profile.map((p) => p.y);
    const [x0, x1] = [Math.min(...xs), Math.max(...xs)];
    const z = (edge.from.z + edge.to.z) / 2 - frame.floorMm - wallBaseAtMm(frame.wall, (x0 + x1) / 2);
    return s >= x0 - AT_OPENING_MM && s <= x1 + AT_OPENING_MM && z >= Math.min(...ys) - AT_OPENING_MM && z <= Math.max(...ys) + AT_OPENING_MM;
  })?.elementId;
}

/** The wall a part is mounted on, when a piece names nothing it is put on. */
function mountedOn(elements: Elements, el: BimElement): BimElement | undefined {
  const host = el.kind === "part" ? el.host : undefined;
  return host && "elementId" in host && typeof host.elementId === "string" ? elements[host.elementId] : undefined;
}

export function pieceShape(elements: Elements, piece: BarrierPiece): PieceShape {
  const element = elements[piece.elementId] ?? null;
  const none = { piece, element, material: "", thicknessMm: null, bodies: [], box: null, panels: [], edges: [], weatherKnown: false };
  if (!element) return { ...none, label: piece.name || piece.id, problem: `${piece.elementId}, the element it is, is gone` };
  const own = elementName(elements, element);
  const frame = frameOf(elements, element);
  const flat = !frame && element.kind !== "part" && (piece.layer !== undefined || element.kind === "slab" || (element.kind as string) === "architecture.roof");
  let found: Found | string;
  if (frame) found = wallLayer(elements, frame, piece.layer);
  else if (element.kind === "part") found = partShape(elements, element, piece.bodies);
  else if (flat) found = flatLayer(elements, element, piece.layer);
  else {
    const bodies = bodiesOf(elements, element);
    found = bodies?.length ? { bodies, panels: bodies.flatMap((b) => panelOfBody(b) ?? []) } : "it has no body to measure";
  }
  const layerName = typeof found === "string" || !found.layer ? piece.layer : (materialIn(elements, found.layer.materialId)?.name ?? found.layer.materialId);
  const label = piece.name || (layerName ? `${layerName} of ${own}` : own);
  if (typeof found === "string") return { ...none, label, problem: found };

  const on = piece.substrateId !== undefined ? elements[piece.substrateId] : mountedOn(elements, element);
  const wall = frame ?? frameOf(elements, on);
  const outward = wall ? exteriorSide(elements, wall.wall) : 0;
  let panels = found.panels;
  let known = panels.map(() => true);
  if (frame) known = panels.map(() => outward !== 0);
  else if (!flat) {
    const backing = wall ? wallBodies(elements, wall) : on ? (bodiesOf(elements, on) ?? []) : [];
    const alongWall = (p: SheetPanel) => (wall ? dot2(p.normal, wall.left) : 0);
    const onFace = (p: SheetPanel) => Math.abs(alongWall(p)) > 0.98;
    const awayFromBacking = (p: SheetPanel): 1 | 0 | -1 => { const s = backedSide(p, backing); return s === 1 ? -1 : s === -1 ? 1 : 0; };
    const turned = openSide(panels, [
      (p) => (onFace(p) ? awayFromBacking(p) : 0),
      (p) => (onFace(p) && outward !== 0 ? (alongWall(p) * outward > 0 ? 1 : -1) : 0),
      awayFromBacking,
    ]);
    known = turned.map((p) => p !== null);
    panels = panels.map((p, i) => turned[i] ?? p);
  }
  // Where nothing says which face is the outside, "out" is the side the piece itself faces.
  const facing = wall ? panels.find((p) => Math.abs(dot2(p.normal, wall.left)) > 0.98) : undefined;
  const out = outward || (facing && wall ? Math.sign(dot2(facing.normal, wall.left)) : 1);
  const box = aabbOfPoints(found.bodies.flatMap((b) => b.points));
  const leafOf = ({ normal: n, centre: c }: SheetPanel): BarrierEdge => {
    const away = (c.x - (box.min.x + box.max.x) / 2) * n.x + (c.y - (box.min.y + box.max.y) / 2) * n.y + (c.z - (box.min.z + box.max.z) / 2) * n.z;
    return sideOf(away < 0 ? p3(-n.x, -n.y, -n.z) : n, wall, out);
  };
  const edges = freeEdges(panels).map((edge): NamedEdge => {
    const openingId = frame ? openingAt(elements, frame, edge) : undefined;
    return { ...edge, side: sideOf(edge.out, wall, out), ...(openingId === undefined ? {} : { openingId }), ...(frame || panels.length < 2 ? {} : { leaf: leafOf(edge.panel) }) };
  });
  const material = found.layer ? layerName : element.kind === "part" ? partMaterial(elements, element, piece.bodies) : resolveElementMaterial({ elements }, element)?.name;
  const thicknesses = panels.map((p) => p.thicknessMm);
  return {
    piece, element, label, material: material ?? "", bodies: found.bodies, panels, edges,
    thicknessMm: thicknesses.length > 0 ? Math.min(...thicknesses) : null,
    box,
    weatherKnown: known.length > 0 && known.every(Boolean),
    ...(found.coreAt ? { coreAt: found.coreAt } : {}),
  };
}

/** What an edge can end at: another piece, or an element. A door or a window is the hole it fills. */
export function reachBodies(elements: Elements, id: string): { readonly bodies: readonly Convex[]; readonly label: string } | null {
  const el = elements[id];
  if (!el) return null;
  const label = elementName(elements, el);
  if (el.kind !== "opening") return { bodies: bodiesOf(elements, el) ?? [], label };
  const frame = frameOf(elements, elements[el.hostId]);
  const hole = frame ? hostVoidsOf(elements, frame.wall.id).find((v) => v.elementId === id) : undefined;
  if (!frame || !hole) return { bodies: [], label };
  const { wall, u, left, floorMm } = frame;
  const xs = hole.profile.map((p) => p.x), ys = hole.profile.map((p) => p.y);
  const [x0, x1] = [Math.min(...xs), Math.max(...xs)];
  const base = floorMm + wallBaseAtMm(wall, (x0 + x1) / 2), half = wall.thickness / 2;
  const ring = (z: number) => ([[x0, half], [x1, half], [x1, -half], [x0, -half]] as const).map(([s, t]) => p3(wall.start.x + u.x * s + left.x * t, wall.start.y + u.y * s + left.y * t, base + z));
  return { bodies: [loftConvex(ring(Math.min(...ys)), ring(Math.max(...ys)))], label };
}
