import { measure, parameterUnit, type Measure } from "@permitzip/bim-units";
import { canonicalJson } from "../canonical";
import {
  checkParamValue, formatParam, paramNamed, paramUnitBinding, paramValue, partTypeIssues, resolveConnectors, type PartTypeDefinition, type ResolvedConnector,
} from "../parts";
import { linksOf } from "../routing/geometry";
import type { ModelState, ParamValue, PartInstance } from "../types";
import { FormulaError } from "./formula";

const MOVE_TOLERANCE_MM = 0.5;
const DETAIL_MAX = 12;

type Ports = ReadonlyMap<string, ResolvedConnector>;
function resolved(definition: PartTypeDefinition, part: PartInstance): Ports {
  return new Map(resolveConnectors(definition, part.values).map((port) => [port.id, port]));
}

function strandedFromPorts(part: PartInstance, was: Ports, now: Ports): { readonly connectorId: string; readonly reason: string } | null {
  const name = part.mark || part.id;
  for (const connectorId of Object.keys(part.links ?? {})) {
    const a = was.get(connectorId);
    const b = now.get(connectorId);
    if (!b) return { connectorId, reason: `${name} has a run connected to ${a?.label ?? connectorId}, which the new definition removes` };
    if (a && Math.hypot(a.position[0] - b.position[0], a.position[1] - b.position[1], a.position[2] - b.position[2]) > MOVE_TOLERANCE_MM) {
      return { connectorId, reason: `${name} has a run connected to ${b.label}, which the new definition moves` };
    }
    if (a && (a.domain !== b.domain || a.shape !== b.shape)) {
      return { connectorId, reason: `${name} has a run connected to ${b.label}, which the new definition changes from ${a.domain} ${a.shape} to ${b.domain} ${b.shape}` };
    }
  }
  return null;
}

/** The authored replacement's existing native connected-run check. */
export function strandedPartRun(part: PartInstance, before: PartTypeDefinition, after: PartTypeDefinition) {
  return Object.keys(part.links ?? {}).length ? strandedFromPorts(part, resolved(before, part), resolved(after, part)) : null;
}

type ImpactRows<T> = { readonly total: number; readonly rows: readonly T[] };
type ImpactDefault = { readonly id: string; readonly label: string; readonly before: string; readonly after: string };
type ImpactOverride = { readonly id: string; readonly label: string; readonly stored: string; readonly status: "retained" | "no_parameter" | "not_declared" | "now_computed" | "incompatible" };
type Point = { readonly x: Measure; readonly y: Measure; readonly z: Measure };
type ImpactPort = { readonly id: string; readonly label: string; readonly change: "added" | "removed" | "moved" | "changed"; readonly before?: Point; readonly after?: Point; readonly changedFields?: readonly string[] };
type ImpactReference = { readonly id: string; readonly kind: "route" | "served_by" | "feeds"; readonly port?: string; readonly status: "read" | "not_read" | "not_confirmed" };

export type PartReloadImpact = {
  readonly scope: "selected_instance";
  readonly modelId: string;
  readonly revision: number;
  readonly typeId: string;
  readonly partId: string;
} & (
  | { readonly status: "not_checked"; readonly reason: string }
  | {
    readonly status: "review";
    readonly typeVersion: number;
    readonly partVersion: number;
    readonly defaults: ImpactRows<ImpactDefault>;
    readonly overrides: ImpactRows<ImpactOverride>;
    readonly connectors: ImpactRows<ImpactPort> | { readonly notChecked: string };
    readonly references: ImpactRows<ImpactReference>;
    /** The native route guard for this readable instance only, not a save verdict. */
    readonly connectedRun?: { readonly connectorId: string; readonly reason: string };
  }
);

const capped = <T>(all: readonly T[]): ImpactRows<T> => ({ total: all.length, rows: all.slice(0, DETAIL_MAX) });
const clipped = (text: string): string => text.length > 120 ? `${text.slice(0, 119)}…` : text;

function valueText(parameter: ReturnType<typeof paramNamed>, value: string | number | boolean): string {
  if (typeof value !== "number") return clipped(formatParam(parameter, value));
  const unit = parameter?.kind === "length" ? "mm" : parameter?.kind === "angle" ? "deg" : paramUnitBinding(parameter && parameterUnit(parameter))?.unit;
  return unit && unit !== "1" ? `${value} ${unit}` : String(value);
}

function defaultEvidence(def: PartTypeDefinition, name: string): { readonly key: string; readonly text: string } {
  const parameter = paramNamed(def, name);
  if (!parameter) return { key: "missing", text: "not declared" };
  try {
    // These are definition defaults, not inherited JavaScript object members.
    const empty = Object.create(null) as Record<string, ParamValue>;
    const value = parameter.formula
      ? paramValue(def, empty, name)
      : Object.hasOwn(def.typeValues, name) ? def.typeValues[name] : parameter.default;
    return value === undefined ? { key: "no default", text: "no default" } :
      { key: canonicalJson([parameter.kind, paramUnitBinding(parameterUnit(parameter)), value]), text: valueText(parameter, value) };
  } catch (error) {
    if (error instanceof FormulaError) return { key: "not resolved", text: "not resolved" };
    throw error;
  }
}

