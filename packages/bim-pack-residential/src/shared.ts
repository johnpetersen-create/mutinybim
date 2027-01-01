// SPDX-License-Identifier: Apache-2.0
import { levelOf, planStock, splitStockLength, type BimElement, type Room, type StockPiece, type StockPlan } from "@permitzip/bim-kernel";
import { qty, to } from "@permitzip/bim-units";
import type { RuleContext, RuleDef } from "@permitzip/bim-pack/runtime";
import { EPS_MM, readBooleanValue, type Elements } from "./geometry";
import { RESIDENTIAL_PARAM } from "./ids";

export const IN_MM = 25.4;
export const FT_MM = 304.8;
export const MM2_PER_FT2 = FT_MM * FT_MM;

export const round2 = (n: number): number => Math.round(n * 100) / 100;
export const round4 = (n: number): number => Math.round(n * 10_000) / 10_000;

export interface StockSummary {
  readonly stickCount: number;
  readonly orderStickCount: number;
  readonly stockLengthMm: number;
  readonly kerfMm: number;
  readonly netMm: number;
  readonly boughtMm: number;
  readonly offcutMm: number;
  readonly wasteRatio: number;
  readonly tooLongCount: number;
  readonly least: boolean;
  readonly pieces: readonly StockPiece[];
}

export function applyWasteCount(rawCount: number, wastePct: number): number {
  if (rawCount <= 0) return 0;
  if (!Number.isFinite(wastePct) || wastePct <= 0) return rawCount;
  return Math.ceil(rawCount * (1 + wastePct / 100) - 1e-9);
}

export class TakeoffDimensionError extends RangeError {}
export class IncompleteTakeoffError extends Error {}

// A spacing or unit error must refuse a component, never silently truncate an order.
// Bound allocations before expanding a model dimension or count into individual pieces.
const MAX_COMPONENT_ITEMS = 100_000;
export function checkedItemCount(count: number, item: string): number {
  if (!Number.isSafeInteger(count) || count < 0 || count > MAX_COMPONENT_ITEMS) {
    throw new TakeoffDimensionError(`Check dimensions and units for ${item}. A single component can have at most ${MAX_COMPONENT_ITEMS} items.`);
  }
  return count;
}

export function appendTakeoffItems<T>(out: T[], extra: readonly T[], item: string): void {
  checkedItemCount(out.length + extra.length, item);
  for (const value of extra) out.push(value);
}

export function summarizeStockPlan(pieces: readonly StockPiece[], stockLengthMm: number, kerfMm: number, wastePct: number): StockSummary {
  const usable = pieces.filter((p) => p.count > 0 && p.lengthMm > EPS_MM);
  const splitPieces: StockPiece[] = [];
  if (!(Number.isFinite(stockLengthMm) && stockLengthMm > 0)) {
    throw new TakeoffDimensionError("Check stock length. It must be finite and positive.");
  }
  let cutCount = 0;
  for (const piece of usable) {
    checkedItemCount(cutCount + piece.count * Math.ceil(piece.lengthMm / stockLengthMm), "stock cuts");
    if (piece.lengthMm <= stockLengthMm) {
      cutCount += piece.count;
      splitPieces.push(piece);
      continue;
    }
    const parts = splitStockLength(piece.lengthMm, stockLengthMm, Math.min(150, stockLengthMm / 4));
    cutCount = checkedItemCount(cutCount + Math.max(1, parts.length) * piece.count, "stock cuts");
    if (parts.length === 0) {
      splitPieces.push(piece);
    } else {
      parts.forEach((len, idx) => splitPieces.push({ key: `${piece.key}#${idx + 1}`, lengthMm: len, count: piece.count }));
    }
  }
  const plan: StockPlan = planStock({ pieces: splitPieces, stockMm: [stockLengthMm], kerfMm });
  const stickCount = plan.sticks.length;
  const boughtMm = plan.boughtMm;
  return {
    stickCount,
    orderStickCount: applyWasteCount(stickCount, wastePct),
    stockLengthMm,
    kerfMm: round2(plan.kerfMm),
    netMm: round2(plan.netMm),
    boughtMm: round2(boughtMm),
    offcutMm: round2(plan.offcutMm),
    wasteRatio: boughtMm > 0 ? round4(plan.offcutMm / boughtMm) : 0,
    tooLongCount: plan.tooLong.reduce((n, p) => n + p.count, 0),
    least: plan.least,
    pieces: splitPieces,
  };
}

const SLEEPING_NAME_RE = /\b(bed\s*room|sleeping|primary\s+suite|master\s+bed|guest\s+room)\b/i;
/** A closet named after its bedroom is not a sleeping room. */
const CLOSET_NAME_RE = /\bcloset\b|\bwalk[- ]?in\b/i;
const BATHROOM_NAME_RE = /\b(bath(?:room)?|shower|tub|spa|sauna|pool)\b/i;

/** Its stated `is_sleeping_room`, else its name. */
export function isSleepingRoom(elements: Elements, room: Room): boolean {
  return readBooleanValue(elements, room, RESIDENTIAL_PARAM.isSleepingRoom)
    ?? (SLEEPING_NAME_RE.test(room.name) && !CLOSET_NAME_RE.test(room.name));
}

/** A room with a tub, shower or pool: its stated `is_wet_area`, else its name. */
export function isBathroom(elements: Elements, room: Room): boolean {
  return readBooleanValue(elements, room, RESIDENTIAL_PARAM.isWetArea) ?? BATHROOM_NAME_RE.test(room.name);
}

const ft = (mm: number): number => to(qty("length", mm, "mm"), "ft");

/** The optional observer counts actual subjects after the rule's own eligibility checks. */
export interface ScreeningRule extends RuleDef {
  run(ctx: RuleContext, el: BimElement, screened?: (outcome?: "unchecked") => void): void;
}

export interface FindingSpec {
  readonly rule: string;
  readonly subject?: string;
  readonly severity: RuleDef["severity"];
  readonly elementIds: readonly string[];
  readonly at: { readonly x: number; readonly y: number };
  /** Above the element's level, mm. */
  readonly aboveLevelMm?: number;
  readonly message: string;
}

/** One finding, placed at its true elevation on the element's level. */
export function emitFinding(ctx: RuleContext, el: BimElement, { rule, subject, severity, elementIds, at, aboveLevelMm = 0, message }: FindingSpec): void {
  const zMm = (levelOf(ctx.model.elements, el)?.elevationMm ?? 0) + aboveLevelMm;
  ctx.emit({ rule, ...(subject ? { subject } : {}), severity, elementIds, at: { level: ctx.levelNameOf(el), x_ft: ft(at.x), y_ft: ft(at.y), z_ft: ft(zMm) }, message });
}
