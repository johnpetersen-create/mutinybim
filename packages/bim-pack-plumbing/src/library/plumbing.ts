import { connectionTypeSchema, type ConnectionFieldValue, type ConnectionTypeEntry, type ConnectionTypeInput } from "@permitzip/bim-kernel";
import type { Dim, ParamDef, ParamValue, PartCategory, PartConnector, PartTypeDefinition, SystemKind, LibraryEntry } from "@permitzip/bim-kernel";
import { customPartProfile, defaultPlumbingMaterialId } from "./plumbing-parts-detail";
type GeometryPrimitive = PartTypeDefinition["geometry"][number];

/**
 * The starter plumbing library: fixtures, equipment and accessories, each
 * shipped with a starter connection type rather than loads of its own. The
 * part names the type (`default_connection_type`); a load point or a placed
 * fixture uses the type, and the project's catalog holds the values the
 * engineer adopts.
 *
 * The starter values are typical public-use figures for illustration (with
 * explicit private-use rows such as `WC-FT-PRIV` where Table 709.1 separates
 * private vs. public use: 3 vs. 4 DFU for a 1.6 gpf flush-tank water closet)
 * and are labelled "verify for permit work": the code tables (IPC 604.3 /
 * E103.3, 709.1, IFGC appliance inputs) come from the code packs (bim-calc)
 * and the firm's adopted tables, not from here. Generic, made-up types; no
 * product is named.
 */

const IN = 25.4;
const VERIFY = "Starter values, verify for permit work";

/** `fields`: another add-on's connection fields by stored key (Electrical's `loadVa`, `voltage`, `loadClass`), read and checked by that add-on's rows (`CONNECTION_FIELD_POINT`). */
const ct = (e: Omit<ConnectionTypeInput, "type" | "comments"> & { readonly comments?: string }, fields: Readonly<Record<string, ConnectionFieldValue>> = {}): ConnectionTypeEntry =>
  connectionTypeSchema.parse({ type: "connection_type", comments: VERIFY, ...e, ...fields });

