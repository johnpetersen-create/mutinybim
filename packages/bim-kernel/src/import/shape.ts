import type { Vec2 } from "../types";
import { OUTLINE_WITH_HOLES, type ImportExtrusion, type ImportGeometry, type ImportPoint } from "./types";

/**
 * The few readings of a solid every import rule shares, trade-free: a
 * vertical prism (a footprint pushed up: walls, slabs, rooms, columns), a
 * straight sweep (a section pushed along a line: beams and every kind of run
 * segment), and a plan rectangle's long axis. Each answers null with no
 * guess when the solid isn't that shape.
 */

const VERTICAL_TOLERANCE = 0.02;

const len = (p: ImportPoint): number => Math.hypot(p.x, p.y, p.z);

export interface VerticalPrism {
  readonly outline: readonly Vec2[];
  /** Bottom and top heights, mm. */
  readonly bottom: number;
  readonly top: number;
}

function prismOf(only: ImportExtrusion): VerticalPrism | null {
  const l = len(only.along);
  if (l <= 0 || Math.hypot(only.along.x, only.along.y) / l > VERTICAL_TOLERANCE) return null;
  const zs = only.base.map((p) => p.z);
  const flat = Math.max(...zs) - Math.min(...zs);
  if (flat > 1) return null;
  const z0 = zs[0] ?? 0;
  const z1 = z0 + only.along.z;
  const outline = dedupe(only.base.map((p) => ({ x: p.x, y: p.y })));
  if (outline.length < 3) return null;
  return { outline, bottom: Math.min(z0, z1), top: Math.max(z0, z1) };
}

/** The solid as one footprint pushed straight up (or down), or null. */
export function verticalPrism(geometry: ImportGeometry): VerticalPrism | null {
  const [only, ...rest] = geometry.extrusions;
  if (!only || rest.length > 0 || geometry.unread) return null;
  return prismOf(only);
}

export interface HoledPrism extends VerticalPrism {
  /** Holes cut through the footprint, each an outline. Empty: none. */
  readonly holes: readonly (readonly Vec2[])[];
}

/**
 * The solid as one footprint pushed straight up, with any holes cut through
 * it, or null. For kinds that can have holes: a shape whose holes are the
 * one thing a plain vertical prism can't say comes back with them.
 */
export function holedPrism(geometry: ImportGeometry): HoledPrism | null {
  const [only, ...rest] = geometry.extrusions;
  if (!only || rest.length > 0) return null;
  if (!geometry.unread) {
    const prism = prismOf(only);
    return prism ? { ...prism, holes: [] } : null;
  }
  if (geometry.unread !== OUTLINE_WITH_HOLES || !only.holes) return null;
  const prism = prismOf(only);
  if (!prism) return null;
  const holes = only.holes.map((hole) => dedupe(hole.map((p) => ({ x: p.x, y: p.y }))));
  return holes.every((hole) => hole.length >= 3) ? { ...prism, holes } : null;
}

export type SweepSection = { readonly shape: "rect"; readonly width: number; readonly height: number } | { readonly shape: "round"; readonly diameter: number };

export interface StraightSweep {
  readonly start: ImportPoint;
  readonly end: ImportPoint;
  readonly section: SweepSection;
  /** A rectangle's sides run up and across, not turned about the line. Always true for a circle. */
  readonly upright: boolean;
}

/** The solid as a rectangle or circle pushed along a straight line (its centre line), or null. */
export function straightSweep(geometry: ImportGeometry): StraightSweep | null {
  const [only, ...rest] = geometry.extrusions;
  if (!only || rest.length > 0 || geometry.unread) return null;
  const centre = only.circle?.centre ?? centroid3(only.base);
  const end = { x: centre.x + only.along.x, y: centre.y + only.along.y, z: centre.z + only.along.z };
  if (len(only.along) < 1) return null;
  if (only.circle) return { start: centre, end, section: { shape: "round", diameter: only.circle.radius * 2 }, upright: true };
  if (!only.rectangle) return null;
  // Width across in plan, height up: the profile side closer to vertical is the height.
  const [a, b, c] = only.base;
  if (!a || !b || !c) return null;
  const side1 = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z };
  const side1Up = Math.abs(side1.z) / Math.max(len(side1), 1e-9);
  const l1 = len(side1);
  const l2 = len({ x: c.x - b.x, y: c.y - b.y, z: c.z - b.z });
  const [width, height] = side1Up > 0.5 ? [l2, l1] : [l1, l2];
  // Within about half a degree of up (or of level, for the side across).
  const upright = side1Up > 0.99996 || side1Up < 0.009;
  return { start: centre, end, section: { shape: "rect", width, height }, upright };
}

