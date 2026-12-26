// SPDX-License-Identifier: Apache-2.0
import { resolveConnectors } from "@permitzip/bim-kernel";
import { measureIn, type Measure, type UnitCode } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import type { PlacedPart } from "./kit-building";
import type { SetPressureDropSpec, SetTerminalAirflowResult, SetTerminalAirflowSpec } from "./kit-mechanical";
import { editElementValues } from "./output";
import { ScriptReadError } from "./slice";
import { onWorking } from "./working";

/**
 * `mechanical.fabricDuct` and `mechanical.fabricDuctOutlets`: the Mechanical
 * add-on's fabric duct calcs (`mech.fabric_duct_airflow`,
 * `mech.fabric_duct_outlets`) with lengths, speeds and temperatures as
 * measures, and the result put on the placed duct. The method and every
 * refusal are the add-on's.
 */

/** A coefficient with its source, or `assumed: true` when nobody has confirmed it. The result and the schedule name assumed ones. */
export type SourcedValue<T = number> = { readonly value: T; readonly source: string } | { readonly value: T; readonly assumed: true };

export interface FabricDuctBodySpec {
  readonly diameter: Measure;
  /** From the inlet to the closed end. */
  readonly length: Measure;
  readonly cfm: number;
  /** Absolute roughness of the cloth, as a length. */
  readonly roughness: SourcedValue<Measure>;
  /** Part of the lost velocity pressure that returns as static pressure, 0 to 1. Left out: 1, named as assumed. */
  readonly staticRegain?: SourcedValue;
  /** Cloth permeability, CFM per ft² at 0.5 in. w.g. Leave out for cloth that passes no air. */
  readonly clothPermeability?: SourcedValue;
  /** Of the site. Left out: sea level. */
  readonly altitude?: Measure;
  /** Air inside the duct. Left out: 68 °F. */
  readonly airTemperature?: Measure;
}

export interface FabricDuctRowSpec {
  readonly name?: string;
  /** Clock position looking from the inlet to the closed end: 6 is straight down, 12 is up. */
  readonly clock: number;
  readonly outlet: "orifice" | "nozzle" | "micro_perforation";
  readonly diameter: Measure;
  readonly dischargeCoefficient: SourcedValue;
  /** Give count or spacing. Outlets sit centered in equal bays from start to end. */
  readonly count?: number;
  readonly spacing?: Measure;
  /** From the inlet. Left out: the whole length. */
  readonly start?: Measure;
  readonly end?: Measure;
  /** For throw and air speed: the centerline velocity constant K, and the area it was published with (the open hole, or Cd times it). */
  readonly jet?: { readonly constant: SourcedValue; readonly area: "free" | "effective"; readonly temperatureConstant?: SourcedValue };
}

export interface FabricDuctSpec extends FabricDuctBodySpec {
  /** The placed fabric duct, an air terminal. It takes the airflow, the static pressure and the results. Leave out to calculate only. */
  readonly part?: string | PlacedPart;
  /** Its duct connector. Left out: the only one it has. */
  readonly port?: string;
  /** Static pressure available at the inlet, a measure or in. w.g. */
  readonly staticPressure?: Measure | number;
  readonly rows: readonly FabricDuctRowSpec[];
  /** The speed throw is measured to. */
  readonly terminalVelocity?: Measure;
  /** Bottom of the duct above the floor. */
  readonly bottomHeight?: Measure;
  /** Height above the floor to report the air speed at. */
  readonly speedAtHeight?: Measure;
  /** Cool and warm air. Worked out for outlets pointing straight down or up. */
  readonly conditions?: readonly { readonly name: string; readonly supply: Measure; readonly room: Measure }[];
}

export interface FabricDuctRowResult {
  readonly name: string;
  readonly clock: number;
  readonly outlet: "orifice" | "nozzle" | "micro_perforation";
  readonly diameterIn: number;
  readonly count: number;
  readonly spacingIn: number;
  readonly cfm: number;
  readonly minCfm: number;
  readonly maxCfm: number;
  /** Largest less smallest outlet, over the average. */
  readonly unevennessPct: number;
  readonly outlets: readonly { readonly atFt: number; readonly staticInWc: number; readonly cfm: number; readonly velocityFpm: number }[];
  readonly oneOutletThrowFt: number | null;
  /** With the row's neighbouring jets merged. */
  readonly rowThrowFt: number | null;
  readonly distanceToHeightFt: number | null;
  readonly oneOutletSpeedAtHeightFpm: number | null;
  readonly rowSpeedAtHeightFpm: number | null;
  /** One outlet on its own. Null: no published equation, or no height given. */
  readonly conditions: readonly { readonly name: string; readonly speedAtHeightFpm: number | null; readonly stopsAtFt: number | null }[];
}

