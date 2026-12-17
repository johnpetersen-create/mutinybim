import { builtinPartType, resolveConnectors, type ModelState } from "@permitzip/bim-kernel";
import { type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { handoffSource, handoffValue, savedHandoff, type HandoffSnapshot, type HandoffSourcePin, type HandoffSourceReceipt, type HandoffValue } from "./handoff-evidence";

type Role = "pv_string" | "inverter" | "storage" | "generator" | "transfer" | "grid" | "load";
type Mode = "normal" | "backup" | "island";
type Side = "ac" | "dc";
export interface PowerScenarioDevice {
  readonly id: string;
  readonly role: Role;
  readonly source: HandoffSourcePin;
  readonly partId?: string;
  readonly ports: readonly { readonly id: string; readonly side: Side; readonly direction: "input" | "output" | "both"; readonly nativeConnector?: string }[];
  readonly continuousPower?: Measure;
  readonly usableStorage?: Measure;
  readonly roof?: { readonly id: string; readonly moduleArea: Measure; readonly conditions: string; readonly source: HandoffSourcePin };
}
export interface PowerScenarioConnection {
  readonly id: string;
  readonly from: { readonly device: string; readonly port: string };
  readonly to: { readonly device: string; readonly port: string };
  readonly activeIn: readonly Mode[];
  readonly source: HandoffSourcePin;
}
export interface PowerScenarioSpec {
  readonly expected?: HandoffSnapshot;
  readonly devices: readonly PowerScenarioDevice[];
  readonly connections: readonly PowerScenarioConnection[];
  readonly energy?: { readonly name: string; readonly year: number; readonly source: HandoffSourcePin;
    readonly months: readonly { readonly month: number; readonly production?: Measure; readonly consumption?: Measure }[] };
}
export interface PowerScenarioReport {
  readonly schema: "onsite-power-scenario/1";
  readonly purpose: "scenario_evidence_only";
  readonly snapshot: HandoffSnapshot;
  readonly devices: readonly {
    readonly id: string; readonly role: Role; readonly partId: string | null; readonly partState: "read" | "missing" | "reference_only"; readonly source: HandoffSourceReceipt;
    readonly ports: readonly { readonly id: string; readonly side: Side; readonly direction: "input" | "output" | "both"; readonly native: "read" | "missing" | "not_claimed" }[];
    readonly continuousPower: HandoffValue<"power_real"> | null; readonly usableStorage: HandoffValue<"energy"> | null;
    readonly roof: { readonly id: string; readonly moduleArea: HandoffValue<"area"> | null; readonly conditions: string; readonly source: HandoffSourceReceipt } | null;
    readonly unresolved: readonly string[];
  }[];
  readonly connections: readonly (Omit<PowerScenarioConnection, "source"> & {
    readonly source: HandoffSourceReceipt; readonly state: "referenced" | "unresolved"; readonly unresolved: readonly string[];
  })[];
  readonly modes: readonly { readonly mode: Mode; readonly referencedConnectionIds: readonly string[]; readonly unresolvedConnectionIds: readonly string[] }[];
  readonly energy: {
    readonly name: string; readonly year: number; readonly source: HandoffSourceReceipt; readonly purpose: "supplied_assumptions";
    readonly months: readonly { readonly month: number; readonly production: HandoffValue<"energy"> | null; readonly consumption: HandoffValue<"energy"> | null }[];
    readonly missingProductionMonths: readonly number[]; readonly missingConsumptionMonths: readonly number[];
  } | null;
}

const ROLES = new Set<Role>(["pv_string", "inverter", "storage", "generator", "transfer", "grid", "load"]);
const MODES = ["normal", "backup", "island"] as const;
const unique = (ids: readonly string[]) => ids.every((id) => id.trim()) && new Set(ids).size === ids.length;
const positive = <K extends "power_real" | "energy" | "area">(value: HandoffValue<K> | undefined): HandoffValue<K> | null => value && value.value >= 0 ? value : null;

function nativePortIds(model: ModelState, id: string | undefined): Set<string> | null {
  const record = id ? model.elements[id] : undefined;
  if (record?.kind !== "part" || record.planned !== undefined) return null;
  const saved = model.elements[record.typeId];
  const definition = saved?.kind === "part_type" ? saved.definition : builtinPartType(record.typeId)?.definition;
  return definition ? new Set(resolveConnectors(definition, record.values).filter((port) => port.domain === "electrical").map((port) => port.id)) : null;
}

/** Interface evidence only, not a simulator, wiring model, safety check or commissioning record. */
export function powerScenario(ctx: ScriptContext, input: PowerScenarioSpec): PowerScenarioReport {
  if (!input.devices.length || input.devices.length > 12 || input.connections.length > 24 ||
    !unique(input.devices.map((d) => d.id)) || !unique(input.connections.map((c) => c.id))) {
    throw new ScriptRunError("Give at most 12 named devices and 24 named connections, without duplicate IDs.");
  }
  if (input.energy && (!Number.isInteger(input.energy.year) || input.energy.year < 1900 || input.energy.year > 2200 || !input.energy.name.trim()
    || input.energy.months.length > 12 || new Set(input.energy.months.map((m) => m.month)).size !== input.energy.months.length
    || input.energy.months.some((m) => !Number.isInteger(m.month) || m.month < 1 || m.month > 12))) {
    throw new ScriptRunError("Give the energy assumptions a scenario name, a calendar year and unique month numbers from 1 to 12.");
  }
  return savedHandoff(ctx, "electrical.powerScenario", input.expected, (model) => {
    const devices = input.devices.map((item) => {
      if (!ROLES.has(item.role) || item.ports.length > 4 || !unique(item.ports.map((p) => p.id))) {
        throw new ScriptRunError(`Give "${item.id}" a device role and at most four unique port names.`);
      }
      const source = handoffSource(model, item.source);
      const native = nativePortIds(model, item.partId);
      const partState = item.partId ? native ? "read" as const : "missing" as const : "reference_only" as const;
      const ports = item.ports.map((p) => {
        if (!(p.side === "dc" || p.side === "ac") || !["input", "output", "both"].includes(p.direction)) {
          throw new ScriptRunError(`Name AC or DC and the connection direction for ${item.id}.${p.id}.`);
        }
        return { id: p.id, side: p.side, direction: p.direction, native: p.nativeConnector && native
          ? native.has(p.nativeConnector) ? "read" as const : "missing" as const
          : p.nativeConnector ? "missing" as const : "not_claimed" as const };
      });
      const continuousPower = source.status === "pinned" ? positive(handoffValue(item.continuousPower, "power_real", "kW")) : null;
      const usableStorage = source.status === "pinned" && item.role === "storage" ? positive(handoffValue(item.usableStorage, "energy", "kWh")) : null;
      const roofSource = item.roof ? handoffSource(model, item.roof.source) : null;
      const roofKind: string | undefined = item.roof ? model.elements[item.roof.id]?.kind : undefined;
      const roof = item.roof && roofSource ? {
        id: item.roof.id, conditions: item.roof.conditions,
        moduleArea: roofSource.status === "pinned" && roofKind === "architecture.roof" ? positive(handoffValue(item.roof.moduleArea, "area", "m2")) : null,
        source: roofSource,
      } : null;
      const unresolved: string[] = [];
      if (source.status !== "pinned") unresolved.push("No matching saved interface source.");
      if (partState === "missing" || ports.some((p) => p.native === "missing")) unresolved.push("A named native part or port could not be read.");
      if (item.role === "inverter" && (!ports.some((p) => p.side === "dc") || !ports.some((p) => p.side === "ac"))) unresolved.push("Name both the AC and DC interfaces of the inverter.");
      if (item.role === "storage" && (!(continuousPower && continuousPower.value > 0) || !(usableStorage && usableStorage.value > 0))) unresolved.push("Provide the battery's continuous power and usable stored energy separately.");
      if (item.continuousPower !== undefined && !continuousPower) unresolved.push("No matching typed real-power value was read.");
      if (item.role === "pv_string" && (!roof?.moduleArea || !(roof.moduleArea.value > 0) || !roof.conditions.trim())) unresolved.push("Read the modeled roof and pin the module area and installation conditions.");
      return { id: item.id, role: item.role, partId: item.partId ?? null, partState, source, ports, continuousPower, usableStorage, roof, unresolved };
    });
    const byId = new Map(devices.map((d) => [d.id, d]));
    const connections = input.connections.map((c) => {
      if (!c.activeIn.length || new Set(c.activeIn).size !== c.activeIn.length || c.activeIn.some((m) => !MODES.includes(m))) {
        throw new ScriptRunError(`List distinct declared operating modes for "${c.id}".`);
      }
      const from = byId.get(c.from.device), to = byId.get(c.to.device);
      const output = from?.ports.find((p) => p.id === c.from.port), receiving = to?.ports.find((p) => p.id === c.to.port);
      const source = handoffSource(model, c.source);
      const unresolved: string[] = [];
      if (!output || !receiving || from === to) unresolved.push("Name two distinct device ports.");
      if (output && receiving && (output.side !== receiving.side || output.direction === "input" || receiving.direction === "output")) {
        unresolved.push("The declared AC/DC sides or directions do not match.");
      }
      if (output && receiving && (from?.role === "pv_string" && output.side !== "dc" || from?.role === "generator" && output.side !== "ac")) {
        unresolved.push("This source role does not match the declared AC/DC side.");
      }
      if ([from?.role, to?.role].includes("grid") && c.activeIn.includes("island")) unresolved.push("Review the grid connection listed during island operation.");
      if (output?.native === "missing" || receiving?.native === "missing" || from?.partState === "missing" || to?.partState === "missing"
        || source.status !== "pinned" || from?.source.status !== "pinned" || to?.source.status !== "pinned") {
        unresolved.push("The connection needs matching pins and any named native connectors.");
      }
      return { ...c, source, state: unresolved.length ? "unresolved" as const : "referenced" as const, unresolved };
    });
    const modes = MODES.map((mode) => ({ mode,
      referencedConnectionIds: connections.filter((c) => c.activeIn.includes(mode) && c.state === "referenced").map((c) => c.id),
      unresolvedConnectionIds: connections.filter((c) => c.activeIn.includes(mode) && c.state === "unresolved").map((c) => c.id),
    }));
    const energySource = input.energy ? handoffSource(model, input.energy.source) : null;
    const energy = input.energy && energySource ? (() => {
      const { name, year, months } = input.energy;
      const byMonth = new Map(months.map((m) => [m.month, m]));
      const evidence = Array.from({ length: 12 }, (_, i) => {
        const month = i + 1, saved = energySource.status === "pinned" ? byMonth.get(month) : undefined;
        return { month, production: positive(handoffValue(saved?.production, "energy", "kWh")), consumption: positive(handoffValue(saved?.consumption, "energy", "kWh")) };
      });
      return { name, year, source: energySource, purpose: "supplied_assumptions" as const, months: evidence,
        missingProductionMonths: evidence.filter((m) => !m.production).map((m) => m.month),
        missingConsumptionMonths: evidence.filter((m) => !m.consumption).map((m) => m.month) };
    })() : null;
    return { schema: "onsite-power-scenario/1", purpose: "scenario_evidence_only", snapshot: { modelId: model.modelId, revision: model.revision }, devices, connections, modes, energy };
  });
}