/** Starter connection types, by designator. Added to a project's catalog the first time a load point or fixture names one. */
export const PLUMBING_STARTER_CONNECTION_TYPES: readonly ConnectionTypeEntry[] = [
  ct({ designator: "WC-FT", trade: "plumbing", description: "Water closet, flush tank, public", quantities: { wsfu_cold: 5, wsfu_total: 5, dfu: 4, sizes: { cw: '1/2"', w: '3"', v: '2"' } } }),
  ct({ designator: "WC-FT-PRIV", trade: "plumbing", description: "Water closet, flush tank, private", quantities: { wsfu_cold: 2.2, wsfu_total: 2.2, dfu: 3, sizes: { cw: '1/2"', w: '3"', v: '2"' } } }),
  ct({ designator: "WC-FV", trade: "plumbing", description: "Water closet, flushometer valve", quantities: { wsfu_cold: 10, wsfu_total: 10, dfu: 4, min_inlet_pressure: 25, sizes: { cw: '1"', w: '3"', v: '2"' } } }),
  ct({ designator: "UR", trade: "plumbing", description: "Urinal, flushometer valve", quantities: { wsfu_cold: 5, wsfu_total: 5, dfu: 4, min_inlet_pressure: 15, sizes: { cw: '3/4"', w: '2"', v: '1-1/2"' } } }),
  ct({ designator: "LAV", trade: "plumbing", description: "Lavatory", quantities: { wsfu_cold: 1.5, wsfu_hot: 1.5, wsfu_total: 2, dfu: 1, gph_demand: 4, sizes: { cw: '1/2"', hw: '1/2"', w: '1-1/4"', v: '1-1/4"' } } }),
  ct({ designator: "HS", trade: "plumbing", description: "Hand sink", quantities: { wsfu_cold: 1.5, wsfu_hot: 1.5, wsfu_total: 2, dfu: 1, gph_demand: 5, sizes: { cw: '1/2"', hw: '1/2"', w: '1-1/2"', v: '1-1/4"' } } }),
  ct({ designator: "SK1", trade: "plumbing", description: "Sink, one compartment", quantities: { wsfu_cold: 1.5, wsfu_hot: 1.5, wsfu_total: 2, dfu: 2, gph_demand: 10, sizes: { cw: '1/2"', hw: '1/2"', w: '1-1/2"', v: '1-1/2"' } } }),
  ct({ designator: "SK2", trade: "plumbing", description: "Sink, two compartment", quantities: { wsfu_cold: 1.5, wsfu_hot: 1.5, wsfu_total: 2, dfu: 3, gph_demand: 20, sizes: { cw: '1/2"', hw: '1/2"', w: '2"', v: '1-1/2"' } } }),
  ct({ designator: "SK3", trade: "plumbing", description: "Sink, three compartment", quantities: { wsfu_cold: 1.5, wsfu_hot: 1.5, wsfu_total: 2, dfu: 4, gph_demand: 30, sizes: { cw: '1/2"', hw: '1/2"', w: '2"', v: '1-1/2"' } } }),
  ct({ designator: "MS", trade: "plumbing", description: "Mop sink", quantities: { wsfu_cold: 2.25, wsfu_hot: 2.25, wsfu_total: 3, dfu: 3, gph_demand: 10, sizes: { cw: '1/2"', hw: '1/2"', w: '3"', v: '1-1/2"' } } }),
  ct({ designator: "SHW", trade: "plumbing", description: "Shower", quantities: { sizes: { cw: '1/2"', hw: '1/2"', w: '2"', v: '1-1/2"' } } }),
  ct({ designator: "FD", trade: "plumbing", description: "Floor drain", quantities: { dfu: 2, sizes: { w: '2"', v: '1-1/2"' } } }),
  ct({ designator: "FS", trade: "plumbing", description: "Floor sink", quantities: { dfu: 2, sizes: { w: '3"', v: '1-1/2"' } } }),
  ct({ designator: "TD", trade: "plumbing", description: "Trench drain", quantities: { dfu: 2, sizes: { w: '3"', v: '1-1/2"' } } }),
  ct({ designator: "HB", trade: "plumbing", description: "Hose bibb", quantities: { wsfu_cold: 2.5, wsfu_total: 2.5, sizes: { cw: '3/4"' } } }),
  ct({ designator: "DF", trade: "plumbing", description: "Drinking fountain", quantities: { wsfu_cold: 0.25, wsfu_total: 0.25, dfu: 0.5, sizes: { cw: '1/2"', w: '1-1/4"', v: '1-1/4"' } } }),
  ct({ designator: "IM", trade: "plumbing", description: "Ice maker", quantities: { wsfu_cold: 0.25, wsfu_total: 0.25, sizes: { cw: '1/2"' } } }),
  ct({ designator: "DW", trade: "plumbing", description: "Dishwasher, commercial", quantities: { wsfu_hot: 1.5, wsfu_total: 1.5, dfu: 2, gph_demand: 35, sizes: { hw: '3/4"', w: '1-1/2"' } } }),
  ct({ designator: "WH-T", trade: "gas", description: "Water heater, tank", quantities: { mbh: 199, min_inlet_pressure: 0.25, sizes: { cw: '1"', hw: '1"', g: '3/4"' } } }),
  ct({ designator: "WH-E", trade: "plumbing", description: "Water heater, electric tank", poles: 2, continuous: true, quantities: { sizes: { cw: '3/4"', hw: '3/4"' } } }, { loadVa: 4_500, voltage: 240, loadClass: "heating" }),
  ct({ designator: "WH-GT", trade: "gas", description: "Water heater, gas tankless", quantities: { mbh: 199, min_inlet_pressure: 0.25, sizes: { cw: '3/4"', hw: '3/4"', g: '3/4"' } } }),
  ct({ designator: "WH-ET", trade: "plumbing", description: "Water heater, electric tankless", poles: 2, continuous: true, quantities: { sizes: { cw: '1/2"', hw: '1/2"' } } }, { loadVa: 18_000, voltage: 240, loadClass: "heating" }),
  ct({ designator: "ET", trade: "plumbing", description: "Expansion tank", quantities: { sizes: { cw: '3/4"' } } }),
  ct({ designator: "RPZ", trade: "plumbing", description: "Backflow preventer, reduced pressure zone", quantities: { sizes: { cw: '2"', w: '2"' } } }),
  ct({ designator: "PRV", trade: "plumbing", description: "Pressure reducing valve", quantities: { sizes: { cw: '2"' } } }),
  ct({ designator: "MTR", trade: "plumbing", description: "Water meter", quantities: { sizes: { cw: '2"' } } }),
  ct({ designator: "RP", trade: "plumbing", description: "Recirculation pump", poles: 1, quantities: { gpm_fixed: 2, sizes: { hw: '3/4"' } } }, { loadVa: 85, voltage: 120, loadClass: "motor" }),
  ct({ designator: "GI", trade: "plumbing", description: "Grease interceptor", quantities: { sizes: { w: '4"', v: '2"' }, custom: [{ name: "Flow rate", unit: "gpm", value: 100 }] } }),
  ct({ designator: "FCO", trade: "plumbing", description: "Floor cleanout", quantities: { sizes: { w: '4"' } } }),
  ct({ designator: "WCO", trade: "plumbing", description: "Wall cleanout", quantities: { sizes: { w: '4"' } } }),
  ct({ designator: "CO", trade: "plumbing", description: "Cleanout", quantities: { sizes: { w: '4"' } } }),
  ct({ designator: "VTR", trade: "plumbing", description: "Vent through roof", quantities: { sizes: { v: '3"' } } }),
  ct({ designator: "GR", trade: "gas", description: "Gas pressure regulator", quantities: { sizes: { g: '1"' } } }),
  ct({ designator: "ST", trade: "gas", description: "Sediment trap", quantities: { sizes: { g: '3/4"' } } }),
  ct({ designator: "G-RANGE", trade: "gas", description: "Gas range, 36 in.", quantities: { mbh: 220, min_inlet_pressure: 0.25, sizes: { g: '3/4"' } } }),
  ct({ designator: "G-FRYER", trade: "gas", description: "Gas fryer", quantities: { mbh: 120, min_inlet_pressure: 0.25, sizes: { g: '3/4"' } } }),
  ct({ designator: "G-GRILL", trade: "gas", description: "Gas flat top grill, 36 in.", quantities: { mbh: 90, min_inlet_pressure: 0.25, sizes: { g: '1/2"' } } }),
  ct({ designator: "GM", trade: "gas", description: "Gas meter, commercial", quantities: { sizes: { g: '2"' } } }),
  ct({ designator: "RD", trade: "plumbing", description: "Roof drain, primary", quantities: { sizes: { w: '4"' }, custom: [{ name: "Roof area", unit: "sqft", value: 2500 }] } }),
  ct({ designator: "ORD", trade: "plumbing", description: "Roof drain, overflow", quantities: { sizes: { w: '4"' }, custom: [{ name: "Roof area", unit: "sqft", value: 2500 }] } }),
  ct({ designator: "BP", trade: "plumbing", description: "Domestic water booster pump", poles: 3, quantities: { gpm_fixed: 60, sizes: { cw: '2"' } } }, { loadVa: 3_600, voltage: 208, loadClass: "motor" }),
  ct({ designator: "BT", trade: "plumbing", description: "Domestic hot water buffer tank", quantities: { sizes: { cw: '2"', hw: '2"' } } }),
  ct({ designator: "WS", trade: "plumbing", description: "Commercial water softener", poles: 1, quantities: { sizes: { cw: '1-1/2"', w: '1-1/2"' } } }, { loadVa: 180, voltage: 120, loadClass: "motor" }),
  ct({ designator: "CN", trade: "plumbing", description: "Condensate neutralizer", quantities: { sizes: { w: '3/4"' } } }),
  ct({ designator: "TMV", trade: "plumbing", description: "Master thermostatic mixing valve", quantities: { sizes: { cw: '1"', hw: '1"' } } }),
  ct({ designator: "TP", trade: "plumbing", description: "Floor drain trap primer", quantities: { sizes: { cw: '1/2"' } } }),
  ct({ designator: "SP", trade: "plumbing", description: "Storm / sump pump basin", poles: 1, quantities: { gpm_fixed: 40, sizes: { w: '2"', v: '2"' } } }, { loadVa: 1_200, voltage: 120, loadClass: "motor" }),
  ct({ designator: "DCVA", trade: "plumbing", description: "Backflow preventer, double check valve assembly", quantities: { sizes: { cw: '2"' } } }),
  ct({ designator: "PVB", trade: "plumbing", description: "Backflow preventer, pressure vacuum breaker", quantities: { sizes: { cw: '1"' } } }),
];


