import { DEFAULT_UNIT_SYSTEM, lengthText, type UnitSystem } from "../display-units";
import { inPerFtLabel } from "../routing/pipe/design";
import { segmentLength3 } from "../routing/geometry";
import { slopeInPerFt } from "../routing/pipe/gravity";
import { pipeMaterialOf, pipeMaterialShortCode } from "../routing/pipe/material-rows";
import { pipeDims } from "../routing/pipe/specs";
import { nominalSizeText, sizeLabel, systemRules } from "../routing/rules";
import { systemLineCode } from "../routing/service-line-code";
import type { RunSegment } from "../routing/types";
import type { BimElement } from "../types";
import type { FieldPathInfo, FieldScalar } from "./resolver";

/**
 * Field paths on a pipe (a run segment, or a fitting read through the segment
 * it joins): size, length, slope, inverts and what it carries, as risers,
 * isometrics, tags and schedules print them. One resolver for all of them, so
 * a riser label and a pipe tag never disagree.
 */

type Elements = Readonly<Record<string, BimElement>>;

const FT = 304.8;
const IN = 25.4;

export const PIPE_FIELD_PATHS: readonly FieldPathInfo[] = [
  { path: "pipe.size", label: "Pipe nominal size", on: "pipe", example: '1½"' },
  { path: "pipe.size_full", label: "Pipe size, spec and material", on: "pipe", example: '1½" Type L Copper' },
  { path: "pipe.material", label: "Pipe material", on: "pipe", example: "copper" },
  { path: "pipe.material_code", label: "Pipe material code", on: "pipe", example: "C" },
  { path: "pipe.system_code", label: "Pipe system code", on: "pipe", example: "CW" },
  { path: "pipe.direction", label: "Vertical rise/drop direction (UP or DN)", on: "pipe", example: "DN" },
  { path: "pipe.length_ft", label: "Pipe length (ft)", on: "pipe", example: "93.4" },
  { path: "pipe.length_lf", label: "Pipe length, as tagged", on: "pipe", example: "94 LF" },
  { path: "pipe.slope", label: "Pipe slope (in/ft or %)", on: "pipe", example: '⅛"/FT' },
  { path: "pipe.invert_start", label: "Invert at the start (ft)", on: "pipe", example: "-2.17'" },
  { path: "pipe.invert_end", label: "Invert at the end (ft)", on: "pipe", example: "-2.42'" },
  { path: "pipe.flow", label: "What the pipe carries (flow or demand)", on: "pipe", example: "18 GPM" },
  { path: "pipe.system", label: "Pipe system", on: "pipe", example: "Cold Water" },
];

const SLOPE_TEXT: ReadonlyArray<readonly [number, string]> = [
  [1 / 16, '1/16"/FT'],
  [1 / 8, '1/8"/FT'],
  [1 / 4, '1/4"/FT'],
  [1 / 2, '1/2"/FT'],
];

/** `1/8"/FT` for the slopes plumbers draw, else the decimal. */
export function slopeText(inPerFt: number, units: UnitSystem = DEFAULT_UNIT_SYSTEM): string {
  if (units === "metric") return inPerFtLabel(inPerFt, units);
  for (const [v, t] of SLOPE_TEXT) if (Math.abs(inPerFt - v) < 0.004) return t;
  return `${Math.round(inPerFt * 1000) / 1000}"/FT`;
}

/**
 * A piece of run's developed length as a diagram prints it beside the size: whole linear
 * feet (`13 LF`, at least 1) or metres to one place (`4.1 m`, at least 0.1).
 */
export function runLengthText(lengthMm: number, units: UnitSystem = DEFAULT_UNIT_SYSTEM): string {
  if (units === "metric") return `${Math.max(0.1, Math.round(lengthMm / 100) / 10)} m`;
  return `${Math.max(1, Math.round(lengthMm / FT))} LF`;
}

/** An invert or other height above the project's zero, with its sign: `-2.17'` in feet, `-662 mm` in metric. */
export function heightText(mm: number, units: UnitSystem = DEFAULT_UNIT_SYSTEM): string {
  return units === "metric" ? lengthText(mm, units) : feetText(mm / FT);
}

/** Feet to two places, with the sign: `-2.17'`. */
export function feetText(ft: number): string {
  return `${(Math.round(ft * 100) / 100).toFixed(2)}'`;
}

