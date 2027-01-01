import { qty, to } from "@permitzip/bim-units";

/**
 * A boring as it was logged. Everything here was measured or written down at
 * the hole. Nothing is interpreted: no layer runs on to the next hole, no
 * water level is chosen, and a stretch nobody logged is a gap.
 *
 * Every length keeps the unit it was logged in. Depths run down the hole from
 * the collar, so only a vertical hole can turn one into an elevation.
 */
export const LOG_UNITS = ["m", "ft", "ftUS"] as const;
export type LogUnit = (typeof LOG_UNITS)[number];

/** A collar datum of this name means heights above the model's project zero. */
export const PROJECT_DATUM = "project";

export interface DatumConversion {
  /** The datum it ends in: the site's vertical datum, or `project`. */
  readonly to: string;
  /** Added to an elevation in the collar's datum to read it in `to`. */
  readonly add: number;
  readonly unit: LogUnit;
  /** Where the figure came from. */
  readonly source: string;
}

export interface BoringCollar {
  readonly elevation: number;
  readonly unit: LogUnit;
  readonly datum: string;
  readonly conversion?: DatumConversion;
}

export interface BoringLayer {
  readonly top: number;
  readonly bottom: number;
  readonly description: string;
  /** The logger's class for it (`SP`, `CL`), as written. */
  readonly code?: string;
}

export interface BoringSample {
  readonly id: string;
  readonly type?: string;
  readonly top: number;
  /** Absent: taken at one depth. */
  readonly bottom?: number;
  /** As written: blow counts, recovery. */
  readonly result?: string;
}

export interface WaterReading {
  /** Null: the hole was checked and no water was seen. */
  readonly depth: number | null;
  /** `2026-03-02`, or with a time, `2026-03-02T14:30`. */
  readonly date: string;
  readonly method: string;
  readonly note?: string;
}

export const STOP_REASONS = ["target_depth", "refusal", "obstruction", "other", "not_recorded"] as const;
export type StopReason = (typeof STOP_REASONS)[number];

export interface BoringLog {
  readonly name: string;
  /** Degrees from vertical. Only 0 is handled. */
  readonly tiltDeg: number;
  readonly collar: BoringCollar;
  /** The unit of every depth below. */
  readonly depthUnit: LogUnit;
  readonly totalDepth: number;
  readonly layers: readonly BoringLayer[];
  readonly samples: readonly BoringSample[];
  /** Every reading, in the order logged. They are never averaged and none is chosen. */
  readonly water: readonly WaterReading[];
  readonly stopped: { readonly reason: StopReason; readonly note?: string };
  readonly source: { readonly document: string; readonly page?: string; readonly loggedBy?: string };
}

/** Two depths this close are the same depth: a thousandth of a millimetre in metres. */
const SAME = 1e-6;

export const logMm = (value: number, unit: LogUnit): number => to(qty("length", value, unit), "mm");
export const inLogUnit = (mm: number, unit: LogUnit): number => to(qty("length", mm, "mm"), unit);

/** A length as a log prints it, to three decimals where the third says something: `97.00 m`, `100.125 m`. */
export const logText = (mm: number, unit: LogUnit): string => `${inLogUnit(mm, unit).toFixed(3).replace(/0$/, "").replace(/^-(0\.00)$/, "$1")} ${unit}`;

/** A logged number without the tail binary arithmetic leaves on it. */
export const plainNumber = (value: number): string => String(Number(value.toPrecision(12)));

/** One name written two ways: spacing, letter case and the kind of dash don't tell two names apart. */
export const nameKey = (name: string): string => name.normalize("NFKC").replace(/[\u2010-\u2015\u2212]/g, "-").replace(/\s+/g, " ").trim().toLowerCase();

/** `NAVD 88`, `navd-88` and `NAVD88` are one datum. A break between two numbers counts: `BM 1-12` isn't `BM 11-2`. */
export const datumKey = (name: string): string => nameKey(name).replace(/[\s_-]+/g, "-").replace(/(\p{L})-(?=\d)/gu, "$1");
export const isProjectDatum = (name: string): boolean => datumKey(name) === PROJECT_DATUM;

const DATE = /^(\d{4})-(\d{2})-(\d{2})(?:T([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-][01]\d:[0-5]\d)?)?$/;

