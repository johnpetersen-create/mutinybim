import { activeClassRegistry, asRevision, classSolidsOf, hasClassSolids, landImport, listDisciplines, withUpgradePolicy, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { exportIfc, type IfcExportOptions, type IfcExportReport } from "./export";
import { GeometryReader, importIfc, schemaEntity } from "./import";
import { readStep, type ReadEntity, type StepFile, type StepToken } from "./read";
import { isInstantiableEntity } from "./schema-ifc4x3";

/**
 * Clean Export score harness (P0): measures export-side IFC fidelity on any
 * MutinyBIM model in pure TypeScript (no Python/wasm), pairing STEP product
 * inspection with MutinyBIM's own round-trip import (`importIfc` + `landImport`).
 *
 * Every finding names its kind, IFC entity, STEP handle, GlobalId and source
 * element id where known, so counts serve both as a CI ratchet and a worklist.
 */

export type IfcScoreFindingKind =
  | "bodiless_silent"
  | "bodiless_warned"
  | "unplaced_product"
  | "boxed_steel_member"
  | "broken_circuit";

export interface IfcScoreFinding {
  readonly kind: IfcScoreFindingKind;
  readonly entity: string;
  readonly stepId?: number;
  readonly globalId?: string;
  readonly elementId?: string;
  readonly detail: string;
}

export interface IfcKindCount {
  readonly kind: string;
  readonly source: number;
  readonly roundTrip: number;
  readonly diff: number;
}

export interface IfcExportScore {
  readonly counts: {
    readonly bodilessSilent: number;
    readonly bodilessWarned: number;
    readonly unplaced: number;
    readonly boxedSteel: number;
    readonly brokenCircuits: number;
    readonly exportWarnings: number;
    readonly converted: number;
    readonly stayLinked: number;
    readonly dropped: number;
  };
  readonly bodilessSilentByEntity: Readonly<Record<string, number>>;
  readonly findings: readonly IfcScoreFinding[];
  readonly byKind: Readonly<Record<string, IfcKindCount>>;
  readonly roundTripNotes: readonly string[];
  readonly exportReport: IfcExportReport;
}

export interface ScoreIfcExportOptions {
  readonly project: IfcExportOptions["project"];
  readonly timeStamp?: string;
  readonly disciplines?: readonly string[];
}

/** All disciplines registered in the active kernel pack set (built-in plus any installed add-on). */
function defaultDisciplines(): readonly string[] {
  return listDisciplines().map((d) => d.id);
}

/** Structural/logical IFC products that legitimately carry no body of their own. */
const NON_BODY_CONTAINERS: ReadonlySet<string> = new Set([
  "IfcSite",
  "IfcBuilding",
  "IfcBuildingStorey",
  "IfcGrid",
  "IfcDistributionPort",
  "IfcOpeningElement",
  "IfcVirtualElement",
  "IfcElementAssembly",
]);

function str(t: StepToken | undefined): string | null {
  return t?.kind === "string" ? t.value : null;
}

function enumOf(t: StepToken | undefined): string | null {
  return t?.kind === "enum" ? t.value.toUpperCase() : null;
}

function refIds(t: StepToken | undefined): number[] {
  if (!t) return [];
  if (t.kind === "ref") return [t.id];
  if (t.kind === "list") return t.items.flatMap((i) => (i.kind === "ref" ? [i.id] : []));
  return [];
}

/**
 * An IfcRoof decomposed into one ROOF slab has its physical representation on
 * that slab. Confirm the placement chain and real Body items before crediting it.
 * A missing part, duplicate aggregate or empty shape remains a failed export.
 */
export function representedRoofAssemblies(step: StepFile): ReadonlySet<number> {
  const seen = new Set<number>();
  const complete = new Set<number>();
  const geo = new GeometryReader(step, 1);
  for (const rel of step.entities.values()) {
    if (rel.type !== "IFCRELAGGREGATES") continue;
    const roof = geo.entity(rel.args[4]);
    if (roof?.type !== "IFCROOF" || roof.args[6]?.kind !== "null") continue;
    if (seen.has(roof.id)) {
      complete.delete(roof.id);
      continue;
    }
    seen.add(roof.id);
    const parts = rel.args[5];
    if (parts?.kind !== "list" || parts.items.length !== 1) continue;
    const slab = geo.entity(parts.items[0]);
    if (slab?.type !== "IFCSLAB" || enumOf(slab.args[8]) !== "ROOF") continue;
    const ownerPlace = geo.entity(roof.args[5]);
    const place = geo.entity(slab.args[5]);
    if (!ownerPlace || !place || geo.entity(place.args[0]) !== ownerPlace || !geo.readsLocalPlacement(slab.args[5])) continue;
    const items = geo.bodyItems(slab.args[6]);
    if (items.length > 0 && items.every((item) => geo.readsPolygonalExtrusion(item))) complete.add(roof.id);
  }
  return complete;
}

/**
 * The exporter places flights relative to the stair and draws all treads
 * once in the parent's Body. Confirm each stated tread against a distinct
 * solid in that body. A parent id or an overall bounding box isn't evidence.
 */
export function representedStairFlights(step: StepFile): ReadonlySet<number> {
  const geo = new GeometryReader(step, 1);
  const seen = new Set<number>();
  const hosts = new Map<number, ReadEntity>();
  for (const rel of step.entities.values()) {
    if (rel.type !== "IFCRELAGGREGATES") continue;
    const owner = geo.entity(rel.args[4]);
    for (const id of refIds(rel.args[5])) {
      if (!seen.has(id) && owner?.type === "IFCSTAIR" && step.entities.get(id)?.type === "IFCSTAIRFLIGHT") hosts.set(id, owner);
      else hosts.delete(id);
      seen.add(id);
    }
  }
  const complete = new Set<number>();
  const bodies = new Map<number, ReturnType<GeometryReader["readShape"]>>();
  for (const [id, owner] of hosts) {
    const flight = step.entities.get(id);
    if (!flight || flight.args[6]?.kind !== "null") continue;
    const place = geo.entity(flight.args[5]);
    if (!place || geo.entity(place.args[0]) !== geo.entity(owner.args[5]) || !geo.readsLocalPlacement(flight.args[5]) || !geo.readsLocalPlacement(owner.args[5])) continue;
    const count = flight.args[9];
    const risers = flight.args[8];
    const height = flight.args[10];
    const depth = flight.args[11];
    if (count?.kind !== "number" || !Number.isInteger(count.value) || count.value < 1 || risers?.kind !== "number" || risers.value !== count.value + 1 ||
      height?.kind !== "number" || !(height.value > 0) || depth?.kind !== "number" || !(depth.value > 0)) continue;
    let body = bodies.get(owner.id);
    if (!body) {
      body = geo.readShape(owner.args[6], geo.placement(owner.args[5]));
      bodies.set(owner.id, body);
    }
    if (body.unread || body.extrusions.length < count.value) continue;
    const { o, x, y } = geo.placement(flight.args[5]);
    const found = new Set<number>();
    for (const { base, along, holes } of body.extrusions) {
      if (holes?.length || along.z <= 0 || along.x !== 0 || along.y !== 0) continue;
      // STEP polylines repeat the first point to close the loop.
      if (base.length !== 4 && !(base.length === 5 && base[0]?.x === base[4]?.x && base[0]?.y === base[4]?.y && base[0]?.z === base[4]?.z)) continue;
      const points = base.map(p => ({
        run: (p.x - o.x) * x.x + (p.y - o.y) * x.y,
        side: (p.x - o.x) * y.x + (p.y - o.y) * y.y,
        top: p.z + along.z - o.z,
      }));
      const n = Math.round(Math.min(...points.map(p => p.run)) / depth.value);
      if (n < 0 || n >= count.value) continue;
      const half = Math.abs(points[0]?.side ?? 0);
      // STEP writes lengths and directions to finite precision. Coordinates here are mm.
      const near = (a: number, b: number): boolean => Math.abs(a - b) < 0.01;
      if (half > 0.01 && [n, n + 1].every(i => [-half, half].every(side => points.some(p =>
        near(p.run, i * depth.value) && near(p.side, side) && near(p.top, (n + 1) * height.value))))) found.add(n);
    }
    if (found.size === count.value) complete.add(id);
  }
  return complete;
}

function activeCountsByKind(model: ModelState): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const el of Object.values(model.elements)) {
    if ("deleted" in el && (el as { readonly deleted?: boolean }).deleted) continue;
    counts[el.kind] = (counts[el.kind] ?? 0) + 1;
  }
  return counts;
}