export interface FabricDuctResult {
  readonly inletStaticInWc: number;
  readonly endStaticInWc: number;
  readonly averageStaticInWc: number;
  readonly inletVelocityFpm: number;
  readonly inletVelocityPressureInWc: number;
  readonly outletCfm: number;
  readonly clothCfm: number;
  readonly unevennessPct: number;
  /** At `staticPressure`. */
  readonly airflowAtStaticCfm: number | null;
  readonly rows: readonly FabricDuctRowResult[];
  readonly profile: readonly { readonly atFt: number; readonly staticInWc: number; readonly cfm: number }[];
  readonly assumed: readonly string[];
  /** What was written, and the duct run's airflow next to it. Null without `part`. */
  readonly placed: { readonly partId: string; readonly port: string; readonly upstream: { readonly segmentId: string; readonly cfm: number } | null } | null;
  readonly issues: readonly { readonly severity: string; readonly message: string }[];
  readonly citations: readonly string[];
}

export interface FabricDuctOutletsSpec extends FabricDuctBodySpec {
  readonly staticPressure: Measure | number;
  /** One row of equal outlets at each clock position. */
  readonly clocks: readonly number[];
  readonly dischargeCoefficient: SourcedValue;
  /** Give this to find how many outlets. */
  readonly outletDiameter?: Measure;
  /** Give this to find their size. */
  readonly outletsPerRow?: number;
  readonly start?: Measure;
  readonly end?: Measure;
}

export interface FabricDuctOutletsResult {
  readonly outletsPerRow: number;
  readonly outletCount: number;
  readonly outletDiameterIn: number;
  readonly spacingIn: number;
  readonly inletStaticInWc: number;
  readonly unevennessPct: number;
  readonly assumed: readonly string[];
  readonly issues: readonly { readonly severity: string; readonly message: string }[];
  readonly citations: readonly string[];
}

const EXAMPLES: Partial<Record<Measure["kind"], string>> = { length: "units.ft(40)", velocity: 'units.of("velocity", 50, "ft/min")', temperature: 'units.of("temperature", 55, "degF")', pressure: 'units.of("pressure", 0.5, "in_wc")' };

function amount(m: Measure, kind: Measure["kind"], unit: UnitCode, what: string): number {
  if (typeof m !== "object" || m === null || m.kind !== kind) throw new ScriptRunError(`${what} is a measure of ${kind}, e.g. ${EXAMPLES[kind]}.`);
  // Metric input lands a hair off the inch it means: 50.8 mm is 2 in.
  return Math.round(measureIn(m, unit) * 1e6) / 1e6;
}
const feet = (m: Measure, what: string) => amount(m, "length", "ft", what);
const inches = (m: Measure, what: string) => amount(m, "length", "in", what);
const pressure = (p: Measure | number, what: string) => (typeof p === "number" ? p : amount(p, "pressure", "in_wc", what));
/** Drops the keys left out, so the calc's own defaults and refusals apply. */
const given = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
const maybe = <T, R>(v: T | undefined, f: (v: T) => R): R | undefined => (v === undefined ? undefined : f(v));

function bodyInputs(name: string, s: FabricDuctBodySpec): Record<string, unknown> {
  if (typeof s.roughness !== "object" || s.roughness === null) throw new ScriptRunError(`${name}: roughness is { value: units.ft(0.0004), source: "…" }, or assumed: true in place of the source.`);
  return {
    diameter_in: inches(s.diameter, `${name}: diameter`),
    length_ft: feet(s.length, `${name}: length`),
    cfm: s.cfm,
    roughness_ft: { ...s.roughness, value: feet(s.roughness.value, `${name}: roughness value`) },
    static_regain: s.staticRegain,
    cloth: s.clothPermeability,
    altitude_ft: maybe(s.altitude, (m) => feet(m, `${name}: altitude`)),
    air_temp_f: maybe(s.airTemperature, (m) => amount(m, "temperature", "degF", `${name}: airTemperature`)),
  };
}

