// SPDX-License-Identifier: Apache-2.0
import { matchPassages, tracerPassagesSchema, type TracerPassagesInput, matchesTracerVolume, tracerVolumeSchema, type TracerVolumeInput } from "./tracer-volume";
import { z } from "zod";
import {
  analysisInputDigest, asElementId, canonicalJson, clipPolygonToConvex, fineLengthText, isLiveElement, paperTextWidth, unitSystemOf, viewModelLevel,
  type ModelState, type Vec2, type ViewElement, type ViewGraphicsContext, type ViewGraphicsRow,
} from "@permitzip/bim-kernel";

const id = z.string().trim().min(1).max(160);
const label = z.string().trim().min(1).max(32).regex(/^[^\r\n]+$/);
const spacing = z.number().positive().max(1e6);
const coordinate = z.number().min(-1e9).max(1e9);
const grid = z.array(z.array(z.number().nonnegative().nullable()).min(1).max(64)).min(1).max(64)
  .refine(rows => rows.every(r => r.length === rows[0]?.length) && rows.some(r => r.some(v => v !== null)),
    "Give a rectangular grid with at least one value. Mask outside cells with null.");
const data = z.strictObject({
  spaceId: id, watchedIds: z.array(id).max(256), solver: label, runId: label, ranAt: z.iso.datetime(), unit: z.literal("m/s"),
  x0Mm: coordinate, y0Mm: coordinate, zMm: coordinate, dxMm: spacing, dyMm: spacing, rows: grid,
});
const input = data.extend({ watchedIds: z.array(id).max(254).optional(), replacesRunId: label.optional() });
const index = z.int().min(0).max(63);
const seconds = z.number().nonnegative().max(1e6);
const fraction = z.number().min(0).max(1);
const playback = z.strictObject({
  volume: tracerVolumeSchema.optional(),
  stopSeconds: seconds,
  frames: z.array(z.strictObject({
    seconds, rows: grid, remainingFraction: fraction.optional(),
  })).min(2).max(120),
  outlets: z.array(z.strictObject({
    label: label.max(24), removedFractions: z.array(fraction).min(2).max(120),
  })).min(1).max(16).optional(),
}).refine(({ frames, outlets }) => {
  if (!outlets) return true;
  // The budget is for the whole release. Unreleased tracer and unreported
  // outlets can leave a deficit. Never infer a missing share from the rest.
  return new Set(outlets.map(o => o.label.toLowerCase())).size === outlets.length &&
    outlets.every(o => o.removedFractions.length === frames.length &&
      o.removedFractions.every((v, i) => v >= (o.removedFractions[i - 1] ?? 0))) &&
    frames.every((f, i) => outlets.reduce((sum, o) => sum + (o.removedFractions[i] ?? 0), f.remainingFraction ?? 0) <= 1.00001);
}, "Give each outlet a unique label and one cumulative, nondecreasing fraction per frame. Removed plus remaining cannot exceed the full release.");
const tracer = {
  playback: playback.optional(),
  unit: z.literal("C/Cref"), minutesAfterStop: z.number().min(0).max(1e6), reference: label,
  source: label, sourceColumn: index, sourceRow: index,
};
function hasSource(s: { rows: (number | null)[][]; sourceColumn: number; sourceRow: number }) {
  return s.rows[s.sourceRow]?.[s.sourceColumn] != null;
}
const sourceIssue = "Choose an unmasked source cell within the grid. Row and column start at zero.";
// Keep the printed instant authoritative and masks fixed. Never synthesize
// missing samples or infer a room inventory by summing a single plane.
function validPlayback(s: { rows: z.infer<typeof grid>; minutesAfterStop: number; playback?: z.infer<typeof playback> }) {
  if (!s.playback) return true;
  const { frames, stopSeconds } = s.playback;
  const printSeconds = stopSeconds + 60 * s.minutesAfterStop;
  const prints = frames.filter(f => Math.abs(f.seconds - printSeconds) < 1e-6);
  return s.rows.length * (s.rows[0]?.length ?? 0) * frames.length <= 32768 &&
    prints.length === 1 && frames.every((f, i) =>
      (!i || f.seconds > (frames[i - 1]?.seconds ?? f.seconds)) &&
      (f.remainingFraction === undefined) === (frames[0]?.remainingFraction === undefined) &&
      f.rows.length === s.rows.length && f.rows.every((row, j) =>
        row.length === s.rows[j]?.length && row.every((v, k) => f === prints[0]
          ? v === s.rows[j]?.[k] : (v === null) === (s.rows[j]?.[k] === null))));
}
const playbackIssue = "Use increasing seconds, the same grid and masks, at most 32768 samples, and remainingFraction on all frames or none. Match the printed rows at stopSeconds + 60 × minutesAfterStop.";
const speed = { scale: z.enum(["low", "room"]).optional() };
const speedInput = input.extend(speed);
const tracerInput = input.extend(tracer).refine(hasSource, sourceIssue).refine(validPlayback, playbackIssue).refine(matchesTracerVolume, "Check the tracer volume grid, mask, run, outlets and bands against every playback frame.");
const base = data.extend({ inputDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/) });
const stored = z.discriminatedUnion("unit", [base.extend(speed), base.extend({
  ...tracer, passages: tracerPassagesSchema.optional(),
}).refine(hasSource, sourceIssue).refine(validPlayback, playbackIssue)
  .refine(matchesTracerVolume, "Check the tracer volume grid, mask, run, outlets and bands against every playback frame.")
  .refine(s => !s.passages || (s.playback?.volume && matchPassages(s.passages, s.runId, s.playback.frames)
    && s.passages.watchedIds.every(id => s.watchedIds.includes(id))), "Check passage samples and watches.")]);