// ------------------------------------------------------------------ parts

type Port = "cw" | "hw" | "hwr" | "w" | "v" | "g" | "in" | "out" | "power";

const PORTS: Readonly<Record<Port, { readonly label: string; readonly kind: SystemKind; readonly x: number; readonly xScale: number; readonly z: number }>> = {
  cw: { label: "Cold water", kind: "domestic_cold_water", x: 100, xScale: 0.2, z: 450 },
  hw: { label: "Hot water", kind: "domestic_hot_water", x: -100, xScale: -0.2, z: 450 },
  hwr: { label: "Hot water return", kind: "domestic_hot_water_return", x: -200, xScale: -0.3, z: 300 },
  w: { label: "Waste", kind: "sanitary", x: 0, xScale: 0, z: 0 },
  v: { label: "Vent", kind: "vent", x: 0, xScale: 0, z: 900 },
  g: { label: "Gas", kind: "natural_gas", x: 200, xScale: 0.3, z: 300 },
  in: { label: "Inlet", kind: "domestic_cold_water", x: -150, xScale: -0.5, z: 0 },
  out: { label: "Outlet", kind: "domestic_cold_water", x: 150, xScale: 0.5, z: 0 },
  power: { label: "Power", kind: "power", x: 0, xScale: 0, z: 600 },
};

function pipeEndTypeFor(kind: SystemKind): string {
  return kind === "sanitary" || kind === "vent" || kind === "storm" ? "plumbing_gas.no_hub" : "plumbing_gas.threaded";
}

const p = (name: string): Dim => ({ param: name });
const half = (name: string): Dim => ({ param: name, scale: 0.5 });
const neg = (name: string): Dim => ({ param: name, scale: -0.5 });
const len = (name: string, label: string): ParamDef => ({ name, label, kind: "length", unit: "mm", min: 0 });
const txt = (name: string, label: string): ParamDef => ({ name, label, kind: "text" });
const bool = (name: string, label: string): ParamDef => ({ name, label, kind: "boolean" });

interface FixtureSpec {
  readonly slug: string;
  readonly familyName: string;
  readonly typeName: string;
  readonly category: PartCategory;
  readonly starter: string;
  readonly ports: readonly Port[];
  readonly size: readonly [number, number, number];
  /** Pipe size of the connectors, inches. */
  readonly pipeIn?: number;
  /** Inline items: both ports on one system (`in` / `out` take this kind). */
  readonly inlineKind?: SystemKind;
  readonly heaterKind?: "tank" | "gas_tankless" | "electric_tankless";
  readonly symbol?: "rect" | "circle";
  /** True when the starter fixture or appliance discharges by pumping action (IPC 706.3). */
  readonly pumpedDischarge?: boolean;
}

/**
 * Round 15: a fixture's water, vent and gas connectors take their own size
 * from its starter connection type (a closet's cold water is 1/2", not its 3"
 * waste), each as a type parameter; waste and in-line ports keep
 * `connection_size`.
 */
const PORT_SIZE: Partial<Record<Port, { readonly param: string; readonly label: string; readonly key: "cw" | "hw" | "v" | "g" }>> = {
  cw: { param: "cw_connection_size", label: "Cold water connection size", key: "cw" },
  hw: { param: "hw_connection_size", label: "Hot water connection size", key: "hw" },
  v: { param: "vent_size", label: "Vent size", key: "v" },
  g: { param: "gas_connection_size", label: "Gas connection size", key: "g" },
};

/** A nominal size as the connection types write it (`1-1/4"`, `3/4"`, `2"`), in inches; null when it isn't one. */
export function nominalInches(text: string): number | null {
  const m = /^\s*(?:(\d+)(?:-(\d+)\/(\d+))?|(\d+)\/(\d+))\s*"?\s*$/.exec(text);
  if (!m) return null;
  if (m[4] && m[5]) return Number(m[4]) / Number(m[5]);
  const whole = Number(m[1]);
  return m[2] && m[3] ? whole + Number(m[2]) / Number(m[3]) : whole;
}

function connector(port: Port, spec: FixtureSpec, sized: ReadonlySet<Port> = new Set()): PartConnector {
  const d = PORTS[port];
  const kind = (port === "in" || port === "out") && spec.inlineKind ? spec.inlineKind : d.kind;
  if (port === "power") return { id: "power", label: d.label, domain: "electrical", systemKind: "power", flowDirection: "in", position: [0, 0, p("height")], direction: [0, 0, 1], shape: "none" };
  const inline = port === "in" || port === "out";
  const sideX: Dim = Math.abs(d.x) <= (spec.size[0] * IN) / 2 ? d.x : { param: "width", scale: d.xScale };
  const sideZ: Dim = spec.size[2] * IN >= d.z ? d.z : half("height");
  const position: PartConnector["position"] = inline
    ? [port === "in" ? neg("width") : half("width"), 0, 0]
    : port === "w"
      ? [0, 0, 0]
      : port === "v"
        ? [0, 0, p("height")]
        : [sideX, half("depth"), sideZ];
  return {
    id: port,
    label: d.label,
    domain: "pipe",
    systemKind: kind,
    position,
    direction: inline ? [port === "in" ? -1 : 1, 0, 0] : port === "w" ? [0, 0, -1] : port === "v" ? [0, 0, 1] : [0, 1, 0],
    shape: "round",
    diameter: p(sized.has(port) ? (PORT_SIZE[port]?.param ?? "connection_size") : "connection_size"),
    endType: pipeEndTypeFor(kind),
    flowDirection: port === "v" || spec.slug === "expansion-tank" ? "bidirectional"
      : port === "out" || port === "w" || (port === "hw" && spec.slug.startsWith("water-heater-")) ? "out" : "in",
  };
}