function solve<D>(ctx: ScriptContext, name: string, calc: string, inputs: Record<string, unknown>): D & { readonly issues: readonly { readonly severity: string; readonly message: string }[]; readonly citations: readonly string[] } {
  const res = ctx.calc({ calc, inputs: given(inputs) });
  if (!res.ok) throw new ScriptRunError(`${name}: ${res.reason}`);
  const refused = res.run.issues.filter((i) => i.severity === "error");
  if (refused.length > 0 || !res.run.detail) throw new ScriptRunError(`${name}: ${refused.map((i) => i.message).join(" ") || "no result."}`);
  return {
    // The shape is the add-on's, held by its own tests and the kit's.
    ...(res.run.detail as D),
    issues: res.run.issues.map((i) => ({ severity: i.severity, message: i.message })),
    citations: res.run.citations.map((c) => c.text),
  };
}

/** The placed duct and the port the air enters by, refused when it isn't the duct that was calculated. */
function inletOf(ctx: ScriptContext, name: string, spec: FabricDuctSpec): { readonly partId: string; readonly port: string } | null {
  if (spec.part === undefined) return null;
  const partId = typeof spec.part === "string" ? spec.part : spec.part.id;
  const diameterIn = inches(spec.diameter, `${name}: diameter`);
  return onWorking(ctx, name, (m) => {
    const part = m.elements[partId];
    if (part?.kind !== "part") throw new ScriptRunError(`${name}: "${partId}" is not a placed part in this script's reads. Add "part" to reads.kinds, or place it first.`);
    const type = m.elements[part.typeId];
    if (type?.kind !== "part_type") throw new ScriptReadError(`${name}: include "part_type" in reads.kinds for ${partId}.`);
    const label = part.mark || partId;
    if (type.definition.category !== "air_terminal") throw new ScriptRunError(`${name}: ${label} is a ${type.definition.category}. Make the fabric duct's part type an air_terminal, so its airflow reaches the duct run and the schedule.`);
    const ducts = resolveConnectors(type.definition, part.values).filter((c) => c.domain === "duct");
    const inlet = spec.port === undefined ? ducts[0] : ducts.find((c) => c.id === spec.port);
    if (!inlet || (spec.port === undefined && ducts.length > 1)) throw new ScriptRunError(`${name}: ${label} has ${ducts.length ? `the duct connectors ${ducts.map((c) => c.id).join(", ")}. Name its inlet as port` : "no duct connector"}.`);
    if (inlet.systemKind === "exhaust_air" || inlet.systemKind === "return_air") throw new ScriptRunError(`${name}: ${label}'s ${inlet.id} connector is ${inlet.systemKind}. This calculation is for a duct that blows air out.`);
    const partIn = inlet.shape === "round" && inlet.diameter !== undefined ? inlet.diameter / 25.4 : null;
    if (partIn === null || Math.abs(partIn - diameterIn) > 0.01 * diameterIn) {
      throw new ScriptRunError(`${name}: ${label}'s inlet is ${partIn === null ? "not round" : `${Math.round(partIn * 100) / 100} in.`}, and the calculation is for a ${diameterIn} in. duct. Make them the same.`);
    }
    return { partId, port: inlet.id };
  });
}

const OUTLET_WORDS = { orifice: "orifices", nozzle: "nozzles", micro_perforation: "micro-perforations" } as const;

/** `72 x 2 in. orifices at 5 and 7 o'clock`, one phrase per size and type. */
function outletWords(r: Pick<FabricDuctResult, "rows" | "clothCfm">): string {
  const groups = new Map<string, { count: number; clocks: Set<number> }>();
  for (const row of r.rows) {
    const key = `${row.diameterIn} in. ${OUTLET_WORDS[row.outlet]}`;
    const g = groups.get(key) ?? { count: 0, clocks: new Set<number>() };
    g.count += row.count;
    g.clocks.add(row.clock);
    groups.set(key, g);
  }
  const words = [...groups].map(([key, g]) => {
    const clocks = [...g.clocks].sort((a, b) => a - b).map(String);
    return `${g.count} x ${key} at ${clocks.length > 1 ? `${clocks.slice(0, -1).join(", ")} and ${clocks[clocks.length - 1]}` : clocks[0]} o'clock`;
  });
  if (r.clothCfm > 0) words.push("porous cloth");
  const text = words.join("; ");
  return text.length <= 200 ? text : `${r.rows.reduce((n, row) => n + row.count, 0)} outlets in ${r.rows.length} rows`;
}

export interface FabricDuctWriters {
  readonly setTerminalAirflow: (ctx: ScriptContext, spec: SetTerminalAirflowSpec) => SetTerminalAirflowResult;
  readonly setPressureDrop: (ctx: ScriptContext, spec: SetPressureDropSpec) => unknown;
}