export const tracerSliceInputKeys = Object.freeze(Object.keys(tracerInput.shape));
export type TracerSliceInput = z.input<typeof tracerInput>;
/** Option names for readers that check input before accessing model data. */
export const velocitySliceInputKeys = Object.freeze(Object.keys(speedInput.shape));
export type VelocitySliceInput = z.input<typeof speedInput>;
type Slice = z.infer<typeof stored>;

declare module "@permitzip/bim-kernel" {
  interface ViewGraphicsHints {
    readonly velocitySlice?: Slice;
  }
}

function roomLevel(model: ModelState, view: ViewElement, spaceId: string) {
  const space = model.elements[spaceId];
  const level = viewModelLevel(model, view.props?.level, view.props?.levelElevationMm);
  return space?.kind === "space" && isLiveElement(space) && level?.id === space.levelId ? level : null;
}

/** The first value is the lower left cell centre. Rows advance in model +Y. */
function frame(s: Slice) {
  return [s.unit, s.unit === "C/Cref" ? [s.reference, s.source, s.sourceColumn, s.sourceRow] : [], s.spaceId, s.x0Mm, s.y0Mm, s.zMm, s.dxMm, s.dyMm, s.rows.length, s.rows[0]?.length];
}

/** Only replace the slice on this plan. Viewport, crop, scale and other view properties stay untouched. */
export function velocitySliceCommand(model: ModelState, viewId: string, spec: VelocitySliceInput) {
  return sliceCommand(model, viewId, speedInput.safeParse(spec));
}

export function tracerSliceCommand(model: ModelState, viewId: string, spec: TracerSliceInput) {
  return sliceCommand(model, viewId, tracerInput.safeParse(spec));
}

