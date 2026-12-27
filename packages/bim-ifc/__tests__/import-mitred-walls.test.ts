/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { OPENING_SILL_KEY, hostSolidBlocks, landImport, lineJoinsOf, wallBodyProfile, type BimElement } from "@permitzip/bim-kernel";
import { importIfc, readIfcSource } from "../src";
import { hostModel, IfcText } from "./i9-fixtures";

/**
 * Walls whose ends are cut at an angle in the file (mitred corners) convert: their footprint, less the points a file
 * adds where another wall touches a face, is one straight piece of one thickness. The model draws the angled end
 * again where the wall meets its neighbour, so a ring of such walls comes out as the file has it; a wall whose angled
 * end doesn't (its neighbour stayed linked, or a third wall meets the corner) still converts, and the report says
 * how far off it is drawn. A curved, tapered, stepped or L-shaped footprint stays linked. Synthetic STEP only.
 *
 * Fails on the old code: a footprint with angled ends, or with a point on a face, stayed linked ("its footprint isn't
 * a rectangle"), and the doors and windows in it with it.
 */

beforeAll(() => installFirstPartyAddOns());

type Pt = readonly [number, number];
const num = (n: number): string => (Number.isInteger(n) ? `${n}.` : String(n));

function wallOf(f: IfcText, name: string, pts: readonly Pt[], height = 3000): number {
  return f.product("Level 1", "IFCWALL", name, [0, 0, 0], f.body([f.extrude(f.polygon(pts), height)]), ".STANDARD.");
}

/** A window or door centred at `x` on a wall along +x whose centre line is y = `y`, from `z` up. */
function filler(f: IfcText, wall: number, kind: "door" | "window", mark: string, x: number, y: number, z: number, width: number, height: number): number {
  const at = [x, y, z] as const;
  const pos = f.place(f.storeyPlacements.get("Level 1") ?? null, f.axis3(at));
  const hole = f.add("IFCOPENINGELEMENT", `${f.guid()},$,'Opening',$,$,#${pos},#${f.body([f.extrude(f.rect(width, 400), height)])},$,.OPENING.`);
  f.add("IFCRELVOIDSELEMENT", `${f.guid()},$,$,$,#${wall},#${hole}`);
  const source = f.product("Level 1", kind === "door" ? "IFCDOOR" : "IFCWINDOW", mark, at, f.body([f.extrude(f.rect(width, 50), height)]), `${num(height)},${num(width)}`, { tag: mark });
  f.add("IFCRELFILLSELEMENT", `${f.guid()},$,$,$,#${hole},#${source}`);
  return source;
}

function plan(f: IfcText) {
  const text = f.text();
  const model = hostModel();
  const opts = { model, referenceId: "ref", sourceKey: "v1", sourceId: "v1", label: "Mitres", disciplines: ["architecture"] };
  const planned = importIfc(text, opts);
  const products = readIfcSource(text, opts).products;
  const byName = new Map<string, BimElement>();
  for (const [sourceId, id] of planned.converted) {
    const r = planned.records.find((x) => x.id === id);
    const name = products.find((p) => p.sourceId === sourceId)?.name;
    if (r && name) byName.set(name, r);
  }
  const landed = landImport(model, planned.records);
  expect(landed.dropped).toEqual([]);
  const linked = planned.report.classes.flatMap((c) => c.linked.map((l) => l.reason));
  return { planned, byName, landed: landed.model, notes: planned.report.notes, linked };
}

/** Largest distance from a corner of one outline to the nearest corner of the other, both ways. */
function cornerGap(x: readonly { x: number; y: number }[], y: readonly Pt[]): number {
  const ys = y.map(([px, py]) => ({ x: px, y: py }));
  const one = (m: readonly { x: number; y: number }[], n: readonly { x: number; y: number }[]) => Math.max(...m.map((p) => Math.min(...n.map((q) => Math.hypot(p.x - q.x, p.y - q.y)))));
  return Math.max(one(x, ys), one(ys, x));
}

// A ring 8000 × 6000 outside, 200 thick, each wall mitred at both corners; the south wall has a point on its inner face where a partition touches it.
const SOUTH: Pt[] = [[0, 0], [8000, 0], [7800, 200], [4125, 200], [200, 200]];
const EAST: Pt[] = [[8000, 0], [8000, 6000], [7800, 5800], [7800, 200]];
const NORTH: Pt[] = [[8000, 6000], [0, 6000], [200, 5800], [7800, 5800]];
const WEST: Pt[] = [[0, 6000], [0, 0], [200, 200], [200, 5800]];

