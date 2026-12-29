import { connectorFit, levelElevationOf, partConnector, partHosting, planHeadingDeg, resolvedPartSolids, worldConnector, type ConnectorFacing, type ModelState, type PartHosting, type PartHostingMode, type PartInstance, type PartTypeElement, type RouteEndpoint } from "@permitzip/bim-kernel";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onWorking } from "./working";

/**
 * Reads of a placed part in model terms: where it stands (its base height
 * above its level included) and where each of its connectors is and faces.
 * The connector read is the kernel's own (`partConnector`, what `route_run`
 * reads for a `to`/`from` on a part), so a route built from it meets the
 * connector exactly: the part's rotation, mount and parameter values are
 * already applied. Lengths are measures; directions are unit vectors on the
 * model's axes; headings are degrees counter-clockwise from east.
 */

const mmOf = (v: number): Measure => measure("length", Math.round(v * 1000) / 1000, "mm");

/** A placed part's placement, as `parts.placement` reads it. */
export interface PartPlacementRead {
  readonly id: string;
  readonly typeId: string;
  readonly mark: string;
  readonly levelId: string;
  /** The level's elevation above project zero. */
  readonly levelElevation: Measure;
  /** Insertion point in plan, model coordinates. */
  readonly x: Measure;
  readonly y: Measure;
  /** Height of its base above its level (`equipment.place`'s `height`; the part's `offsetMm`). */
  readonly base: Measure;
  /** Its base above project zero (the level's elevation plus `base`). */
  readonly baseElevation: Measure;
  /** Turn about the vertical, degrees counter-clockwise from east. */
  readonly rotationDeg: number;
}

/** A plan point, as route points take it. */
export interface PlanPointRead {
  readonly x: Measure;
  readonly y: Measure;
}

/** One connector of a placed part in model terms, as `parts.connectorAt` reads it. */
export interface PartConnectorRead {
  readonly partId: string;
  readonly connectorId: string;
  readonly label: string;
  readonly domain: string;
  readonly systemKind: string;
  readonly levelId: string;
  /** The connector's centre in plan, model coordinates. */
  readonly x: Measure;
  readonly y: Measure;
  /** Height above the part's level: what a route's `height` (and a point's) takes. */
  readonly z: Measure;
  /** Above project zero (the level's elevation plus `z`). */
  readonly elevation: Measure;
  /** Unit vector out of the part, on the model's axes. */
  readonly direction: { readonly x: number; readonly y: number; readonly z: number };
  /** Plan heading of `direction`, degrees counter-clockwise from east; null when it faces straight up or down. */
  readonly headingDeg: number | null;
  readonly size: { readonly shape: "round"; readonly diameter: Measure } | { readonly shape: "rect"; readonly width: Measure; readonly height: Measure } | { readonly shape: "none" };
  /**
   * A rectangular opening's width direction as the part is placed (its mount and rotation applied): a unit vector on
   * the model's axes, square to `direction`. Null for a round opening, one with no shape, or a type that declares none.
   */
  readonly widthAxis: { readonly x: number; readonly y: number; readonly z: number } | null;
  /** The run end or fitting it is joined to, or null when it is open. */
  readonly joinedTo: { readonly elementId: string; readonly port: string } | null;
  /** The part it belongs to. */
  readonly part: PartPlacementRead;
  /**
   * A plan point `distance` out along the connector's facing and `left` to the left of it (negative: right), for route
   * points square to the part. A connector facing straight up or down uses the part's own +X (its rotation) instead.
   */
  ahead(distance: Measure, left?: Measure): PlanPointRead;
}

function placedPart(model: ModelState, partId: string, helper: string): { part: PartInstance; type: PartTypeElement } {
  const el = model.elements[partId];
  if (!el) throw new ScriptRunError(`${helper}: there is no element ${partId} in this model (or in what the script reads; add "part" and "part_type" to reads.kinds).`);
  if (el.kind !== "part") throw new ScriptRunError(`${helper}: ${partId} is a ${el.kind}, not a placed part.`);
  if (el.planned !== undefined) throw new ScriptRunError(`${helper}: ${el.mark || partId} isn't placed yet, so it has no position; place it first.`);
  const type = model.elements[el.typeId];
  if (type?.kind !== "part_type") throw new ScriptRunError(`${helper}: ${el.mark || partId}'s part type ${el.typeId} isn't in what the script reads; add "part_type" to reads.kinds.`);
  return { part: el, type };
}