function fixture(spec: FixtureSpec, version: string): LibraryEntry {
  const [w, d, h] = spec.size;
  const custom = customPartProfile(spec.slug);
  const materialId = custom?.materialId ?? defaultPlumbingMaterialId(spec.slug);
  const typeParams: ParamDef[] = [
    len("width", "Width"),
    len("depth", "Depth"),
    len("height", "Height"),
    len("connection_size", "Connection size"),
    txt("default_connection_type", "Starter connection type"),
    txt("material_id", "Material"),
    ...(custom?.extraParams ?? []),
  ];
  if (spec.heaterKind) typeParams.push(txt("heater_kind", "Water heater kind"));
  if (spec.pumpedDischarge) typeParams.push(bool("pumped_discharge", "Pumped discharge"));
  const typeValues: Record<string, ParamValue> = {
    width: w * IN,
    depth: d * IN,
    height: h * IN,
    connection_size: (spec.pipeIn ?? 0.5) * IN,
    default_connection_type: spec.starter,
    material_id: materialId,
    ...(spec.pumpedDischarge ? { pumped_discharge: true } : {}),
    ...(custom?.extraValues ?? {}),
  };
  const starterEntry = PLUMBING_STARTER_CONNECTION_TYPES.find((t) => t.designator === spec.starter);
  const sizes = starterEntry?.quantities?.sizes ?? {};
  const sized = new Set<Port>();
  for (const port of spec.ports) {
    const ps = PORT_SIZE[port];
    const text = ps ? sizes[ps.key] : undefined;
    const inches = text ? nominalInches(text) : null;
    if (!ps || inches === null) continue;
    sized.add(port);
    typeParams.push(len(ps.param, ps.label));
    typeValues[ps.param] = inches * IN;
  }
  if (spec.heaterKind) typeValues.heater_kind = spec.heaterKind;
  const connectors: PartConnector[] = [
    ...spec.ports.map((port): PartConnector => {
      const base = connector(port, spec, sized);
      const override = custom?.connectorOverrides?.[port];
      return override ? { ...base, ...override } : base;
    }),
    ...(custom?.extraConnectors ?? []),
  ];
  const definition: PartTypeDefinition = {
    familyName: spec.familyName,
    typeName: spec.typeName,
    category: spec.category,
    ...(spec.typeName === "Wall hung" || spec.slug === "cleanout-wall" ? { hosting: "wall_face" as const } : {}),
    description: starterEntry
      ? `Starter part; its loads come from connection type ${spec.starter} (${starterEntry.description}; verify for permit work).`
      : `Starter part; its loads come from connection type ${spec.starter} (verify for permit work).`,
    typeParams,
    typeValues,
    instanceParams: [txt("room", "Room"), ...(custom?.extraInstanceParams ?? [])],
    connectors,
    geometry: custom ? [...custom.geometry] : [{ kind: "box", center: [0, 0, half("height")], size: [p("width"), p("depth"), p("height")] }],
    symbol: custom?.symbol ? [...custom.symbol] : spec.symbol === "circle" ? [{ kind: "circle", center: [0, 0], radius: half("width") }] : [{ kind: "rect", center: [0, 0], size: [p("width"), p("depth")] }],
    ...(custom?.clearances ? { clearances: [...custom.clearances] } : {}),
    tagFields: ["mark"],
    source: { kind: "builtin", libraryVersion: version },
  };
  return { id: `builtin:plumbing-${spec.slug}@1`, definition };
}

