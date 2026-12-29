import { isReadonlyArray } from "../is-readonly-array";
import { FormulaError } from "../part-model/formula";
import { paramNamed, paramValue } from "../parts";
import { angleBetween, dist3, partConnector, portInfo } from "../routing/geometry";
import type { RunPoint } from "../routing/types";
import { isLiveElement } from "../store";
import type { ModelState, PartInstance, PartTypeElement } from "../types";

/**
 * How two connectors that meet should face. `opposed`: at each other, as two
 * joined ports do. `same`: the same way, as a plug's mouth and the opening in
 * an enclosure that it comes out through do.
 */
export type ConnectorFacing = "opposed" | "same";

interface ConnectorPose {
  /** Millimetres, z above project zero. */
  readonly atMm: RunPoint;
  readonly direction: RunPoint;
}

/** How far apart two connectors are, and how far one is turned from the way it should face. */
export function connectorGap(a: ConnectorPose, b: ConnectorPose, facing: ConnectorFacing): { readonly offByMm: number; readonly turnedDeg: number } {
  const between = angleBetween(a.direction, b.direction);
  return { offByMm: dist3(a.atMm, b.atMm), turnedDeg: facing === "same" ? between : 180 - between };
}

/** A connector on a placed part. */
interface ConnectorEnd {
  readonly elementId: string;
  readonly port: string;
}

export interface ConnectorFitSpec {
  readonly from: ConnectorEnd;
  /** Use a named route port to measure a part against a run, whether or not they are joined. */
  readonly to: ConnectorEnd & { readonly kind?: "run_end" };
  readonly facing: ConnectorFacing;
  readonly toleranceMm: number;
  readonly toleranceDeg: number;
}

export type ConnectorFit =
  | { readonly result: "pass" | "fail" | "unknown"; readonly offByMm: number; readonly turnedDeg: number; readonly from: ConnectorPose; readonly to: ConnectorPose; readonly reason?: string }
  | { readonly result: "unknown"; readonly reason: string };

/**
 * What a placed connector is read to: `partConnector` rounds each coordinate
 * to 0.001 mm and each part of a direction to 0.000001, so the distance between
 * two is good to 0.0018 mm and the angle to 0.0001 degrees.
 */
const READ_TO = { mm: 0.002, deg: 0.0002 };
/** Past this (100,000 km) a stored number is too coarse for `READ_TO` to hold. */
const FURTHEST_MM = 1e11;
const rounded = (value: number, places: number) => Math.round(value * 10 ** places) / 10 ** places + 0;

/** The connector as placed, null when the type has none by that name, or why it has no place. A length nobody filled in draws at 0, and isn't measured there. */
function placedConnector(part: PartInstance, type: PartTypeElement, port: string): ReturnType<typeof partConnector> | string {
  const { definition } = type;
  try {
    for (const d of definition.connectors.find((c) => c.id === port)?.position ?? []) {
      if (typeof d === "number" || !("param" in d)) continue;
      const value = paramValue(definition, part.values, d.param);
      if (typeof value !== "number" && typeof value !== "boolean") return `${paramNamed(definition, d.param)?.label ?? d.param} isn't filled in with a number`;
    }
    return partConnector(part, type, port);
  } catch (error) {
    if (error instanceof FormulaError) return error.message;
    throw error;
  }
}

function poseOf(elements: ModelState["elements"], { elementId, port }: ConnectorEnd): ConnectorPose | string {
  const part = elements[elementId];
  if (!isLiveElement(part) || part.kind !== "part") return `${elementId || "A part with no ID"} isn't a placed part in this model.`;
  const name = part.mark || elementId;
  if (part.planned) return `${name} isn't placed yet, so it has no position.`;
  const type = elements[part.typeId], level = elements[part.levelId];
  if (!isLiveElement(type) || type.kind !== "part_type") return `${name}'s part type isn't in this model.`;
  if (!isLiveElement(level) || level.kind !== "level" || !Number.isFinite(level.elevationMm)) return `${name}'s level isn't in this model or has no height, so its height isn't known.`;
  const found = placedConnector(part, type, port);
  if (typeof found === "string") return `Connector "${port}" on ${name} can't be worked out: ${found}.`;
  if (!found && (typeof port !== "string" || !port)) return `Give a connector ID on ${name}.`;
  if (!found) return `${name} has no connector "${port}".`;
  return checkedPose(found, level.elevationMm, `Connector "${port}" on ${name}`, part);
}

