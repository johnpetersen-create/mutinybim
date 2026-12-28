import { z } from "zod";
import { geometryAt, asElementId, refuse, type RunPoint } from "@permitzip/bim-kernel";
import { sweptDiskArcs, sweptDiskBends, sweptDiskPathLengthMm, type SweptDiskPath } from "@permitzip/bim-pack/runtime";
import { expandRebarSetBars, REBAR_LAYERS, type RebarSetSpec } from "./shapes";

export const vec3Schema = z.object({ x: z.number().finite(), y: z.number().finite(), z: z.number().finite() }).strict();

export const rebarDimsSchema = z
  .object({
    A: z.number().finite().min(0).max(50_000).optional(),
    B: z.number().finite().min(0).max(50_000).optional(),
    C: z.number().finite().min(0).max(50_000).optional(),
    D: z.number().finite().min(0).max(50_000).optional(),
    E: z.number().finite().min(0).max(50_000).optional(),
    angleDeg: z.number().finite().min(1).max(179).optional(),
    pointsMm: z.array(vec3Schema).min(2).max(200).optional(),
    closed: z.boolean().optional(),
  })
  .strict();

export const rebarFrameSchema = z
  .object({
    originMm: vec3Schema,
    uAxis: vec3Schema,
    vAxis: vec3Schema,
    distributionAxis: vec3Schema.optional(),
  })
  .strict();

export const rebarBarOverrideSchema = z
  .object({
    index: z.number().int().min(0).max(5000),
    deltaMm: vec3Schema.optional(),
    layer: z.enum(REBAR_LAYERS).optional(),
    dimsOverride: rebarDimsSchema.optional(),
    omitted: z.boolean().optional(),
  })
  .strict();

export const extraRebarBarSchema = z
  .object({
    id: z.string().trim().min(1).max(80),
    offsetMm: vec3Schema.optional(),
    absoluteOriginMm: vec3Schema.optional(),
    layer: z.enum(REBAR_LAYERS).optional(),
    dimsOverride: rebarDimsSchema.optional(),
  })
  .strict();

export function validateBars(spec: RebarSetSpec) {
  const { uAxis: u, vAxis: v, distributionAxis: dist } = spec.frame;
  const length = (p: typeof u) => Math.hypot(p.x, p.y, p.z);
  const uLength = length(u);
  const normal = Math.hypot(u.y * v.z - u.z * v.y, u.z * v.x - u.x * v.z, u.x * v.y - u.y * v.x);
  if (!(uLength > 1e-6 && Number.isFinite(normal) && normal / uLength > 1e-6) ||
      (dist && !(length(dist) > 1e-6 && Number.isFinite(length(dist))))) {
    refuse("invalid_value", "Bar placement requires two independent frame axes and a usable distribution direction.", [asElementId(spec.id)]);
  }
  const slots = new Set<number>();
  let omitted = 0;
  for (const override of spec.barOverrides ?? []) {
    if (override.index >= spec.count || slots.has(override.index)) {
      refuse("invalid_value", "Each override must name a different bar index within the set.", [asElementId(spec.id)]);
    }
    slots.add(override.index);
    if (override.omitted) omitted++;
  }
  const extraIds = new Set(spec.extraBars?.map((bar) => bar.id));
  if (extraIds.size !== (spec.extraBars?.length ?? 0)) {
    refuse("invalid_value", "Each extra bar must have a unique ID within the set.", [asElementId(spec.id)]);
  }
  if (spec.lapExtraIds?.some((id) => !extraIds.has(id))) {
    refuse("invalid_value", "An explicit lap refers to a missing extra bar.", [asElementId(spec.id)]);
  }
  const bars = expandRebarSetBars(spec);
  const expected = spec.count - omitted + extraIds.size;
  if (!bars.length || bars.length !== expected || bars.some(({ cutLengthMm, path }) =>
    !Number.isFinite(cutLengthMm) || cutLengthMm <= 0 ||
    (path.closed && sweptDiskBends(path).verts.length < 3) ||
    path.pointsMm.some((p, i, points) => {
      if (i === 0) return false;
      const prev = points[i - 1];
      return !prev || Math.hypot(p.x - prev.x, p.y - prev.y, p.z - prev.z) < 1e-6;
    })
  )) refuse("invalid_value", "Each bar needs a usable path with positive leg lengths.", [asElementId(spec.id)]);
  return bars;
}