const FIXTURES: readonly FixtureSpec[] = [
  { slug: "wc-flush-tank", familyName: "Water closet, flush tank", typeName: "Floor mounted", category: "plumbing_fixture", starter: "WC-FT", ports: ["cw", "w", "v"], size: [20, 28, 30], pipeIn: 3 },
  { slug: "wc-flush-tank-private", familyName: "Water closet, flush tank", typeName: "Floor mounted, private", category: "plumbing_fixture", starter: "WC-FT-PRIV", ports: ["cw", "w", "v"], size: [20, 28, 30], pipeIn: 3 },
  { slug: "wc-flushometer", familyName: "Water closet, flushometer", typeName: "Wall hung", category: "plumbing_fixture", starter: "WC-FV", ports: ["cw", "w", "v"], size: [15, 25, 15], pipeIn: 3 },
  { slug: "urinal", familyName: "Urinal, flushometer", typeName: "Wall hung", category: "plumbing_fixture", starter: "UR", ports: ["cw", "w", "v"], size: [14, 14, 26], pipeIn: 2 },
  { slug: "lavatory", familyName: "Lavatory", typeName: "Counter", category: "plumbing_fixture", starter: "LAV", ports: ["cw", "hw", "w", "v"], size: [20, 18, 8], pipeIn: 1.25 },
  { slug: "hand-sink", familyName: "Hand sink", typeName: "Wall hung", category: "plumbing_fixture", starter: "HS", ports: ["cw", "hw", "w", "v"], size: [17, 15, 10], pipeIn: 1.5 },
  { slug: "sink-1", familyName: "Sink, one compartment", typeName: '24"', category: "plumbing_fixture", starter: "SK1", ports: ["cw", "hw", "w", "v"], size: [24, 24, 12], pipeIn: 1.5 },
  { slug: "sink-2", familyName: "Sink, two compartment", typeName: '48"', category: "plumbing_fixture", starter: "SK2", ports: ["cw", "hw", "w", "v"], size: [48, 24, 12], pipeIn: 2 },
  { slug: "sink-3", familyName: "Sink, three compartment", typeName: '72"', category: "plumbing_fixture", starter: "SK3", ports: ["cw", "hw", "w", "v"], size: [72, 24, 12], pipeIn: 2 },
  { slug: "mop-sink", familyName: "Mop sink", typeName: '24" x 24"', category: "plumbing_fixture", starter: "MS", ports: ["cw", "hw", "w", "v"], size: [24, 24, 10], pipeIn: 3 },
  { slug: "shower", familyName: "Shower", typeName: '36" square tray', category: "plumbing_fixture", starter: "SHW", ports: ["cw", "hw", "w", "v"], size: [36, 36, 4], pipeIn: 2 },
  { slug: "floor-drain", familyName: "Floor drain", typeName: '6" round top', category: "plumbing_fixture", starter: "FD", ports: ["w", "v"], size: [6, 6, 2], pipeIn: 2, symbol: "circle" },
  { slug: "floor-sink", familyName: "Floor sink", typeName: '12" square', category: "plumbing_fixture", starter: "FS", ports: ["w", "v"], size: [12, 12, 8], pipeIn: 3 },
  { slug: "trench-drain", familyName: "Trench drain", typeName: '6" x 48"', category: "plumbing_fixture", starter: "TD", ports: ["w", "v"], size: [48, 6, 4], pipeIn: 3 },
  { slug: "hose-bibb", familyName: "Hose bibb", typeName: '3/4"', category: "plumbing_fixture", starter: "HB", ports: ["cw"], size: [4, 4, 4], pipeIn: 0.75, symbol: "circle" },
  { slug: "drinking-fountain", familyName: "Drinking fountain", typeName: "Bi-level", category: "plumbing_fixture", starter: "DF", ports: ["cw", "w", "v"], size: [38, 18, 36], pipeIn: 1.25 },
  { slug: "ice-maker", familyName: "Ice maker", typeName: "Undercounter", category: "plumbing_fixture", starter: "IM", ports: ["cw"], size: [24, 24, 34] },
  { slug: "dishwasher", familyName: "Dishwasher, commercial", typeName: "Door type", category: "plumbing_fixture", starter: "DW", ports: ["hw", "w", "power"], size: [26, 26, 60], pipeIn: 1.5, pumpedDischarge: true },
  { slug: "water-heater-tank", familyName: "Water heater, tank", typeName: "100 gal", category: "plumbing_fixture", starter: "WH-T", ports: ["cw", "hw", "hwr", "g"], size: [30, 30, 72], pipeIn: 1, heaterKind: "tank", symbol: "circle" },
  { slug: "water-heater-electric-tank", familyName: "Water heater, electric tank", typeName: "50 gal", category: "plumbing_fixture", starter: "WH-E", ports: ["cw", "hw", "power"], size: [22, 22, 60], pipeIn: 0.75, heaterKind: "tank", symbol: "circle" },
  { slug: "water-heater-gas-tankless", familyName: "Water heater, gas tankless", typeName: "Wall hung", category: "plumbing_fixture", starter: "WH-GT", ports: ["cw", "hw", "g"], size: [18, 10, 27], pipeIn: 0.75, heaterKind: "gas_tankless" },
  { slug: "water-heater-electric-tankless", familyName: "Water heater, electric tankless", typeName: "Point of use", category: "plumbing_fixture", starter: "WH-ET", ports: ["cw", "hw", "power"], size: [14, 4, 14], heaterKind: "electric_tankless" },
  { slug: "expansion-tank", familyName: "Expansion tank", typeName: "5 gal", category: "pipe_accessory", starter: "ET", ports: ["cw"], size: [11, 11, 15], pipeIn: 0.75, symbol: "circle" },
  { slug: "rpz", familyName: "Backflow preventer, reduced pressure zone", typeName: '2"', category: "pipe_accessory", starter: "RPZ", ports: ["in", "out"], size: [20, 6, 8], pipeIn: 2, inlineKind: "domestic_cold_water" },
  { slug: "prv", familyName: "Pressure reducing valve", typeName: '2"', category: "pipe_accessory", starter: "PRV", ports: ["in", "out"], size: [8, 6, 8], pipeIn: 2, inlineKind: "domestic_cold_water" },
  { slug: "water-meter", familyName: "Water meter", typeName: '2"', category: "pipe_accessory", starter: "MTR", ports: ["in", "out"], size: [12, 6, 8], pipeIn: 2, inlineKind: "domestic_cold_water" },
  { slug: "recirc-pump", familyName: "Recirculation pump", typeName: "Inline", category: "pipe_accessory", starter: "RP", ports: ["in", "out", "power"], size: [8, 6, 6], pipeIn: 0.75, inlineKind: "domestic_hot_water_return" },
  { slug: "grease-interceptor", familyName: "Grease interceptor", typeName: "100 gpm", category: "pipe_accessory", starter: "GI", ports: ["in", "out"], size: [87, 33, 46], pipeIn: 4, inlineKind: "sanitary" },
  { slug: "cleanout-floor", familyName: "Cleanout, floor", typeName: '4"', category: "pipe_accessory", starter: "FCO", ports: ["w"], size: [6, 6, 2], pipeIn: 4, symbol: "circle" },
  { slug: "cleanout-wall", familyName: "Cleanout, wall", typeName: '4"', category: "pipe_accessory", starter: "WCO", ports: ["w"], size: [6, 2, 6], pipeIn: 4 },
  { slug: "cleanout-inline", familyName: "Cleanout, in-line", typeName: '4" wye with plug', category: "pipe_accessory", starter: "CO", ports: ["in", "out"], size: [8, 6, 6], pipeIn: 4, inlineKind: "sanitary" },
  { slug: "cleanout", familyName: "Cleanout", typeName: '4"', category: "pipe_accessory", starter: "CO", ports: ["w"], size: [5, 5, 5], pipeIn: 4, symbol: "circle" },
  { slug: "vtr", familyName: "Vent through roof", typeName: '3"', category: "pipe_accessory", starter: "VTR", ports: ["v"], size: [4, 4, 12], pipeIn: 3, symbol: "circle" },
  { slug: "gas-regulator", familyName: "Gas pressure regulator", typeName: '1"', category: "pipe_accessory", starter: "GR", ports: ["in", "out"], size: [8, 5, 8], pipeIn: 1, inlineKind: "natural_gas" },
  { slug: "sediment-trap", familyName: "Sediment trap", typeName: '3/4"', category: "pipe_accessory", starter: "ST", ports: ["g"], size: [3, 3, 8], pipeIn: 0.75 },
  { slug: "gas-range", familyName: "Gas range", typeName: '36"', category: "plumbing_fixture", starter: "G-RANGE", ports: ["g"], size: [36, 34, 36], pipeIn: 0.75 },
  { slug: "gas-fryer", familyName: "Gas fryer", typeName: '18"', category: "plumbing_fixture", starter: "G-FRYER", ports: ["g"], size: [18, 34, 48], pipeIn: 0.75 },
  { slug: "gas-grill", familyName: "Gas flat top grill", typeName: '36"', category: "plumbing_fixture", starter: "G-GRILL", ports: ["g"], size: [36, 34, 18], pipeIn: 0.5 },
  { slug: "gas-meter", familyName: "Gas meter", typeName: '2" commercial', category: "pipe_accessory", starter: "GM", ports: ["in", "out"], size: [16, 12, 18], pipeIn: 2, inlineKind: "natural_gas" },
  { slug: "roof-drain", familyName: "Roof drain", typeName: '4" dome', category: "pipe_accessory", starter: "RD", ports: ["out"], size: [15, 15, 12], pipeIn: 4, inlineKind: "storm", symbol: "circle" },
  { slug: "overflow-roof-drain", familyName: "Roof drain, overflow", typeName: '4" w/ 2" dam', category: "pipe_accessory", starter: "ORD", ports: ["out"], size: [15, 15, 12], pipeIn: 4, inlineKind: "storm", symbol: "circle" },
  { slug: "booster-pump", familyName: "Domestic water booster pump", typeName: "Duplex 60 gpm", category: "pipe_accessory", starter: "BP", ports: ["in", "out", "power"], size: [36, 24, 48], pipeIn: 2, inlineKind: "domestic_cold_water" },
  { slug: "buffer-tank", familyName: "Hot water buffer tank", typeName: "120 gal vertical", category: "pipe_accessory", starter: "BT", ports: ["cw", "hw", "hwr"], size: [28, 28, 64], pipeIn: 2, symbol: "circle" },
  { slug: "water-softener", familyName: "Water softener", typeName: "Commercial simplex", category: "pipe_accessory", starter: "WS", ports: ["in", "out", "w", "power"], size: [42, 22, 66], pipeIn: 1.5, inlineKind: "domestic_cold_water" },
  { slug: "condensate-neutralizer", familyName: "Condensate neutralizer", typeName: "Inline 500 MBH", category: "pipe_accessory", starter: "CN", ports: ["in", "out"], size: [16, 4, 4], pipeIn: 0.75, inlineKind: "condensate" },
  { slug: "mixing-valve", familyName: "Thermostatic mixing valve", typeName: '1" master', category: "pipe_accessory", starter: "TMV", ports: ["cw", "hw", "out"], size: [10, 6, 9], pipeIn: 1, inlineKind: "domestic_hot_water" },
  { slug: "trap-primer", familyName: "Trap primer", typeName: '1/2" pressure-drop', category: "pipe_accessory", starter: "TP", ports: ["cw", "out"], size: [6, 4, 8], pipeIn: 0.5, inlineKind: "domestic_cold_water", symbol: "circle" },
  { slug: "sump-pump", familyName: "Storm sump pump", typeName: "24\" basin, 40 gpm", category: "pipe_accessory", starter: "SP", ports: ["out", "v", "power"], size: [24, 24, 30], pipeIn: 2, inlineKind: "storm", symbol: "circle", pumpedDischarge: true },
  { slug: "dcva", familyName: "Backflow preventer, double check valve assembly", typeName: '2"', category: "pipe_accessory", starter: "DCVA", ports: ["in", "out"], size: [18, 6, 8], pipeIn: 2, inlineKind: "domestic_cold_water" },
  { slug: "pvb", familyName: "Backflow preventer, pressure vacuum breaker", typeName: '1"', category: "pipe_accessory", starter: "PVB", ports: ["in", "out"], size: [8, 5, 10], pipeIn: 1, inlineKind: "domestic_cold_water", symbol: "circle" },
];

