// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import {
  analysisInputDigest, asElementId, canonicalJson, fineLengthText, isLiveElement, paperTextWidth, unitSystemOf, viewModelLevel,
  type ModelState, type Vec2, type ViewElement, type ViewGraphicsRow,
} from "@permitzip/bim-kernel";

const id = z.string().trim().min(1).max(160);
const label = z.string().trim().min(1).max(32).regex(/^[^\r\n]+$/);
const coord = z.number().min(-1e9).max(1e9);
const size = z.int().positive().max(24);
const step = z.number().positive().max(1e6);
const component = z.number().min(-1e4).max(1e4);
const vector = z.tuple([component, component, component]).nullable();
const grid = z.strictObject({
  x0Mm: coord, y0Mm: coord, dxMm: step, dyMm: step, nx: size, ny: size,
  zMm: z.array(coord).min(1).max(8).refine(zs => zs.every((z, i) => !i || z > (zs[i - 1] ?? z)), "Use increasing absolute elevations."),
});
const data = z.strictObject({
  spaceId: id, solver: label, runId: label, ranAt: z.iso.datetime(), unit: z.literal("m/s"), grid,
  printLayer: z.int().nonnegative(), printFrame: z.int().nonnegative(),
  frames: z.array(z.strictObject({
    seconds: z.number().nonnegative().max(1e6), vectors: z.array(vector).min(1).max(512),
  })).min(2).max(60),
});
type Data = z.infer<typeof data>;
function valid(s: Data) {
  const count = s.grid.nx * s.grid.ny * s.grid.zMm.length;
  return count * s.frames.length <= 4096 && s.printLayer < s.grid.zMm.length && s.printFrame < s.frames.length &&
    s.frames.every((f, i) => f.vectors.length === count && f.vectors.some(v => v !== null) &&
      (!i || f.seconds > (s.frames[i - 1]?.seconds ?? f.seconds)));
}
const invalid = "Give increasing times, one XYZ vector or null per cell (X fastest, then Y, then Z), at most 4096 samples and valid zero-based print indices.";
const input = data.extend({ watchedIds: z.array(id).max(254).optional(), replacesRunId: label.optional() }).refine(valid, invalid);
const stored = data.extend({ watchedIds: z.array(id).max(256), inputDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/) }).refine(valid, invalid);
export const velocityPlaybackKeys = Object.freeze(Object.keys(input.shape));
export type VelocityPlaybackInput = z.input<typeof input>;
export type VelocityPlayback = z.infer<typeof stored>;

declare module "@permitzip/bim-kernel" {
  interface ViewGraphicsHints {
    readonly velocityPlayback?: VelocityPlayback;
  }
}

function floor(model: ModelState, view: ViewElement, s: Data) {
  const space = model.elements[s.spaceId];
  const level = viewModelLevel(model, view.props?.level, view.props?.levelElevationMm);
  if (!level || space?.kind !== "space" || !isLiveElement(space) || level.id !== space.levelId) return null;
  return s.grid.zMm.every(z => z >= level.elevationMm && z <= level.elevationMm + (space.ceilingHeightMm ?? Infinity)) ? level : null;
}

export function velocityPlaybackCommand(model: ModelState, viewId: string, spec: VelocityPlaybackInput) {
  const result = input.safeParse(spec);
  if (!result.success) throw Error(result.error.issues[0]?.message ?? invalid);
  const { replacesRunId, watchedIds: watch, ...s } = result.data;
  const view = model.elements[viewId];
  if (view?.kind !== "view" || !isLiveElement(view) || view.viewType !== "floor_plan" || view.props?.velocitySlice) {
    throw Error("Choose a dedicated floor plan without a speed or tracer slice.");
  }
  const level = floor(model, view, s);
  if (!level) throw Error("Check the plan level, space and absolute Z elevations against its floor and known ceiling.");
  const old = view.props?.velocityPlayback;
  if (old?.runId !== replacesRunId || (old && (old.runId === s.runId || Date.parse(old.ranAt) >= Date.parse(s.ranAt) ||
      old.spaceId !== s.spaceId || canonicalJson(old.grid) !== canonicalJson(s.grid)))) {
    throw Error("Refresh with the displayed replacesRunId, a new runId, a later time and the same space and grid.");
  }
  const watchedIds = [...new Set([s.spaceId, level.id, ...(watch ?? old?.watchedIds ?? [])])].sort();
  if (watchedIds.some(k => k === viewId || !isLiveElement(model.elements[k]))) throw Error("Watch existing inputs only, excluding the playback plan.");
  const velocityPlayback = { ...s, watchedIds, inputDigest: analysisInputDigest(model, { watchedIds }) };
  return { type: "set_view_properties" as const, viewId: asElementId(viewId), props: { velocityPlayback } };
}

