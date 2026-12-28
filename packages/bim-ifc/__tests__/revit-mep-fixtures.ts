import { importIfc } from "../src";
import { hostModel, IfcText } from "./i9-fixtures";

/**
 * Synthetic pipe and duct runs written the way Revit's IFC export writes them (by hand, no vendor file): straight
 * pieces and fittings with a port at each opening, joined port to port, in no IFC system, the system and material
 * only in each piece's own "Mechanical" property set, and fittings with no predefined type. Millimetres, IFC4
 * entity names (the IFC2X3 general entities read as these; see import-legacy-flow-entities.test.ts).
 */

export type P3 = readonly [number, number, number];

export interface Piece {
  readonly id: number;
  /** Its ports' ids, in the order given. */
  readonly ports: readonly number[];
}

export const READ = { referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label: "Revit MEP", disciplines: ["mechanical"] };

export function start(): IfcText {
  const t = IfcText.start();
  t.storey("Level 1", 0);
  return t;
}

const sub = (a: P3, b: P3): P3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const unit = (v: P3): P3 => {
  const l = Math.hypot(...v);
  return [v[0] / l, v[1] / l, v[2] / l];
};
/** Any direction square to `v`. */
const across = (v: P3): P3 => (Math.abs(v[2]) > 0.9 ? [1, 0, 0] : unit([-v[1], v[0], 0]));

/** A port at `at` (world, as the storey is at 0) facing `facing`, on product `owner`; with no `at`, a port with no place (Revit's IFC2X3 export writes them so). */
export function port(t: IfcText, owner: number, name: string, at: P3 | null, facing: P3 = [1, 0, 0]): number {
  const placement = at ? `#${t.place(t.storeyPlacements.get("Level 1") ?? null, t.axis3(at, facing, across(facing)))}` : "$";
  const id = t.add("IFCDISTRIBUTIONPORT", `${t.guid()},$,'${name}',$,$,${placement},$,.SOURCEANDSINK.`);
  t.add("IFCRELCONNECTSPORTTOELEMENT", `${t.guid()},$,$,$,#${id},#${owner}`);
  return id;
}

/** A straight piece from `a` to `b`: round (`r`, its outside radius) or a `w` by `h` rectangle, with a port at each end. */
export function segment(t: IfcText, entity: "IFCPIPESEGMENT" | "IFCDUCTSEGMENT", name: string, a: P3, b: P3, section: { readonly r: number } | { readonly w: number; readonly h: number }): Piece {
  const d = sub(b, a);
  const profile = "r" in section ? t.circle(section.r) : t.rect(section.w, section.h);
  const shape = t.body([t.extrude(profile, Math.hypot(...d), t.axis3(a, unit(d), across(unit(d))))]);
  const id = t.product("Level 1", entity, name, [0, 0, 0], shape, "$");
  return { id, ports: [port(t, id, "Start", a, unit(sub(a, b))), port(t, id, "End", b, unit(d))] };
}

/** A fitting at `at` with a port at each of `openings` (world points), each facing away from `at`. No predefined type. */
export function fitting(t: IfcText, entity: "IFCPIPEFITTING" | "IFCDUCTFITTING", name: string, at: P3, openings: readonly P3[]): Piece {
  const shape = t.body([t.extrude(t.rect(20, 20), 20, t.axis3([at[0], at[1], at[2] - 10]))]);
  const id = t.product("Level 1", entity, name, [0, 0, 0], shape, "$");
  return { id, ports: openings.map((o, i) => port(t, id, `Port ${i + 1}`, o, unit(sub(o, at)))) };
}

/** Joins two ports. */
export function join(t: IfcText, a: number, b: number): void {
  t.add("IFCRELCONNECTSPORTS", `${t.guid()},$,$,$,#${a},#${b},$`);
}

/** An IFC material associated with the products. */
export function material(t: IfcText, name: string, products: readonly number[]): void {
  const m = t.add("IFCMATERIAL", `'${name}'`);
  t.add("IFCRELASSOCIATESMATERIAL", `${t.guid()},$,$,$,(${products.map((p) => `#${p}`).join(",")}),#${m}`);
}

/** Why each object stayed linked, one entry per object. */
export function linkedReasons(plan: ReturnType<typeof importIfc>): string[] {
  return plan.report.classes.flatMap((c) => c.linked.flatMap((l) => Array<string>(l.count).fill(l.reason)));
}

export function plan(t: IfcText): ReturnType<typeof importIfc> {
  return importIfc(t.text(), { model: hostModel(), ...READ });
}