/**
 * Building-sewer parts the drainage checks read (`drainage/types.ts`): the
 * existing manhole or public sewer tie-in, a sewage ejector and a backwater
 * valve. Their values are instance parameters typed in Properties.
 */
const DRAINAGE_ROLE: ParamDef = { name: "drainage_role", label: "Drainage role", kind: "choice", choices: ["sewer_connection", "drain_outfall", "sewage_pump", "backwater_valve"] };
const num = (name: string, label: string, unit: ParamDef["unit"] = "none"): ParamDef => ({ name, label, kind: "number", unit, min: 0 });
/** An elevation from project zero: below grade is negative, so no minimum. */
const elevation = (name: string, label: string): ParamDef => ({ name, label, kind: "length", unit: "mm" });

interface DrainageSpec {
  readonly slug: string;
  readonly familyName: string;
  readonly typeName: string;
  readonly role: "sewer_connection" | "sewage_pump" | "backwater_valve";
  readonly size: readonly [number, number, number];
  readonly pipeIn: number;
  readonly instanceParams: readonly ParamDef[];
  readonly symbol: "rect" | "circle";
}

const DRAINAGE: readonly DrainageSpec[] = [
  {
    slug: "sanitary-manhole-existing",
    familyName: "Sanitary manhole (existing)",
    typeName: "Public sewer",
    role: "sewer_connection",
    size: [48, 48, 24],
    pipeIn: 6,
    symbol: "circle",
    instanceParams: [
      elevation("sewer_invert", "Sewer invert"),
      elevation("sewer_rim", "Upstream manhole cover"),
      { name: "elevation_confidence", label: "Elevations are", kind: "choice", choices: ["verified", "assumed", "field_verify"] },
      num("building_drain_size_in", "Building drain size (in)"),
      num("building_drain_slope_in_per_ft", "Building drain slope (in/ft)"),
      len("building_drain_length", "Building drain length"),
      len("drain_depth_below_floor", "Drain depth below a floor"),
      // Grease routing (plumbing/grease.ts): the sewer owner as the code study names it, and an optional project rule.
      txt("sewer_authority", "Sewer authority (from the code study)"),
      txt("grease_fixtures", "Fixtures to the grease interceptor"),
    ],
  },
  {
    slug: "sewage-ejector",
    familyName: "Sewage ejector",
    typeName: "Duplex grinder",
    role: "sewage_pump",
    size: [36, 36, 48],
    pipeIn: 4,
    symbol: "circle",
    instanceParams: [num("pump_rated_gpm", "Rated flow", "gpm"), num("pump_rated_head_ft", "Rated head (ft)"), num("pump_inflow_gpm", "Design inflow", "gpm"), num("pump_head_ft", "Total head (ft)"), { name: "backwater_valve", label: "Backwater valve", kind: "boolean" }],
  },
  { slug: "backwater-valve", familyName: "Backwater valve", typeName: '4"', role: "backwater_valve", size: [14, 8, 8], pipeIn: 4, symbol: "rect", instanceParams: [] },
];

