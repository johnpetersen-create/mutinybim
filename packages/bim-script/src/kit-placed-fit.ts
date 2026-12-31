// SPDX-License-Identifier: Apache-2.0
import { copyPlainData, isReadonlyArray } from "@permitzip/bim-kernel";
import type { PartPlacementAnswer, PartPlacementSpec } from "@permitzip/bim-moves";
import { measureIn, type Measure } from "@permitzip/bim-units";
import type { ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onCompleteWorking, onUneditedInput, ScriptBuildError } from "./working";

export interface PlacedPartFitSpec {
  readonly partId: string;
  readonly at: { readonly x: Measure; readonly y: Measure };
  /** Absolute yaw about the vertical. */
  readonly rotation: Measure;
  /** The existing saved base relative to its level; changing height is unsupported. */
  readonly height: Measure;
  readonly restsOn?: readonly string[];
}
const OPTIONS = knownOptionKeys<PlacedPartFitSpec>({ partId: true, at: true, rotation: true, height: true, restsOn: true });
const AT_OPTIONS = knownOptionKeys<PlacedPartFitSpec["at"]>({ x: true, y: true });
const MEASURE_OPTIONS = knownOptionKeys<Measure>({ kind: true, value: true });
const invalid = (): never => { throw new ScriptBuildError("Give checks.placedPartFit a plain part ID, measured position, rotation and unchanged height."); };
function measured(value: Measure, kind: "length" | "angle"): number {
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid();
  assertKnownOptions(value, MEASURE_OPTIONS, "checks.placedPartFit measure");
  if (value.kind !== kind || typeof value.value !== "number" || !Number.isFinite(value.value)) return invalid();
  const number = measureIn(value, kind === "length" ? "mm" : "deg");
  if (!Number.isFinite(number)) return invalid();
  return number;
}
function declaration(request: PlacedPartFitSpec): PartPlacementSpec {
  const spec = copyPlainData(request, invalid, { depth: 8, entries: 1024, characters: 8192 });
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) return invalid();
  assertKnownOptions(spec, OPTIONS, "checks.placedPartFit");
  if (typeof spec.partId !== "string" || !spec.partId.trim() || !spec.at || typeof spec.at !== "object" || Array.isArray(spec.at)) return invalid();
  assertKnownOptions(spec.at, AT_OPTIONS, "checks.placedPartFit at");
  if ("restsOn" in spec && (!isReadonlyArray(spec.restsOn) || spec.restsOn.some(id => typeof id !== "string" || !id.trim()))) return invalid();
  return {
    partId: spec.partId, positionMm: { x: measured(spec.at.x, "length"), y: measured(spec.at.y, "length") },
    rotationDeg: measured(spec.rotation, "angle"), offsetMm: measured(spec.height, "length"),
    ...(spec.restsOn === undefined ? {} : { restsOn: spec.restsOn }),
  };
}

/** Read-only candidate fit at the actual existing part's height. Not a route. */
export async function placedPartFit(ctx: ScriptContext, spec: PlacedPartFitSpec): Promise<PartPlacementAnswer> {
  const request = declaration(spec);
  const captured = onCompleteWorking(ctx, "checks.placedPartFit", model => model);
  const { checkPartPlacement, linkedMoveBounds } = await import("@permitzip/bim-moves");
  return onCompleteWorking(ctx, "checks.placedPartFit", model => {
    if (model !== captured) return { state: "not-proven", reason: "working-model-changed" };
    const links = onUneditedInput(ctx, "checks.placedPartFit", (_, slice) =>
      linkedMoveBounds(slice?.linkedSources ?? [], slice?.moveLinkInventoryComplete));
    return checkPartPlacement(model, request, links);
  });
}