/** Decode once per immutable view hint. Recheck model freshness before showing any samples. */
const cache = new WeakMap<object, VelocityPlayback>();
export function readVelocityPlayback(model: ModelState, view: ViewElement) {
  const raw = view.props?.velocityPlayback;
  if (!raw || typeof raw !== "object" || view.props?.velocitySlice) return "Use a dedicated plan for velocity playback.";
  const s = cache.get(raw) ?? stored.safeParse(raw).data;
  if (!s) return "Invalid velocity playback. Import a new run.";
  cache.set(raw, s);
  if (!floor(model, view, s) || analysisInputDigest(model, s) !== s.inputDigest) return "Velocity playback is out of date. Import a new run.";
  return s;
}

/** Same model-space glyphs for the read-only player and printed frame. No interpolation. */
export function velocityGlyphs(s: VelocityPlayback, frame: number, layer: number) {
  const { nx, ny, x0Mm, y0Mm, dxMm, dyMm } = s.grid;
  const stride = nx * ny;
  const sizeMm = Math.min(dxMm, dyMm);
  const samples = s.frames[frame]?.vectors.slice(stride * layer, stride * (layer + 1)) ?? [];
  return samples.flatMap((v, i) => {
    if (!v) return [];
    const [vx, vy, vz] = v;
    const x = x0Mm + (i % nx) * dxMm, y = y0Mm + Math.floor(i / nx) * dyMm;
    const speed = Math.hypot(...v);
    const horizontal = Math.hypot(vx, vy);
    const a = horizontal ? vx / horizontal : 1, b = horizontal ? vy / horizontal : 0;
    const point = (along: number, normal: number): Vec2 => ({
      x: x + sizeMm * (along * a - normal * b), y: y + sizeMm * (along * b + normal * a),
    });
    const points = horizontal
      ? [point(0.41, 0), point(-0.29, 0.21), point(-0.15, 0), point(-0.29, -0.21)]
      : [point(0.13, 0), point(0, 0.13), point(-0.13, 0), point(0, -0.13)];
    return [{ points, x, y, v, speed, color: vz > 0 ? "#1565ad" : vz < 0 ? "#bb4618" : "#454953",
      grey: vz > 0 ? 0.25 : vz < 0 ? 0.6 : 0.4 }];
  });
}

export const VELOCITY_PLAYBACK_GRAPHICS: ViewGraphicsRow = {
  id: "mechanical.velocity_playback", hintsKey: "velocityPlayback", label: "Sampled velocity playback", order: 43,
  hintsSchema: stored, hintsRefusal: (_, type) => type === "floor_plan" ? null : "Use a floor plan.",
  draw(ctx, raw) {
    if (!raw) return;
    const { min, max } = ctx.window;
    const note = (text: string, line = 0) => {
      if (paperTextWidth(text, 2.4) + 4 <= max.x - min.x && max.y - min.y > 6 + line * 4) {
        ctx.prims.push({ kind: "text", text, at: { x: min.x + 2, y: max.y - 2 - line * 4 }, size: 2.4, anchor: "start", mask: true });
      }
    };
    const s = readVelocityPlayback(ctx.model, ctx.view);
    if (typeof s === "string") return note(s);
    if (max.x - min.x < 175 || max.y - min.y < 50) return note("Enlarge velocity plan");
    const items = velocityGlyphs(s, s.printFrame, s.printLayer);
    if (!items.length) return note("All cells masked at the selected elevation and time.");
    let count = 0;
    for (const item of items) {
      const points = item.points.map(ctx.toPaper);
      if (points.some(p => p.x < min.x || p.x > max.x || p.y < min.y || p.y > max.y - 18)) continue;
      ctx.prims.push({ kind: "fill", points, color: item.color, grey: item.grey });
      count++;
    }
    if (!count) return note("No samples visible. Check the crop and print layer.");
    const z = fineLengthText(s.grid.zMm[s.printLayer] ?? 0, unitSystemOf(ctx.model));
    note(`Velocity at ${s.frames[s.printFrame]?.seconds} s   /   Z = ${z} absolute   /   ${count} of ${items.length} visible`, 3);
    note("Arrows show horizontal direction only. Diamond = no horizontal flow.", 2);
    note("Blue = upward, orange = downward, grey = level. Play samples in Thermal Loads.", 1);
    note(`${s.solver}   /   ${s.runId}   /   ${s.ranAt.slice(0, 10)}`);
  },
};
