// SPDX-License-Identifier: Apache-2.0
import { turningSpace as findTurningSpace, type ModelState, type TurningSpace } from "@permitzip/bim-kernel";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onCompleteWorking } from "./working";

export type { TurningSpace, TurningSpaceLimit } from "@permitzip/bim-kernel";

/** What `building.turningSpace` looks for. */
export interface TurningSpaceSpec {
  /** The room: a space's id, or its number when only one space has it. */
  readonly space: string;
  /** The circle that should fit. Yours to supply: there is no default and no code behind it. */
  readonly diameter: Measure;
  /** Heights above the level's floor that must be clear. */
  readonly band: { readonly bottom: Measure; readonly top: Measure };
  /** How close the two bounds on the diameter should be. Default 2 mm. */
  readonly tolerance?: Measure;
}

const OPTIONS = knownOptionKeys<TurningSpaceSpec>({ space: true, diameter: true, band: true, tolerance: true });

function lengthMm(value: Measure | undefined, what: string): number {
  if (typeof value !== "object" || value.kind !== "length") throw new ScriptRunError(`building.turningSpace: ${what} must be a length, like units.mm(1500).`);
  return measureIn(value, "mm");
}

function spaceIdOf(model: ModelState, ref: string): string {
  if (model.elements[ref]?.kind === "space") return ref;
  const want = String(ref).trim().toLowerCase();
  const hits = Object.values(model.elements).filter((el) => el.kind === "space" && el.number.trim().toLowerCase() === want);
  const [only] = hits;
  if (only && hits.length === 1) return only.id;
  throw new ScriptRunError(hits.length > 1 ? `${hits.length} spaces are numbered "${ref}". Give the space's id.` : `No space "${ref}" in the model. Give a space's id or number.`);
}

/**
 * The largest circle that fits in a room clear of everything standing in a band of heights, and whether the
 * diameter you ask for fits. Gives the centre, two proven bounds on the diameter and what limits it. It says
 * `fits` only when it does, and `uncertain` when the bounds or an unread body leave it open. It checks a layout
 * against your number: it isn't an accessibility check and knows no code. Declare reads: { all: true }.
 */
export function turningSpace(ctx: ScriptContext, spec: TurningSpaceSpec): TurningSpace {
  const helper = "building.turningSpace";
  if (!spec || typeof spec !== "object") throw new ScriptRunError(`${helper} needs { space, diameter, band }.`);
  assertKnownOptions(spec, OPTIONS, helper);
  return onCompleteWorking(ctx, helper, (model) => {
    const query = {
      spaceId: spaceIdOf(model, spec.space),
      diameterMm: lengthMm(spec.diameter, "diameter"),
      band: { bottomMm: lengthMm(spec.band?.bottom, "band.bottom"), topMm: lengthMm(spec.band?.top, "band.top") },
      ...(spec.tolerance !== undefined ? { toleranceMm: lengthMm(spec.tolerance, "tolerance") } : {}),
    };
    try {
      return findTurningSpace(model, query);
    } catch (error) {
      throw new ScriptRunError(`${helper}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }, `${helper} reads everything standing on the level, so a circle never looks clear past something unread. Set reads: { all: true } and run the script again.`);
}