/** The segment a pipe path reads: the segment itself, or the first segment a fitting joins. */
export function pipeSegmentOf(elements: Elements, id: string): RunSegment | null {
  const el = elements[id];
  if (el?.kind === "run_segment") return el.domain === "pipe" ? el : null;
  if (el?.kind !== "run_fitting" || el.domain !== "pipe") return null;
  const host = el.host ? elements[el.host.segmentId] : undefined;
  if (host?.kind === "run_segment") return host;
  for (const p of el.ports) {
    const s = p.link ? elements[p.link.elementId] : undefined;
    if (s?.kind === "run_segment") return s;
  }
  return null;
}

/** Height above the project's zero (mm) of a point on a run: its level's elevation plus its z. */
export function runHeightMm(elements: Elements, levelId: string, z: number): number {
  const lvl = elements[levelId];
  return (lvl?.kind === "level" ? lvl.elevationMm : 0) + z;
}

/** Interior bottom elevation above the project datum. Nominal pipe sizes alone do not establish a bore. */
export function pipeInvertMm(elements: Elements, seg: RunSegment, end: "start" | "end"): number | null {
  if (seg.size.shape !== "pipe") return null;
  const dims = pipeDims(seg.size);
  if (!dims.listed || !Number.isFinite(dims.idMm) || dims.idMm <= 0) return null;
  return runHeightMm(elements, seg.levelId, seg[end].z) - dims.idMm / 2;
}

const out = (value: FieldScalar, text: string) => ({ value, text });

/** A `pipe.*` path on a pipe; null when the path is not a pipe path (the general resolver answers). */
export function resolvePipingField(elements: Elements, elementId: string, path: string, units?: UnitSystem): { value: FieldScalar; text: string } | null {
  if (!path.startsWith("pipe.")) return null;
  const seg = pipeSegmentOf(elements, elementId);
  if (!seg) return out(null, "");
  const lengthFt = segmentLength3(seg) / FT;
  switch (path.slice("pipe.".length)) {
    case "size":
      return out(seg.size.shape === "pipe" ? Math.round((seg.size.nominalMm / IN) * 1000) / 1000 : nominalSizeText(seg.size, units), nominalSizeText(seg.size, units));
    case "size_full":
      return out(sizeLabel(seg.size, units), sizeLabel(seg.size, units));
    case "material": {
      if (seg.size.shape !== "pipe") return out(null, "");
      const label = pipeMaterialOf(seg.size).label;
      return out(label, label);
    }
    case "material_code": {
      if (seg.size.shape !== "pipe") return out(null, "");
      const code = pipeMaterialShortCode(seg.size);
      return out(code, code);
    }
    case "system_code": {
      const code = systemLineCode(elements, seg.systemId) ?? "";
      return code ? out(code, code) : out(null, "");
    }
    case "direction": {
      const horiz = Math.hypot(seg.end.x - seg.start.x, seg.end.y - seg.start.y);
      const dz = Math.abs(seg.end.z - seg.start.z);
      if (horiz >= 0.01 || dz < 1800) return out(null, "");
      const dir = seg.end.z < seg.start.z ? "DN" : "UP";
      return out(dir, dir);
    }
    case "length_ft":
      return out(Math.round(lengthFt * 10) / 10, String(Math.round(lengthFt * 10) / 10));
    case "length_lf": {
      const lf = Math.max(1, Math.round(lengthFt));
      return out(lf, `${lf} LF`);
    }
    case "slope": {
      const horizontal = Math.hypot(seg.end.x - seg.start.x, seg.end.y - seg.start.y);
      if (horizontal < 1) return out(null, "");
      const s = slopeInPerFt(seg);
      return out(Math.round(s * 10000) / 10000, s > 0 ? slopeText(s, units) : "");
    }
    case "invert_start":
    case "invert_end": {
      const v = pipeInvertMm(elements, seg, path.endsWith("start") ? "start" : "end");
      return v === null ? out(null, "") : out(Math.round((v / FT) * 100) / 100, heightText(v, units));
    }
    case "flow": {
      const system = elements[seg.systemId];
      const unit = system?.kind === "mep_system" ? systemRules(system.systemKind).flowUnit : "";
      const v = Math.round(seg.flow * 100) / 100;
      return out(v, v > 0 ? `${v}${unit ? ` ${unit}` : ""}` : "");
    }
    case "system": {
      const system = elements[seg.systemId];
      return system?.kind === "mep_system" ? out(system.name, system.name) : out(null, "");
    }
    default:
      return out(null, "");
  }
}
