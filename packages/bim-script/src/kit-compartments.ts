// SPDX-License-Identifier: Apache-2.0
import { asElementId, type Command } from "@permitzip/bim-kernel";
import { compartmentReport, type CompartmentOptions, type CompartmentReport } from "@permitzip/bim-pack-architecture";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onCompleteWorking } from "./working";

export interface CompartmentSpec {
  readonly name: string;
  /** The rooms it holds. Rooms made with `building.spaceInWalls` can have their walls checked. */
  readonly rooms: readonly string[];
  /** Default "fire_area". Or "smoke", or your own as "firm:<name>". */
  readonly purpose?: string;
  readonly id?: string;
}

export interface CompartmentReportSpec {
  /** Zone ids. Default: every zone of `purpose`. */
  readonly ids?: readonly string[];
  /** Default "fire_area". */
  readonly purpose?: string;
  /** Hours the walls must have, from your code analysis. None is assumed. */
  readonly wallHours?: number;
  /** Hours the doors and windows in them must have. */
  readonly openingHours?: number;
  /** The parameter that names each rating's source, such as your tested assembly number. */
  readonly evidenceKey?: string;
  /** Don't compare walls with no room modeled beyond them. They are still listed. */
  readonly skipOutside?: boolean;
}

const OPTIONS = knownOptionKeys<CompartmentSpec>({ name: true, rooms: true, purpose: true, id: true });
const REPORT_OPTIONS = knownOptionKeys<CompartmentReportSpec>({ ids: true, purpose: true, wallHours: true, openingHours: true, evidenceKey: true, skipOutside: true });
const PURPOSE = /^(fire_area|smoke|firm:[a-z0-9_]{1,40})$/;

export function makeCompartment(ctx: ScriptContext, spec: CompartmentSpec): string {
  assertKnownOptions(spec, OPTIONS, "compartment");
  const purpose = spec.purpose ?? "fire_area";
  if (!PURPOSE.test(purpose)) throw new ScriptRunError(`building.compartment: purpose is "fire_area", "smoke" or your own as "firm:<name>", not "${purpose}".`);
  if (spec.name.trim() === "") throw new ScriptRunError("building.compartment: give it a name.");
  if (spec.rooms.length === 0) throw new ScriptRunError(`building.compartment: say which rooms ${spec.name} holds. None is picked for you.`);
  const wrong = spec.rooms.filter((id) => ctx.model.find(id)?.kind !== "space");
  if (wrong.length > 0) throw new ScriptRunError(`building.compartment: ${wrong.join(", ")} ${wrong.length === 1 ? "isn't a room" : "aren't rooms"} this script read or made.`);
  const zoneId = spec.id ?? ctx.id("compartment");
  ctx.edit({ type: "create_zone", zoneId, name: spec.name.trim(), purpose: purpose as Extract<Command, { type: "create_zone" }>["purpose"], spaceIds: [...new Set(spec.rooms)].map(asElementId) });
  return zoneId;
}

export function reportCompartments(ctx: ScriptContext, spec: CompartmentReportSpec): CompartmentReport {
  assertKnownOptions(spec, REPORT_OPTIONS, "compartmentReport");
  const options: CompartmentOptions = spec;
  return onCompleteWorking(ctx, "building.compartmentReport", (model) => {
    const read = compartmentReport(model, options);
    if ("refused" in read) throw new ScriptRunError(`building.compartmentReport: ${read.refused}`);
    return read;
  });
}