function placementRead(model: ModelState, part: PartInstance): PartPlacementRead {
  const level = levelElevationOf(model.elements, part.levelId);
  return {
    id: part.id,
    typeId: part.typeId,
    mark: part.mark,
    levelId: part.levelId,
    levelElevation: mmOf(level),
    x: mmOf(part.position.x),
    y: mmOf(part.position.y),
    base: mmOf(part.offsetMm),
    baseElevation: mmOf(level + part.offsetMm),
    rotationDeg: part.rotationDeg,
  };
}

/** `parts.placement`: where a placed part stands, its base height above its level included. */
export function partPlacement(ctx: ScriptContext, partId: string): PartPlacementRead {
  return onWorking(ctx, "parts.placement", (model) => placementRead(model, placedPart(model, partId, "parts.placement").part));
}

/** One resolved solid feature of a placed part in its local frame (`parts.solids`). */
export interface PartSolidRead {
  readonly id: string;
  readonly name: string;
  readonly material?: string;
  readonly assessed: boolean;
  readonly reason?: string;
  readonly length?: Measure;
  readonly width?: Measure;
  readonly thickness?: Measure;
  readonly size?: { readonly x: Measure; readonly y: Measure; readonly z: Measure };
  readonly center?: { readonly x: Measure; readonly y: Measure; readonly z: Measure };
  readonly faceAreaM2?: number;
  readonly volumeM3?: number;
}

/** Pairwise interior overlap between two assessed axis-aligned solids in the same part's local frame. */
export interface PartSolidOverlapRead {
  readonly a: string;
  readonly b: string;
  readonly overlap: { readonly x: Measure; readonly y: Measure; readonly z: Measure };
}

/** Grouped area and volume totals across assessed rectangular solids sharing one thickness. */
export interface PartSolidThicknessTotalRead {
  readonly thickness: Measure;
  readonly count: number;
  readonly areaM2: number;
  readonly volumeM3: number;
}

/** Geometry-backed solid breakdown of a placed part in its local frame (`parts.solids`). */
export interface PartSolidsRead {
  readonly partId: string;
  readonly typeId: string;
  readonly mark: string;
  readonly rotationDeg: number;
  readonly solids: readonly PartSolidRead[];
  readonly unassessed: readonly PartSolidRead[];
  readonly overlaps: readonly PartSolidOverlapRead[];
  readonly byThickness: readonly PartSolidThicknessTotalRead[];
  readonly envelope: { readonly x: Measure; readonly y: Measure; readonly z: Measure } | null;
}

/**
 * `parts.solids`: exact local-frame dimensions of a placed part's resolved
 * rectangular join solids (never copied from stored parameters or conservative
 * bounds), pairwise interior overlaps, and grouped stock-area totals by
 * thickness. Invariant under world rotation.
 */
export function partSolids(ctx: ScriptContext, partId: string): PartSolidsRead {
  return onWorking(ctx, "parts.solids", (model) => {
    const { part, type } = placedPart(model, partId, "parts.solids");
    const r = resolvedPartSolids(type.definition, part.values);
    const mapSolid = (s: (typeof r.solids)[number]): PartSolidRead => ({
      id: s.id,
      name: s.name,
      ...(s.material ? { material: s.material } : {}),
      assessed: s.assessed,
      ...(s.reason ? { reason: s.reason } : {}),
      ...(s.dimensionsMm ? { length: mmOf(s.dimensionsMm[0]), width: mmOf(s.dimensionsMm[1]), thickness: mmOf(s.dimensionsMm[2]) } : {}),
      ...(s.sizeMm ? { size: { x: mmOf(s.sizeMm[0]), y: mmOf(s.sizeMm[1]), z: mmOf(s.sizeMm[2]) } } : {}),
      ...(s.centerMm ? { center: { x: mmOf(s.centerMm[0]), y: mmOf(s.centerMm[1]), z: mmOf(s.centerMm[2]) } } : {}),
      ...(s.faceAreaM2 !== undefined ? { faceAreaM2: s.faceAreaM2 } : {}),
      ...(s.volumeM3 !== undefined ? { volumeM3: s.volumeM3 } : {}),
    });
    return {
      partId: part.id,
      typeId: part.typeId,
      mark: part.mark,
      rotationDeg: part.rotationDeg,
      solids: r.solids.map(mapSolid),
      unassessed: r.unassessed.map(mapSolid),
      overlaps: r.overlaps.map((o) => ({ a: o.a, b: o.b, overlap: { x: mmOf(o.overlapMm[0]), y: mmOf(o.overlapMm[1]), z: mmOf(o.overlapMm[2]) } })),
      byThickness: r.byThickness.map((g) => ({ thickness: mmOf(g.thicknessMm), count: g.count, areaM2: g.areaM2, volumeM3: g.volumeM3 })),
      envelope: r.envelopeMm ? { x: mmOf(r.envelopeMm.size[0]), y: mmOf(r.envelopeMm.size[1]), z: mmOf(r.envelopeMm.size[2]) } : null,
    };
  });
}