/** True for a Body made of one literal rectangular extrusion, not an assembled profile. */
function isSingleRectangularBody(step: StepFile, product: ReadEntity): boolean {
  const repId = product.args[6]?.kind === "ref" ? product.args[6].id : null;
  if (repId === null) return false;
  const pds = step.entities.get(repId);
  if (!pds) return false;
  let sawExtrusion = false;
  for (const srId of refIds(pds.args[2])) {
    const sr = step.entities.get(srId);
    if (!sr || str(sr.args[1]) !== "Body") continue;
    for (const itemId of refIds(sr.args[3])) {
      const item = step.entities.get(itemId);
      if (!item || item.type !== "IFCEXTRUDEDAREASOLID") return false;
      const profId = item.args[0]?.kind === "ref" ? item.args[0].id : null;
      const prof = profId !== null ? step.entities.get(profId) : undefined;
      if (sawExtrusion || !prof || prof.type !== "IFCRECTANGLEPROFILEDEF") return false;
      sawExtrusion = true;
    }
  }
  return sawExtrusion;
}

function floorMmOf(model: ModelState, el: BimElement): number {
  const levelId = "levelId" in el && typeof el.levelId === "string" ? el.levelId : undefined;
  const lvl = levelId ? model.elements[levelId] : undefined;
  return lvl?.kind === "level" ? lvl.elevationMm : 0;
}