// IFC sweeps describe physical bars, including omissions and additions. Only
// these construction inputs are missing from the ordinary IFC properties.
// Never accept identity, host, mark, diameter or other record fields here.
const layoutSchema = z.object({
  dims: rebarDimsSchema,
  dimsEnd: rebarDimsSchema.optional(),
  frame: rebarFrameSchema,
  count: z.number().int().min(1).max(2000),
  startOffsetMm: z.number().finite().optional(),
  bendRadiusMm: z.number().finite().positive().max(2000).optional(),
  barOverrides: z.array(rebarBarOverrideSchema).max(500).optional(),
  extraBars: z.array(extraRebarBarSchema).max(500).optional(),
  lapExtraIds: z.array(z.string().max(80)).max(500).optional(),
}).strict();

export function writeLayout({ dims, dimsEnd, frame, count, startOffsetMm, bendRadiusMm, barOverrides, extraBars, lapExtraIds }: RebarSetSpec) {
  return JSON.stringify({ dims, dimsEnd, frame, count, startOffsetMm, bendRadiusMm, barOverrides, extraBars, lapExtraIds });
}

// Compare the ordered straight stations and the endpoints and midpoint of
// each circular bend. Matching lengths alone cannot detect a moved or mirrored bar.
function matchesSweep(path: SweptDiskPath, disk: SweptDiskPath): boolean {
  const { verts, closed, filletAt } = sweptDiskBends(path);
  if (closed !== Boolean(disk.closed) || Math.abs(sweptDiskPathLengthMm(path) - sweptDiskPathLengthMm(disk)) > 0.001) return false;
  const points = disk.pointsMm;
  const near = (a: RunPoint, b: RunPoint) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) <= 0.001;
  const spans = sweptDiskArcs(disk);
  let cursor = 0, span = 0;
  let previous: RunPoint | undefined;
  for (let i = 0; i < verts.length; i++) {
    const bend = filletAt(i);
    const start = bend ? bend.tIn : geometryAt(verts, i);
    if (previous && !near(previous, start)) cursor++;
    if (cursor >= points.length || !near(start, geometryAt(points, cursor))) return false;
    previous = start;
    if (bend) {
      const arc = spans[span++];
      if (!arc || arc.start !== cursor || !near(bend.tOut, geometryAt(points, arc.end % points.length))) return false;
      const { center, uVec, vVec, effRadius, sweepRad } = bend;
      const u = effRadius * Math.cos(sweepRad / 2), v = effRadius * Math.sin(sweepRad / 2);
      if (!near(arc.at(arc.sweepRad / 2), {
        x: center.x + u * uVec.x + v * vVec.x,
        y: center.y + u * uVec.y + v * vVec.y,
        z: center.z + u * uVec.z + v * vVec.z,
      })) return false;
      previous = bend.tOut;
      cursor = arc.end;
    }
  }
  return span === spans.length && (cursor === points.length - 1 || (closed && cursor === points.length));
}

export function recoverLayout(raw: unknown, fallback: RebarSetSpec, disks: readonly SweptDiskPath[]): RebarSetSpec | null {
  if (typeof raw !== "string" || raw.length > 200_000) return null;
  try {
    const layout = layoutSchema.parse(JSON.parse(raw));
    const { importedCuts, ...base } = fallback;
    const candidate = { ...base, ...layout };
    const bars = validateBars(candidate);
    if (bars.length !== disks.length || !bars.every((bar, i) => {
      const cut = importedCuts?.[i];
      return bar.label === base.barMark + (cut?.[0] ?? "") && bar.layer === (cut?.[1] ?? base.layer)
        && matchesSweep(bar.path, geometryAt(disks, i));
    })) return null;
    return candidate;
  } catch {
    // Invalid authoring hints never invalidate otherwise usable physical bars.
    return null;
  }
}