/** What a part type mounts on, as `parts.hosting` reads it. */
export interface PartHostingRead {
  /** The first known mode from the type, library or category. Null if none applies. */
  readonly mode: PartHostingMode | null;
  /** "type": the saved type says so. "library": the built-in has no known saved mode and the library says so today. "category": what its category usually does. */
  readonly from: PartHosting["from"] | null;
  /** The saved type's own value as stored, known here or not. Null when it is blank. */
  readonly saved: string | null;
}

/** `parts.hosting`: what the type mounts on as drawn. The ceiling check also accounts for each instance's mount. */
export function partHostingRead(ctx: ScriptContext, typeId: string): PartHostingRead {
  return onWorking(ctx, "parts.hosting", (model) => {
    const type = model.elements[typeId];
    if (type?.kind !== "part_type") throw new ScriptRunError(`parts.hosting: there is no part type ${typeId} in this model`);
    const answer = partHosting(typeId, type.definition);
    return { mode: answer?.mode ?? null, from: answer?.from ?? null, saved: type.definition.hosting ?? null };
  });
}

/** `parts.connectorAt`: one connector of a placed part, where it is and which way it faces, in model terms. */
export function partConnectorAt(ctx: ScriptContext, partId: string, connectorId: string): PartConnectorRead {
  return onWorking(ctx, "parts.connectorAt", (model) => {
    const { part, type } = placedPart(model, partId, "parts.connectorAt");
    const w = partConnector(part, type, connectorId);
    if (!w) {
      const ids = type.definition.connectors.map((c) => c.id);
      throw new ScriptRunError(`parts.connectorAt: ${part.mark || partId} has no connector "${connectorId}"; its connectors are ${ids.length > 0 ? ids.map((id) => `"${id}"`).join(", ") : "none"}.`);
    }
    const level = levelElevationOf(model.elements, part.levelId);
    const c = w.connector;
    const plan = Math.hypot(w.direction.x, w.direction.y);
    const heading = planHeadingDeg(w.direction);
    const headingDeg = heading === null ? null : (Math.round(heading * 1e6) / 1e6) % 360;
    const a = (part.rotationDeg * Math.PI) / 180;
    const fwd = heading === null ? { x: Math.cos(a), y: Math.sin(a) } : { x: w.direction.x / plan, y: w.direction.y / plan };
    const size: PartConnectorRead["size"] =
      c.shape === "round" && c.diameter !== undefined ? { shape: "round", diameter: mmOf(c.diameter) }
        : c.shape === "rect" && c.width !== undefined && c.height !== undefined ? { shape: "rect", width: mmOf(c.width), height: mmOf(c.height) }
          : { shape: "none" };
    const declared = c.shape === "rect" ? type.definition.connectors.find((d) => d.id === connectorId)?.widthAxis : undefined;
    const across = declared ? worldConnector(part, { ...c, direction: declared }).direction : null;
    const link = part.links?.[connectorId];
    const at = { x: w.position.x, y: w.position.y };
    return {
      partId: part.id,
      connectorId: c.id,
      label: c.label,
      domain: c.domain,
      systemKind: c.systemKind,
      levelId: part.levelId,
      x: mmOf(at.x),
      y: mmOf(at.y),
      z: mmOf(w.position.z),
      elevation: mmOf(level + w.position.z),
      direction: { x: w.direction.x, y: w.direction.y, z: w.direction.z },
      headingDeg,
      size,
      widthAxis: across ? { x: across.x + 0, y: across.y + 0, z: across.z + 0 } : null,
      joinedTo: link ? { elementId: link.elementId, port: link.port } : null,
      part: placementRead(model, part),
      ahead(distance: Measure, left?: Measure): PlanPointRead {
        const d = measureIn(distance, "mm");
        const l = left ? measureIn(left, "mm") : 0;
        if (!Number.isFinite(d) || !Number.isFinite(l)) throw new ScriptRunError("parts.connectorAt(...).ahead: distance and left must be finite lengths.");
        return { x: mmOf(at.x + d * fwd.x - l * fwd.y), y: mmOf(at.y + d * fwd.y + l * fwd.x) };
      },
    };
  });
}