/**
 * True when an active pack's `kernel.class_solids` provider gives `el` an
 * assembled multi-block or mesh solid (for example a 3-block wide-flange steel
 * beam or column, or any add-on's multi-piece member profile), so exporting a
 * single `IfcRectangleProfileDef` box drops that geometry.
 */
function expectsAssembledSolid(model: ModelState, el: BimElement | undefined): boolean {
  if (!el || !hasClassSolids()) return false;
  const parts = classSolidsOf(el, { elements: model.elements, floorMm: floorMmOf(model, el) }, activeClassRegistry());
  if (!parts) return false;
  let blocks = 0;
  for (const part of parts) {
    if (part.shape.form === "mesh") return true;
    blocks += part.shape.form === "prisms" ? part.shape.blocks.length : 1;
    if (blocks > 1) return true;
  }
  return false;
}

function warningsBySource(report: IfcExportReport) {
  const body = new Set<string>();
  const runInsulation = new Set<string>();
  const fittingInsulation = new Set<string>();
  for (const warning of report.warnings) {
    // Use the longest exact exported record ID before a diagnostic delimiter. IDs may
    // themselves include colons, and a mention elsewhere in the message is not attribution.
    let sourceId: string | undefined;
    let reason = "";
    for (let at = warning.indexOf(": "); at !== -1; at = warning.indexOf(": ", at + 2)) {
      const candidate = warning.slice(0, at);
      if (!Object.hasOwn(report.globalIds, candidate)) continue;
      sourceId = candidate;
      reason = warning.slice(at + 2);
    }
    if (!sourceId) continue;
    if (reason.startsWith("its insulation is in the file with its thickness but no shape:")) {
      runInsulation.add(sourceId);
    } else if (reason.startsWith("its fitting insulation is in the file with its thickness but no shape:")) {
      fittingInsulation.add(sourceId);
    } else if (/\b(?:has no body in the file|written without a shape|written without a body)\b/.test(reason)) {
      body.add(sourceId);
    }
  }
  return { body, runInsulation, fittingInsulation };
}

function coveringHosts(step: StepFile, elementIds: ReadonlyMap<string, string>): ReadonlyMap<number, string> {
  const hostByCovering = new Map<number, string>();
  for (const rel of step.entities.values()) {
    if (rel.type !== "IFCRELCOVERSBLDGELEMENTS" || rel.args[4]?.kind !== "ref") continue;
    const hostGuid = str(step.entities.get(rel.args[4].id)?.args[0]);
    const hostId = hostGuid ? elementIds.get(hostGuid) : undefined;
    if (hostId) for (const covering of refIds(rel.args[5])) hostByCovering.set(covering, hostId);
  }
  return hostByCovering;
}

