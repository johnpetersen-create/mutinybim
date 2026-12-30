// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";

// Colour indices preserve the solver cell locations and times, not the raw magnitudes.
// Zero is transparent. All comparisons use the plan's fixed C/Cref.
export const VOLUME_THRESHOLDS = [0.0001, 0.001, 0.01, 0.05, 0.2, 1, 5] as const;
export function tracerBand(value: number) {
  return VOLUME_THRESHOLDS.filter(x => value >= x).length;
}

const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const limit = 131072;
const dimension = z.int().min(1).max(256);
const coordinate = z.number().min(-1e9).max(1e9);
const spacing = z.number().positive().max(1e6);
const cell = z.int().min(0).max(limit - 1);
const packed = z.string().min(2).max(256000);
export const tracerVolumeSchema = z.strictObject({
  runId: z.string().min(1).max(32), nx: dimension, ny: dimension, nz: dimension,
  x0Mm: coordinate, y0Mm: coordinate, z0Mm: coordinate, dxMm: spacing, dyMm: spacing, dzMm: spacing,
  downstream: z.strictObject({
    method: z.string().trim().min(1).max(120).regex(/^[^\r\n]+$/),
    watchedIds: z.array(z.string().trim().min(1).max(160)).min(1).max(128),
    stations: z.array(z.strictObject({
      label: z.string().trim().min(1).max(24).regex(/^[^\r\n]+$/),
      pointMm: z.tuple([coordinate, coordinate, coordinate]),
      upstream: z.array(z.int().min(0).max(15)).min(1).max(16),
      passedFractions: z.array(z.number().min(0).max(1)).min(2).max(120),
    })).min(1).max(15),
  }).optional(),
  sourceCell: cell, outletCells: z.array(cell).max(16), mask: packed, frames: z.array(packed).min(2).max(120),
});
export type TracerVolumeInput = z.input<typeof tracerVolumeSchema>;
export const tracerVolumeInputKeys = Object.freeze(Object.keys(tracerVolumeSchema.shape));

/** One pair of base64 digits per run. High 3 bits = band, low 9 = count minus one. */
export function encodeTracerRuns(values: readonly number[]): string {
  if (!Array.isArray(values) || !values.length || values.length > limit) throw Error("Give 1 to 131072 cell bands.");
  let result = "";
  for (let i = 0; i < values.length;) {
    const band: unknown = values[i];
    if (typeof band !== "number" || !Number.isInteger(band) || band < 0 || band > 7) throw Error("Use integer bands from 0 to 7.");
    let n = 1;
    while (n < 512 && values[i + n] === band) n++;
    const pair = band * 512 + n - 1;
    result += alphabet.charAt(pair >> 6) + alphabet.charAt(pair & 63);
    i += n;
  }
  return result;
}

function visitRuns(encoded: string, count: number, max: number, visit: (band: number, start: number, end: number) => void) {
  if (encoded.length % 2 || encoded.length > count * 2) return false;
  let offset = 0;
  for (let i = 0; i < encoded.length; i += 2) {
    const hi = alphabet.indexOf(encoded.charAt(i)), lo = alphabet.indexOf(encoded.charAt(i + 1));
    const end = offset + ((hi & 7) * 64 + lo + 1);
    if (hi < 0 || lo < 0 || hi >> 3 > max || end > count) return false;
    visit(hi >> 3, offset, end);
    offset = end;
  }
  return offset === count;
}

function expand(encoded: string, dest: Uint8Array, max: number) {
  return visitRuns(encoded, dest.length, max, (band, start, end) => dest.fill(band, start, end));
}

function size(v: TracerVolumeInput) {
  return v.nx * v.ny * v.nz;
}

/** Decode a single validated frame. Cells advance along +X then +Y then +Z. */
export function tracerVolumeBands(v: TracerVolumeInput, frame: number) {
  const n = size(v);
  if (!Number.isSafeInteger(n) || n < 1 || n > limit) throw Error("Invalid volume size.");
  const mask = new Uint8Array(n);
  if (!expand(v.mask, mask, 1)) throw Error("Invalid air mask.");
  const air = new Uint8Array(mask.reduce((a, b) => a + b, 0));
  const data = v.frames[frame];
  if (!data || !expand(data, air, 7)) throw Error("Invalid volume frame.");
  let cursor = 0;
  for (let i = 0; i < n; i++) if (mask[i]) mask[i] = air[cursor++] ?? 0;
  return mask;
}

