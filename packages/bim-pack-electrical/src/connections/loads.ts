import { organizationOf, paramValue, phaseDemolishedOf, resolveConnectors, type BimElement, type PartInstance, type PartTypeElement, connectionTypeOf, partConnectionTypeName, type ServiceLink } from "@permitzip/bim-kernel";
import { electricalLinkDesign } from "../catalog/feeder-types";
import { electricalFieldsOf } from "../catalog/connection-fields";
import { loadClassContinuousByDefault, parseLoadClass, type LoadClassId } from "../catalog/load-classes";
import { distributionOf, electricalConnectorOf, isElectricalCircuitConnector, ratedVoltageOn } from "./systems";
import type { ElectricalRules } from "./rules";

type Elements = Readonly<Record<string, BimElement>>;

/** What a served member contributes, as connected (no demand factor yet), by load class (catalog/load-classes.ts). */

/** Read the active circuit override before falling back to the member.
 * A design stored by the electrical adapter supersedes the legacy payload. */
export function circuitLoadClassOverride(link: ServiceLink | Pick<ServiceLink, "design" | "electrical">): string | null {
  return electricalLinkDesign(link)?.loadClass ?? null;
}

/** One member connector's connected load. */
export interface MemberLoad {
  readonly elementId: string;
  readonly connector: string;
  readonly name: string;
  readonly va: number;
  /** A registered load class id (`loadClasses()`): one of the built-in eight, or one another add-on registers. */
  readonly loadClass: LoadClassId;
  /** Runs 3 hours or more: sized at 125%. From the connection type, connector or part when they say; else the rules' default for the class (lighting only without rules), or the class's own row. */
  readonly continuous: boolean;
  /** Where the class came from, for the explanation trail. */
  readonly classFrom: "circuit" | "connection_type" | "connector" | "part" | "category";
  /** Where the VA came from: the device's connection type, the connector's design load, a load parameter, the motor tables, MCA or FLA x volts, or nothing found. */
  readonly from: "connection_type" | "connector" | "parameter" | "motor_table" | "mca" | "fla" | "none";
  /** A motor rating with no VA source or applicable table. It is not evidence of zero VA. */
  readonly unresolvedMotorHp?: number;
  /** The connection type the load came from ("E.05"), when it did. */
  readonly connectionType?: string;
  /** For a load from the motor tables: the basis and clauses. */
  readonly basis?: { readonly text: string; readonly cite: readonly string[] };
  /** The device is demolished on this renovation: gone once the work is done, so it counts in no total (absent: it stays). */
  readonly demolished?: true;
  /** The part it is mounted on and takes its supply from (`electrical.supply_from_host`): it is on this circuit through that part, not as a member (absent: a member). */
  readonly throughHost?: string;
}

/** Demolished in some phase (the organization's reading of the element's phases): gone once the work is done. */
export function isDemolished(elements: Elements, el: BimElement): boolean {
  return el.phaseDemolished !== undefined && phaseDemolishedOf(organizationOf({ elements, connections: [] }), el) !== null;
}

/** A motor's VA from the code tables (430.248 / 430.250), supplied by the rules; null when the table has no such motor. */
export type MotorLoad = (hp: number, volts: number, poles: number) => { readonly va: number; readonly text: string; readonly cite: readonly string[] } | null;

function typeOf(elements: Elements, part: PartInstance): PartTypeElement | null {
  const t = elements[part.typeId];
  return t?.kind === "part_type" ? t : null;
}

function num(type: PartTypeElement, part: PartInstance, ...names: string[]): number | null {
  for (const n of names) {
    const v = paramValue(type.definition, part.values, n);
    if (typeof v === "number" && Number.isFinite(v)) return v;
  }
  return null;
}

function classFromCategory(type: PartTypeElement, part: PartInstance): LoadClassId {
  const d = type.definition;
  const words = `${d.familyName} ${d.typeName}`;
  switch (d.category) {
    case "lighting_fixture":
      return "lighting";
    case "mechanical_equipment":
      if (/water heater/i.test(words)) return "other";
      return num(type, part, "motor_hp", "hp") !== null && !/rooftop|air handl|condens|heat pump|\bahu\b|\brtu\b|makeup|make-up|\bmau\b/i.test(words) ? "motor" : "hvac";
    case "electrical_device":
      return /receptacle|outlet/i.test(words) ? "receptacle" : "other";
    default:
      return "other";
  }
}

/** What the part says about running 3 hours or more; null when it says nothing, so the code rules decide by class. */
function continuousOf(type: PartTypeElement, part: PartInstance): boolean | null {
  const v = paramValue(type.definition, part.values, "continuous");
  if (typeof v === "boolean") return v;
  if (typeof v === "string" && v.trim() !== "") return /^(y|yes|true|1|continuous)$/i.test(v.trim());
  return /water heater/i.test(type.definition.familyName) ? true : null;
}

/**
 * A dual-rated device's (208/230 V) nameplate voltage on the source that
 * serves it: amps times this voltage is its VA, so its line current on the
 * circuit is its nameplate amps. Null for a single rating or no source.
 */
function servedVolts(elements: Elements, link: ServiceLink | Pick<ServiceLink, "electrical" | "design">, part: PartInstance, connector: string): number | null {
  if (!("source" in link)) return null;
  const demand = electricalConnectorOf(elements, part, connector);
  if (!demand?.ratings) return null;
  const source = elements[link.source.elementId];
  const info = source?.kind === "part" ? distributionOf(elements, source) : null;
  return info ? ratedVoltageOn(demand, info.system) : null;
}

