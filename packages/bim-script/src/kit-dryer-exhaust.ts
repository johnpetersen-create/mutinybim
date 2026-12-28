// SPDX-License-Identifier: Apache-2.0
import type { RunResult } from "@permitzip/bim-calc";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { ScriptRunError, type ScriptContext } from "./context";

export type DryerElbowConstruction = "smooth" | "mitered" | "gored";

/** One dryer exhaust duct and the length rule it is held to, for `mechanical.dryerExhaustLength`. */
export interface DryerExhaustSpec {
  readonly basis: {
    readonly kind: "dryer_manufacturer" | "adopted_code" | "power_ventilator_manufacturer";
    /** The document and place the length comes from. */
    readonly source: string;
    /** The length it allows, before anything is taken off for fittings. */
    readonly maxLength?: Measure;
    /** The duct diameter that length is for. */
    readonly ductDiameter?: Measure;
    /** What each elbow takes. Leave `radius` out for an allowance that covers any radius. */
    readonly fittings?: readonly { readonly angleDeg: number; readonly construction: DryerElbowConstruction; readonly radius?: Measure; readonly allowance: Measure }[];
    readonly fittingSource?: string;
    /** Whether the transition duct counts toward `maxLength`. */
    readonly transitionCounts?: boolean;
    readonly maxTransition?: Measure;
  };
  /** The route in the model, by both ends: the dryer (or the first duct after its transition duct) and the outlet terminal part. */
  readonly route?: {
    readonly start: string;
    readonly terminal: string;
    /** Duct inside the terminal, such as a wall cap's sleeve. 0 for none. */
    readonly terminalDuct?: Measure;
    readonly powerVentilator?: string;
  };
  /** The whole duct when there is no `route`, or duct the model leaves out. */
  readonly pieces?: readonly (
    | { readonly kind: "straight"; readonly label: string; readonly length: Measure }
    | { readonly kind: "elbow"; readonly label: string; readonly angleDeg: number; readonly construction: DryerElbowConstruction; readonly radius?: Measure }
  )[];
  readonly piecesDiameter?: Measure;
  /** Between the dryer and the exhaust duct. 0 for none. Leave it out if it is flexible duct at the start of `route`. */
  readonly transitionDuct?: Measure;
}

function length(m: Measure | undefined, unit: "ft" | "in", what: string): number | undefined {
  if (m === undefined) return undefined;
  if (m.kind !== "length") throw new ScriptRunError(`mechanical.dryerExhaustLength: ${what} must be a length, such as units.ft(35), not a ${m.kind}.`);
  return measureIn(m, unit);
}

const OPTIONS = knownOptionKeys<DryerExhaustSpec>({ basis: true, route: true, pieces: true, piecesDiameter: true, transitionDuct: true });
const BASIS = knownOptionKeys<DryerExhaustSpec["basis"]>({
  kind: true, source: true, maxLength: true, ductDiameter: true, fittings: true,
  fittingSource: true, transitionCounts: true, maxTransition: true,
});
const ROUTE = knownOptionKeys<NonNullable<DryerExhaustSpec["route"]>>({ start: true, terminal: true, terminalDuct: true, powerVentilator: true });
const FITTING = knownOptionKeys<NonNullable<DryerExhaustSpec["basis"]["fittings"]>[number]>({ angleDeg: true, construction: true, radius: true, allowance: true });
type Piece = NonNullable<DryerExhaustSpec["pieces"]>[number];
const STRAIGHT = knownOptionKeys<Extract<Piece, { kind: "straight" }>>({ kind: true, label: true, length: true });
const ELBOW = knownOptionKeys<Extract<Piece, { kind: "elbow" }>>({ kind: true, label: true, angleDeg: true, construction: true, radius: true });

export function dryerExhaustLength(ctx: ScriptContext, spec: DryerExhaustSpec): RunResult {
  const label = "mechanical.dryerExhaustLength";
  assertKnownOptions(spec, OPTIONS, label);
  const { basis, route } = spec;
  assertKnownOptions(basis, BASIS, label + ".basis");
  if (route) assertKnownOptions(route, ROUTE, label + ".route");
  for (const f of basis.fittings ?? []) assertKnownOptions(f, FITTING, label + ".basis.fittings");
  for (const p of spec.pieces ?? []) {
    if (p.kind !== "straight" && p.kind !== "elbow") throw new ScriptRunError(label + ": each piece must be straight or an elbow.");
    assertKnownOptions(p, p.kind === "straight" ? STRAIGHT : ELBOW, label + ".pieces");
  }
  return ctx.calc({
    calc: "mech.dryer_exhaust_length",
    inputs: {
      basis: {
        kind: basis.kind,
        source: basis.source,
        max_length_ft: length(basis.maxLength, "ft", "basis.maxLength"),
        duct_diameter_in: length(basis.ductDiameter, "in", "basis.ductDiameter"),
        fitting_source: basis.fittingSource,
        fittings: basis.fittings?.map((f) => ({ angle_deg: f.angleDeg, construction: f.construction, radius_in: length(f.radius, "in", "a fitting's radius"), allowance_ft: length(f.allowance, "ft", "a fitting's allowance") })),
        transition_counts: basis.transitionCounts,
        max_transition_ft: length(basis.maxTransition, "ft", "basis.maxTransition"),
      },
      route: route && {
        start_id: route.start,
        terminal_id: route.terminal,
        terminal_duct_ft: length(route.terminalDuct, "ft", "route.terminalDuct"),
        power_ventilator_id: route.powerVentilator,
      },
      pieces: spec.pieces?.map((p) =>
        p.kind === "straight"
          ? { kind: p.kind, label: p.label, length_ft: length(p.length, "ft", p.label) }
          : { kind: p.kind, label: p.label, angle_deg: p.angleDeg, construction: p.construction, radius_in: length(p.radius, "in", p.label) }),
      pieces_diameter_in: length(spec.piecesDiameter, "in", "piecesDiameter"),
      transition_duct_ft: length(spec.transitionDuct, "ft", "transitionDuct"),
    },
  });
}