function sliceCommand(model: ModelState, viewId: string, parsed: z.ZodSafeParseResult<VelocitySliceInput | TracerSliceInput>) {
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    if (issue?.path[0] === "rows") throw Error("Use a rectangular grid up to 64 by 64 with finite, nonnegative values. Give null outside the domain and include at least one value.");
    throw Error(`Check ${issue?.path.join(".") || "the CFD slice"}: ${issue?.message ?? "Invalid input"}`);
  }
  const { replacesRunId, ...request } = parsed.data;
  const view = model.elements[viewId];
  if (view?.kind !== "view" || !isLiveElement(view) || view.viewType !== "floor_plan") throw Error("Choose a floor plan for the CFD slice.");
  if (view.props?.velocityPlayback) throw Error("Use a separate plan for velocity playback.");
  const level = roomLevel(model, view, request.spaceId);
  const room = model.elements[request.spaceId];
  if (!level || room?.kind !== "space" || request.zMm < level.elevationMm ||
      (room.ceilingHeightMm !== undefined && request.zMm > level.elevationMm + room.ceilingHeightMm)) {
    throw Error("Choose a space on this plan and an absolute Z between its floor and known ceiling.");
  }
  const prior = view.props?.velocitySlice;
  // The scale is a display choice. A refresh keeps it unless explicitly changed.
  if (request.unit === "m/s" && !request.scale && prior?.unit === "m/s" && prior.scale) request.scale = prior.scale;
  const extra = request.unit === "C/Cref" ? request.playback?.volume?.downstream?.watchedIds : undefined;
  const watchedIds = [...new Set([request.spaceId, level.id, ...(request.watchedIds ?? prior?.watchedIds ?? []), ...(extra ?? [])])].sort();
  if (watchedIds.length > 256) throw Error("Watch at most 256 inputs including the space and level.");
  if (watchedIds.some(k => k === viewId || !isLiveElement(model.elements[k]))) throw Error("Watch existing inputs only. Leave out the plan itself.");
  const velocitySlice = { ...request, watchedIds, inputDigest: analysisInputDigest(model, { watchedIds }) };
  if (prior?.runId !== replacesRunId || (prior && (prior.runId === request.runId ||
    Date.parse(request.ranAt) <= Date.parse(prior.ranAt) || canonicalJson(frame(prior)) !== canonicalJson(frame(velocitySlice))))) {
    throw Error("Refresh with the displayed replacesRunId, a new run ID, a later run time and the same space and grid. Use a separate plan for a different slice.");
  }
  return { type: "set_view_properties" as const, viewId: asElementId(viewId), props: { velocitySlice } };
}

// Fixed display bins for comparing low air speeds. These carry no comfort or compliance meaning.
function speedBands([a, b, c, d, e, f, g]: [number, number, number, number, number, number, number]) {
  return [
    [a, "#36215f", 0.13], [b, "#354887", 0.26], [c, "#246b96", 0.39], [d, "#14888b", 0.51],
    [e, "#3ea875", 0.64], [f, "#95cb56", 0.76], [g, "#f2dc45", 0.88],
  ] as const;
}
const lowBands = speedBands([0, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1]);
const roomBands = speedBands([0, 0.05, 0.1, 0.15, 0.2, 0.3, 0.5]);
// Local concentrations are fractions of one stated reference, never fractions of total mass.
export const TRACER_BANDS = [
  [0, "#edf8fb", 0.94, "0 to <2%"], [0.02, "#bfd3e6", 0.8, "2 to <5%"], [0.05, "#9ebcda", 0.67, "5 to <10%"],
  [0.1, "#8c96c6", 0.54, "10 to <20%"], [0.2, "#8c6bb1", 0.41, "20 to <50%"],
  [0.5, "#88419d", 0.28, "50 to <100%"], [1, "#4d004b", 0.15, "100%+"],
] as const;
function bandsFor(s: Slice) {
  if (s.unit === "C/Cref") return TRACER_BANDS;
  return s.scale === "room" ? roomBands : lowBands;
}
const box = (x: number, y: number, w: number, h: number) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
function fill(ctx: ViewGraphicsContext, points: Vec2[], [, color, grey]: ReturnType<typeof bandsFor>[number]) {
  if (points.length >= 3) ctx.prims.push({ kind: "fill", points, color, grey });
}

// The immutable record is shared between the field and legend passes.
const decoded = new WeakMap<object, Slice>();
function readSlice(model: ModelState, view: ViewElement, raw: unknown) {
  const key = raw && typeof raw === "object" ? raw : null;
  const s = (key && decoded.get(key)) ?? stored.safeParse(raw).data;
  if (key && s) decoded.set(key, s);
  if (!s) return "Invalid CFD slice. Import the CFD grid again.";
  if (!roomLevel(model, view, s.spaceId) || analysisInputDigest(model, s) !== s.inputDigest) return "CFD OUT OF DATE. Check linked inputs and import a new run.";
  return s;
}

export function readTracerPlayback(model: ModelState, view: ViewElement) {
  const s = readSlice(model, view, view.props?.velocitySlice);
  if (typeof s === "string") return s;
  if (s.unit !== "C/Cref" || !s.playback || view.props?.velocityPlayback || view.viewType !== "floor_plan") {
    return "Choose a dedicated floor plan with timed tracer samples.";
  }
  return { ...s, playback: s.playback };
}

