/**
 * @jest-environment node
 *
 * A wall whose own shape is cut back from the side over part of a face, by an upright plane bounded by an outline, comes
 * in with a recess there when that piece is a box square to it. Revit writes walls with a recess drawn in their profile
 * so. Any other such cut keeps the wall linked and says why, and any other class reads the same shape as before.
 * Made-up files only.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { executeCommand, landImport, measureElement, planIfcImport, SIDE_CUTS, validateModel, withUpgradePolicy, type ModelState, type Wall, type WallRecess } from "@permitzip/bim-kernel";
import { readIfcSource } from "../src";
import { IfcText, hostModel } from "./i9-fixtures";

beforeAll(() => installFirstPartyAddOns());

type P2 = readonly [number, number];
type P3 = readonly [number, number, number];
const L = 6000, T = 200, H = 2800;

/** One cut: what lies past a plane through `at` on the side `n` points to, within `ring` (across the plane, up it). */
interface Cut { readonly at: P3; readonly n: P3; readonly ring?: readonly P2[]; readonly flag?: "T" | "F"; readonly boundZ?: P3; readonly curved?: boolean }

const box = (from: number, to: number, bottom: number, top: number): P2[] => [[from, bottom], [to, bottom], [to, top], [from, top]];
/** Taken off the left face (+y) or the right one, `depth` deep. `ring` runs along the wall. */
const left = (depth: number, ring: readonly P2[], more: Partial<Cut> = {}): Cut => ({ at: [0, T / 2 - depth, 0], n: [0, 1, 0], ring, ...more });
const right = (depth: number, ring: readonly P2[], more: Partial<Cut> = {}): Cut => ({ at: [0, depth - T / 2, 0], n: [0, -1, 0], ring, ...more });
/** Taken off the far end, from `x` on: `ring` runs across the wall. */
const end = (x: number, ring: readonly P2[]): Cut => ({ at: [x, 0, 0], n: [1, 0, 0], ring });
const FULL = box(1500, 4200, 0, H);
const DEEP = left(57, FULL), OTHER = right(57, FULL);

interface Extra { readonly deg?: number; readonly schema?: "IFC4" | "IFC2X3"; readonly door?: number; readonly outline?: readonly P2[]; readonly as?: string; readonly more?: (t: IfcText, wall: number, solid: number) => void; readonly mapped?: boolean; readonly beside?: boolean; readonly scale?: number }