describe("walls with angled ends on import", () => {
  it("a ring of four mitred walls converts, with its window and the door under a window, and is drawn as the file has it", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    const south = wallOf(f, "South", SOUTH);
    wallOf(f, "East", EAST);
    const north = wallOf(f, "North", NORTH);
    wallOf(f, "West", WEST);
    filler(f, south, "window", "W-S", 4000, 100, 925.5, 1200, 760);
    filler(f, north, "door", "D-N", 3000, 5900, 0, 900, 2100);
    filler(f, north, "window", "W-N", 3000, 5900, 2300, 900, 500);
    const { byName, landed, notes, linked } = plan(f);
    expect(linked).toEqual([]);
    expect(notes).toEqual([]);
    expect(get(byName, "South")).toMatchObject({ kind: "wall", start: { x: 100, y: 100 }, end: { x: 7900, y: 100 }, thickness: 200 });
    for (const [name, pts] of [["South", [[0, 0], [8000, 0], [7800, 200], [200, 200]]], ["East", EAST], ["North", NORTH], ["West", WEST]] as const) {
      const joins = lineJoinsOf(landed.elements, get(byName, name).id);
      expect([name, joins?.cleanups.map((c) => c.style)]).toEqual([name, ["miter", "miter"]]);
      expect([name, cornerGap(joins?.outline ?? [], pts) <= 0.2]).toEqual([name, true]);
    }
    const window = get(byName, "W-S");
    expect(window).toMatchObject({ kind: "opening", offset: 3900, values: { [OPENING_SILL_KEY]: 925.5 } });
    // The door and the window over it each have their hole in the north wall's body.
    const northWall = get(byName, "North");
    if (northWall.kind !== "wall") throw new Error("not a wall");
    const blocks = hostSolidBlocks(landed.elements, northWall, northWall.height, wallBodyProfile(northWall)) ?? [];
    const door = get(byName, "D-N");
    const over = get(byName, "W-N");
    if (door.kind !== "opening" || over.kind !== "opening") throw new Error("not openings");
    const atDoor = blocks.filter((b) => {
      const along = b.outline.map((p) => (p.x - northWall.start.x) * Math.sign(northWall.end.x - northWall.start.x));
      return Math.min(...along) < door.offset && Math.max(...along) > door.offset;
    }).map((b) => [b.z0, b.z1]);
    expect(atDoor).toEqual([[2100, 2300], [2800, 3000]]);
  });

  it("a lone mitred wall converts, and the report says its ends are drawn square and how far off", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    wallOf(f, "South", SOUTH);
    const { byName, notes, linked } = plan(f);
    expect(linked).toEqual([]);
    expect(get(byName, "South")).toMatchObject({ kind: "wall", thickness: 200 });
    expect(notes).toEqual([expect.stringMatching(/^South: the file cuts it at an angle where it meets another wall, but both ends are drawn up to .+ off the file's outline \(no wall meeting it there came in on the same level, so that end is drawn square\); check those corners$/)]);
  });

  it("a third wall at a mitred corner: both mitred walls convert, and the report names the ones drawn off the file", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    const t = 200;
    wallOf(f, "A", [[-5000, 0], [0, 0], [-t, t], [-5000, t]]);
    wallOf(f, "B", [[0, 0], [0, 5000], [-t, 5000], [-t, t]]);
    wallOf(f, "C", [[0, 0], [3000, 0], [3000, t], [0, t]]);
    const { byName, notes, linked } = plan(f);
    expect(linked).toEqual([]);
    expect([...byName.keys()].sort()).toEqual(["A", "B", "C"]);
    expect(notes.length).toBeGreaterThan(0);
    for (const n of notes) expect(n).toMatch(/^[AB]: the file cuts it at an angle where it meets another wall, but one end is drawn up to .+ off the file's outline \(.+\); check that corner$/);
  });

  it.each([
    ["a finely faceted curved wall", (() => {
      const R = 600_000;
      const bow = (x: number) => Math.sqrt(R * R - x * x) - Math.sqrt(R * R - 3000 * 3000);
      const xs: number[] = [];
      for (let x = -3000; x <= 3000; x += 100) xs.push(x);
      return [...xs.map((x): Pt => [x, bow(x)]), ...[...xs].reverse().map((x): Pt => [x, bow(x) + 200])];
    })()],
    ["a wall with a 50 mm step in one face", [[0, 0], [6000, 0], [6000, 200], [3000, 200], [3000, 250], [0, 250]] as Pt[]],
    ["an L-shaped wall", [[0, 0], [3000, 0], [3000, 200], [200, 200], [200, 3000], [0, 3000]] as Pt[]],
    ["a tapered wall", [[0, 0], [6000, 0], [6000, 300], [0, 200]] as Pt[]],
  ])("%s stays linked, and says why", (_name, pts) => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    wallOf(f, "Odd", pts);
    const { byName, linked } = plan(f);
    expect(byName.has("Odd")).toBe(false);
    expect(linked).toEqual(["its footprint isn't one straight piece of one thickness (it is curved, tapered or stepped, an end is cut sharper than 30 degrees, or it is shorter than it is thick)"]);
  });
});

function get(byName: ReadonlyMap<string, BimElement>, name: string): BimElement {
  const r = byName.get(name);
  if (!r) throw new Error(`${name} didn't convert`);
  return r;
}

it.each([1, 1.008])("checks the drawn corners of a mapped rectangular wall after Y scale %s", (scale) => {
  const f = IfcText.start();
  f.storey("Level 1", 0);
  const piece = f.extrude(f.rect(4000, 400, [0, 0], [1, 1]), 3000);
  const rep = f.add("IFCSHAPEREPRESENTATION", `#${f.context},'Body','SweptSolid',(#${piece})`);
  const map = f.add("IFCREPRESENTATIONMAP", `#${f.axis3([0, 0, 0])},#${rep}`);
  const transform = f.add("IFCCARTESIANTRANSFORMATIONOPERATOR3DNONUNIFORM", `$,$,#${f.pt(0, 0, 0)},1.,$,${num(scale)},1.`);
  const item = f.add("IFCMAPPEDITEM", `#${map},#${transform}`);
  f.product("Level 1", "IFCWALL", "Mapped", [0, 0, 0], f.body([item], "Body", "MappedRepresentation"), ".STANDARD.");
  const { byName, notes } = plan(f);
  expect(byName.get("Mapped")?.kind).toBe("wall");
  // A skew of less than half a degree still moves each corner by 1.6 mm.
  if (scale === 1) expect(notes).toEqual([]);
  else expect(notes.join(" ")).toContain("drawn square");
});