/** Add results to the matching run only. Refuse stale input watches before adding any. */
export function tracerVolumeCommand(model: ModelState, viewId: string, spec: TracerVolumeInput) {
  const view = model.elements[viewId];
  if (view?.kind !== "view" || !isLiveElement(view)) throw Error("Choose a live tracer plan.");
  const slice = readTracerPlayback(model, view);
  if (typeof slice === "string") throw Error(slice);
  if (slice.playback.volume) throw Error("This run already has a tracer volume.");
  const volume = tracerVolumeSchema.safeParse(spec);
  if (!volume.success || volume.data.runId !== slice.runId) throw Error("Use a valid tracer volume and the displayed runId.");
  // readTracerPlayback has already verified every original input. Extend those watches only.
  const watchedIds = [...new Set([...slice.watchedIds, ...(volume.data.downstream?.watchedIds ?? [])])].sort();
  if (watchedIds.length > 256 || watchedIds.some(k => k === viewId || !isLiveElement(model.elements[k]))) {
    throw Error("Watch at most 256 existing inputs including the space and level. Leave out the plan.");
  }
  const velocitySlice = { ...slice, watchedIds, inputDigest: analysisInputDigest(model, { watchedIds }),
    playback: { ...slice.playback, volume: volume.data } };
  if (!matchesTracerVolume(velocitySlice)) throw Error("Check the tracer volume grid, mask, source, outlets and bands against every playback frame.");
  return { type: "set_view_properties" as const, viewId: asElementId(viewId), props: { velocitySlice } };
}

/** Attach solved round sections once. A fresh slice owns its own samples. */
export function tracerPassagesCommand(model: ModelState, viewId: string, spec: TracerPassagesInput) {
  const view = model.elements[viewId];
  if (view?.kind !== "view" || !isLiveElement(view)) throw Error("Choose a live tracer plan.");
  const slice = readTracerPlayback(model, view);
  if (typeof slice === "string") throw Error(slice);
  if (!slice.playback.volume) throw Error("Attach the matching tracer volume first.");
  if (slice.passages) throw Error("This run already has passage samples.");
  const parsed = tracerPassagesSchema.safeParse(spec);
  if (!parsed.success || !matchPassages(parsed.data, slice.runId, slice.playback.frames)) {
    throw Error("Match the volume run ID and every frame time. Give one band per cell in route order.");
  }
  const watchedIds = [...new Set([...slice.watchedIds, ...parsed.data.watchedIds])].sort();
  if (watchedIds.length > 256 || watchedIds.some(k => k === viewId || !isLiveElement(model.elements[k]))) {
    throw Error("Watch at most 256 existing inputs including the space and level. Leave out the plan.");
  }
  const velocitySlice = { ...slice, watchedIds, inputDigest: analysisInputDigest(model, { watchedIds }), passages: parsed.data };
  return { type: "set_view_properties" as const, viewId: asElementId(viewId), props: { velocitySlice } };
}

function status(ctx: ViewGraphicsContext, raw: unknown) {
  const { model, view, window: { min, max } } = ctx;
  if (max.x - min.x < 170 || max.y - min.y < 50) return "Enlarge CFD plan";
  const s = readSlice(model, view, raw);
  if (typeof s === "string") return s;
  const bounds = box(s.x0Mm - s.dxMm / 2, s.y0Mm - s.dyMm / 2, (s.rows[0]?.length ?? 0) * s.dxMm, s.rows.length * s.dyMm).map(ctx.toPaper);
  if (bounds.every(p => p.x < min.x) || bounds.every(p => p.x > max.x) || bounds.every(p => p.y < min.y)) {
    return "CFD outside the plan. Check the model coordinates and crop.";
  }
  const margin = s.unit === "C/Cref" ? 34 : 22;
  if (bounds.some(p => p.y > max.y - margin)) return `CFD hidden. Extend the plan crop below the grid by ${fineLengthText(margin, unitSystemOf(ctx.model))} on paper for the legend.`;
  return s;
}

