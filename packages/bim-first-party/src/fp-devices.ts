import { fpDeviceService, type FpDeviceKind } from "@permitzip/bim-library";
import { elementsOfKind, type ModelState } from "@permitzip/bim-kernel";

export interface FpDevice {
  id: string; systemId: string; levelId: string; runId: string;
  kind: FpDeviceKind;
  kGpmSqrtPsi: number | null; minPsi: number | null;
}
const positive = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
const service = (s: string) => s === "fire_protection_wet" || s === "fire_protection_dry";

export function readFpDevices(model: Pick<ModelState, "elements">, systemId: string): FpDevice[] {
  const e = model.elements;
  const sys = e[systemId];
  if (sys?.kind !== "mep_system" || sys.domain !== "pipe" || ("deleted" in sys && sys.deleted) || !service(sys.systemKind)) throw Error("Expected FP system");
  // Validate the other direction too: a run's stored link to a device cannot
  // silently disappear from the inventory because the device lost its backlink.
  for (const run of [...elementsOfKind(e, "run_segment"), ...elementsOfKind(e, "run_fitting")]) {
    if (run.domain !== "pipe" || run.systemId !== sys.id) continue;
    const links = run.kind === "run_fitting" ? run.ports.map(p => [p.id,p.link] as const)
      : [["start",run.links.start],["end",run.links.end]] as const;
    for (const [port,link] of links) {
      if (link?.port !== "inlet") continue;
      const p = e[link.elementId];
      if (!p) throw Error("Missing linked FP inlet record " + link.elementId);
      if (p.kind !== "part") continue; // not a declared device link
      if (p.planned || ("deleted" in p && p.deleted)) throw Error("Inactive linked FP device " + p.id);
      if (p.links?.inlet?.elementId !== run.id || p.links.inlet.port !== port)
        throw Error("Nonreciprocal linked FP device " + p.id);
    }
  }
  const rows: FpDevice[] = [];
  for (const p of elementsOfKind(e, "part")) {
    const ref = p.links?.inlet;
    if (!ref) continue;
    const run = e[ref.elementId];
    if ((run?.kind !== "run_segment" && run?.kind !== "run_fitting") || run.domain !== "pipe" || run.systemId !== sys.id) continue;
    if (p.planned || ("deleted" in p && p.deleted) || ("deleted" in run && run.deleted)) throw Error("Inactive outlet or run");
    const back = run.kind === "run_fitting" ? run.ports.find(port => port.id === ref.port)?.link
      : ref.port === "start" || ref.port === "end" ? run.links[ref.port] : undefined;
    if (back?.elementId !== p.id || back.port !== "inlet") throw Error("Nonreciprocal linked FP device " + p.id);
    const type = e[p.typeId];
    if (type?.kind !== "part_type" || ("deleted" in type && type.deleted)) throw Error("Missing or deleted type");
    const d = type.definition;
    const v = d.typeValues;
    const kind = v.fp_device_kind;
    if (fpDeviceService(d) !== sys.systemKind ||
        (kind !== "sprinkler" && kind !== "suppression"))
      throw Error("Incompatible linked FP device " + p.id);
    const declared = (name: string, unit: string) => {
      const fields = d.typeParams.filter(f => f.name === name);
      const hasValue = Object.hasOwn(v, name);
      if (d.instanceParams.some(f => f.name === name) || Object.hasOwn(p.values,name))
        throw Error("Conflicting FP parameter " + p.id + ": " + name);
      if (fields.length === 0 && !hasValue) return null; // genuinely omitted, not malformed
      const field = fields[0];
      if (fields.length !== 1 || !field || field.formula || !hasValue ||
          (unit ? field.kind !== "number" || field.unit !== unit : field.kind !== "text"))
        throw Error("Malformed FP parameter " + p.id + ": " + name);
      const value = v[name];
      if (unit && positive(value) === null)
        throw Error("Invalid FP rating " + p.id + ": " + name);
      return value;
    };
    if (declared("fp_device_kind","") !== kind)
      throw Error("Missing FP device kind " + p.id);
    rows.push({ id: p.id, levelId: p.levelId, systemId: sys.id, runId: run.id, kind,
      kGpmSqrtPsi: positive(declared("fp_k_gpm_sqrt_psi","gpm/psi^0.5")),
      minPsi: positive(declared("fp_min_psi","psi")) });
  }
  return rows.sort((a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}
