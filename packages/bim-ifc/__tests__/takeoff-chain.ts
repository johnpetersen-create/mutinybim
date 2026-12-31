import type { IfcText } from "./i9-fixtures";
import { join, segment, start, type P3 } from "./revit-mep-fixtures";

/**
 * A trunk 5 m long that rises `rise`, with `count` (up to 6) branches each off the side of the one before, a little too
 * near its end as the file draws it: each takeoff is refused only once the one before it is gone and its branch is back
 * at its drawn start. Beside it `alone` ducts and `walls` walls that have nothing to do with it.
 */
export function takeoffChain(count: number, opts: { readonly rise?: number; readonly alone?: number; readonly walls?: number } = {}): IfcText {
  const rise = opts.rise ?? 0;
  const t = start();
  const z = 3000 + rise / 2;
  const trunk = segment(t, "IFCDUCTSEGMENT", "Trunk", [0, 0, 3000], [5000, 0, 3000 + rise], { w: 400, h: 200 });
  const members = [trunk.id];
  const branches: readonly (readonly [P3, P3, number])[] = [
    [[4800, 250, z], [4800, 2250, z], 75], [[4925, 520, z], [6925, 520, z], 55], [[5195, 625, z], [5195, 2625, z], 38],
    [[5283, 895, z], [7283, 895, z], 25], [[5553, 970, z], [5553, 2970, z], 15], [[5618, 1240, z], [7618, 1240, z], 10],
  ];
  if (count > branches.length) throw new Error(`a chain has at most ${branches.length} takeoffs`);
  let host = trunk.id;
  for (const [i, [a, b, r]] of branches.slice(0, count).entries()) {
    const run = segment(t, "IFCDUCTSEGMENT", `Branch ${i + 1}`, a, b, { r });
    const back = i % 2 === 0;
    const body = t.extrude(back ? t.rect(r * 2, 50) : t.rect(50, r * 2), r * 2, t.axis3([a[0] - (back ? 0 : 25), a[1] - (back ? 25 : 0), z - r]));
    const id = t.product("Level 1", "IFCDUCTFITTING", `Takeoff ${i + 1}`, [0, 0, 0], t.body([body]), "$");
    const port = (owner: number) => {
      const own = t.add("IFCDISTRIBUTIONPORT", `${t.guid()},$,'Port',$,$,$,$,.SOURCEANDSINK.`);
      t.add("IFCRELCONNECTSPORTTOELEMENT", `${t.guid()},$,$,$,#${own},#${owner}`);
      return own;
    };
    join(t, port(host), port(id));
    join(t, run.ports[0]!, port(id));
    members.push(run.id, id);
    host = run.id;
  }
  for (let i = 0; i < (opts.alone ?? 0); i++) members.push(segment(t, "IFCDUCTSEGMENT", `Alone ${i}`, [0, 9000 + i * 1000, 3000], [3000, 9000 + i * 1000, 3000], { w: 400, h: 200 }).id);
  t.pset("Mechanical", members, { "System Classification": "Supply Air", "System Name": "Mechanical Supply Air 1" });
  for (let i = 0; i < (opts.walls ?? 0); i++) t.wall("Level 1", `Wall ${i + 1}`, [0, -3000 - i * 2000], 6000, 200, 3000);
  return t;
}