/** Export `model` to IFC, audit STEP products and round-trip it through MutinyBIM's importer. */
export function scoreIfcExport(model: ModelState, opts: ScoreIfcExportOptions): IfcExportScore {
  const exported = exportIfc({
    model,
    project: opts.project,
    timeStamp: opts.timeStamp ?? "2026-12-10T00:00:00Z",
  });
  const step = readStep(exported.text);
  const guidToElementId = new Map<string, string>();
  for (const [elementId, globalId] of Object.entries(exported.report.globalIds)) {
    guidToElementId.set(globalId, elementId);
  }

  const warnings = warningsBySource(exported.report);
  const hostByCovering = coveringHosts(step, guidToElementId);
  const roofBodies = representedRoofAssemblies(step);
  const stairBodies = representedStairFlights(step);
  const findings: IfcScoreFinding[] = [];
  const bodilessSilentByEntity: Record<string, number> = {};
  let bodilessSilent = 0;
  let bodilessWarned = 0;
  let unplaced = 0;
  let boxedSteel = 0;

  for (const e of step.entities.values()) {
    const entity = schemaEntity(e.type);
    if (NON_BODY_CONTAINERS.has(entity)) continue;
    if (entity !== "IfcSpace" && (entity.endsWith("Type") || !isInstantiableEntity(entity))) continue;
    const globalId = str(e.args[0]) ?? undefined;
    const insulation = entity === "IfcCovering" && enumOf(e.args[8]) === "INSULATION";
    const elementId = insulation ? hostByCovering.get(e.id) : globalId ? guidToElementId.get(globalId) : undefined;
    const srcEl = elementId ? model.elements[elementId] : undefined;
    // A planned (unplaced-by-design) part intentionally has no placement or body yet.
    if (srcEl?.kind === "part" && srcEl.planned) continue;

    if (e.args[5]?.kind !== "ref") {
      unplaced++;
      findings.push({
        kind: "unplaced_product",
        entity,
        stepId: e.id,
        ...(globalId ? { globalId } : {}),
        ...(elementId ? { elementId } : {}),
        detail: `${entity} #${e.id} has no ObjectPlacement`,
      });
    }

    if (e.args[6]?.kind !== "ref" && !roofBodies.has(e.id) && !stairBodies.has(e.id)) {
      const warned = elementId !== undefined && (insulation
        ? (srcEl?.kind === "run_segment" && warnings.runInsulation.has(elementId)) ||
          (srcEl?.kind === "run_fitting" && warnings.fittingInsulation.has(elementId))
        : warnings.body.has(elementId));
      if (warned) {
        bodilessWarned++;
        findings.push({
          kind: "bodiless_warned",
          entity,
          stepId: e.id,
          ...(globalId ? { globalId } : {}),
          ...(elementId ? { elementId } : {}),
          detail: `${entity} #${e.id} has no Representation (warned in export report)`,
        });
      } else {
        bodilessSilent++;
        bodilessSilentByEntity[entity] = (bodilessSilentByEntity[entity] ?? 0) + 1;
        findings.push({
          kind: "bodiless_silent",
          entity,
          stepId: e.id,
          ...(globalId ? { globalId } : {}),
          ...(elementId ? { elementId } : {}),
          detail: `${entity} #${e.id} has no Representation and no export warning`,
        });
      }
      continue;
    }

    if ((entity === "IfcBeam" || entity === "IfcColumn") && expectsAssembledSolid(model, srcEl) && isSingleRectangularBody(step, e)) {
      boxedSteel++;
      findings.push({
        kind: "boxed_steel_member",
        entity,
        stepId: e.id,
        ...(globalId ? { globalId } : {}),
        ...(elementId ? { elementId } : {}),
        detail: `${entity} #${e.id} exports as a solid IfcRectangleProfileDef box`,
      });
    }
  }

  const empty: ModelState = {
    modelId: `${model.modelId}-roundtrip`,
    revision: asRevision(0),
    elements: {},
    connections: [],
    settings: model.settings,
  };
  const { plan, landed } = withUpgradePolicy(() => true, () => {
    const p = importIfc(exported.text, {
      model: empty,
      referenceId: "ref-score",
      sourceKey: "score-rt",
      sourceId: "score-rt",
      label: "Score Round-Trip",
      disciplines: opts.disciplines ?? defaultDisciplines(),
    });
    return { plan: p, landed: landImport(empty, p.records) };
  });

  const convertedLinkGids = new Set<string>();
  for (const el of Object.values(landed.model.elements)) {
    if (el.kind !== "service_link") continue;
    const prov = Reflect.get(el, "provenance") as { readonly ifcGlobalId?: string } | undefined;
    if (prov?.ifcGlobalId) convertedLinkGids.add(prov.ifcGlobalId);
  }

  let brokenCircuits = 0;
  for (const el of Object.values(model.elements)) {
    if ("deleted" in el && (el as { readonly deleted?: boolean }).deleted) continue;
    if (el.kind !== "service_link") continue;
    const globalId = exported.report.globalIds[el.id];
    if (!globalId || !convertedLinkGids.has(globalId)) {
      brokenCircuits++;
      findings.push({
        kind: "broken_circuit",
        entity: "IfcDistributionCircuit",
        ...(globalId ? { globalId } : {}),
        elementId: el.id,
        detail: `service_link ${el.id} did not round-trip through importIfc`,
      });
    }
  }

  const srcKinds = activeCountsByKind(model);
  const rtKinds = activeCountsByKind(landed.model);
  const byKind: Record<string, IfcKindCount> = {};
  for (const kind of [...new Set([...Object.keys(srcKinds), ...Object.keys(rtKinds)])].sort()) {
    const source = srcKinds[kind] ?? 0;
    const roundTrip = rtKinds[kind] ?? 0;
    byKind[kind] = { kind, source, roundTrip, diff: roundTrip - source };
  }

  return {
    counts: {
      bodilessSilent,
      bodilessWarned,
      unplaced,
      boxedSteel,
      brokenCircuits,
      exportWarnings: exported.report.warnings.length,
      converted: plan.report.converted,
      stayLinked: plan.report.stayLinked,
      dropped: landed.dropped.length,
    },
    bodilessSilentByEntity,
    findings,
    byKind,
    roundTripNotes: plan.report.notes,
    exportReport: exported.report,
  };
}