function drainagePart(spec: DrainageSpec, version: string): LibraryEntry {
  const [w, d, h] = spec.size;
  const inline: FixtureSpec = { slug: spec.slug, familyName: spec.familyName, typeName: spec.typeName, category: "pipe_accessory", starter: "", ports: ["in", "out"], size: spec.size, pipeIn: spec.pipeIn, inlineKind: "sanitary" };
  const isManhole = spec.slug === "sanitary-manhole-existing";
  const geometry: GeometryPrimitive[] = isManhole
    ? [
        // Precast 48" Ø concrete manhole barrel (bottom base to upper cone)
        { kind: "cylinder", center: [0, 0, { param: "height", scale: 0.42 }], radius: half("width"), height: { param: "height", scale: 0.84 }, axis: "z" },
        // Reduced concrete eccentric cone throat (34" Ø)
        { kind: "cylinder", center: [0, 0, { param: "height", scale: 0.9 }], radius: { param: "width", scale: 0.35 }, height: { param: "height", scale: 0.16 }, axis: "z" },
        // Cast-iron 24" Ø manhole frame & cover sitting flush at finished rim
        { kind: "cylinder", center: [0, 0, { param: "height", add: 12 }], radius: 12 * IN, height: 24, axis: "z" },
      ]
    : [{ kind: "box", center: [0, 0, half("height")], size: [p("width"), p("depth"), p("height")] }];
  const definition: PartTypeDefinition = {
    familyName: spec.familyName,
    typeName: spec.typeName,
    category: "pipe_accessory",
    description: "Starter part for the building sewer checks; type its elevations and ratings in Properties (verify for permit work).",
    typeParams: [len("width", "Width"), len("depth", "Depth"), len("height", "Height"), len("connection_size", "Connection size"), DRAINAGE_ROLE, txt("material_id", "Material"), ...(spec.role === "sewage_pump" ? [bool("pumped_discharge", "Pumped discharge")] : [])],
    typeValues: { width: w * IN, depth: d * IN, height: h * IN, connection_size: spec.pipeIn * IN, drainage_role: spec.role, material_id: "plumbing_gas.cast_iron_dwv", ...(spec.role === "sewage_pump" ? { pumped_discharge: true } : {}) },
    instanceParams: [txt("room", "Room"), ...spec.instanceParams],
    connectors: spec.role === "backwater_valve" ? [connector("in", inline), connector("out", inline)] : [connector("in", inline)],
    geometry,
    symbol: spec.symbol === "circle" ? [{ kind: "circle", center: [0, 0], radius: half("width") }] : [{ kind: "rect", center: [0, 0], size: [p("width"), p("depth")] }],
    tagFields: ["mark"],
    source: { kind: "builtin", libraryVersion: version },
  };
  return { id: `builtin:plumbing-${spec.slug}@1`, definition };
}

/**
 * A point-of-connection / outfall terminal where a drain leaves the building
 * (to storm, to sewer, to an approved receptor, or to an existing connection).
 * Accepts any gravity liquid drain service and pipe size on its `in` port, and
 * registers as a gravity outfall for sizing, riser diagrams and open-end checks.
 */
function drainOutfall(version: string): LibraryEntry {
  const definition: PartTypeDefinition = {
    familyName: "Drain outfall",
    typeName: "Point of connection",
    category: "pipe_accessory",
    description: "Point-of-connection / outfall terminal where a drain leaves the building (to storm, to sewer, to approved receptor, or to existing). Accepts any gravity drain service and size.",
    typeParams: [len("width", "Width"), len("depth", "Depth"), len("height", "Height"), len("connection_size", "Connection size"), DRAINAGE_ROLE, txt("material_id", "Material")],
    typeValues: { width: 8 * IN, depth: 8 * IN, height: 8 * IN, connection_size: 4 * IN, drainage_role: "drain_outfall", material_id: "plumbing_gas.cast_iron_dwv" },
    instanceParams: [
      txt("room", "Room"),
      { name: "outfall_destination", label: "Outfall destination", kind: "choice", choices: ["to_storm", "to_sewer", "to_approved_receptor", "to_existing"], default: "to_existing" },
      txt("outfall_label", "Outfall note (e.g. EX. 6\" STORM)"),
      elevation("sewer_invert", "Outfall invert"),
      elevation("sewer_rim", "Overflow / rim elevation"),
      { name: "elevation_confidence", label: "Elevations are", kind: "choice", choices: ["verified", "assumed", "field_verify"] },
    ],
    connectors: [
      { id: "in", label: "Drain inlet", domain: "pipe", systemKind: "sanitary", flowDirection: "in", position: [neg("width"), 0, 0], direction: [-1, 0, 0], shape: "round", diameter: p("connection_size"), endType: pipeEndTypeFor("sanitary") },
    ],
    geometry: [
      { kind: "cylinder", center: [0, 0, 0], radius: { param: "width", scale: 0.42 }, height: { param: "width", scale: 0.5 }, axis: "x" },
      { kind: "cylinder", center: [{ param: "width", scale: -0.35 }, 0, 0], radius: { param: "width", scale: 0.25 }, height: { param: "width", scale: 0.3 }, axis: "x" },
    ],
    symbol: [
      { kind: "circle", center: [0, 0], radius: { param: "width", scale: 0.42 } },
      { kind: "polyline", points: [[{ param: "width", scale: -0.45 }, 0], [{ param: "width", scale: 0.45 }, 0]], closed: false },
      { kind: "polyline", points: [[{ param: "width", scale: 0.15 }, { param: "depth", scale: 0.28 }], [{ param: "width", scale: 0.45 }, 0], [{ param: "width", scale: 0.15 }, { param: "depth", scale: -0.28 }]], closed: false },
    ],
    tagFields: ["mark"],
    source: { kind: "builtin", libraryVersion: version },
  };
  return { id: "builtin:plumbing-drain-outfall@1", definition };
}

/**
 * A generic condensate pump: the lift for a unit whose drain can't fall to a
 * receptor. It stands for no product. Its size and pipe connections are
 * placeholders, and the lift and flow it needs are blank until someone types
 * them. The discharge is pumped, so a route from it may rise; the inlet takes
 * gravity drainage and keeps its slope rules.
 */
