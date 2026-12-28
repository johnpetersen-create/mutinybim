import { GeometryReader, lengthScale, readStep, rootedEntities, type BasePlacement } from "../src";
import { IfcText } from "./i9-fixtures";

/** A made-up IFC file for the tests of moves and of the export onto the original file, and where its objects stand. */

export type Unit = "mm" | "m" | "ft" | "in";
const MM: Readonly<Record<Unit, number>> = { mm: 1, m: 1000, ft: 304.8, in: 25.4 };
export const LINK: BasePlacement = { dx: 12_345.6, dy: -7012.3, dz: 0, rotationDeg: 30 };

function inUnit(text: string, unit: Unit): string {
  if (unit === "m") return text.replace(".LENGTHUNIT.,.MILLI.,.METRE.", ".LENGTHUNIT.,$,.METRE.");
  return unit === "in" ? text.replace("'FOOT'", "'INCH'").replace("IFCLENGTHMEASURE(0.3048)", "IFCLENGTHMEASURE(0.0254)") : text;
}

/** Two walls apart from each other (one turned), each with doors, a table, a diffuser on Level 2 and a linked curtain wall with no body. */
export function scene(unit: Unit = "mm", edit: (t: IfcText, k: number, ids: Record<string, number>) => void = () => undefined): string {
  const k = 1 / MM[unit];
  const t = IfcText.start(unit === "ft" || unit === "in" ? "ft" : "mm");
  t.storey("Level 1", 0);
  t.storey("Level 2", 3500 * k);
  const a = t.wall("Level 1", "Wall A", [0, 0], 6000 * k, 200 * k, 3000 * k);
  const b = t.wall("Level 1", "Wall B", [0, 9000 * k], 5000 * k, 200 * k, 3000 * k, 25);
  t.pset("Pset_WallCommon", [a, b], { FireRating: "1 HR" });
  const door = t.door("Level 1", a, [0, 0], 1500 * k, 900 * k, 2100 * k, "D-1");
  const door2 = t.door("Level 1", a, [0, 0], 4000 * k, 900 * k, 2100 * k, "D-2");
  const table = t.product("Level 1", "IFCFURNISHINGELEMENT", "Table", [4000 * k, 2000 * k, 0], t.body([t.extrude(t.rect(1800 * k, 900 * k), 750 * k)]));
  const diffuser = t.product("Level 2", "IFCAIRTERMINAL", "Diffuser", [5000 * k, 4000 * k, 2700 * k], t.body([t.extrude(t.rect(600 * k, 600 * k), 300 * k)]), ".DIFFUSER.", { tag: "SD-1" });
  const front = t.product("Level 1", "IFCCURTAINWALL", "Storefront", [0, 5000 * k, 0], null, ".NOTDEFINED.");
  edit(t, k, { a, b, door, door2, table, diffuser, front });
  return inUnit(t.text(), unit);
}

export const names = (text: string) => new Map(rootedEntities(readStep(text)).map((e) => [e.name ?? "", e.globalId]));

/** Every product's origin and east axis in the file's world, mm, by name (and GlobalId, when two share a name). */
export function places(text: string): Map<string, readonly number[]> {
  const file = readStep(text.replace(/^\u00ef\u00bb\u00bf/, ""), true);
  const reader = new GeometryReader(file, lengthScale(file));
  const out = new Map<string, readonly number[]>();
  for (const e of rootedEntities(file)) {
    const at = file.entities.get(e.id)?.args[5];
    if (at?.kind !== "ref" || file.entities.get(at.id)?.type !== "IFCLOCALPLACEMENT") continue;
    const f = reader.placement(at);
    out.set(`${e.name ?? e.type} ${e.globalId}`, [f.o.x, f.o.y, f.o.z, f.x.x, f.x.y]);
  }
  return out;
}

/** The names of what stands elsewhere, with how far it went, to a thousandth of a millimetre. */
export function went(before: string, after: string): Record<string, number[]> {
  const [a, b] = [places(before), places(after)];
  expect([...b.keys()]).toEqual([...a.keys()]);
  const out: Record<string, number[]> = {};
  for (const [name, p] of a) {
    const d = b.get(name)!.map((v, i) => Math.round((v - p[i]!) * 1000) / 1000 + 0);
    if (d.some((v) => v !== 0)) out[name.replace(/ [^ ]+$/, "") + (out[name.replace(/ [^ ]+$/, "")] ? " 2" : "")] = d;
  }
  return out;
}

export const linesOf = (text: string) => text.split("\n");