function file(cuts: readonly Cut[], extra: Extra = {}): string {
  const t = IfcText.start();
  t.storey("Level 1", 0);
  const four = extra.schema !== "IFC2X3", k = extra.scale ?? 1;
  let solid = t.extrude(extra.outline ? t.polygon(extra.outline.map(([x, y]) => [x * k, y * k])) : t.rect(L * k, T * k, [(L * k) / 2, 0]), H * k);
  for (const c of cuts) {
    const [x, y, z] = c.at, at: P3 = [x * k, y * k, z * k];
    // An outline's own axes: along the plane, level, and up it, so its z runs with the plane's normal or against it.
    const flat = Math.hypot(c.n[0], c.n[1]) || 1, across: P3 = [Math.abs(c.n[1]) / flat, (Math.sign(-c.n[1]) * c.n[0]) / flat, 0];
    const level: P3 = Math.abs(c.n[1]) < 1e-9 ? [0, 1, 0] : across;
    const z3: P3 = c.boundZ ?? [level[1], -level[0], 0];
    const plane = t.add("IFCPLANE", `#${t.axis3(at, c.flag === "T" ? [-c.n[0], -c.n[1], -c.n[2]] : c.n)}`);
    const flag = `.${c.flag ?? "F"}.`;
    let half: number;
    if (!c.ring) half = t.add("IFCHALFSPACESOLID", `#${plane},${flag}`);
    else {
      const pts = c.ring.map(([u, v]) => `#${t.pt(u * k, v * k)}`);
      const line = t.add("IFCPOLYLINE", `(${[...pts, pts[0]].join(",")})`);
      const bound = c.curved ? t.add("IFCTRIMMEDCURVE", `#${t.add("IFCCIRCLE", `#${t.axis3([0, 0, 0])},500.`)},(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(360.)),.T.,.PARAMETER.`) : line;
      half = t.add("IFCPOLYGONALBOUNDEDHALFSPACE", `#${plane},${flag},#${t.axis3(at.map((v, i) => (i === 2 ? 0 : v)) as unknown as P3, z3, level)},#${bound}`);
    }
    solid = t.add("IFCBOOLEANCLIPPINGRESULT", `.DIFFERENCE.,#${solid},#${half}`);
  }
  const a = ((extra.deg ?? 0) * Math.PI) / 180;
  let shape = t.body([solid, ...(extra.beside ? [t.extrude(t.rect(500, 500, [9000, 0]), 500)] : [])], "Body", "Clipping");
  if (extra.mapped) {
    const rep = t.add("IFCSHAPEREPRESENTATION", `$,'Body','Clipping',(#${solid})`);
    const map = t.add("IFCREPRESENTATIONMAP", `#${t.axis3([0, 0, 0])},#${rep}`);
    const op = t.add("IFCCARTESIANTRANSFORMATIONOPERATOR3D", `$,$,#${t.pt(0, 0, 0)},1.,$`);
    shape = t.body([t.add("IFCMAPPEDITEM", `#${map},#${op}`)], "Body", "MappedRepresentation");
  }
  const cls = extra.as ?? "IFCWALL";
  const wall = t.product("Level 1", cls, "Wall", [0, 0, 0], shape, four || cls !== "IFCWALL" ? (cls === "IFCMEMBER" ? ".MEMBER." : cls === "IFCSLAB" ? ".FLOOR." : cls === "IFCBUILDINGELEMENTPROXY" ? "$" : ".STANDARD.") : "", { axis: [Math.cos(a), Math.sin(a), 0] });
  if (extra.door !== undefined) t.door("Level 1", wall, [0, 0], extra.door, 900, 2100, "D1");
  extra.more?.(t, wall, solid);
  return four ? t.text() : t.text().replace("FILE_SCHEMA(('IFC4'))", "FILE_SCHEMA(('IFC2X3'))");
}

const all = <R>(fn: () => R): R => withUpgradePolicy(() => true, fn);
const read = (text: string) => readIfcSource(text, { sourceId: "ver-1", label: "Side cuts", disciplines: ["architecture"] });

function imported(text: string, wallCutsBlocked?: string) {
  const host = hostModel();
  return all(() => {
    const plan = planIfcImport(read(text), { model: host, referenceId: "ref", sourceKey: "v1", ...(wallCutsBlocked ? { wallCutsBlocked } : {}) });
    const landed = landImport(host, plan.records);
    expect(landed.dropped).toEqual([]);
    const walls = Object.values(landed.model.elements).filter((e): e is Wall => e.kind === "wall" && e.id.startsWith("imp."));
    return { plan, model: landed.model, walls, wall: walls[0], linked: plan.report.classes.flatMap((c) => c.linked.map((l) => l.reason)), notes: plan.report.notes };
  });
}

const shapes = (w: Wall | undefined): Partial<WallRecess>[] => (w?.cuts ?? []).map(({ id: _id, kind: _kind, ...rest }) => rest);
const volume = (m: ModelState, w: Wall | undefined) => (measureElement(m.elements, w!)?.values["qto.volume"] ?? NaN) * 1e9;
const geometryOf = (text: string) => read(text).products.find((p) => p.name === "Wall")!.geometry;
const LEFT_SHAPE = { face: "left", fromMm: 1500, toMm: 4200, bottomMm: 0, topMm: H, depthMm: 57 };
const RIGHT_SHAPE = { ...LEFT_SHAPE, face: "right" };
const NOT_READ = "its shape is cut by another shape";
const because = (why: string) => `its shape is cut from the side, and that isn't a recess a wall here can hold: ${why}`;

describe("the piece that is read", () => {
  it.each([["F", 0], ["T", 0], ["F", 30], ["T", 210]] as const)("is the outline pushed out to the face, with the agreement flag %s, turned %i degrees", (flag, deg) => {
    const { unread, extrusions } = geometryOf(file([{ ...DEEP, flag }], { deg }));
    expect(unread).toBe(SIDE_CUTS);
    const [piece, ...rest] = extrusions[0]?.sideCuts ?? [];
    expect(rest).toEqual([]);
    const a = (deg * Math.PI) / 180;
    const back = (p: { x: number; y: number; z: number }) => [p.x * Math.cos(a) + p.y * Math.sin(a), -p.x * Math.sin(a) + p.y * Math.cos(a), p.z].map((v) => Math.round(v * 1e6) / 1e6 + 0);
    expect(piece!.base.map(back)).toEqual([[1500, 43, 0], [4200, 43, 0], [4200, 43, H], [1500, 43, H]]);
    expect(back(piece!.along)).toEqual([0, 57, 0]);
  });

  it("is the same in a mapped shape and in a file in feet", () => {
    const plain = imported(file([DEEP])).wall;
    expect(shapes(imported(file([DEEP], { mapped: true })).wall)).toEqual(shapes(plain));
    const feet = file([DEEP], { scale: 1 / 304.8 }).replace(/IFCSIUNIT\(\*,\.LENGTHUNIT\.,\.MILLI\.,\.METRE\.\)/, "IFCCONVERSIONBASEDUNIT(#990001,.LENGTHUNIT.,'FOOT',#990002)")
      .replace("ENDSEC;\nEND-ISO", "#990001=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);\n#990002=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#990003);\n#990003=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\nENDSEC;\nEND-ISO");
    expect(feet).toContain("'FOOT'");
    const [cut] = shapes(imported(feet).wall);
    expect(cut).toMatchObject({ face: "left", bottomMm: 0 });
    expect([cut?.fromMm, cut?.toMm, cut?.depthMm].map((v) => Math.round((v ?? 0) * 10) / 10)).toEqual([1500, 4200, 57]);
  });

  it.each<[string, readonly Cut[], Extra]>([
    ["a plane that isn't upright", [left(57, FULL, { n: [0, 1, -0.1] })], {}],
    ["a plane that isn't upright, its outline drawn square to it", [left(57, FULL, { n: [0, 1, -0.1], boundZ: [0, 1, -0.1] })], {}],
    ["an upright plane with no outline, at an angle to the wall", [{ at: [5000, 0, 0], n: [1, 0.5, 0] }], {}],
    ["an outline drawn another way than the cut goes", [left(57, FULL, { boundZ: [0, 0, 1] })], {}],
    ["a curved outline", [left(57, FULL, { curved: true })], {}],
    ["an outline that crosses itself", [left(57, [[1500, 0], [4200, H], [4200, 0], [1500, H]])], {}],
    ["with its top cut too", [DEEP, { at: [0, 0, 2500], n: [0, 0, 1] }], {}],
    ["with its foot cut too", [DEEP, { at: [0, 0, 300], n: [0, 0, -1] }], {}],
    ["beside another solid", [DEEP], { beside: true }],
  ])("isn't read, so the wall stays linked as before: %s", (_what, cuts, extra) => {
    for (const list of [cuts, [...cuts].reverse()]) {
      const { walls, linked } = imported(file(list, extra));
      expect([walls, linked]).toEqual([[], [NOT_READ]]);
    }
  });

  it("keeps what is read today: a cut that takes nothing, a slice off an end or a face", () => {
    const nothing = geometryOf(file([left(0, FULL)])), whole = geometryOf(file([left(50, box(0, L, 0, H))])), short = geometryOf(file([{ at: [5500, 0, 0], n: [1, 0, 0] }]));
    for (const g of [nothing, whole, short]) {
      expect(g.unread).toBeNull();
      expect(g.extrusions[0]).not.toHaveProperty("sideCuts");
    }
    expect(imported(file([left(50, box(0, L, 0, H))])).wall).toMatchObject({ thickness: 150 });
  });

  it.each(["IFCSLAB", "IFCMEMBER", "IFCBUILDINGELEMENTPROXY"])("is for walls only: %s with the same shape reads as before", (as) => {
    const { unread, extrusions } = geometryOf(file([DEEP, OTHER], { as }));
    expect(unread).toBe("cut by another shape");
    expect(extrusions).toHaveLength(1);
    expect(extrusions[0]).not.toHaveProperty("sideCuts");
    const { plan, linked } = imported(file([DEEP, OTHER], { as }));
    expect(plan.records.filter((r) => !["building", "level"].includes(r.kind) && r.id.startsWith("imp."))).toEqual([]);
    expect(linked).toEqual([expect.stringContaining(as === "IFCMEMBER" ? "could not verify a matching box" : "cut by another shape")]);
  });
});

describe("a wall cut back from the side", () => {
  it.each(["IFC4", "IFC2X3"] as const)("comes in with a recess in each face, its full height (%s)", (schema) => {
    for (const deg of [0, 25, 180]) {
      const { linked, wall, model, notes } = imported(file([DEEP, OTHER], { schema, deg }));
      expect(linked).toEqual([]);
      expect(shapes(wall)).toEqual([LEFT_SHAPE, RIGHT_SHAPE]);
      expect(volume(model, wall) / 1e6).toBeCloseTo((L * T * H - 2 * 2700 * 57 * H) / 1e6, 0);
      expect(notes).toContain("2 cuts that stop part way through a wall came in as recesses, in 1 wall");
      expect(validateModel(model)).toEqual([]);
    }
  });

  it("has the same id every time and in any order, one a person can remove the recess by", () => {
    const text = (cuts: readonly Cut[]) => file(cuts).replace(/(=IFCWALL\()'[^']*'/, "$1'2O2Fr$$t4X7Zf8NOew3FLa1'");
    const first = imported(text([DEEP, OTHER]));
    expect(first.wall?.cuts?.map((c) => c.id)).toEqual(["2O2Fr-t4X7Zf8NOew3FLa1.L1500.0", "2O2Fr-t4X7Zf8NOew3FLa1.R1500.0"]);
    expect(imported(text([OTHER, DEEP])).wall).toEqual(first.wall);
    const gone = all(() => executeCommand(first.model, { type: "set_wall_cut", wallId: first.wall!.id, cutId: "2O2Fr-t4X7Zf8NOew3FLa1.L1500.0", cut: null }));
    if (!gone.ok) throw new Error(gone.error.message);
    expect(shapes(gone.model.elements[first.wall!.id] as Wall)).toEqual([RIGHT_SHAPE]);
  });

  it("stays linked when a malformed file gives an opening the id its recess would get", () => {
    const text = (guid: string) => file([DEEP], { more: (t, wall) => {
      const rel = t.storeyPlacements.get("Level 1") ?? null;
      const hole = t.add("IFCOPENINGELEMENT", `'${guid}',$,'Opening',$,$,#${t.place(rel, t.axis3([5000, 90, 700]))},#${t.body([t.extrude(t.rect(800, 100), 1300)])},$,.OPENING.`);
      t.add("IFCRELVOIDSELEMENT", `${t.guid()},$,$,$,#${wall},#${hole}`);
    } }).replace(/(=IFCWALL\()'[^']*'/, "$1'2O2Fr$$t4X7Zf8NOew3FLa1'");
    expect(imported(text("2O2Fr$t4X7Zf8NOew3FLa2")).wall?.cuts).toHaveLength(2);
    const { walls, linked } = imported(text("2O2Fr$t4X7Zf8NOew3FLa1.L1500.0"));
    expect(walls).toEqual([]);
    expect(linked).toContainEqual(because("an opening in the wall has the id it would get"));
  });

  it("part of its height, to an end, and from a plane across the wall", () => {
    expect(shapes(imported(file([left(57, box(1500, 4200, 700, 2000))])).wall)).toEqual([{ ...LEFT_SHAPE, bottomMm: 700, topMm: 2000 }]);
    expect(shapes(imported(file([left(57, box(5000, L + 500, 700, H + 100))])).wall)).toEqual([{ face: "left", fromMm: 5000, bottomMm: 700, topMm: H, depthMm: 57 }]);
    // The plane faces the wall's end; its outline, across the wall, holds the piece to one face.
    expect(shapes(imported(file([end(5000, box(43, 300, 700, 2000))])).wall)).toEqual([{ face: "left", fromMm: 5000, bottomMm: 700, topMm: 2000, depthMm: 57 }]);
  });

  it("with an end cut off as well, before it or after it", () => {
    const off: Cut = { at: [5000, 0, 0], n: [1, 0, 0] };
    const [a, b] = [[DEEP, off], [off, DEEP]].map((cuts) => imported(file(cuts)).wall);
    expect(shapes(a)).toEqual([LEFT_SHAPE]);
    expect(Math.hypot(a!.end.x - a!.start.x, a!.end.y - a!.start.y)).toBeCloseTo(5000, 3);
    expect({ ...b, id: "", provenance: null, cuts: shapes(b) }).toEqual({ ...a, id: "", provenance: null, cuts: shapes(a) });
  });

  it("takes one piece inside another once, and leaves out one that misses the wall", () => {
    // Stepped, then the whole corner; the same twice; one past the end.
    const stepped: P2[] = [[1500, 0], [4200, 0], [4200, 900], [2500, 900], [2500, H], [1500, H]];
    for (const more of [left(57, stepped), DEEP, left(30, box(2000, 2500, 100, 900)), left(57, box(6500, 7000, 0, H))]) {
      for (const cuts of [[DEEP, more], [more, DEEP]]) {
        const { linked, wall } = imported(file(cuts));
        expect(linked).toEqual([]);
        expect(shapes(wall)).toEqual([LEFT_SHAPE]);
      }
    }
    expect(imported(file([left(57, stepped), left(57, box(1500, 4198, 0, H))])).linked).toEqual([because("it isn't a box square to the wall")]);
  });

  it("beside a door and a niche the file cuts with an opening", () => {
    const text = file([left(57, box(500, 1500, 0, H))], { door: 5000, more: (t, wall) => {
      const rel = t.storeyPlacements.get("Level 1") ?? null;
      const hole = t.add("IFCOPENINGELEMENT", `${t.guid()},$,'Opening',$,$,#${t.place(rel, t.axis3([3000, 90, 700]))},#${t.body([t.extrude(t.rect(800, 100), 1300)])},$,.OPENING.`);
      t.add("IFCRELVOIDSELEMENT", `${t.guid()},$,$,$,#${wall},#${hole}`);
    } });
    const { linked, wall, model } = imported(text);
    expect(linked).toEqual([]);
    expect(shapes(wall)).toEqual(expect.arrayContaining([{ ...LEFT_SHAPE, fromMm: 500, toMm: 1500 }, { face: "left", fromMm: 2600, toMm: 3400, bottomMm: 700, topMm: 2000, depthMm: 60 }]));
    expect(wall?.cuts).toHaveLength(2);
    expect(Object.values(model.elements).filter((e) => e.kind === "opening")).toHaveLength(1);
  });

  it("just inside each limit", () => {
    expect(shapes(imported(file([left(5.5, FULL)])).wall)[0]?.depthMm).toBe(5.5);
    expect(shapes(imported(file([left(T - 5.5, FULL)])).wall)[0]?.depthMm).toBe(T - 5.5);
    expect(imported(file([left(97, FULL), right(97, FULL)])).wall?.cuts).toHaveLength(2);
  });

  it.each<[string, readonly Cut[], Extra, string]>([
    ["a notch right through an end", [end(5000, box(-300, 300, 700, 2000))], {}, "it goes right through the wall"],
    ["a hole right through, from a plane at the far face", [left(T, box(2000, 3000, 700, 2000))], {}, "it goes right through the wall"],
    ["a slot in an end that reaches neither face", [end(5000, box(-40, 40, 700, 2000))], {}, "it is inside the wall and reaches neither face"],
    ["an outline with a step in it", [left(57, [[1500, 0], [4200, 0], [4200, 900], [2500, 900], [2500, H], [1500, H]])], {}, "it isn't a box square to the wall"],
    ["an outline with a sloped top", [left(57, [[1500, 0], [4200, 0], [4200, 900], [1500, 1200]])], {}, "it isn't a box square to the wall"],
    ["a plane at a small angle to the face", [left(57, FULL, { n: [0.03, 1, 0] })], {}, "it isn't a box square to the wall"],
    ["under 5 mm deep", [left(4.5, FULL)], {}, "it goes under 0.197\" into the wall"],
    ["under 5 mm of wall behind it", [left(T - 4.5, FULL)], {}, "it leaves under 0.197\" of wall behind it"],
    ["back to back with 4 mm between", [left(98, FULL), right(98, FULL)], {}, "it leaves almost no wall between it and a recess in the other face"],
    ["two that overlap in one face", [DEEP, left(90, box(4000, 5000, 500, 900))], {}, "it overlaps another recess on the same face, and a wall here keeps them apart"],
    ["two from the same place, one deeper and lower", [DEEP, left(90, box(1500, 4200, 0, 900))], {}, "it overlaps another recess on the same face, and a wall here keeps them apart"],
    ["over a door", [DEEP], { door: 4300 }, "it overlaps a door, a window or another opening, and a wall here keeps them apart"],
    ["stopping inside a mitred end", [left(57, box(5000, 6100, 0, H))], { outline: [[0, -100], [6000, -100], [6200, 100], [0, 100]] }, "it starts or stops inside the wall's angled or stepped end"],
    ["over the whole face of a wall drawn corner by corner", [left(57, box(-10, L + 10, 0, H))], { outline: [[0, -100], [L, -100], [L, 100], [0, 100]] }, "it takes off the wall's whole face"],
    ["over the whole face of a wall with a mitred end", [left(57, box(-10, 6300, 0, H))], { outline: [[0, -100], [6000, -100], [6200, 100], [0, 100]] }, "it takes off the wall's whole face"],
    ["in a curtain wall", [DEEP], { more: (t, wall) => t.pset("MutinyBIM_Architecture", [wall], { WallFunction: "CURTAIN" }) }, "a glazed or curtain wall has no recesses here"],
    ["two reasons, in one order", [left(4.5, FULL), end(5000, box(-300, 300, 700, 2000))], {}, "it goes right through the wall; it goes under 0.197\" into the wall"],
  ])("keeps the wall linked: %s", (_what, cuts, extra, why) => {
    for (const list of [cuts, [...cuts].reverse()]) {
      const { walls, linked } = imported(file(list, extra));
      expect(walls).toEqual([]);
      expect(linked).toContainEqual(because(why));
    }
  });

  it("says a curved or stepped wall isn't one straight piece, whatever is cut from it", () => {
    const { walls, linked } = imported(file([DEEP], { outline: [[0, -100], [6000, -100], [6000, 100], [3000, 100], [3000, 900], [0, 900]] }));
    expect(walls).toEqual([]);
    expect(linked).toEqual([expect.stringContaining("its footprint isn't one straight piece")]);
  });

  it("a server that can't store recesses gets no such wall", () => {
    const blocked = "the server can't store recesses in walls yet";
    const { walls, linked } = imported(file([left(20, box(100, 150, 500, 550))]), blocked);
    expect([walls, linked]).toEqual([[], [blocked]]);
  });
});

describe("a wall whose top slopes across its thickness, cut back as well", () => {
  // 300 mm in 1,000 across: 2,800 high at its right face, 2,740 at its left.
  const SLOPE: Cut = { at: [0, -T / 2, H], n: [0, 0.3 / Math.hypot(0.3, 1), 1 / Math.hypot(0.3, 1)] };
  const LOW = H - 0.3 * T;
  /** Taken off its foot up to `top`, under its left face. */
  const foot = (from: number, to: number, top: number): Cut => ({ at: [0, 0, top], n: [0, 0, -1], boundZ: [0, 0, 1], ring: [[43, -from], [110, -from], [110, -to], [43, -to]] });
  const FOOT_WHY = "its foot is cut under part of its thickness, and that isn't a recess a wall here can hold: its wall's top or foot isn't level";

  it("comes in with that top when nothing else is cut", () => {
    const { linked, wall } = imported(file([SLOPE]));
    expect([linked, wall?.height, wall?.cuts]).toEqual([[], H, undefined]);
    expect(wall?.bodyProfile?.map((s) => [Math.round(s.leftTopMm ?? NaN), Math.round(s.rightTopMm ?? NaN)])).toEqual([[LOW, H], [LOW, H]]);
  });

  it.each<[string, Cut, string]>([
    ["a cut from the side over part of a face", left(57, box(1500, 4200, 0, 1500)), NOT_READ],
    ["one up to the top of the lower face", left(57, box(1500, 4200, 0, LOW)), NOT_READ],
    ["one over the whole of the lower face and no higher", left(57, box(0, L, 0, LOW)), NOT_READ],
    ["one in the taller face", right(57, FULL), NOT_READ],
    ["a cut in its foot", foot(1500, 4200, 400), FOOT_WHY],
    ["one up to the top of the lower face, from the foot", foot(1500, 4200, LOW), FOOT_WHY],
    ["one over the whole face, from the foot", foot(-10, L + 10, H + 10), FOOT_WHY],
  ])("stays linked with %s, in either order", (_what, cut, why) => {
    for (const cuts of [[SLOPE, cut], [cut, SLOPE]]) {
      const { walls, linked } = imported(file(cuts));
      expect([walls, linked]).toEqual([[], [why]]);
    }
  });

  it("comes in thinner, with the top the file has, when a whole face is cut back from the side", () => {
    for (const cuts of [[SLOPE, left(57, box(0, L, 0, H))], [left(57, box(0, L, 0, H)), SLOPE]]) {
      const { linked, wall, model } = imported(file(cuts));
      // A wall's top is kept to the whole millimetre.
      const low = Math.round(H - 0.3 * 143);
      expect([linked, wall?.height, wall?.cuts]).toEqual([[], H, undefined]);
      expect(wall?.thickness).toBeCloseTo(143, 6);
      expect(wall?.bodyProfile?.map((s) => [s.leftTopMm, s.rightTopMm])).toEqual([[low, H], [low, H]]);
      expect(volume(model, wall) / 1e6).toBeCloseTo((L * 143 * ((H + low) / 2)) / 1e6, 0);
    }
  });
});
