import type { ModelState, PackReadDef, PackReadScope } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { evaluateUncheckedMassingFit, type MassingFitBreach, type MassingFitResult } from "./massing-fit";
import { formatter } from "./site-yield";

/**
 * Massing options side by side (#2290, second slice): several options on one
 * parcel, each the slabs in a group of its own, in one read and one table.
 * Every row is the option's own massing fit (`civil.massing_fit`), worked
 * against the same parcel, setback zone and controls, on the same model
 * revision. Nothing new is measured here: gross area, storeys, height and
 * footprint are the fit's, lot coverage is the fit's footprint over the
 * parcel's area, and the worst breach is the fit's breach that is furthest
 * over its own limit.
 *
 * Units and cost are not part of the massing: a slab carries floor area, not
 * dwellings or prices. The script kit adds them from `cost.proForma` when the
 * script gives its own assumptions; otherwise, and always on a sheet, they
 * read "not available" with the reason. There is no ranking and no score:
 * choosing an option is the designer's call (#2290 keeps it out of scope).
 */

export const MASSING_COMPARE_READ_ID = "civil.massing_compare";
/** The most options one table compares. */
export const MAX_MASSING_OPTIONS = 6;

/** Why a sheet never shows units or cost: the assumptions are the script's own and are not stored on a sheet. */
export const MASSING_SHEET_NOT_AVAILABLE = "Not on a sheet: units and cost come from cost.proForma with a script's own assumptions, which a shared sheet does not store. Run civil.compareMassing with proForma to read them.";

const id = z.string().trim().min(1).max(200);

const inputSchema = z.strictObject({
  parcelId: id,
  groupIds: z.array(id).min(1).max(MAX_MASSING_OPTIONS).refine((ids) => new Set(ids).size === ids.length, { message: "names the same group twice" }),
  buildableZoneId: id.optional(),
  envelope: z.unknown().optional(),
  display: z.enum(["imperial", "metric"]),
  // Checked again, by name, by the fit each row runs.
  controls: z.unknown().optional(),
  targetGrossMm2: z.number().finite().positive().optional(),
});

export type MassingCompareInput = z.input<typeof inputSchema>;

/** The breach in one option that is furthest over its own limit. */
export interface MassingCompareWorstBreach {
  readonly control: MassingFitBreach["control"];
  readonly message: string;
  readonly overMm: number | null;
  readonly overMm2: number | null;
  /**
   * How far over, as a share of what it is measured against: the height cap, the coverage cap, the FAR cap, or for
   * setbacks the option's gross floor area. 0.25 is 25% over.
   */
  readonly overShare: number | null;
}

export interface MassingCompareRow {
  readonly groupId: string;
  readonly groupName: string | null;
  readonly envelope: MassingFitResult["envelope"];
  readonly state: MassingFitResult["state"];
  readonly storeys: number | null;
  readonly heightMm: number | null;
  readonly grossAreaMm2: number | null;
  readonly footprintMm2: number | null;
  /** Footprint over the parcel's area, in percent. */
  readonly coveragePct: number | null;
  readonly target: MassingFitResult["target"];
  readonly breachCount: number;
  readonly worstBreach: MassingCompareWorstBreach | null;
  /** Why a check is open or the row is blocked: the fit's own reasons. */
  readonly reasons: readonly string[];
  /** The whole fit the row was read from. */
  readonly fit: MassingFitResult;
}

export interface MassingCompareResult {
  readonly schema: "civil-massing-compare/1";
  /** One basis for every row: the model revision read. */
  readonly basis: { readonly modelId: string; readonly revision: number };
  readonly parcelId: string;
  readonly parcelName: string | null;
  readonly parcelAreaMm2: number | null;
  readonly display: "imperial" | "metric";
  /** In the order asked. */
  readonly rows: readonly MassingCompareRow[];
}

/** How far a breach is over, as a share of the limit it breaks (worked back from the fit: the value less the overrun is the limit). */
function overShare(fit: MassingFitResult, b: MassingFitBreach): number | null {
  const of = (value: number | null, over: number | null) => (value === null || over === null || value - over <= 0 ? null : over / (value - over));
  switch (b.control) {
    case "height": return of(fit.heightMm, b.overMm);
    case "coverage": return of(fit.footprintMm2, b.overMm2);
    case "far": return of(fit.grossAreaMm2, b.overMm2);
    // Setbacks have no cap to be over: the floor outside, as a share of all the floor.
    case "setbacks": return fit.grossAreaMm2 && b.overMm2 !== null ? b.overMm2 / fit.grossAreaMm2 : null;
  }
}