export interface PlanAxis {
  readonly start: Vec2;
  readonly end: Vec2;
  /** The short side. */
  readonly thickness: number;
}

/** A corner is square when the cosine between its sides is at most this (about half a degree). */
const SQUARE_COS = 0.01;
/** Opposite sides of a rectangle are the same length to this, mm (the figure two points are the same point to). */
const SAME_LENGTH_MM = 0.5;

/**
 * A plan rectangle's centre line along its long side, or null when the outline isn't a rectangle: four corners, each
 * square, and opposite sides the same length, so the answer doesn't hang on which corner the outline starts at (a
 * tapered footprint is no rectangle from any of them).
 */
export function rectangleAxis(outline: readonly Vec2[]): PlanAxis | null {
  if (outline.length !== 4) return null;
  const [a, b, c, d] = outline;
  if (!a || !b || !c || !d) return null;
  const sides = [[a, b], [b, c], [c, d], [d, a]].map(([p, q]) => ({ x: (q as Vec2).x - (p as Vec2).x, y: (q as Vec2).y - (p as Vec2).y }));
  const lengths = sides.map((s) => Math.hypot(s.x, s.y));
  for (let i = 0; i < 4; i++) {
    const s = sides[i] as Vec2;
    const t = sides[(i + 1) % 4] as Vec2;
    const ls = lengths[i] as number;
    const lt = lengths[(i + 1) % 4] as number;
    if (ls < 1 || Math.abs(s.x * t.x + s.y * t.y) / (ls * lt) > SQUARE_COS) return null;
  }
  const [ab, bc, cd, da] = lengths as [number, number, number, number];
  if (Math.abs(ab - cd) > SAME_LENGTH_MM || Math.abs(bc - da) > SAME_LENGTH_MM) return null;
  const mid = (p: Vec2, q: Vec2): Vec2 => ({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 });
  return ab >= bc ? { start: mid(a, d), end: mid(b, c), thickness: bc } : { start: mid(a, b), end: mid(d, c), thickness: ab };
}

/** Plan area of a closed outline, mm². */
export function outlineArea(outline: readonly Vec2[]): number {
  let s = 0;
  for (let i = 0; i < outline.length; i++) {
    const p = outline[i];
    const q = outline[(i + 1) % outline.length];
    if (p && q) s += p.x * q.y - q.x * p.y;
  }
  return Math.abs(s / 2);
}

/** The outline's centre (vertex mean). */
export function outlineCentre(outline: readonly Vec2[]): Vec2 {
  const n = Math.max(outline.length, 1);
  return { x: outline.reduce((s, p) => s + p.x, 0) / n, y: outline.reduce((s, p) => s + p.y, 0) / n };
}

/** Whether a plan rectangle's sides run east-west and north-south (within half a degree). */
export function axisAligned(outline: readonly Vec2[]): boolean {
  const [a, b] = outline;
  if (!a || !b) return false;
  const angle = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
  const off = Math.abs(((angle % 90) + 90) % 90);
  return off < 0.5 || off > 89.5;
}

function centroid3(points: readonly ImportPoint[]): ImportPoint {
  const n = Math.max(points.length, 1);
  return { x: points.reduce((s, p) => s + p.x, 0) / n, y: points.reduce((s, p) => s + p.y, 0) / n, z: points.reduce((s, p) => s + p.z, 0) / n };
}

function dedupe(points: readonly Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) > 0.5) out.push(p);
  }
  const first = out[0];
  const last = out[out.length - 1];
  if (first && last && out.length > 1 && Math.hypot(first.x - last.x, first.y - last.y) <= 0.5) out.pop();
  return out;
}

/** Round a plan point to 0.1 mm, as kernel commands do (never `-0`). */
export function roundPlan(p: Vec2): Vec2 {
  return { x: Math.round(p.x * 10) / 10 + 0, y: Math.round(p.y * 10) / 10 + 0 };
}