function condensatePump(version: string): LibraryEntry {
  const definition: PartTypeDefinition = {
    familyName: "Condensate pump",
    typeName: "Generic, size and rating not selected",
    category: "pipe_accessory",
    description: "Generic, not a product. Its size and connections are placeholders. Type the lift and flow the job needs, then pick a pump rated for both. No rating is stated or checked here.",
    typeParams: [len("width", "Width"), len("depth", "Depth"), len("height", "Height"), len("inlet_size", "Inlet connection"), len("discharge_size", "Discharge connection"), txt("accessory_role", "Accessory role"), txt("material_id", "Material"), bool("pumped_discharge", "Pumped discharge")],
    typeValues: { width: 12 * IN, depth: 6 * IN, height: 6 * IN, inlet_size: 0.75 * IN, discharge_size: 0.5 * IN, accessory_role: "condensate_pump", material_id: "plumbing_gas.pvc_white", pumped_discharge: true },
    instanceParams: [
      txt("room", "Room"),
      txt("serves", "Serves"),
      len("pump_lift_needed", "Lift needed (pump to highest point)"),
      num("pump_flow_needed_gpm", "Condensate flow needed", "gpm"),
      txt("pump_duty_source", "Where the lift and flow come from"),
    ],
    connectors: [
      { id: "in", label: "Gravity inlet", domain: "pipe", systemKind: "condensate", flowDirection: "in", position: [neg("width"), 0, { param: "height", scale: 0.75 }], direction: [-1, 0, 0], shape: "round", diameter: p("inlet_size"), endType: pipeEndTypeFor("condensate") },
      { id: "out", label: "Pumped discharge", domain: "pipe", systemKind: "condensate", flowDirection: "out", position: [{ param: "width", scale: 0.25 }, 0, p("height")], direction: [0, 0, 1], shape: "round", diameter: p("discharge_size"), endType: pipeEndTypeFor("condensate") },
    ],
    geometry: [{ kind: "box", center: [0, 0, half("height")], size: [p("width"), p("depth"), p("height")] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [p("width"), p("depth")] }, { kind: "circle", center: [{ param: "width", scale: 0.25 }, 0], radius: { param: "depth", scale: 0.3 } }],
    tagFields: ["mark"],
    source: { kind: "builtin", libraryVersion: version },
  };
  return { id: "builtin:plumbing-condensate-pump@1", definition };
}

function legacyPlumbingStarterTypes(version: string): readonly LibraryEntry[] {
  const src: PartTypeDefinition["source"] = { kind: "builtin", libraryVersion: version };
  const wc: LibraryEntry = {
    id: "builtin:water-closet-floor@1",
    definition: {
      familyName: "Water closet, floor mounted",
      typeName: "Flush valve, 1.28 gpf",
      category: "plumbing_fixture",
      typeParams: [num("fixture_units", "Drainage fixture units", "count"), num("flush_gpf", "Flush volume (gal/flush)", "none"), len("waste_size", "Waste connection"), len("cw_size", "Cold water connection")],
      typeValues: { fixture_units: 4, flush_gpf: 1.28, waste_size: 3 * IN, cw_size: 1 * IN },
      instanceParams: [{ name: "accessible", label: "Accessible (ADA)", kind: "boolean", default: false }],
      connectors: [
        { id: "waste", label: "Waste", domain: "pipe", systemKind: "sanitary", flowDirection: "out", position: [-150, 0, 0], direction: [0, 0, -1], shape: "round", diameter: p("waste_size"), endType: "plumbing_gas.no_hub" },
        { id: "cw", label: "Cold water", domain: "pipe", systemKind: "domestic_cold_water", flowDirection: "in", position: [-370, 0, 300], direction: [-1, 0, 0], shape: "round", diameter: p("cw_size"), endType: "plumbing_gas.threaded" },
      ],
      geometry: [
        { kind: "box", center: [-280, 0, 380], size: [180, 500, 760] },
        { kind: "extrusion", profile: [[-190, -180], [150, -180], [400, -100], [430, 0], [400, 100], [150, 180], [-190, 180]], z: 0, height: 400 },
      ],
      symbol: [
        { kind: "rect", center: [-280, 0], size: [180, 500] },
        { kind: "polyline", points: [[-190, -180], [150, -180], [400, -100], [430, 0], [400, 100], [150, 180], [-190, 180]], closed: true },
      ],
      tagFields: ["mark"],
      source: src,
    },
  };
  const lav: LibraryEntry = {
    id: "builtin:lavatory-wall@1",
    definition: {
      familyName: "Lavatory, wall hung",
      hosting: "wall_face",
      typeName: '20" x 18"',
      category: "plumbing_fixture",
      typeParams: [len("width", "Width"), len("depth", "Depth"), num("fixture_units", "Drainage fixture units", "count"), len("waste_size", "Waste connection"), len("supply_size", "Water connections")],
      typeValues: { width: 20 * IN, depth: 18 * IN, fixture_units: 1, waste_size: 1.25 * IN, supply_size: 0.5 * IN },
      instanceParams: [{ name: "accessible", label: "Accessible (ADA)", kind: "boolean", default: false }, { ...len("rim_height", "Rim height"), default: 34 * IN, max: 1200 }],
      connectors: [
        { id: "waste", label: "Waste", domain: "pipe", systemKind: "sanitary", flowDirection: "out", position: [0, 0, { param: "rim_height", add: -250 }], direction: [0, 1, 0], shape: "round", diameter: p("waste_size"), endType: "plumbing_gas.solvent_weld" },
        { id: "cw", label: "Cold water", domain: "pipe", systemKind: "domestic_cold_water", flowDirection: "in", position: [100, 0, { param: "rim_height", add: -150 }], direction: [0, 1, 0], shape: "round", diameter: p("supply_size"), endType: "plumbing_gas.threaded" },
        { id: "hw", label: "Hot water", domain: "pipe", systemKind: "domestic_hot_water", flowDirection: "in", position: [-100, 0, { param: "rim_height", add: -150 }], direction: [0, 1, 0], shape: "round", diameter: p("supply_size"), endType: "plumbing_gas.threaded" },
      ],
      geometry: [
        { kind: "box", center: [0, neg("depth"), { param: "rim_height", add: -100 }], size: [p("width"), p("depth"), 200] },
        { kind: "box", center: [0, -100, { param: "rim_height", add: -240 }], size: [120, 200, 120] },
      ],
      symbol: [{ kind: "rect", center: [0, neg("depth")], size: [p("width"), p("depth")] }, { kind: "circle", center: [0, { param: "depth", scale: -0.55 }], radius: { param: "width", scale: 0.3 } }],
      tagFields: ["mark"],
      source: src,
    },
  };
  return [wc, lav];
}

export function plumbingStarterTypes(version: string): LibraryEntry[] {
  return [...FIXTURES.map((spec) => fixture(spec, version)), ...DRAINAGE.map((spec) => drainagePart(spec, version)), drainOutfall(version), condensatePump(version), ...legacyPlumbingStarterTypes(version)];
}