function defaultsChanged(before: PartTypeDefinition, after: PartTypeDefinition): ImpactDefault[] {
  const names = new Set([...before.typeParams, ...before.instanceParams, ...after.typeParams, ...after.instanceParams].map((p) => p.name));
  return [...names].flatMap((id) => {
    const a = defaultEvidence(before, id);
    const b = defaultEvidence(after, id);
    return a.key === b.key ? [] : [{ id, label: paramNamed(after, id)?.label ?? paramNamed(before, id)?.label ?? id, before: a.text, after: b.text }];
  });
}

function overridesRead(part: PartInstance, before: PartTypeDefinition, after: PartTypeDefinition): ImpactOverride[] {
  return Object.entries(part.values).map(([id, value]) => {
    const a = paramNamed(before, id);
    const b = paramNamed(after, id);
    const au = paramUnitBinding(a && parameterUnit(a));
    const bu = paramUnitBinding(b && parameterUnit(b));
    const differentUnit = a && b && (a.kind !== b.kind || (au?.kind ?? null) !== (bu?.kind ?? null) || (au?.unit ?? a.unit) !== (bu?.unit ?? b.unit));
    const status = !b ? (a ? "no_parameter" : "not_declared") : b.formula ? "now_computed" : differentUnit || checkParamValue(b, value) ? "incompatible" : "retained";
    return { id, label: b?.label ?? a?.label ?? id, stored: valueText(a, value), status };
  });
}

function point(p: ResolvedConnector["position"]): Point {
  return { x: measure("length", p[0], "mm"), y: measure("length", p[1], "mm"), z: measure("length", p[2], "mm") };
}

function portsChanged(was: Ports, now: Ports): ImpactPort[] {
  return [...new Set([...was.keys(), ...now.keys()])].flatMap((id) => {
    const a = was.get(id);
    const b = now.get(id);
    const fields = a && b ? [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((key) => {
      const field = key as keyof ResolvedConnector;
      return canonicalJson(a[field] ?? null) !== canonicalJson(b[field] ?? null);
    }) : undefined;
    if (fields?.length === 0) return [];
    return [{ id, label: b?.label ?? a?.label ?? id, change: !a ? "added" : !b ? "removed" : fields?.includes("position") ? "moved" : "changed",
      ...(a ? { before: point(a.position) } : {}), ...(b ? { after: point(b.position) } : {}), ...(fields ? { changedFields: fields } : {}) }];
  });
}

function referencesOf(model: ModelState, part: PartInstance): ImpactReference[] {
  const out: ImpactReference[] = [];
  for (const [port, ref] of Object.entries(part.links ?? {})) {
    const target = model.elements[ref.elementId];
    const back = target && (target.kind === "run_segment" || target.kind === "run_fitting")
      ? linksOf(target).some(([theirPort, link]) => theirPort === ref.port && link.elementId === part.id && link.port === port)
      : false;
    out.push({ id: ref.elementId, kind: "route", port, status: back ? "read" : target ? "not_confirmed" : "not_read" });
  }
  for (const [port, id] of Object.entries(part.served ?? {})) {
    const target = model.elements[id];
    const back = target?.kind === "service_link" && target.members.some((end) => end.elementId === part.id && end.connector === port);
    out.push({ id, kind: "served_by", port, status: back ? "read" : target ? "not_confirmed" : "not_read" });
  }
  for (const id of part.feeds ?? []) {
    const target = model.elements[id];
    if (target?.kind === "service_link" && target.source.elementId === part.id) out.push({ id, kind: "feeds", port: target.source.port, status: "read" });
    else out.push({ id, kind: "feeds", status: target ? "not_confirmed" : "not_read" });
  }
  return out;
}

/** Local, bounded evidence for one explicitly identified instance of the replaced type. */
export function previewPartReloadImpact(model: ModelState, typeId: string, partId: string, replacement: PartTypeDefinition): PartReloadImpact {
  const base = { scope: "selected_instance", modelId: model.modelId, revision: model.revision, typeId, partId } as const;
  const type = model.elements[typeId];
  const part = model.elements[partId];
  if (type?.kind !== "part_type" || part?.kind !== "part" || part.typeId !== type.id) {
    return { ...base, status: "not_checked", reason: "Read a specific part instance and its matching project type." };
  }
  const issue = partTypeIssues(replacement)[0];
  if (issue) return { ...base, status: "not_checked", reason: issue.message };
  const known = {
    ...base, status: "review", typeVersion: type.version, partVersion: part.version,
    defaults: capped(defaultsChanged(type.definition, replacement)), overrides: capped(overridesRead(part, type.definition, replacement)),
    references: capped(referencesOf(model, part)),
  } as const;
  try {
    const before = resolved(type.definition, part);
    const after = resolved(replacement, part);
    const connectedRun = strandedFromPorts(part, before, after);
    return { ...known, connectors: capped(portsChanged(before, after)), ...(connectedRun ? { connectedRun } : {}) };
  } catch (error) {
    if (error instanceof FormulaError) return { ...known, connectors: { notChecked: error.message } };
    throw error;
  }
}
