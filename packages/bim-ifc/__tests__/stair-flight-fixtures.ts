/** A stair written as its flights, the way Revit writes one: an `IfcStair` with no shape of its own aggregating pan flights and a landing slab. */
import { IfcText } from "./i9-fixtures";

export const LEVELS = [
  { id: "L1", name: "Level 1", elevationMm: 0 },
  { id: "L2", name: "Level 2", elevationMm: 4570 },
];
export const RISE = 4570 / 26;
export const GOING = 280;
export const WIDTH = 1100;

export interface FlightSpec {
  /** Foot of the run, centred across it, and the way it climbs (a unit axis). */
  readonly foot: readonly [number, number];
  readonly u: readonly [number, number];
  readonly risers: number;
  /** How much wider its first tread is than the rest, each side. */
  readonly firstWiderMm?: number;
  /** Inset each leading and trailing tread edge, keeping the same centre and pitch. */
  readonly insetMm?: number;
  /** Floor under its first riser. */
  readonly z0: number;
}

/** A pan flight: per tread a 50 mm plate over its going, per rise a 12.5 mm riser plate, in world coordinates. */
function flightBody(t: IfcText, f: FlightSpec, scale: number): number {
  const [ux, uy] = f.u;
  const [nx, ny] = [-uy, ux];
  const quad = (a0: number, a1: number, half = WIDTH / 2): (readonly [number, number])[] => {
    const p = (a: number, c: number): readonly [number, number] => [(f.foot[0] + ux * a + nx * c) / scale, (f.foot[1] + uy * a + ny * c) / scale];
    return [p(a0, -half), p(a1, -half), p(a1, half), p(a0, half)];
  };
  const items: number[] = [];
  for (let i = 0; i < f.risers; i++) items.push(t.extrude(t.polygon(quad(i * GOING, i * GOING + 12.5)), RISE / scale, t.axis3([0, 0, (f.z0 + i * RISE) / scale])));
  for (let i = 0; i < f.risers - 1; i++) items.push(t.extrude(t.polygon(quad(i * GOING + (f.insetMm ?? 0), (i + 1) * GOING - (f.insetMm ?? 0), WIDTH / 2 + (i === 0 ? (f.firstWiderMm ?? 0) : 0))), 50 / scale, t.axis3([0, 0, (f.z0 + (i + 1) * RISE - 50) / scale])));
  return t.body(items);
}

export function stairFile(predefined: string, flights: readonly FlightSpec[], landing: readonly (readonly [number, number])[] | null, opts: { units?: "m" | "ft"; statedRisers?: number; more?: (t: IfcText) => void } = {}): string {
  const scale = opts.units === "ft" ? 304.8 : opts.units === "m" ? 1000 : 1;
  const t = IfcText.start(opts.units === "ft" ? "ft" : "mm");
  t.storey("Level 1", 0);
  t.storey("Level 2", 4570 / scale);
  const stair = t.product("Level 1", "IFCSTAIR", "Stair:Concrete Pan", [0, 0, 0], null, `.${predefined}.`);
  const parts = flights.map((f, i) => t.product("Level 1", "IFCSTAIRFLIGHT", `Stair:Concrete Pan:${i + 1}`, [0, 0, 0], flightBody(t, f, scale), `${f.risers},${f.risers - 1},${RISE / scale},${GOING / scale},.STRAIGHT.`));
  if (opts.statedRisers !== undefined) {
    const n = t.add("IFCPROPERTYSINGLEVALUE", `'NumberOfRiser',$,IFCINTEGER(${opts.statedRisers}),$`);
    const set = t.add("IFCPROPERTYSET", `${t.guid()},$,'Pset_StairFlightCommon',$,(#${n})`);
    t.add("IFCRELDEFINESBYPROPERTIES", `${t.guid()},$,$,$,(#${parts[0]}),#${set}`);
  }
  if (landing) {
    const z = (flights[0]?.risers ?? 0) * RISE;
    parts.push(t.product("Level 1", "IFCSLAB", "Landing", [0, 0, 0], t.body([t.extrude(t.polygon(landing.map(([x, y]) => [x / scale, y / scale])), 50 / scale, t.axis3([0, 0, (z - 50) / scale]))]), ".LANDING."));
  }
  t.add("IFCRELAGGREGATES", `${t.guid()},$,$,$,#${stair},(${parts.map((p) => `#${p}`).join(",")})`);
  opts.more?.(t);
  const text = t.text();
  return opts.units === "m" ? text.replace(".MILLI.,.METRE.", "$,.METRE.") : text;
}

// The Clinic's half-turn stair: 12 risers north, a 1150 mm landing, 14 risers back south beside them past a 385 mm well.
export const F1: FlightSpec = { foot: [0, 0], u: [0, 1], risers: 12, z0: 0 };
export const F2: FlightSpec = { foot: [WIDTH + 385, 11 * GOING], u: [0, -1], risers: 14, z0: 12 * RISE };
export const LANDING: (readonly [number, number])[] = [[-WIDTH / 2, 11 * GOING], [WIDTH * 1.5 + 385, 11 * GOING], [WIDTH * 1.5 + 385, 11 * GOING + 1150], [-WIDTH / 2, 11 * GOING + 1150]];
