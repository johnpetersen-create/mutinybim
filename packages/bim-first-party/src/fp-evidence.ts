import { specOfSize, pipeRow, type ModelState } from "@permitzip/bim-kernel";
import { wetSection, type Edge, type Pipe, type solveWet } from "./fp-tree";

interface Datum { id: string; field: string; value: number | string; unit: string; origin: string }

export function auditWet(model: ModelState, systemId: string, edges: Edge[], solved: ReturnType<typeof solveWet>,
    pipes: Pipe[]) {
  const inputs: Datum[] = [];
  const recorded = new Set<string>();
  const record = (id: string, field: string, value: number, unit: string, origin: string) => {
    const key = JSON.stringify([id,field]);
    if (recorded.has(key)) return;
    recorded.add(key);
    inputs.push({ id,field,value,unit,origin });
  };
  const system = model.elements[systemId];
  if (system?.kind !== "mep_system") throw Error("No hydraulic system");
  const products = pipes.map(p => {
    const r = model.elements[p.id];
    if (r?.kind !== "run_segment") throw Error("Unknown run " + p.id);
    const size = r.size;
    if (size.shape !== "pipe") throw Error("Expected pipe " + p.id);
    const product = specOfSize(size);
    const row = pipeRow(size);
    if (!product || !row ||
        product.materialId !== (size.materialId ?? size.material) ||
        (size.spec !== undefined && product.spec !== size.spec) ||
        !(Math.abs(row.nominalIn * 25.4 - size.nominalMm) <= 1e-6))
      throw Error("No exact pipe product for " + p.id);
    // A listed bore is not evidence that a product carries pressure water.
    // This registry check does not assert a sprinkler listing or pressure rating.
    if (!product.services.includes("water")) throw Error("Pipe product is not listed for water service " + p.id);
    return { runId:p.id,version:r.version ?? null,material:size.material,
      materialId:size.materialId ?? size.material, explicitSpec:size.spec ?? null,
      nominalMm:size.nominalMm,resolvedSpec:product.spec,productId:product.id,standard:product.standard,
      productC:product.hazenWilliamsC,listedBoreMm:row.idMm };
  });
  for (const p of pipes) {
    record(p.id,"c",p.c,"1","system.design.pipe.hazenC");
    record(p.id,"lengthFt",p.lengthFt,"ft","segmentLength3");
    record(p.id,"riseFt",p.riseFt,"ft","end.z - start.z");
    record(p.id,"insideIn",p.insideIn,"in","pipeDims");
  }
  const cumulative: { frictionPsi: number; staticPsi: number; minorPsi?: number }[] = [];
  let maxFlowErrorGpm = 0, maxPressureErrorPsi = 0;
  let maxFlowErrorRelative = 0, maxPressureErrorRelative = 0, maxHeadDeficitRelative = 0;
  const relative = (a: number, b: number) => a === b ? 0 : Math.abs(a-b) / Math.max(Math.abs(a),Math.abs(b));
  const flowCheck = (a: number, b: number) => {
    maxFlowErrorGpm = Math.max(maxFlowErrorGpm,Math.abs(a-b));
    maxFlowErrorRelative = Math.max(maxFlowErrorRelative,relative(a,b));
  };
  const pressureCheck = (a: number, b: number) => {
    maxPressureErrorPsi = Math.max(maxPressureErrorPsi,Math.abs(a-b));
    maxPressureErrorRelative = Math.max(maxPressureErrorRelative,relative(a,b));
  };
  const sections = edges.map((e,i) => {
    const row = wetSection(solved.rows, i);
    const parent = cumulative[e.parent];
    const minor = (parent?.minorPsi ?? 0) + (row.minorPsi ?? 0);
    const sums = {
      ...(parent?.minorPsi !== undefined || row.minorPsi !== undefined ? { minorPsi:minor } : {}),
      frictionPsi: (parent?.frictionPsi ?? 0) + row.frictionPsi,
      staticPsi: (parent?.staticPsi ?? 0) + row.staticPsi,
    };
    cumulative.push(sums);
    const velocityFps = 0.4085 * row.flowGpm / e.insideIn ** 2;
    if (!Number.isFinite(velocityFps) || velocityFps <= 0) throw Error("Velocity out of range on " + e.id);
    if (![row.flowGpm,row.inletPsi,row.outletPsi].every(x => Number.isFinite(x) && x > 0))
      throw Error("Invalid solved pressure or flow");
    if (e.children.length) flowCheck(row.flowGpm,e.children.reduce((s,j) => s + wetSection(solved.rows, j).flowGpm,0));
    const loss = sums.frictionPsi + (sums.minorPsi ?? 0) + sums.staticPsi;
    pressureCheck(solved.entryPsi-loss,row.outletPsi);
    return { index:i,parent:e.parent,runId:e.id,fromMm:row.fromMm,toMm:row.toMm,
      lengthFt:e.lengthFt,riseFt:e.riseFt,insideIn:e.insideIn,c:e.c,velocityFps,
      cumulative:sums };
  });
  const outlets = edges.flatMap((e,i) => {
    if (!e.head) return [];
    const h = e.head, row = wetSection(solved.rows, i), sums = wetSection(cumulative, i);
    const part = model.elements[h.id];
    if (part?.kind !== "part") throw Error("Missing outlet " + h.id);
    record(part.typeId,"fp_k_gpm_sqrt_psi",h.k,"gpm/psi^0.5","part_type.typeValues");
    record(part.typeId,"fp_min_psi",h.min,"psi","part_type.typeValues");
    const lossPsi = sums.frictionPsi + (sums.minorPsi ?? 0) + sums.staticPsi;
    const marginPsi = row.outletPsi - h.min;
    pressureCheck(row.outletPsi,(row.flowGpm/h.k)**2);
    maxHeadDeficitRelative = Math.max(maxHeadDeficitRelative,Math.max(0,-marginPsi)/h.min);
    return [{ id:h.id,version:part.version ?? null,typeVersion:model.elements[part.typeId]?.version ?? null,typeId:part.typeId,section:i,minimumPsi:h.min,outletPsi:row.outletPsi,
      flowGpm:row.flowGpm,marginPsi,lossPsi,requiredAtScenarioFlowPsi:h.min+lossPsi }];
  }).sort((a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  flowCheck(solved.totalGpm,outlets.reduce((s,h) => s+h.flowGpm,0));
  const governing = outlets.reduce((m,h) => Math.min(m,h.marginPsi),Infinity);
  const governingRelative = outlets.reduce((m,h) => Math.min(m,Math.abs(h.marginPsi)/h.minimumPsi),Infinity);
  if (!(maxFlowErrorGpm <= 1e-7 && maxPressureErrorPsi <= 1e-7 && Math.abs(governing) <= 1e-7 &&
        maxFlowErrorRelative <= 1e-7 && maxPressureErrorRelative <= 1e-7 &&
        maxHeadDeficitRelative <= 1e-7 && governingRelative <= 1e-7))
    throw Error("Unverified continuity, pressure balance or outlet minimum");
  const criticalPaths = outlets.filter(h => h.marginPsi <= governing + 1e-7 &&
      Math.abs(h.marginPsi)/h.minimumPsi <= 1e-7).map(h => {
    const sectionIds: number[] = [];
    for (let i = h.section; i >= 0; i = wetSection(edges, i).parent) sectionIds.push(i);
    return { headId:h.id,sectionIds:sectionIds.reverse(),...wetSection(cumulative, h.section),
      lossPsi:h.lossPsi,requiredAtScenarioFlowPsi:h.requiredAtScenarioFlowPsi };
  });
  const teeLosses = solved.rows.flatMap((row,section) => {
    const loss = row.teeLoss;
    if (!loss) return [];
    const edge = wetSection(edges,section);
    const marker = model.elements[loss.markerId];
    const tee = model.elements[loss.id];
    if (marker?.kind !== "part" || tee?.kind !== "run_fitting" || !tee.host ||
        edge.tee?.id !== loss.id || edge.tee.role !== loss.role || edge.tee.k !== loss.k ||
        edge.insideIn !== loss.referenceIn || !loss.source.trim())
      throw Error("Invalid tee loss provenance " + loss.id);
    const velocityFps = 0.4085 * row.flowGpm / edge.insideIn ** 2;
    const expected = 0.433 * loss.k * velocityFps ** 2 / (2 * 32.174);
    if (!Number.isFinite(loss.psi) || relative(loss.psi,expected) > 1e-9 ||
        relative(row.minorPsi ?? NaN,(row.fittings ?? []).reduce((sum,f) => sum+f.psi,expected)) > 1e-9)
      throw Error("Invalid tee loss " + loss.id);
    return [{...loss,section,runId:row.runId,flowGpm:row.flowGpm,velocityFps,markerVersion:marker.version ?? null}];
  });
  const fittings = solved.rows.flatMap((row,section) => (row.fittings ?? []).map(loss => {
    const item = model.elements[loss.id];
    if (item?.kind !== "run_fitting" || !item.coefficientOverride ||
        item.coefficientOverride.c !== loss.k || loss.referenceIn !== wetSection(edges,section).insideIn)
      throw Error("Invalid fitting provenance " + loss.id);
    const velocityFps = 0.4085 * row.flowGpm / loss.referenceIn ** 2;
    if (!Number.isFinite(loss.psi) || relative(loss.psi,0.433*loss.k*velocityFps**2/(2*32.174)) > 1e-9)
      throw Error("Invalid fitting loss " + loss.id);
    return { ...loss, section, flowGpm:row.flowGpm, velocityFps, family:item.family, version:item.version ?? null,
      coefficient:{...item.coefficientOverride}, state:item.params?.valve_state ?? null,
      hostStationMm:item.host?.s ?? null, ports:item.ports.map(p => p.id) };
  }));
  return { ...(fittings.length ? { fittings } : {}), ...(teeLosses.length ? { teeLosses } : {}), basis:"wet-tree scenario", methods:{ friction:"Hazen-Williams", staticPsiPerFt:0.433, tiePsi:1e-7, tieRelative:1e-7 },
    inputs, products, sections, outlets, criticalPaths,
    maxFlowErrorGpm,maxPressureErrorPsi,maxFlowErrorRelative,maxPressureErrorRelative,maxHeadDeficitRelative,governingRelative };
}
