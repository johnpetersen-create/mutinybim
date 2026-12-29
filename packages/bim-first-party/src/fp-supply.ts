import { nativeStudyMarker } from "./fp-study-marker";
import { z } from "zod";
import { anchorTargetOf, loadAnchorOf, copyPlainData, canonicalJson, elementsOfKind, isLiveElement, isReadonlyArray, loadPointAt, partTypeDefinitionSchema, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";

type Model = Pick<ModelState, "elements" | "connections">;
export interface FpSupply {
  staticPsi: number;
  residualPsi: number;
  residualGpm: number;
  source: string;
}

const key = "fp.study.supply";
const markerId = (systemId: string) => "fp-supply-" + systemId;

function markerType(): PartTypeDefinition {
  return {
    familyName: "FP synthetic study", typeName: "Supply reference", category: "generic",
    source: { kind: "script", key, version: "1" },
    typeParams: [], typeValues: {}, connectors: [], tagFields: ["mark"],
    geometry: [{ kind: "cylinder", center: [0,0,0], axis: "z", radius: 10, height: 1 }],
    symbol: [{ kind: "circle", center: [0,0], radius: 10 }],
    instanceParams: [
      { name: "fp_supply_system", label: "Wet system ID", kind: "text", required: true },
      { name: "fp_supply_entry", label: "Entry segment ID", kind: "text", required: true },
      { name: "fp_supply_source", label: "Study source", kind: "text", required: true },
      { name: "fp_static_psi", label: "Static pressure", kind: "number", unit: "psi", required: true },
      { name: "fp_residual_psi", label: "Residual pressure", kind: "number", unit: "psi", required: true },
      { name: "fp_residual_gpm", label: "Residual flow", kind: "number", unit: "gpm", required: true },
    ],
  };
}

function entryOf({ elements }: Model, systemId: string, open = true) {
  const sys = elements[systemId];
  if (!isLiveElement(sys) || sys.id !== systemId || sys.kind !== "mep_system" ||
      sys.systemKind !== "fire_protection_wet" || sys.domain !== "pipe" || !sys.entryId)
    throw Error("SUPPLY_SYSTEM Expected a wet system with a recorded entry");
  const entry = elements[sys.entryId];
  if (!isLiveElement(entry) || entry.id !== sys.entryId || entry.kind !== "run_segment" ||
      entry.systemId !== sys.id || entry.domain !== "pipe" || (open && (entry.links.start !== undefined || loadPointAt(elements,entry.id,"start") !== null)) ||
      ![entry.start.x, entry.start.y, entry.start.z].every(Number.isFinite))
    throw Error("SUPPLY_ENTRY Expected a live open upstream pipe");
  const level = elements[entry.levelId];
  if (!isLiveElement(level) || level.kind !== "level" || level.id !== entry.levelId || !Number.isFinite(level.elevationMm))
    throw Error("SUPPLY_ENTRY Missing entry level");
  return { entry, level };
}

const abnormal = (value: number) => value !== 0 && Math.abs(value) < 2 ** -1022;

function checked(staticPsi: unknown, residualPsi: unknown, residualGpm: unknown, source: unknown): FpSupply {
  if (typeof source !== "string" || !source.trim() || source.trim() !== source ||
      source.length > 200 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/u.test(source))
    throw Error("SUPPLY_SOURCE Expected a single-line study reference");
  if (typeof staticPsi !== "number" || typeof residualPsi !== "number" || typeof residualGpm !== "number" ||
      !Number.isFinite(staticPsi) || !Number.isFinite(residualPsi) || !Number.isFinite(residualGpm) ||
      !(staticPsi > residualPsi && residualPsi >= 0 && residualGpm > 0))
    throw Error("SUPPLY_POINTS Expected falling pressure and positive residual flow");
  if ([staticPsi,residualPsi,residualGpm,staticPsi-residualPsi].some(abnormal))
    throw Error("SUPPLY_RANGE Abnormal pressure or flow point");
  return { staticPsi, residualPsi, residualGpm, source };
}

// The reference is deliberately portless. A native reverse link can be present
// even when the marker itself claims it has no connections.
function requireUnwired(model: Model, systemId: string, entryId: string) {
  const id = markerId(systemId);
  const marker = (other: string | undefined | null) => other === id || other === id + "-type";
  const invalid = () => { throw Error("SUPPLY_BINDING Unexpected connection at " + id + " or entry " + entryId); };
  const connections = model.connections;
  if (!isReadonlyArray(model.connections)) throw Error("SUPPLY_BINDING Complete connections required");
  for (const c of connections) {
    if (!c?.a || !c.b) invalid();
    for (const endpoint of [c.a,c.b]) {
      if (!endpoint.elementId || !endpoint.end || marker(endpoint.elementId) || endpoint.elementId === entryId)
        invalid();
    }
  }
  const checkPort = (ref: {elementId:string;port:string} | undefined) => {
    if (ref && (marker(ref.elementId) || (ref.elementId === entryId && ref.port === "start"))) invalid();
  };
  for (const e of elementsOfKind(model.elements, "part","run_segment","run_fitting","service_link","mep_system","load_point")) {
    if (!isLiveElement(e)) continue;
    if (e.kind === "load_point") {
      if (marker(anchorTargetOf(loadAnchorOf(e))) || marker(e.attachedPartId)) invalid();
      checkPort(e.joinedTo);
    } else if (e.kind === "service_link") {
      if (marker(e.source.elementId) || e.members.some(m => marker(m.elementId)) || e.realizedBy?.some(marker)) invalid();
    } else if (e.kind === "run_fitting") {
      if (marker(e.host?.segmentId)) invalid();
      for (const p of e.ports) checkPort(p.link);
    } else if (e.kind === "mep_system") {
      if (marker(e.entryId) || (e.id !== systemId && e.entryId === entryId)) invalid();
    } else {
      for (const p of Object.values(e.links ?? {})) checkPort(p);
      if (e.kind === "run_segment") {
        if (e.branches.some(marker)) invalid();
      } else if (e.feeds?.some(marker) || Object.values(e.served ?? {}).some(marker) || marker(e.supportedRunId)) invalid();
    }
  }
}

export const supplySchema = z.strictObject({
  staticPsi:z.number(), residualPsi:z.number(), residualGpm:z.number(), source:z.string(),
});

// A generic study marker has no pipe ports. It must never add flow or occupy the system entry.
export function fpSupplyCommand(model: Model, systemId: string, input: FpSupply) {
  const { entry, level } = entryOf(model, systemId);
  if (model.elements[markerId(systemId)] || model.elements[markerId(systemId) + "-type"])
    throw Error("SUPPLY_BINDING Supply marker ID already in use");
  requireUnwired(model,systemId,entry.id);
  const data = copyPlainData(input, () => { throw Error("SUPPLY_POINTS Expected plain supply input"); });
  const parsed = supplySchema.safeParse(data);
  if (!parsed.success) throw Error("SUPPLY_POINTS Expected exactly two pressure points and a source");
  const { staticPsi, residualPsi, residualGpm, source } = parsed.data;
  const p = checked(staticPsi,residualPsi,residualGpm,source);
  const partId = markerId(systemId);
  return {
    type: "place_part" as const, partId, typeId: partId + "-type", partType: markerType(),
    mark: "FP supply", levelId: level.id, position: { x: entry.start.x, y: entry.start.y },
    offsetMm: entry.start.z,
    values: {
      fp_supply_system: systemId, fp_supply_entry: entry.id, fp_supply_source: p.source,
      fp_static_psi: p.staticPsi, fp_residual_psi: p.residualPsi, fp_residual_gpm: p.residualGpm,
    },
  };
}

const expected = markerType();
const names = expected.instanceParams.map(p => p.name);
const reserved = (name: string) => names.includes(name) || name.startsWith("fp_supply_");

// Treat malformed or ambiguous study records as errors, even if an edited ID
// would otherwise cause the reader to report that no study was authored.
function supplyOf(model: Model, systemId: string) {
  const e = model.elements;
  if (!isReadonlyArray(model.connections)) throw Error("SUPPLY_BINDING Complete connections required");
  const types = new Set<string>();
  const markers = new Set<string>();
  for (const t of elementsOfKind(e, "part_type")) {
    if (!isLiveElement(t)) continue;
    const d = t.definition;
    if (!t.id.startsWith("fp-supply-") && !(d.source.kind === "script" && d.source.key === key) &&
        ![...d.instanceParams, ...d.typeParams].some(f => reserved(f.name)) &&
        !Object.keys(d.typeValues).some(reserved)) continue;
    if (t !== e[t.id] || !partTypeDefinitionSchema.safeParse(d).success || d.category !== "generic" || d.connectors.length ||
        d.familyName !== expected.familyName || d.typeName !== expected.typeName ||
        canonicalJson(d.source) !== canonicalJson(expected.source))
      throw Error("SUPPLY_TYPE Invalid supply marker definition");
    if (d.typeParams.length || Object.keys(d.typeValues).length || d.instanceParams.length !== names.length ||
        expected.instanceParams.some(f => {
          const field = d.instanceParams.find(p => p.name === f.name);
          return !field || canonicalJson(field) !== canonicalJson(f);
        })) throw Error("SUPPLY_FIELD Invalid supply parameter definitions");
    types.add(t.id);
  }
  for (const part of elementsOfKind(e, "part")) {
    if (!isLiveElement(part)) continue;
    if (!part.id.startsWith("fp-supply-") && !part.typeId.startsWith("fp-supply-") &&
        !types.has(part.typeId) && !Object.keys(part.values).some(reserved)) continue;
    const target = part.values?.fp_supply_system;
    if (typeof target !== "string" || !target || part !== e[part.id] ||
        part.id !== markerId(target) || part.typeId !== part.id + "-type" || markers.has(target))
      throw Error("SUPPLY_BINDING Ambiguous or misidentified supply marker");
    if (!types.has(part.typeId)) throw Error("SUPPLY_TYPE Missing supply marker type");
    if (Object.keys(part.values).length !== names.length || names.some(n => !Object.hasOwn(part.values, n)))
      throw Error("SUPPLY_FIELD Expected exactly the declared supply fields");
    if (!nativeStudyMarker(part)) {
      // Preserve specific point/range errors for malformed numerical inputs.
      const v = part.values;
      checked(v.fp_static_psi, v.fp_residual_psi, v.fp_residual_gpm, v.fp_supply_source);
      throw Error("SUPPLY_BINDING Expected a disconnected native supply marker");
    }
    // Keep foreign marker identity checks, but entry occupancy belongs to its own wet system.
    const { entry } = entryOf(model, target, target === systemId);
    if (part.values.fp_supply_entry !== entry.id)
      throw Error("SUPPLY_BINDING Supply entry does not match its system");
    markers.add(target);
  }
  if (types.size !== markers.size) throw Error("SUPPLY_BINDING Orphaned supply type");
  const id = markerId(systemId);
  if (!markers.has(systemId)) {
    if (e[id] || e[id + "-type"]) throw Error("SUPPLY_BINDING Inactive or invalid supply marker");
    return null;
  }
  const part = e[id];
  const { entry, level } = entryOf(model, systemId);
  if (part?.kind !== "part" || part.levelId !== level.id || part.values.fp_supply_entry !== entry.id ||
      ![part.position.x, part.position.y, part.offsetMm].every(Number.isFinite) ||
      !(Math.hypot(part.position.x - entry.start.x, part.position.y - entry.start.y,
        part.offsetMm - entry.start.z) <= 0.001))
    throw Error("SUPPLY_BINDING Invalid supply marker at entry " + entry.id);
  requireUnwired(model, systemId, entry.id);
  const v = part.values;
  return { id, systemId, entryId: entry.id, version: part.version ?? null,
    typeId: part.typeId, typeVersion: e[part.typeId]?.version ?? null,
    ...checked(v.fp_static_psi, v.fp_residual_psi, v.fp_residual_gpm, v.fp_supply_source) };
}

export function evaluateFpSupply(model: Model, systemId: string, totalGpm: number, entryPsi: number) {
  const points = supplyOf(model, systemId);
  if (!points) return null;
  if (!Number.isFinite(totalGpm) || totalGpm < 0 || !Number.isFinite(entryPsi) || entryPsi < 0)
    throw Error("SUPPLY_DEMAND Invalid demand");
  if (abnormal(totalGpm) || abnormal(entryPsi)) throw Error("SUPPLY_RANGE Abnormal demand");
  const base = { ...points, totalGpm, entryPsi, exponent: 1.852 };
  if (totalGpm > points.residualGpm)
    return { ...base, status: "above_range" as const, availablePsi: null, marginPsi: null };
  // Pressure drop interpolation at the pipe entry. Anchor both endpoints exactly.
  const fraction = (totalGpm / points.residualGpm) ** base.exponent;
  if (totalGpm > 0 && fraction < 2 ** -1022)
    throw Error("SUPPLY_RANGE Abnormal interpolation fraction");
  const span = points.staticPsi - points.residualPsi;
  // Near residual flow, subtracting the full drop from static can reverse the
  // sign of a small margin. Compute the remaining fraction from the flow gap.
  const nearResidual = fraction > 0.5;
  const weight = nearResidual ?
    -Math.expm1(base.exponent * Math.log1p((totalGpm - points.residualGpm) / points.residualGpm)) :
    fraction;
  const delta = span * weight;
  if (totalGpm > 0 && totalGpm < points.residualGpm && !(delta >= 2 ** -1022))
    throw Error("SUPPLY_RANGE Abnormal pressure increment");
  const availablePsi = nearResidual ? points.residualPsi + delta : points.staticPsi - delta;
  const marginPsi = availablePsi - entryPsi;
  if (!Number.isFinite(marginPsi) || abnormal(marginPsi) || !(availablePsi >= points.residualPsi && availablePsi <= points.staticPsi))
    throw Error("SUPPLY_RANGE Abnormal interpolated pressure");
  return { ...base, status: "evaluated" as const, availablePsi, marginPsi };
}

/** Keep curve interpolation distinct from a margin with incomplete loss coverage.
 * The input points are authored at the current modeled entry; they are not
 * independently verified field measurements. An omitted tee is not zero K.
 */
export function supplyMarginCoverage(
  curve: NonNullable<ReturnType<typeof evaluateFpSupply>>,
  junctions: readonly { id: string; loss: string }[],
) {
  const omittedTeeIds = junctions.filter(j => j.loss !== "tee losses included").map(j => j.id).sort();
  return {
    ...curve,
    marginPsi: omittedTeeIds.length ? null : curve.marginPsi,
    modeledMarginPsi: curve.marginPsi,
    marginBasis: omittedTeeIds.length ? "modeled_losses_only_tee_losses_omitted" as const : "all_supported_losses_modeled" as const,
    omittedTeeIds,
  };
}