export function fabricDuct(ctx: ScriptContext, spec: FabricDuctSpec, write: FabricDuctWriters): FabricDuctResult {
  const name = "mechanical.fabricDuct";
  const inlet = inletOf(ctx, name, spec);
  if (!Array.isArray(spec.rows)) throw new ScriptRunError(`${name}: rows is a list of outlet rows. Pass [] for a duct that only delivers air through its cloth.`);
  const solved = solve<Omit<FabricDuctResult, "placed" | "issues" | "citations">>(ctx, name, "mech.fabric_duct_airflow", {
    ...bodyInputs(name, spec),
    static_in_wc: maybe(spec.staticPressure, (p) => pressure(p, `${name}: staticPressure`)),
    rows: spec.rows.map((r: FabricDuctRowSpec, i) => {
      const what = `${name}: row ${r.name ?? i + 1}`;
      return given({
        name: r.name,
        clock: r.clock,
        outlet: r.outlet,
        diameter_in: inches(r.diameter, `${what} diameter`),
        discharge_coefficient: r.dischargeCoefficient,
        count: r.count,
        spacing_in: maybe(r.spacing, (m) => inches(m, `${what} spacing`)),
        start_ft: maybe(r.start, (m) => feet(m, `${what} start`)),
        end_ft: maybe(r.end, (m) => feet(m, `${what} end`)),
        jet: maybe(r.jet, (j) => given({ constant: j.constant, area: j.area, temperature_constant: j.temperatureConstant })),
      });
    }),
    terminal_velocity_fpm: maybe(spec.terminalVelocity, (m) => amount(m, "velocity", "ft/min", `${name}: terminalVelocity`)),
    bottom_height_ft: maybe(spec.bottomHeight, (m) => feet(m, `${name}: bottomHeight`)),
    speed_at_height_ft: maybe(spec.speedAtHeight, (m) => feet(m, `${name}: speedAtHeight`)),
    conditions: maybe(spec.conditions, (cs) => cs.map((c) => ({ name: c.name, supply_f: amount(c.supply, "temperature", "degF", `${name}: ${c.name} supply`), room_f: amount(c.room, "temperature", "degF", `${name}: ${c.name} room`) }))),
  });
  if (!inlet) return { ...solved, placed: null };

  const flow = write.setTerminalAirflow(ctx, { terminals: [{ id: inlet.partId, port: inlet.port, cfm: spec.cfm }] });
  write.setPressureDrop(ctx, { parts: inlet.partId, drop: solved.inletStaticInWc, atCfm: spec.cfm });
  const most = (pick: (r: FabricDuctRowResult) => number | null): number | null => solved.rows.reduce<number | null>((a, r) => { const v = pick(r); return v === null ? a : Math.max(a ?? 0, v); }, null);
  const throwFt = most((r) => r.rowThrowFt);
  // The Mechanical add-on's fabric duct parameters (bim-pack-mechanical fields/fabric-duct.ts). Null clears a value an earlier run left.
  editElementValues(ctx, [inlet.partId], {
    "mechanical.fabric_outlets": outletWords(solved) || null,
    "mechanical.fabric_outlet_velocity": most((r) => r.outlets.reduce((a, o) => Math.max(a, o.velocityFpm), 0)),
    "mechanical.fabric_airflow_spread": solved.unevennessPct,
    "mechanical.fabric_throw": throwFt,
    "mechanical.fabric_throw_to": throwFt === null || !spec.terminalVelocity ? null : measureIn(spec.terminalVelocity, "ft/min"),
    "mechanical.fabric_speed_at_height": most((r) => r.rowSpeedAtHeightFpm),
    "mechanical.fabric_basis": solved.assumed.length === 0 ? "All have a source" : `${solved.assumed.length} assumed, not confirmed`,
  });
  return { ...solved, placed: { ...inlet, upstream: flow.terminals[0]?.upstream ?? null } };
}

export function fabricDuctOutlets(ctx: ScriptContext, spec: FabricDuctOutletsSpec): FabricDuctOutletsResult {
  const name = "mechanical.fabricDuctOutlets";
  return solve<Omit<FabricDuctOutletsResult, "issues" | "citations">>(ctx, name, "mech.fabric_duct_outlets", {
    ...bodyInputs(name, spec),
    static_in_wc: pressure(spec.staticPressure, `${name}: staticPressure`),
    clocks: spec.clocks,
    discharge_coefficient: spec.dischargeCoefficient,
    outlet_diameter_in: maybe(spec.outletDiameter, (m) => inches(m, `${name}: outletDiameter`)),
    outlets_per_row: spec.outletsPerRow,
    start_ft: maybe(spec.start, (m) => feet(m, `${name}: start`)),
    end_ft: maybe(spec.end, (m) => feet(m, `${name}: end`)),
  });
}