/** A connector on a placed part. `placed.connector("supply")` gives one. */
export interface ConnectorOnPart {
  readonly partId: string;
  readonly connectorId: string;
}

/** Two connectors and how close counts, for `parts.connectorFit`. */
export interface ConnectorFitInput {
  readonly from: ConnectorOnPart;
  /** A second placed connector, or a rigid segment end or fitting port from routes.atRunEnd. */
  readonly to: ConnectorOnPart | Extract<RouteEndpoint, { kind: "run_end" }>;
  /** `opposed`: they face each other, as joined ports do. `same`: they face the same way, as a plug's mouth and the opening it comes out through do. */
  readonly facing: ConnectorFacing;
  readonly within: Measure;
  readonly withinDeg: number;
}

/** Where a connector is and the way it faces, on the model's axes. */
export interface ConnectorPoseRead {
  readonly x: Measure;
  readonly y: Measure;
  /** Above project zero. */
  readonly elevation: Measure;
  readonly direction: { readonly x: number; readonly y: number; readonly z: number };
}

/** `unknown` always has a `reason`. It has no measurements when something isn't there to measure. */
export interface ConnectorFitRead {
  readonly result: "pass" | "fail" | "unknown";
  readonly reason?: string;
  readonly offBy?: Measure;
  readonly turnedDeg?: number;
  readonly from?: ConnectorPoseRead;
  readonly to?: ConnectorPoseRead;
}

const CONNECTOR_FIT_OPTIONS = knownOptionKeys<ConnectorFitInput>({ from: true, to: true, facing: true, within: true, withinDeg: true });

/** `parts.connectorFit`: does one named connector land on another and face the right way? The kernel's rule (`connectorFit`), so a sheet and a script agree. */
export function partConnectorFit(ctx: ScriptContext, input: ConnectorFitInput): ConnectorFitRead {
  assertKnownOptions(input, CONNECTOR_FIT_OPTIONS, "parts.connectorFit");
  const { from, to, facing, within, withinDeg } = input;
  if (facing !== "same" && facing !== "opposed") throw new ScriptRunError('parts.connectorFit: facing is "same" or "opposed".');
  // A route end must identify itself. Do not reinterpret an incomplete or
  // mixed reference as another placed connector just because its IDs fit.
  if (!from || !to || typeof from !== "object" || typeof to !== "object" ||
    ("partId" in to ? "kind" in to && to.kind !== "part" : to.kind !== "run_end")) {
    return { result: "unknown", reason: "Give a placed connector and another connector or routes.atRunEnd." };
  }
  // Runtime scripts need not have been type-checked. Reject malformed measures before conversion can coerce their values.
  if (typeof within !== "object" || within === null || within.kind !== "length" || !Number.isFinite(within.value)) {
    return { result: "unknown", reason: "Give a finite length for the distance tolerance." };
  }
  return onWorking(ctx, "parts.connectorFit", (model) => {
    const fit = connectorFit(model, {
      from: { elementId: from.partId, port: from.connectorId },
      to: "partId" in to ? { elementId: to.partId, port: to.connectorId } : to,
      facing, toleranceMm: measureIn(within, "mm"), toleranceDeg: withinDeg,
    });
    if (!("offByMm" in fit)) return fit;
    const pose = ({ atMm, direction }: typeof fit.from): ConnectorPoseRead => ({ x: mmOf(atMm.x), y: mmOf(atMm.y), elevation: mmOf(atMm.z), direction });
    return { result: fit.result, ...(fit.reason ? { reason: fit.reason } : {}), offBy: mmOf(fit.offByMm), turnedDeg: fit.turnedDeg, from: pose(fit.from), to: pose(fit.to) };
  });
}