interface Plane {
  runId: string; sourceRow: number; sourceColumn: number;
  x0Mm: number; y0Mm: number; zMm: number; dxMm: number; dyMm: number;
  playback?: {
    frames: { rows: (number | null)[][] }[];
    outlets?: { label: string; removedFractions?: number[] }[];
    volume?: TracerVolumeInput;
  };
}

function axis(mm: number, origin: number, step: number, count: number) {
  const i = (mm - origin) / step;
  return Math.abs(i - Math.round(i)) < 1e-6 && Math.round(i) >= 0 && Math.round(i) < count ? Math.round(i) : -1;
}

// Verify every overlapping air sample, including the printed frame. A plane can omit
// additional cells (e.g. an exhaust stub). The 5-decimal slice may straddle a bin edge.
export function matchesTracerVolume(s: Plane) {
  const p = s.playback, v = p?.volume;
  if (!p || !v) return true;
  const n = size(v);
  if (v.runId !== s.runId || !Number.isSafeInteger(n) || n < 1 || n > limit || n * v.frames.length > 8000000 ||
    v.frames.length !== p.frames.length || v.outletCells.length !== (p.outlets?.length ?? 0) ||
    new Set(v.outletCells).size !== v.outletCells.length ||
    v.frames.reduce((sum, f) => sum + f.length, v.mask.length) > 256000) return false;
  if (v.downstream) {
    // One downstream section per flow path. Its mass already crossed a room boundary.
    const labels = new Set(p.outlets?.map(o => o.label.toLowerCase()));
    const assigned = new Set<number>();
    for (const station of v.downstream.stations) {
      const name = station.label.toLowerCase();
      if (labels.has(name) || station.passedFractions.length !== p.frames.length) return false;
      labels.add(name);
      for (const j of station.upstream) {
        if (assigned.has(j) || !p.outlets?.[j]?.removedFractions) return false;
        assigned.add(j);
      }
      if (!station.passedFractions.every((value, i, values) =>
        value >= (values[i - 1] ?? 0) && value <= 1e-7 + station.upstream.reduce((sum, j) =>
          sum + (p.outlets?.[j]?.removedFractions?.[i] ?? 0), 0))) return false;
    }
  }
  const mask = new Uint8Array(n);
  if (!expand(v.mask, mask, 1) || !mask[v.sourceCell] || v.outletCells.some(c => !mask[c])) return false;
  const sourceX = v.x0Mm + (v.sourceCell % v.nx) * v.dxMm;
  const sourceY = v.y0Mm + (Math.floor(v.sourceCell / v.nx) % v.ny) * v.dyMm;
  if (Math.abs(sourceX - (s.x0Mm + s.sourceColumn * s.dxMm)) > s.dxMm / 2 ||
      Math.abs(sourceY - (s.y0Mm + s.sourceRow * s.dyMm)) > s.dyMm / 2) return false;
  const z = axis(s.zMm, v.z0Mm, v.dzMm, v.nz);
  if (z < 0) return false;
  const index = new Int32Array(n).fill(-1);
  let count = 0;
  for (let i = 0; i < n; i++) if (mask[i]) index[i] = count++;
  const air = new Uint8Array(count);
  return p.frames.every((frame, i) => {
    const data = v.frames[i];
    if (!data || !expand(data, air, 7)) return false;
    return frame.rows.every((row, j) => {
      const y = axis(s.y0Mm + j * s.dyMm, v.y0Mm, v.dyMm, v.ny);
      return row.every((value, k) => {
        if (value === null) return true;
        const x = axis(s.x0Mm + k * s.dxMm, v.x0Mm, v.dxMm, v.nx);
        if (x < 0 || y < 0) return false;
        const band = air[index[x + v.nx * (y + v.ny * z)] ?? -1];
        return band !== undefined && band >= tracerBand(value - 0.000005001) && band <= tracerBand(value + 0.000005001);
      });
    });
  });
}