function cells(ctx: ViewGraphicsContext, raw: unknown) {
  if (!raw) return;
  const s = status(ctx, raw);
  if (typeof s === "string") return;
  const { min, max } = ctx.window;
  const clip = box(min.x, min.y, max.x - min.x, max.y - min.y);
  const bands = bandsFor(s);
  s.rows.forEach((row, j) => row.forEach((value, i) => {
    if (value === null) return;
    const corners = box(s.x0Mm + (i - 0.5) * s.dxMm, s.y0Mm + (j - 0.5) * s.dyMm, s.dxMm, s.dyMm);
    const band = bands.findLast(([lower]) => value >= lower);
    if (band) fill(ctx, clipPolygonToConvex(corners.map(ctx.toPaper), clip), band);
  }));
}

function legend(ctx: ViewGraphicsContext, raw: unknown) {
  if (!raw) return;
  const s = status(ctx, raw);
  const { min, max } = ctx.window;
  const left = min.x + 2, bottom = max.y - 2;
  function text(x: number, y: number, value: string, bold = false) {
    if (y >= min.y + 3 && x + paperTextWidth(value, 2.4, bold) <= max.x) {
      ctx.prims.push({ kind: "text", text: value, at: { x, y }, size: 2.4, bold, anchor: "start", mask: true });
    }
  }
  if (typeof s === "string") return text(left, bottom, s, true);
  const elevation = fineLengthText(s.zMm, unitSystemOf(ctx.model));
  // Keep adjacent plan geometry out of the legend without changing existing low-speed plots.
  if (s.unit === "C/Cref" || s.scale === "room") {
    const height = s.unit === "C/Cref" ? 33 : 21;
    ctx.prims.push({ kind: "fill", points: box(min.x, max.y - height, max.x - min.x, height), grey: 1 });
  }
  if (s.unit === "C/Cref") {
    const p = ctx.toPaper({ x: s.x0Mm + s.dxMm * s.sourceColumn, y: s.y0Mm + s.dyMm * s.sourceRow });
    const visible = p.x >= min.x + 2 && p.x <= max.x - 2 && p.y >= min.y + 3 && p.y <= max.y - 34;
    if (visible) ctx.prims.push({ kind: "text", text: "S", at: { x: p.x, y: p.y + 1.5 }, size: 4, bold: true, anchor: "middle", mask: true });
    text(left, bottom - 27, `EXTERNAL CFD   /   Local tracer   /   ${s.minutesAfterStop} min after release stopped`, true);
    text(left, bottom - 23, `${visible ? "S =" : "Off plan:"} ${s.source}   /   Z = ${elevation} absolute   /   Blank = masked`);
    text(left, bottom - 19, "Darker = more tracer here. These values do not establish safe exposure.");
    text(left, bottom - 15, `Local concentration as a percentage of the reference   /   ${s.reference}`, true);
  } else {
    const speed = s.scale === "room" ? "Room air speed" : "Speed";
    const fields = ["EXTERNAL CFD", `${speed} (m/s)`, `Z = ${elevation} absolute`, "Blank = masked"];
    const title = fields.join("   /   ");
    // At the minimum plan width, capital lettering can consume the separator padding.
    text(left, bottom - 15, paperTextWidth(title, 2.4, true) <= max.x - left ? title : fields.join(" / "), true);
  }
  bandsFor(s).forEach((band, i) => {
    const x = left + i * 23;
    fill(ctx, box(x, bottom - 12, 22, 4), band);
    text(x, bottom - 5, band[3] ?? `>= ${band[0]}`);
  });
  const source = `${s.solver} / ${s.runId} / ${s.ranAt} / Inputs tracked since import`;
  text(left, bottom, paperTextWidth(source, 2.4) <= max.x - left ? source : `${s.runId} / ${s.ranAt.slice(0, 10)} / Inputs tracked since import`);
}

export const VELOCITY_SLICE_GRAPHICS: ViewGraphicsRow = {
  id: "mechanical.velocity_slice", hintsKey: "velocitySlice", label: "External CFD speed or tracer slice", order: 42,
  layer: "under_parts", hintsSchema: stored, draw: cells, drawOver: legend,
  hintsRefusal: (_, viewType) => viewType === "floor_plan" ? null : "Choose a floor plan for a CFD slice.",
};