/** A day that exists, with or without a time. */
export function isLogDate(text: string): boolean {
  const m = DATE.exec(text);
  if (!m) return false;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const at = new Date(Date.UTC(year, month - 1, day));
  return at.getUTCFullYear() === year && at.getUTCMonth() === month - 1 && at.getUTCDate() === day;
}

const byTop = (a: BoringLayer, b: BoringLayer): number => a.top - b.top || a.bottom - b.bottom;

/** Why a log can't be used, naming the hole and the part at fault. Empty when it can. */
export function boringLogProblems(log: BoringLog): string[] {
  const out: string[] = [];
  const u = log.depthUnit;
  const say = (words: string) => out.push(`${log.name}: ${words}`);
  const deep = (depth: number) => `${plainNumber(depth)} ${u}`;
  if (log.tiltDeg !== 0) say(`the hole slopes ${log.tiltDeg}° from vertical. Only vertical holes are handled, because a depth down a sloped hole isn't a depth below the ground.`);
  if (!(log.totalDepth > SAME)) say(`its total depth is ${deep(log.totalDepth)}. A hole needs a depth.`);
  const past = (depth: number) => depth > log.totalDepth + SAME;
  const end = `the hole's end at ${deep(log.totalDepth)}`;

  const { conversion } = log.collar;
  if (conversion && isProjectDatum(log.collar.datum)) say("its collar is already in project elevations, so its datum conversion has nothing to convert. Remove the conversion, or name the datum the log was written in.");
  else if (conversion && datumKey(conversion.to) === datumKey(log.collar.datum)) say(`its datum conversion goes from ${log.collar.datum} to itself.`);

  const sound: BoringLayer[] = [];
  for (const layer of log.layers) {
    const name = `layer "${layer.description}" (${deep(layer.top)} to ${deep(layer.bottom)})`;
    if (Math.abs(layer.bottom - layer.top) <= SAME) say(`${name} has no thickness.`);
    else if (layer.bottom < layer.top) say(`${name} has its bottom above its top.`);
    else if (layer.top < -SAME) say(`${name} starts above the collar.`);
    else if (past(layer.bottom)) say(`${name} goes past ${end}.`);
    else sound.push(layer);
  }
  let lowest: BoringLayer | undefined;
  for (const layer of sound.sort(byTop)) {
    if (lowest && layer.top < lowest.bottom - SAME) say(`layers "${lowest.description}" (to ${deep(lowest.bottom)}) and "${layer.description}" (from ${deep(layer.top)}) overlap.`);
    if (!lowest || layer.bottom > lowest.bottom) lowest = layer;
  }

  for (const s of log.samples) {
    const bottom = s.bottom ?? s.top;
    if (s.top < -SAME) say(`sample ${s.id} starts above the collar.`);
    if (bottom < s.top - SAME) say(`sample ${s.id} has its bottom above its top.`);
    if (past(Math.max(s.top, bottom))) say(`sample ${s.id} goes past ${end}.`);
  }
  for (const w of log.water) {
    if (!isLogDate(w.date)) say(`its water reading's date "${w.date}" isn't a date. Write it as 2026-03-02.`);
    if (w.depth === null) continue;
    if (w.depth < -SAME) say(`its water reading on ${w.date} is ${deep(w.depth)}, above the collar. Water standing above the ground isn't handled.`);
    if (past(w.depth)) say(`its water reading on ${w.date} is at ${deep(w.depth)}, past ${end}.`);
  }
  return out;
}

export type LogStretch =
  | { readonly kind: "layer"; readonly top: number; readonly bottom: number; readonly description: string; readonly code?: string }
  | { readonly kind: "gap"; readonly top: number; readonly bottom: number };

/** The hole from collar to end. Where no layer was logged there is a gap. */
export function logStretches(log: Pick<BoringLog, "layers" | "totalDepth">): LogStretch[] {
  const out: LogStretch[] = [];
  let at = 0;
  for (const layer of [...log.layers].sort(byTop)) {
    if (layer.top > at + SAME) out.push({ kind: "gap", top: at, bottom: layer.top });
    out.push({ kind: "layer", top: layer.top, bottom: layer.bottom, description: layer.description, ...(layer.code === undefined ? {} : { code: layer.code }) });
    at = layer.bottom;
  }
  if (log.totalDepth > at + SAME) out.push({ kind: "gap", top: at, bottom: log.totalDepth });
  return out;
}