// A second mesh can share the sampled clock without resampling the regular
// grid. Each value covers one actual cylindrical control volume.
const point = z.tuple([coordinate, coordinate, coordinate]);
const section = z.strictObject({
  centerMm: point, diameterMm: spacing, lengthMm: spacing,
  axis: point.refine(v => Math.hypot(...v) > 1e-9, "Give a nonzero passage direction."),
});
const channel = z.strictObject({
  label: z.string().trim().min(1).max(32).regex(/^[^\r\n]+$/),
  cells: z.array(section).min(1).max(4096),
});
export const tracerPassagesSchema = z.strictObject({
  runId: z.string().min(1).max(32),
  method: z.string().trim().min(1).max(200).regex(/^[^\r\n]+$/),
  watchedIds: z.array(z.string().trim().min(1).max(160)).min(1).max(128),
  routes: z.array(channel).min(1).max(32),
  frames: z.array(z.strictObject({ seconds: z.number().nonnegative().max(1e6), bands: packed })).min(2).max(120),
});
export type TracerPassagesInput = z.input<typeof tracerPassagesSchema>;
export const tracerPassagesKeys = Object.freeze(Object.keys(tracerPassagesSchema.shape));

export function matchPassages(p: TracerPassagesInput, runId: string, times: readonly { seconds: number }[]) {
  const n = p.routes.reduce((sum, r) => sum + r.cells.length, 0);
  if (p.runId !== runId || n > 4096 || p.frames.length !== times.length ||
      new Set(p.routes.map(r => r.label.toLowerCase())).size !== p.routes.length ||
      p.frames.reduce((sum, f) => sum + f.bands.length, 0) > 256000) return false;
  const dest = new Uint8Array(n);
  return p.frames.every((f, i) => times[i]?.seconds === f.seconds && expand(f.bands, dest, 7));
}

export function tracerPassageCells(p: TracerPassagesInput, frame: number, minimum: number, route?: string) {
  const n = p.routes.reduce((sum, r) => sum + r.cells.length, 0);
  if (n < 1 || n > 4096) throw Error("Invalid passage cell count.");
  const codes = new Uint8Array(n);
  const f = p.frames[frame];
  if (!f || !expand(f.bands, codes, 7)) throw Error("Invalid passage samples.");
  let i = 0;
  return p.routes.flatMap(r => r.cells.map(c => {
    const code = codes[i++] ?? 0;
    return { ...c, band: code >= minimum && (!route || r.label === route) ? code : 0 };
  }));
}

/** Index validated samples once for the playback controls. A single run can cross
 * several passage boundaries. Never build a second copy of the 3D field. */
export function tracerFramePeaks(v: TracerVolumeInput, p?: TracerPassagesInput) {
  let air = 0;
  if (!visitRuns(v.mask, size(v), 1, (band, start, end) => { if (band) air += end - start; })) throw Error("Invalid air mask.");
  const routes = p?.routes ?? [];
  const count = routes.reduce((sum, r) => sum + r.cells.length, 0);
  return v.frames.map((frame, i) => {
    let volume = 0;
    if (!visitRuns(frame, air, 7, band => { volume = Math.max(volume, band); })) throw Error("Invalid volume frame.");
    const peaks = routes.map(r => ({ label: r.label, band: 0 }));
    if (p) {
      let j = 0, boundary = routes[0]?.cells.length ?? 0;
      const sample = p.frames[i];
      if (!sample || !visitRuns(sample.bands, count, 7, (band, start, end) => {
        while (start < end) {
          const peak = peaks[j];
          if (!peak) throw Error("Invalid passage route.");
          peak.band = Math.max(peak.band, band);
          start = boundary;
          if (boundary <= end) boundary += routes[++j]?.cells.length ?? 0;
        }
      })) throw Error("Invalid passage samples.");
    }
    return { volume, routes: peaks };
  });
}