/**
 * The connected load of one member connector. VA: the device's connection
 * type, else the connector's design load, else a `load_va` / `va` parameter,
 * else `load_w` / `watts` / `input_w` over the power factor, else a motor's
 * horsepower through the code tables, else MCA (or FLA) x volts (x √3 for
 * three poles) for equipment that gives only its nameplate amps. Class: the
 * circuit's override, else the connection type, else the connector's, else
 * the part's `load_class`, else its category; each names a registered class
 * (`parseLoadClass`), and a word that names none is passed over. Continuous
 * likewise.
 */
export function electricalLoadOf(elements: Elements, link: ServiceLink | Pick<ServiceLink, "electrical" | "design">, member: { readonly elementId: string; readonly connector: string }, name: string, rules: Pick<ElectricalRules, "motorLoad" | "continuousByDefault"> = {}): MemberLoad {
  const motorLoad = rules.motorLoad;
  const part = elements[member.elementId];
  const base = { elementId: member.elementId, connector: member.connector, name, ...(part && isDemolished(elements, part) ? { demolished: true as const } : {}) };
  const type = part?.kind === "part" ? typeOf(elements, part) : null;
  if (part?.kind !== "part" || !type) return { ...base, va: 0, loadClass: "other", continuous: false, classFrom: "category", from: "none" };
  const resolved = resolveConnectors(type.definition, part.values);
  if (resolved.some(c => c.id === member.connector && !isElectricalCircuitConnector(c))) return { ...base, va: 0, loadClass: "other", continuous: false, classFrom: "category", from: "none" };
  const connectors = resolved.filter(isElectricalCircuitConnector);
  const connector = connectors.find((c) => c.id === member.connector);
  const ctValue = partConnectionTypeName(elements, part);
  const ct = ctValue !== null && (connectors.length === 0 || connectors[0]?.id === member.connector) ? connectionTypeOf(elements, ctValue) : null;
  const ef = ct ? electricalFieldsOf(ct) : null;
  const override = circuitLoadClassOverride(link);
  const fromLink = override ? parseLoadClass(override) : null;
  const fromConnector = connector?.loadClass ? parseLoadClass(connector.loadClass) : null;
  const own = paramValue(type.definition, part.values, "load_class");
  const fromPart = typeof own === "string" ? parseLoadClass(own) : null;
  const loadClass = fromLink ?? ef?.loadClass ?? fromConnector ?? fromPart ?? classFromCategory(type, part);
  const classFrom = fromLink ? ("circuit" as const) : ct ? ("connection_type" as const) : fromConnector ? ("connector" as const) : fromPart ? ("part" as const) : ("category" as const);
  const continuous = ct ? ct.continuous : (connector?.continuous ?? continuousOf(type, part) ?? ((rules.continuousByDefault ? rules.continuousByDefault(loadClass) : loadClass === "lighting") || loadClassContinuousByDefault(loadClass)));
  const cls = { loadClass, classFrom, continuous, ...(ct ? { connectionType: ct.designator } : {}) };
  // Equipment circuited by its nameplate (no drawn connector) reads its voltage and poles the way circuiting does.
  const equipment = !connector && connectors.length === 0 ? electricalConnectorOf(elements, part, member.connector) : null;
  const volts = ef?.voltage ?? servedVolts(elements, link, part, member.connector) ?? connector?.voltage ?? equipment?.voltage ?? num(type, part, "voltage");
  const poles = ct?.poles ?? connector?.poles ?? equipment?.poles ?? 1;
  const motor = (hp: number | null | undefined): MemberLoad | null => {
    if (!motorLoad || !hp || hp <= 0 || volts === null) return null;
    const m = motorLoad(hp, volts, poles);
    return m ? { ...base, ...cls, va: m.va, from: "motor_table", basis: { text: m.text, cite: m.cite } } : null;
  };
  if (ct) {
    if (ef && ef.loadVa > 0) return { ...base, ...cls, va: ef.loadVa, from: "connection_type" };
    const fromHp = motor(ct.motorHp);
    if (fromHp) return fromHp;
  }
  if (connector?.flow !== undefined && connector.flow > 0) return { ...base, ...cls, va: connector.flow, from: "connector" };
  const va = num(type, part, "load_va", "va", "load");
  if (va !== null && va > 0) return { ...base, ...cls, va, from: "parameter" };
  const w = num(type, part, "load_w", "watts", "input_w");
  if (w !== null && w > 0) {
    const pf = num(type, part, "power_factor");
    return { ...base, ...cls, va: w / (pf !== null && pf > 0 && pf <= 1 ? pf : 1), from: "parameter" };
  }
  const fromHp = motor(connector?.motorHp ?? num(type, part, "motor_hp", "hp"));
  if (fromHp) return fromHp;
  const perAmp = volts !== null ? volts * (poles >= 3 ? Math.sqrt(3) : 1) : null;
  const mca = num(type, part, "mca");
  if (mca !== null && mca > 0 && perAmp !== null) return { ...base, ...cls, va: mca * perAmp, from: "mca" };
  const fla = num(type, part, "fla");
  if (fla !== null && fla > 0 && perAmp !== null) return { ...base, ...cls, va: fla * perAmp, from: "fla" };
  // A typed zero is evidence only after all positive sources have been tried.
  // A parameter definition's default zero and unconverted motor HP do not qualify.
  const hp = [ct?.motorHp, connector?.motorHp, num(type, part, "motor_hp"), num(type, part, "hp")]
    .find((value): value is number => typeof value === "number" && Number.isFinite(value) && value > 0);
  if (hp !== undefined) return { ...base, ...cls, va: 0, from: "none", unresolvedMotorHp: hp };
  const zero = ["load_va", "va", "load", "load_w", "watts", "input_w"].some((key) => (part.values[key] ?? type.definition.typeValues[key]) === 0);
  return { ...base, ...cls, va: 0, from: zero ? "parameter" : "none" };
}