function worstOf(fit: MassingFitResult): MassingCompareWorstBreach | null {
  let worst: MassingCompareWorstBreach | null = null;
  for (const b of fit.breaches) {
    const share = overShare(fit, b);
    const row = { control: b.control, message: b.message, overMm: b.overMm, overMm2: b.overMm2, overShare: share };
    // A breach whose share can't be worked never displaces one that can; ties keep the fit's own order.
    if (!worst || (share !== null && (worst.overShare === null || share > worst.overShare))) worst = row;
  }
  return worst;
}

/** Each option's massing fit on one parcel, side by side. Pure: reads, writes nothing. */
export function evaluateMassingComparison(model: ModelState, input: unknown, scope?: PackReadScope): MassingCompareResult | { readonly refused: string } {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { refused: issue ? `${issue.path.join(".") || "input"}: ${issue.message}` : `Supply a parcel id, one to ${MAX_MASSING_OPTIONS} group ids and a display system.` };
  }
  const request = parsed.data;
  const rows: MassingCompareRow[] = [];
  for (const groupId of request.groupIds) {
    const fit = evaluateUncheckedMassingFit(model, {
      parcelId: request.parcelId, groupId, display: request.display,
      ...(request.buildableZoneId !== undefined ? { buildableZoneId: request.buildableZoneId } : {}),
      ...(request.envelope !== undefined ? { envelope: request.envelope } : {}),
      ...(request.controls !== undefined ? { controls: request.controls } : {}),
      ...(request.targetGrossMm2 !== undefined ? { targetGrossMm2: request.targetGrossMm2 } : {}),
    }, scope);
    // A wrong control is wrong for every option: refuse once, by name.
    if ("refused" in fit) return fit;
    const coveragePct = fit.footprintMm2 !== null && fit.parcelAreaMm2 ? (fit.footprintMm2 / fit.parcelAreaMm2) * 100 : null;
    rows.push({
      groupId, groupName: fit.groupName, envelope: fit.envelope, state: fit.state,
      storeys: fit.storeys, heightMm: fit.heightMm, grossAreaMm2: fit.grossAreaMm2, footprintMm2: fit.footprintMm2, coveragePct,
      target: fit.target, breachCount: fit.breaches.length, worstBreach: worstOf(fit), reasons: fit.reasons, fit,
    });
  }
  const parcel = model.elements[request.parcelId];
  return {
    schema: "civil-massing-compare/1",
    basis: { modelId: model.modelId, revision: Number(model.revision) },
    parcelId: request.parcelId,
    parcelName: parcel?.kind === "zone" ? (parcel.name || null) : null,
    parcelAreaMm2: rows.find((r) => r.fit.parcelAreaMm2 !== null)?.fit.parcelAreaMm2 ?? null,
    display: request.display,
    rows,
  };
}

/** The words a table cell prints for an option's worst breach. */
export function worstBreachWords(row: Pick<MassingCompareRow, "envelope" | "worstBreach" | "breachCount">, display: "imperial" | "metric"): string {
  const w = row.worstBreach;
  if (!w) return row.envelope === "inside" ? "none" : "none found";
  const fmt = formatter(display);
  const over = w.overMm !== null ? fmt.length(w.overMm) : w.overMm2 !== null ? fmt.area(w.overMm2) : "";
  const share = w.overShare === null ? "" : ` (${Math.round(w.overShare * 100)}%)`;
  const more = row.breachCount > 1 ? `, +${row.breachCount - 1} more` : "";
  return `${w.control} ${over} over${share}${more}`;
}

export const CIVIL_MASSING_COMPARE_READ = {
  id: MASSING_COMPARE_READ_ID,
  label: "Compare massing options (groups of slabs) on one parcel: gross area, storeys, height, lot coverage and envelope fit with the worst breach",
  run(model: ModelState, input: unknown, scope?: PackReadScope) {
    return evaluateMassingComparison(model, input, scope);
  },
} satisfies PackReadDef;
