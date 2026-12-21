/**
 * Pipe and duct pieces drawn as Revit's IFC2X3 export draws them, for the fitting kinds tests: connection points
 * with no place of their own, fittings with no kind said, the system only in each piece's "Mechanical" set.
 */
import type { IfcText } from "./i9-fixtures";
import { join, port, start, type P3 } from "./revit-mep-fixtures";

export const SUPPLY = { "System Classification": "Supply Air", "System Name": "Mechanical Supply Air 1" };

export interface Piece {
  readonly id: number;
  readonly ports: number[];
}

/** A round duct from `a` to `b` of radius `r`, with `ports` connection points that have no place. */
export function duct(t: IfcText, name: string, a: P3, b: P3, r: number, ports = 2): Piece {
  const d: P3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const l = Math.hypot(...d);
  const u: P3 = [d[0] / l, d[1] / l, d[2] / l];
  const shape = t.body([t.extrude(t.circle(r), l, t.axis3(a, u, Math.abs(u[2]) > 0.9 ? [1, 0, 0] : [-u[1], u[0], 0]))]);
  const id = t.product("Level 1", "IFCDUCTSEGMENT", name, [0, 0, 0], shape, "$");
  t.pset("Mechanical", [id], SUPPLY);
  return { id, ports: Array.from({ length: ports }, (_, i) => port(t, id, `Port ${i + 1}`, null)) };
}

/**
 * A level rectangular duct along x from `x0` to `x1`, `w` wide (y) and `h` high (z) about the centre line at
 * (`y`, `z`): its section pushed along its length, as an extrusion along x. `ports` connection points with no place.
 */
export function rectDuct(t: IfcText, name: string, x0: number, x1: number, y: number, z: number, w: number, h: number, ports = 2): Piece {
  const shape = t.body([t.extrude(t.rect(h, w), x1 - x0, t.axis3([x0, y, z], [1, 0, 0], [0, 0, 1]))]);
  const id = t.product("Level 1", "IFCDUCTSEGMENT", name, [0, 0, 0], shape, "$");
  t.pset("Mechanical", [id], SUPPLY);
  return { id, ports: Array.from({ length: ports }, (_, i) => port(t, id, `Port ${i + 1}`, null)) };
}

/** A rectangular duct from `a` along `dir` (a unit vector) for `length`, `w` wide and `h` high, its height up. */
export function rectDuctAlong(t: IfcText, name: string, a: P3, dir: P3, length: number, w: number, h: number, ports = 2): Piece {
  const shape = t.body([t.extrude(t.rect(h, w), length, t.axis3(a, dir, [0, 0, 1]))]);
  const id = t.product("Level 1", "IFCDUCTSEGMENT", name, [0, 0, 0], shape, "$");
  t.pset("Mechanical", [id], SUPPLY);
  return { id, ports: Array.from({ length: ports }, (_, i) => port(t, id, `Port ${i + 1}`, null)) };
}

/** A fitting whose body is the box from `min` to `max`, no kind said, with `ports` connection points that have no place. */
export function fitting(t: IfcText, name: string, min: P3, max: P3, ports: number): Piece {
  const box = t.extrude(t.rect(max[0] - min[0], max[1] - min[1], [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2]), max[2] - min[2], t.axis3([0, 0, min[2]]));
  const id = t.product("Level 1", "IFCDUCTFITTING", name, [0, 0, 0], t.body([box]), "$");
  t.pset("Mechanical", [id], SUPPLY);
  return { id, ports: Array.from({ length: ports }, (_, i) => port(t, id, `Port ${i + 1}`, null)) };
}

/** A fitting whose body is a disc of radius `r` on x from `x0` to `x1`, about (`y`, `z`), no kind said, with one connection point that has no place. */
export function disc(t: IfcText, name: string, x0: number, x1: number, r: number, y = 0, z = 3000): Piece {
  const shape = t.body([t.extrude(t.circle(r), x1 - x0, t.axis3([x0, y, z], [1, 0, 0], [0, 0, 1]))]);
  const id = t.product("Level 1", "IFCDUCTFITTING", name, [0, 0, 0], shape, "$");
  t.pset("Mechanical", [id], SUPPLY);
  return { id, ports: [port(t, id, "Port 1", null)] };
}

/** A tap the model refuses: a branch off a level rectangular trunk 40 mm from the trunk's end, too near it for a branch. */
export function nearEndTap(): IfcText {
  const t = start();
  const trunk = rectDuct(t, "Trunk", 0, 2040, 0, 3150, 600, 300, 3);
  const b = duct(t, "Branch", [2000, 350, 3210], [2000, 1500, 3210], 75);
  const tap = fitting(t, "Takeoff", [1960, 300, 3110], [2040, 350, 3310], 2);
  join(t, trunk.ports[2]!, tap.ports[0]!);
  join(t, tap.ports[1]!, b.ports[0]!);
  return t;
}
