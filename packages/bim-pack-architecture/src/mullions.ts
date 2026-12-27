import { elementValueSource, lengthText, type BimElement, type FramedSettings, type UnitSystem } from "@permitzip/bim-kernel";
import { MULLION_POSITIONS_KEY, MULLION_SPACING_KEY, MULLION_WIDTH_KEY, TRANSOM_HEIGHTS_KEY } from "./parameters";

type Elements = Readonly<Record<string, BimElement>>;

/** The least and most a mullion's face, and the least a bay, may be, mm. */
const FACE_MM = [20, 300] as const;
const MIN_SPACING_MM = 150;
/** The most positions one wall may list, so its text stays inside a parameter's 400 characters. */
const MAX_POSITIONS = 40;

/** A storefront's mullion settings, mm. An absent one follows the wall's type, else the usual frame. */
export interface MullionSettings {
  /** The widest a bay may be. */
  readonly spacingMm?: number | null;
  /** The face width of every bar. */
  readonly widthMm?: number | null;
  /** Each mullion's centre from the wall's start, in place of even bays. */
  readonly positionsMm?: readonly number[] | null;
  /** Each transom bar's centre above the wall's base. Empty: none. */
  readonly transomsMm?: readonly number[] | null;
}

const tidy = (v: number): number => Math.round(v * 100) / 100;
const inRange = (v: number, lo: number, hi: number): boolean => Number.isFinite(v) && v >= lo && v <= hi;

function listProblem(list: readonly number[]): "count" | "value" | "order" | null {
  if (list.length > MAX_POSITIONS) return "count";
  if (list.some((v) => !inRange(v, 1, 1e6))) return "value";
  return list.some((v, i) => i > 0 && v - (list[i - 1] ?? 0) < 1) ? "order" : null;
}

function listText(what: string, input: readonly number[], none: string | null): string {
  const list = input.map(tidy).sort((a, b) => a - b);
  if (list.length === 0) {
    if (none === null) throw new Error(`Give at least one ${what}, or null to space the mullions evenly.`);
    return none;
  }
  const problem = listProblem(list);
  if (problem === "count") throw new Error(`Give at most ${MAX_POSITIONS} ${what}s.`);
  if (problem === "value") throw new Error(`Give each ${what} as a length above 0.`);
  if (problem === "order") throw new Error(`Two ${what}s are the same. Give each one once.`);
  return list.join(", ");
}

/** The stored values for these settings: null clears one, so the wall follows its type again. Throws, in words, on one that can't be built. */
export function mullionValues(settings: MullionSettings, units?: UnitSystem): Record<string, string | number | null> {
  const out: Record<string, string | number | null> = {};
  const { spacingMm, widthMm, positionsMm, transomsMm } = settings;
  if (spacingMm && positionsMm) throw new Error("Give a mullion spacing or exact positions, not both.");
  if (typeof widthMm === "number" && !inRange(widthMm, ...FACE_MM)) {
    throw new Error(`A mullion's face width must be from ${lengthText(FACE_MM[0], units)} to ${lengthText(FACE_MM[1], units)}.`);
  }
  if (typeof spacingMm === "number" && !inRange(spacingMm, MIN_SPACING_MM, 1e6)) {
    throw new Error(`Mullions must be at least ${lengthText(MIN_SPACING_MM, units, { round: "up" })} apart.`);
  }
  if (spacingMm !== undefined) out[MULLION_SPACING_KEY] = spacingMm === null ? null : tidy(spacingMm);
  if (widthMm !== undefined) out[MULLION_WIDTH_KEY] = widthMm === null ? null : tidy(widthMm);
  if (positionsMm !== undefined) out[MULLION_POSITIONS_KEY] = positionsMm && listText("mullion position", positionsMm, null);
  if (transomsMm !== undefined) out[TRANSOM_HEIGHTS_KEY] = transomsMm && listText("transom height", transomsMm, "none");
  return out;
}

/** Checked on read: a file or a typed value can hold anything. One that can't be read is left out, so the usual frame stands. */
function readList(value: unknown, noneIsEmpty: boolean): readonly number[] | undefined {
  if (typeof value !== "string" || value.trim() === "" || value.length > 400) return undefined;
  if (noneIsEmpty && value.trim().toLowerCase() === "none") return [];
  const list = value.split(",").map((s) => (s.trim() === "" ? NaN : Number(s))).sort((a, b) => a - b);
  return listProblem(list) ? undefined : list;
}

const readLength = (value: unknown, lo: number, hi: number): number | undefined => (typeof value === "number" && inRange(value, lo, hi) ? value : undefined);

/** The framing a storefront's own values, else its type's, ask for. A wall's own spacing beats exact positions on its type. */
export function mullionFraming(el: BimElement, elements: Elements): FramedSettings {
  const spacing = elementValueSource(elements, el, MULLION_SPACING_KEY);
  const positions = elementValueSource(elements, el, MULLION_POSITIONS_KEY);
  const faceMm = readLength(elementValueSource(elements, el, MULLION_WIDTH_KEY).value, ...FACE_MM);
  const bayMm = readLength(spacing.value, MIN_SPACING_MM, 1e6);
  const ownSpacing = bayMm !== undefined && spacing.from === "instance" && positions.from === "type";
  const uprightsAtMm = ownSpacing ? undefined : readList(positions.value, false);
  const railsAtMm = readList(elementValueSource(elements, el, TRANSOM_HEIGHTS_KEY).value, true);
  return {
    ...(faceMm !== undefined ? { faceMm } : {}),
    ...(bayMm !== undefined ? { bayMm } : {}),
    ...(uprightsAtMm ? { uprightsAtMm } : {}),
    ...(railsAtMm ? { railsAtMm } : {}),
  };
}