function checkedPose(
  { position, direction }: { position: RunPoint; direction: RunPoint }, elevationMm: number, name: string, part?: PartInstance,
): ConnectorPose | string {
  if (!position || !direction) return `${name} has no usable place or direction.`;
  const placed = [position.x, position.y, position.z, elevationMm];
  if (part) placed.push(part.position.x, part.position.y, part.offsetMm);
  if (![...placed, part ? part.rotationDeg : 0, direction.x, direction.y, direction.z].every(Number.isFinite) || Math.hypot(direction.x, direction.y, direction.z) === 0) return `${name} has no usable place or direction.`;
  if (placed.some((v) => Math.abs(v) > FURTHEST_MM)) return `${name} is too far out to measure.`;
  return { atMm: { x: position.x + 0, y: position.y + 0, z: position.z + elevationMm }, direction: { x: direction.x + 0, y: direction.y + 0, z: direction.z + 0 } };
}

/** Use the same outward direction as route_run. A flex chord need not follow its end tangent. */
function runPose(elements: ModelState["elements"], { elementId, port }: ConnectorEnd): ConnectorPose | string {
  const run = elements[elementId];
  if (!isLiveElement(run) || (run.kind !== "run_segment" && run.kind !== "run_fitting")) return `${elementId} isn't a run segment or fitting in this model.`;
  if (run.id !== elementId || typeof port !== "string" || !port) return `Give a named port on ${elementId}.`;
  if (run.kind === "run_segment") {
    if (run.flex) return `${elementId} is flexible. Its end direction isn't checked.`;
    // Both endpoints determine the outward direction. Check them before
    // segmentPort subtracts coordinates, which would coerce null to zero.
    if (!run.links || ![run.start, run.end].every((p) => p && [p.x, p.y, p.z].every(Number.isFinite))) {
      return `${elementId} has incomplete end geometry.`;
    }
  } else {
    if (!isReadonlyArray(run.ports)) return `${elementId} has no usable ports.`;
    let matched = false;
    for (const candidate of run.ports) {
      if (!candidate) return `${elementId} has an incomplete port.`;
      if (candidate.id !== port) continue;
      if (matched) return `${elementId} has more than one port named "${port}".`;
      matched = true;
    }
  }
  const level = elements[run.levelId];
  if (!isLiveElement(level) || level.kind !== "level" || !Number.isFinite(level.elevationMm)) return `${elementId}'s level is missing or has no height.`;
  const found = portInfo(elements, { elementId: run.id, port });
  if (!found) return `${elementId} has no port "${port}".`;
  return checkedPose(found, level.elevationMm, `Port "${port}" on ${elementId}`);
}

/**
 * Does one named connector land on another? Both are read where the model has
 * them: turn, mount, height and level. Too close to a limit to say, a part,
 * connector or level that isn't there, or a connector that can't be worked out
 * is `unknown` with the reason and never a pass. `reviewNativeSubsystem`
 * measures its joints the same way, and also checks service, size and the saved
 * join, which this doesn't.
 */
export function connectorFit(model: Pick<ModelState, "elements">, spec: ConnectorFitSpec): ConnectorFit {
  const { toleranceMm, toleranceDeg } = spec;
  if (!(Number.isFinite(toleranceMm) && toleranceMm > 0 && Number.isFinite(toleranceDeg) && toleranceDeg > 0 && toleranceDeg < 180)) return { result: "unknown", reason: "Give a distance above 0 and an angle between 0 and 180 degrees." };
  if (spec.from.elementId === spec.to.elementId) return { result: "unknown", reason: "Give two different elements." };
  const from = poseOf(model.elements, spec.from);
  const to = spec.to.kind === "run_end" ? runPose(model.elements, spec.to) : poseOf(model.elements, spec.to);
  if (typeof from === "string") return { result: "unknown", reason: from };
  if (typeof to === "string") return { result: "unknown", reason: to };
  const gap = connectorGap(from, to, spec.facing), read = { offByMm: rounded(gap.offByMm, 3), turnedDeg: rounded(gap.turnedDeg, 4), from, to };
  if (gap.offByMm > toleranceMm + READ_TO.mm || gap.turnedDeg > toleranceDeg + READ_TO.deg) return { result: "fail", ...read };
  if (gap.offByMm <= toleranceMm - READ_TO.mm && gap.turnedDeg <= toleranceDeg - READ_TO.deg) return { result: "pass", ...read };
  return { result: "unknown", ...read, reason: "Too close to the limit to say." };
}
