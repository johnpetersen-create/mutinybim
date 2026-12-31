/**
 * @jest-environment node
 *
 * An opening that stops part way through its wall (a niche, a recessed cabinet, a pocket), or one the file calls a
 * recess, comes in as a recess in that face of the wall when it is a box square to it. When a cut can't be held as the
 * file has it, a small one is left out with a note, as before, and a larger one keeps the whole wall linked with the
 * reason, never drawn without it. A flat cut in the foot of the wall's own shape, at one face, is a recess as well.
 * Made-up files only.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { executeCommand, hostSolidBlocks, landImport, landImportChunk, importRefusals, measureElement, planIfcImport, pointInPolygon, signedPolygonArea, validateModel, wallBodyProfile, wallCutsOf, withUpgradePolicy, WALLS_CUTS_FEATURE, type ModelState, type Wall } from "@permitzip/bim-kernel";
import { readIfcSource } from "../src";
import { IfcText, hostModel } from "./i9-fixtures";

beforeAll(() => installFirstPartyAddOns());

type Schema = "IFC4" | "IFC2X3";
/** A box cut: `from`..`to` along the wall, `bottom`..`top` above its foot, `y0`..`y1` across it (its left is +100, its right -100). */
interface Cut { readonly from: number; readonly to: number; readonly bottom: number; readonly top: number; readonly y0: number; readonly y1: number; readonly recess?: boolean; readonly guid?: string }

/** 80 into the left face: 900 to 1700 along, 700 to 2000 up. */
const NICHE: Cut = { from: 900, to: 1700, bottom: 700, top: 2000, y0: 20, y1: 150 };
const L = 6000, T = 200, H = 2800;

interface Extra { readonly deg?: number; readonly schema?: Schema; readonly door?: { readonly at: number; readonly width: number }; readonly body?: (f: IfcText) => number; readonly more?: (f: IfcText, wall: number) => void }

function wallFile(cuts: readonly Cut[], extra: Extra = {}): string {
  const f = IfcText.start();
  f.storey("Level 1", 0);
  const four = extra.schema !== "IFC2X3";
  const a = ((extra.deg ?? 0) * Math.PI) / 180;
  const axis = [Math.cos(a), Math.sin(a), 0] as const;
  const shape = extra.body ? extra.body(f) : f.body([f.extrude(f.rect(L, T, [L / 2, 0]), H)]);
  const wall = f.product("Level 1", "IFCWALL", "Wall", [0, 0, 0], shape, four ? ".STANDARD." : "", { axis });
  const rel = f.storeyPlacements.get("Level 1") ?? null;
  const cutIn = (c: Cut) => {
    const body = f.body([f.extrude(f.rect(c.to - c.from, c.y1 - c.y0, [(c.from + c.to) / 2, (c.y0 + c.y1) / 2]), c.top - c.bottom)]);
    const head = `${c.guid ? `'${c.guid}'` : f.guid()},$,'Opening',$,${c.recess && !four ? "'Recess'" : "$"},#${f.place(rel, f.axis3([0, 0, c.bottom], undefined, axis))},#${body},$`;
    const id = f.add("IFCOPENINGELEMENT", four ? `${head},${c.recess ? ".RECESS." : ".OPENING."}` : head);
    f.add("IFCRELVOIDSELEMENT", `${f.guid()},$,$,$,#${wall},#${id}`);
  };
  for (const c of cuts) cutIn(c);
  if (extra.door) f.door("Level 1", wall, [0, 0], extra.door.at, extra.door.width, 2100, "D1");
  extra.more?.(f, wall);
  return four ? f.text() : f.text().replace("FILE_SCHEMA(('IFC4'))", "FILE_SCHEMA(('IFC2X3'))");
}

const all = <R>(fn: () => R): R => withUpgradePolicy(() => true, fn);

function imported(text: string, more: { model?: ModelState; wallCutsBlocked?: string } = {}) {
  const host = more.model ?? hostModel();
  return all(() => {
    const source = readIfcSource(text, { sourceId: "ver-1", label: "Part-way openings", disciplines: ["architecture"] });
    const plan = planIfcImport(source, { model: host, referenceId: "ref", sourceKey: "v1", ...(more.wallCutsBlocked ? { wallCutsBlocked: more.wallCutsBlocked } : {}) });
    const landed = landImport(host, plan.records);
    expect(landed.dropped).toEqual([]);
    const walls = Object.values(landed.model.elements).filter((e): e is Wall => e.kind === "wall" && e.id.startsWith("imp."));
    const linked = plan.report.classes.flatMap((c) => c.linked.map((l) => l.reason));
    return { plan, model: landed.model, walls, wall: walls[0], linked, notes: plan.report.notes };
  });
}

/** A wall's recesses without their ids. */
const shapes = (w: Wall | undefined) => (w?.cuts ?? []).map(({ id: _id, kind: _kind, ...rest }) => rest);
const volume = (m: ModelState, w: Wall) => (measureElement(m.elements, w)?.values["qto.volume"] ?? NaN) * 1e9;

describe("a part-way opening comes in as a recess", () => {
  it.each(["IFC4", "IFC2X3"] as const)("in the face it reaches, at the file's place and size (%s)", (schema) => {
    const left = imported(wallFile([NICHE], { schema }));
    expect(left.linked).toEqual([]);
    expect(shapes(left.wall)).toEqual([{ face: "left", fromMm: 900, toMm: 1700, bottomMm: 700, topMm: 2000, depthMm: 80 }]);
    const right = imported(wallFile([{ ...NICHE, y0: -150, y1: -30 }], { schema }));
    expect(shapes(right.wall)).toEqual([{ face: "right", fromMm: 900, toMm: 1700, bottomMm: 700, topMm: 2000, depthMm: 70 }]);
    expect(validateModel(left.model)).toEqual([]);
  });

  it("and takes its own volume out of the wall, in a wall turned 25 degrees too", () => {
    for (const deg of [0, 25, 180]) {
      const { model, wall } = imported(wallFile([NICHE], { deg }));
      expect(shapes(wall)).toEqual([{ face: "left", fromMm: 900, toMm: 1700, bottomMm: 700, topMm: 2000, depthMm: 80 }]);
      expect(volume(model, wall!) / 1e6).toBeCloseTo((L * T * H - 800 * 1300 * 80) / 1e6, 0);
    }
  });

  it("in a file in feet", () => {
    const f = IfcText.start("ft");
    f.storey("Level 1", 0);
    const wall = f.wall("Level 1", "Wall", [0, 0], 20, 0.5, 10);
    const id = f.add("IFCOPENINGELEMENT", `${f.guid()},$,'Opening',$,$,#${f.place(f.storeyPlacements.get("Level 1") ?? null, f.axis3([4, 0.25, 2]))},#${f.body([f.extrude(f.rect(2, 0.5), 3)])},$,.OPENING.`);
    f.add("IFCRELVOIDSELEMENT", `${f.guid()},$,$,$,#${wall},#${id}`);
    expect(shapes(imported(f.text()).wall)).toEqual([{ face: "left", fromMm: 914.4, toMm: 1524, bottomMm: 609.6, topMm: 1524, depthMm: 76.2 }]);
  });

  it("the same when the file calls it a recess", () => {
    for (const schema of ["IFC4", "IFC2X3"] as const) {
      const { linked, wall } = imported(wallFile([{ ...NICHE, recess: true }], { schema }));
      expect(linked).toEqual([]);
      expect(shapes(wall)).toHaveLength(1);
    }
  });

  it("a small one too, which used to be left out with a note", () => {
    const { wall, notes } = imported(wallFile([{ from: 2000, to: 2150, bottom: 2400, top: 2550, y0: -50, y1: 100 }]));
    expect(shapes(wall)).toEqual([{ face: "left", fromMm: 2000, toMm: 2150, bottomMm: 2400, topMm: 2550, depthMm: 150 }]);
    expect(notes.filter((n) => n.includes("came in without"))).toEqual([]);
    expect(notes).toContain("1 cut that stops part way through a wall came in as a recess");
  });

  it.each(["IFC4", "IFC2X3"] as const)("keeps a pipe hole wholly inside a recess and removes their shared volume once (%s)", (schema) => {
    const pocket = { from: 1000, to: 1060, bottom: 1000, top: 1060, y0: 60, y1: 100, guid: "0ZZ".padStart(22, "0") };
    const pipe = { from: 1015, to: 1045, bottom: 1015, top: 1045, y0: -150, y1: 150, guid: "1ZZ".padStart(22, "0") };
    for (const cuts of [[pocket, pipe], [pipe, pocket]]) {
      const { model, wall, notes, linked } = imported(wallFile(cuts, { schema }));
      expect(linked).toEqual([]);
      expect(notes.filter((n) => n.includes("came in without"))).toEqual([]);
      expect(notes).toContain("1 cut that stops part way through a wall came in as a recess");
      expect(wall?.cuts).toEqual([{ id: pocket.guid, kind: "recess", face: "left", fromMm: 1000, toMm: 1060, bottomMm: 1000, topMm: 1060, depthMm: 40 }]);
      if (!wall) throw new Error("Missing imported wall");
      expect(Object.values(model.elements).filter((e) => e.kind === "opening" && e.hostId === wall.id)).toMatchObject([
        { openingType: "opening", offset: 1030, width: 30, height: 30, values: { "opening.sill_mm": 1015 } },
      ]);
      const expected = L * T * H - 60 * 60 * 40 - 30 * 30 * (T - 40);
      const solid = hostSolidBlocks(model.elements, wall, H)?.reduce((sum, b) => sum + Math.abs(signedPolygonArea(b.outline)) * (b.z1 - b.z0), 0);
      expect(solid).toBeCloseTo(expected, 1);
      expect(volume(model, wall)).toBeCloseTo(expected, 1);
      expect(validateModel(model)).toEqual([]);
    }
  });

  it("clipped to the wall, and running to an end of it wherever that end goes", () => {
    const { wall, notes } = imported(wallFile([
      { from: -300, to: 500, bottom: -200, top: 900, y0: 40, y1: 300 },
      { from: 5500, to: 6400, bottom: 2000, top: 3500, y0: 40, y1: 300 },
      { from: 0.8, to: 5999.4, bottom: 0.6, top: 2799.2, y0: -100, y1: -60 },
    ]));
    expect(notes).toContain("3 cuts that stop part way through a wall came in as recesses, in 1 wall");
    expect(shapes(wall)).toEqual([
      { face: "left", toMm: 500, bottomMm: 0, topMm: 900, depthMm: 60 },
      { face: "left", fromMm: 5500, bottomMm: 2000, topMm: 2800, depthMm: 60 },
      { face: "right", bottomMm: 0, topMm: 2800, depthMm: 40 },
    ]);
  });

  it("beside a door and an opening right through, each kept as it is", () => {
    const { linked, wall, model } = imported(wallFile([NICHE, { from: 2000, to: 2400, bottom: 1800, top: 2100, y0: -200, y1: 200 }], { door: { at: 4500, width: 900 } }));
    expect(linked).toEqual([]);
    expect(shapes(wall)).toHaveLength(1);
    expect(Object.values(model.elements).filter((e) => e.kind === "opening").map((o) => (o.kind === "opening" ? o.openingType : "")).sort()).toEqual(["door", "opening"]);
  });
});

describe("its id", () => {
  const guids = ["2O2Fr$t4X7Zf8NOew3FLa1", "2O2Fr$t4X7Zf8NOew3FLa2"] as const;
  const two: Cut[] = [{ ...NICHE, guid: guids[0] }, { ...NICHE, from: 3000, to: 3500, guid: guids[1] }];
  const byId = (w: Wall | undefined) => Object.fromEntries((w?.cuts ?? []).map((c) => [c.id, c]));

  it("is the opening's GlobalId, the same on every import and in any order", () => {
    const first = imported(wallFile(two)).wall, turned = imported(wallFile([...two].reverse())).wall;
    expect(Object.keys(byId(first)).sort()).toEqual(guids.map((g) => g.replace("$", "-")));
    expect(Object.keys(byId(first))).toHaveLength(2);
    expect(turned).toEqual(first);
    expect(imported(wallFile(two)).wall?.cuts).toEqual(first?.cuts);
  });

  it("is one a person can change and remove the recess by", () => {
    const { model, wall } = imported(wallFile(two));
    const cutId = guids[0].replace("$", "-");
    const edit = (m: ModelState, cut: object | null) => all(() => executeCommand(m, { type: "set_wall_cut", wallId: wall!.id, cutId, cut: cut as null }));
    const deeper = edit(model, { kind: "recess", face: "left", fromMm: 900, toMm: 1700, bottomMm: 700, topMm: 2000, depthMm: 120 });
    if (!deeper.ok) throw new Error(deeper.error.message);
    expect(byId(deeper.model.elements[wall!.id] as Wall)[cutId]).toMatchObject({ depthMm: 120 });
    const gone = edit(model, null);
    if (!gone.ok) throw new Error(gone.error.message);
    expect((gone.model.elements[wall!.id] as Wall).cuts).toHaveLength(1);
  });

  it("keeps a wall linked when distinct source strings would give two recesses one editable id", () => {
    // A malformed file can already contain the dash that replaces a GlobalId's dollar sign.
    const clash = [two[0]!, { ...two[1]!, guid: guids[0].replace("$", "-") }];
    for (const pair of [clash, [...clash].reverse()]) {
      const { wall, linked } = imported(wallFile(pair));
      expect(wall).toBeUndefined();
      expect(linked).toEqual([expect.stringContaining("2 openings with nothing in them (it has no GlobalId of its own)")]);
    }
  });

  it("two with one GlobalId can't be told apart: neither is a recess, whichever comes first", () => {
    const same = (cuts: readonly Cut[]) => [cuts, [...cuts].reverse()].map((list) => imported(wallFile(list.map((c) => ({ ...c, guid: guids[0] })))));
    for (const { linked } of same(two)) expect(linked).toEqual([expect.stringContaining("2 openings with nothing in them (it has no GlobalId of its own)")]);
    const little = { bottom: 1000, top: 1060, y0: 60, y1: 100 };
    for (const { linked, wall } of same([{ ...little, from: 1000, to: 1060 }, { ...little, from: 2000, to: 2070 }])) expect([linked, wall?.cuts]).toEqual([[], undefined]);
  });
});

describe("the whole wall stays linked, with the reason, when a cut can't be held", () => {
  const big = { from: 1000, to: 3000, bottom: 200, top: 2500 };
  it.each<[string, readonly Cut[], RegExp]>([
    ["under 5 mm of wall behind it", [{ ...big, y0: -95.2, y1: 100 }], /leaves under 0\.197" of wall behind it/],
    ["under 5 mm deep", [{ ...big, from: 0, to: 6000, bottom: 0, top: 2800, y0: 95.2, y1: 100 }], /./],
    ["inside the wall, reaching neither face", [{ ...big, y0: -50, y1: 50 }], /reaches neither face/],
    ["right through, though the file calls it a recess", [{ ...big, y0: -200, y1: 200, recess: true }], /1 recess \(the file calls it a recess, but it goes right through the wall\)/],
    ["over another on the same face", [{ ...big, y0: 40, y1: 100 }, { ...big, from: 2900, to: 3500, y0: 60, y1: 100 }], /2 openings with nothing in them \(it overlaps another recess on the same face/],
    ["over an opening right through", [{ ...big, y0: 40, y1: 100 }, { ...big, from: 2900, to: 3500, y0: -200, y1: 200 }], /overlaps a door, a window or another opening/],
    ["back to back with almost nothing between", [{ ...big, y0: 2, y1: 100 }, { ...big, y0: -100, y1: -1 }], /almost no wall between it and a recess in the other face/],
    ["one good and one bad", [NICHE, { ...big, from: 3500, to: 5000, y0: -50, y1: 50 }], /reaches neither face/],
  ])("%s", (_what, cuts, why) => {
    const { linked, walls, notes } = imported(wallFile(cuts));
    // The shallow one takes 2.4% of the wall and all of its face.
    expect(walls).toEqual([]);
    expect(linked).toEqual([expect.stringMatching(why)]);
    expect(notes.filter((n) => n.includes("recess"))).toEqual([]);
  });

  it("gives two reasons in the same words, whichever the file lists first", () => {
    const pair = [{ ...big, y0: -50, y1: 50 }, { ...big, from: 4000, to: 5000, y0: -95.2, y1: 100 }];
    const [first, turned] = [pair, [...pair].reverse()].map((cuts) => imported(wallFile(cuts)).linked);
    expect(first).toEqual([expect.stringMatching(/neither face; it leaves under/)]);
    expect(turned).toEqual(first);
  });

  it("the same for two that overlap, both back to back with a third", () => {
    const [a, b, back] = [{ ...big, y0: 2, y1: 100 }, { ...big, from: 2000, to: 3500, y0: 2, y1: 100 }, { ...big, to: 3500, y0: -100, y1: -1 }];
    for (const cuts of [[a, b, back], [back, b, a], [a, back, b]]) {
      expect(imported(wallFile(cuts)).linked).toEqual([expect.stringContaining("3 openings with nothing in them (it leaves almost no wall between it and a recess in the other face; it overlaps another recess on the same face")]);
    }
  });

  it("names a limit in the model's own units", () => {
    const host = hostModel();
    const metric: ModelState = { ...host, settings: { ...host.settings, unitSystem: "metric" } };
    expect(imported(wallFile([{ ...big, y0: -95.2, y1: 100 }]), { model: metric }).linked).toEqual([expect.stringContaining("leaves under 5 mm of wall behind it")]);
    expect(imported(wallFile([{ ...big, y0: 95.2, y1: 100 }]), { model: metric }).linked).toEqual([expect.stringContaining("goes under 5 mm into the wall")]);
  });

  it("just inside each limit it comes in", () => {
    const { linked, wall, model } = imported(wallFile([
      { from: 100, to: 600, bottom: 200, top: 2500, y0: -95, y1: 100 },
      { from: 1000, to: 1500, bottom: 200, top: 2500, y0: 95, y1: 100 },
      { from: 2000, to: 2500, bottom: 200, top: 2500, y0: 5, y1: 100 }, { from: 2000, to: 2500, bottom: 200, top: 2500, y0: -100, y1: 0 },
      { from: 3000, to: 3500, bottom: 200, top: 1000, y0: 0, y1: 100 }, { from: 3000, to: 3500, bottom: 1000, top: 2000, y0: 20, y1: 100 },
    ]));
    expect(linked).toEqual([]);
    expect(shapes(wall).map((c) => ("depthMm" in c ? c.depthMm : null))).toEqual([195, 5, 95, 100, 100, 80]);
    expect(wallCutsOf(model.elements, wall!).unfit).toEqual([]);
  });

  it("over a door", () => {
    const { linked, walls } = imported(wallFile([{ ...NICHE, from: 1200, to: 1700 }], { door: { at: 2000, width: 900 } }));
    expect(walls).toEqual([]);
    expect(linked.sort()).toEqual([expect.stringContaining("(it overlaps a door, a window or another opening, and a wall here keeps them apart)"), "the wall it is in stays on the linked model"]);
    // Beside it, touching, is fine.
    expect(imported(wallFile([{ ...NICHE, from: 1200, to: 1550 }], { door: { at: 2000, width: 900 } })).linked).toEqual([]);
  });

  it("a body that isn't one plain box square to the wall", () => {
    const f = (draw: (t: IfcText) => number) => wallFile([], { more: (t, wall) => {
      const id = t.add("IFCOPENINGELEMENT", `${t.guid()},$,'Opening',$,$,#${t.place(t.storeyPlacements.get("Level 1") ?? null, t.axis3([2000, 100, 300]))},#${draw(t)},$,.OPENING.`);
      t.add("IFCRELVOIDSELEMENT", `${t.guid()},$,$,$,#${wall},#${id}`);
    } });
    for (const draw of [
      (t: IfcText) => t.body([t.extrude(t.polygon([[-600, 0], [600, 0], [400, -80], [-400, -80]]), 2000)]),
      (t: IfcText) => t.body([t.extrude(t.rect(1200, 160), 1000), t.extrude(t.rect(1200, 160, [100, 0]), 2000)]),
      (t: IfcText) => t.body([t.extrude(t.rect(1200, 160, [0, 0], [Math.cos(0.05), Math.sin(0.05)]), 2000)]),
    ]) expect(imported(f(draw)).linked).toEqual([expect.stringContaining("isn't a box square to the wall")]);
  });

  it("one that stops inside a mitred end; one that runs past the whole end comes in", () => {
    const mitred = (t: IfcText) => t.body([t.extrude(t.polygon([[0, -100], [6000, -100], [6200, 100], [0, 100]]), H)]);
    const at = (from: number, to: number) => imported(wallFile([{ from, to, bottom: 0, top: 2500, y0: 40, y1: 100 }], { body: mitred }));
    expect(at(4000, 6100).linked).toEqual([expect.stringContaining("angled or stepped end")]);
    expect(shapes(at(4000, 6300).wall)).toEqual([{ face: "left", fromMm: 4000, bottomMm: 0, topMm: 2500, depthMm: 60 }]);
    expect(shapes(at(4000, 5900).wall)).toEqual([{ face: "left", fromMm: 4000, toMm: 5900, bottomMm: 0, topMm: 2500, depthMm: 60 }]);
  });

  it.each([
    ["mitred at its end", [[0, -100], [6000, -100], [6200, 100], [0, 100]], [6080, 6400], [6080, 6190]],
    ["mitred at its start", [[0, -100], [6200, -100], [6200, 100], [-200, 100]], [-400, -80], [-190, -80]],
    ["stepped at its end", [[0, -100], [6000, -100], [6000, 0], [6200, 0], [6200, 100], [0, 100]], [6080, 6400], [6080, 6190]],
  ] as const)("one that starts inside the angled part of a wall %s, whether it runs out past the end or not", (_what, outline, out, within) => {
    const body = (t: IfcText) => t.body([t.extrude(t.polygon(outline.map(([x, y]) => [x, y])), H)]);
    for (const [from, to] of [out, within]) {
      const big = imported(wallFile([{ from, to, bottom: 0, top: 2500, y0: 40, y1: 100 }], { body }));
      expect(big.linked).toEqual([expect.stringContaining("(it starts or stops inside the wall's angled or stepped end)")]);
      const small = imported(wallFile([{ from, to, bottom: 1000, top: 1200, y0: 40, y1: 100 }], { body }));
      expect([small.linked, small.wall?.cuts]).toEqual([[], undefined]);
      expect(small.notes.filter((n) => n.includes("came in without the file's 1 opening"))).toHaveLength(1);
    }
  });

  it("more than a wall takes", () => {
    const many = (n: number) => wallFile(Array.from({ length: n }, (_, i) => ({ from: 50 + i * 80, to: 100 + i * 80, bottom: 1000, top: 1500, y0: 50, y1: 100 })));
    expect(imported(many(64)).wall?.cuts).toHaveLength(64);
    expect(imported(many(65)).linked).toEqual([expect.stringContaining("more than 64 recesses")]);
  });
});

describe("a small cut that can't be held is left out with a note, and the wall comes in", () => {
  const small = { bottom: 1000, top: 1060 };
  const curtain = (t: IfcText, wall: number) => t.pset("MutinyBIM_Architecture", [wall], { WallFunction: "CURTAIN" });
  it.each<[string, readonly Cut[], Extra, number, number]>([
    ["running 25 into a door's hole", [{ ...small, from: 1515, to: 1575, y0: 60, y1: 100 }], { door: { at: 2000, width: 900 } }, 1, 0],
    ["two back to back with 4 between them", [{ from: 1000, to: 1080, bottom: 1000, top: 1100, y0: 2, y1: 100 }, { from: 1000, to: 1080, bottom: 1000, top: 1100, y0: -100, y1: -2 }], {}, 2, 0],
    ["two that overlap on one face", [{ ...small, from: 1000, to: 1060, y0: 60, y1: 100 }, { ...small, from: 1030, to: 1090, y0: 50, y1: 100 }], {}, 2, 0],
    ["in a curtain wall", [{ ...small, from: 1000, to: 1060, y0: 60, y1: 100 }], { more: curtain }, 1, 0],
    ["with a pipe hole crossing its side", [{ ...small, from: 1000, to: 1060, y0: 60, y1: 100 }, { from: 1045, to: 1075, bottom: 1015, top: 1045, y0: -150, y1: 150 }], {}, 1, 0],
    ["65 of them", Array.from({ length: 65 }, (_, i) => ({ ...small, from: 50 + i * 80, to: 100 + i * 80, y0: 60, y1: 100 })), {}, 65, 0],
    ["beside a large niche that is held", [NICHE, { ...small, from: 3515, to: 3575, y0: 60, y1: 100 }], { door: { at: 4000, width: 900 } }, 1, 1],
  ])("%s", (_what, cuts, extra, left, held) => {
    const named = cuts.map((c, i) => ({ ...c, guid: `${i}ZZ`.padStart(22, "0") }));
    const { linked, wall, notes, model } = imported(wallFile(named, extra));
    expect(linked).toEqual([]);
    expect(wall?.cuts ?? []).toHaveLength(held);
    expect(notes).toContainEqual(expect.stringContaining(`came in without the file's ${left} opening${left === 1 ? "" : "s"} with nothing in`));
    expect(Object.values(model.elements).filter((e) => e.kind === "opening" && e.openingType === "door")).toHaveLength(extra.door ? 1 : 0);
    // The file's order makes no difference.
    const turned = imported(wallFile([...named].reverse(), extra));
    expect([turned.linked, turned.wall?.cuts]).toEqual([linked, wall?.cuts]);
  });

  it("a large one in the same place still keeps the wall linked, whichever comes first", () => {
    const pair = [NICHE, { ...small, from: 1650, to: 1750, y0: 60, y1: 100 }];
    for (const cuts of [pair, [...pair].reverse()]) expect(imported(wallFile(cuts)).linked).toEqual([expect.stringContaining("overlaps another recess on the same face")]);
  });
});

describe("a curtain wall is drawn whole, whatever recess it has", () => {
  const function_ = (word: string) => wallFile([NICHE], { more: (t, wall) => t.pset("MutinyBIM_Architecture", [wall], { WallFunction: word }) });
  it("so it stays linked; an exterior wall comes in with its recess", () => {
    const curtain = imported(function_("CURTAIN"));
    expect(curtain.walls).toEqual([]);
    expect(curtain.linked).toEqual([expect.stringContaining("(a glazed or curtain wall has no recesses here)")]);
    expect(curtain.notes.filter((n) => n.includes("came in as"))).toEqual([]);
    expect(shapes(imported(function_("EXTERIOR")).wall)).toHaveLength(1);
  });

  it.each(["one plain material", "a layer"])("a wall the file only makes of glass, as %s, is solid here, so its recess is cut", (as) => {
    // The import makes a material of the file's own name and colour: it never takes an add-on's glass for the wall.
    const { linked, wall, model } = imported(wallFile([NICHE], { more: (t, w) => {
      const glass = t.add("IFCMATERIAL", "'Architectural Curtain Wall Glazing',$,$");
      const style = t.add("IFCSURFACESTYLE", `'Glass',.BOTH.,(#${t.add("IFCSURFACESTYLESHADING", `#${t.add("IFCCOLOURRGB", "$,0.6,0.8,0.9")},0.7`)})`);
      const item = t.add("IFCSTYLEDITEM", `$,(#${style}),$`);
      t.add("IFCMATERIALDEFINITIONREPRESENTATION", `$,$,(#${t.add("IFCSTYLEDREPRESENTATION", `#${t.context},'Style','Material',(#${item})`)}),#${glass}`);
      const set = as === "a layer" ? t.add("IFCMATERIALLAYERSET", `(#${t.add("IFCMATERIALLAYER", `#${glass},200.,.F.,$,$,$,$`)}),'Set',$`) : 0;
      t.add("IFCRELASSOCIATESMATERIAL", `${t.guid()},$,$,$,(#${w}),#${set ? t.add("IFCMATERIALLAYERSETUSAGE", `#${set},.AXIS2.,.POSITIVE.,-100.,$`) : glass}`);
    } }));
    expect(linked).toEqual([]);
    expect(Object.keys(wall?.values ?? {})).toContain(as === "a layer" ? "material.layer_set" : "material.id");
    expect(wallCutsOf(model.elements, wall!)).toMatchObject({ unfit: [], recesses: [{ depthMm: 80 }] });
  });
});

describe("a server that can't store recesses", () => {
  const blocked = "the server can't store recesses in walls yet";
  it("gets no wall with one: it stays linked with the reason, and a small one is left out with a note as before", () => {
    const big = imported(wallFile([NICHE]), { wallCutsBlocked: blocked });
    expect(big.walls).toEqual([]);
    expect(big.linked).toEqual([expect.stringContaining(blocked)]);
    const small = imported(wallFile([{ from: 2000, to: 2150, bottom: 2400, top: 2550, y0: -50, y1: 100 }]), { wallCutsBlocked: blocked });
    expect(small.wall).toBeDefined();
    expect(small.wall?.cuts).toBeUndefined();
    expect(small.notes.some((n) => n.includes("came in without the file's 1 opening"))).toBe(true);
  });

  it("refuses the wall if it is sent one anyway, and names it among what it would refuse", () => {
    const { plan } = imported(wallFile([NICHE]));
    const older = <R>(fn: () => R): R => withUpgradePolicy((f) => f !== WALLS_CUTS_FEATURE, fn);
    const wall = plan.records.find((r) => r.kind === "wall")!;
    const r = older(() => landImportChunk(hostModel(), plan.records));
    expect(r.ok ? null : r.error).toMatchObject({ code: "unsupported_geometry", elementIds: [wall.id], message: expect.stringContaining("does not store recesses") });
    expect(older(() => importRefusals(hostModel(), plan.records)).map((x) => x.id)).toEqual([wall.id]);
    expect(all(() => landImportChunk(hostModel(), plan.records)).ok).toBe(true);
  });
});

it("a wall that comes in now changes no stored field of the wall it meets, or of that wall's window", () => {
  // Wall A runs to the corner; wall B starts there, with a window beside it, and always came in.
  const file = (cut: Cut) => wallFile([cut], { more: (t) => {
    const b = t.wall("Level 1", "B", [6000, -100], 4000, 200, H, 90);
    const rel = t.storeyPlacements.get("Level 1") ?? null;
    const hole = t.add("IFCOPENINGELEMENT", `${t.guid()},$,'Opening',$,$,#${t.place(rel, t.axis3([6000, 900, 900], undefined, [0, 1, 0]))},#${t.body([t.extrude(t.rect(800, 400), 1200)])},$,.OPENING.`);
    t.add("IFCRELVOIDSELEMENT", `${t.guid()},$,$,$,#${b},#${hole}`);
    const w = t.product("Level 1", "IFCWINDOW", "Window", [6000, 900, 900], t.body([t.extrude(t.rect(800, 60), 1200)]), "1200.,800.,.WINDOW.,.SINGLE_PANEL.,$", { tag: "W1", axis: [0, 1, 0] });
    t.add("IFCRELFILLSELEMENT", `${t.guid()},$,$,$,#${hole},#${w}`);
  } });
  // The same file, but for how deep the niche goes: through to neither face it keeps wall A linked.
  const now = imported(file(NICHE)), before = imported(file({ ...NICHE, y0: -50, y1: 50 }));
  expect([before.walls.length, now.walls.length]).toEqual([1, 2]);
  const others = (m: ModelState) => Object.values(m.elements).filter((e) => e.kind === "opening" || (e.kind === "wall" && !e.cuts));
  expect(others(before.model)).toHaveLength(2);
  expect(others(now.model)).toEqual(others(before.model));
});

describe("a flat cut in the foot of the wall's own shape, at one face", () => {
  type P2 = readonly [number, number];
  /** A strip `from`..`to` along the wall and `y0`..`y1` across it, taken off its foot up to `top`. */
  interface Strip { readonly from: number; readonly to: number; readonly y0: number; readonly y1: number; readonly top: number; readonly slope?: number; readonly midPoint?: boolean; readonly crossed?: boolean }
  const LEFT: Strip = { from: 1500, to: 4200, y0: 43, y1: 100, top: 2400 };
  const RIGHT: Strip = { from: 1600, to: 4300, y0: -100, y1: -43, top: 2400 };
  const GUID = "2O2Fr$t4X7Zf8NOew3FLa1";
  const PLAIN: readonly P2[] = [[0, -T / 2], [L, -T / 2], [L, T / 2], [0, T / 2]];
  /** The wall's body with those strips clipped off it, as Revit writes them. */
  const clipped = (strips: readonly Strip[], outline = PLAIN, topSlope = 0) => (t: IfcText) => {
    let solid = t.extrude(t.polygon(outline.map(([x, y]) => [x, y])), H);
    const cut = (at: readonly number[], n: readonly number[], poly: readonly P2[]) => {
      const plane = t.add("IFCPLANE", `#${t.axis3(at as [number, number, number], n as [number, number, number])}`);
      const ring = t.add("IFCPOLYLINE", `(${[...poly, poly[0] as P2].map(([x, y]) => `#${t.pt(x, y)}`).join(",")})`);
      solid = t.add("IFCBOOLEANCLIPPINGRESULT", `.DIFFERENCE.,#${solid},#${t.add("IFCPOLYGONALBOUNDEDHALFSPACE", `#${plane},.F.,#${t.axis3([0, 0, 0])},#${ring}`)}`);
    };
    for (const s of strips) cut([s.from, 0, s.top], [s.slope ?? 0, 0, -1], [[s.from, s.y0], ...(s.midPoint ? [[(s.from + s.to) / 2, s.y0] as const] : []), ...(s.crossed ? [[s.to, s.y1], [s.to, s.y0]] as const : [[s.to, s.y0], [s.to, s.y1]] as const), [s.from, s.y1]]);
    if (topSlope) cut([0, 0, H - 10], [topSlope, 0, 1], [[-500, -500], [L + 500, -500], [L + 500, 500], [-500, 500]]);
    return t.body([solid], "Body", "Clipping");
  };
  const file = (strips: readonly Strip[], cuts: readonly Cut[] = [], extra: Extra = {}) => wallFile(cuts, { body: clipped(strips), ...extra });
  const NOT_SAME = "its foot isn't the same across its thickness (sloped across it, or cut under part of it)";
  const LEFT_SHAPE = { face: "left", fromMm: 1500, toMm: 4200, bottomMm: 0, topMm: 2400, depthMm: 57 };
  const RIGHT_SHAPE = { face: "right", fromMm: 1600, toMm: 4300, bottomMm: 0, topMm: 2400, depthMm: 57 };

  it.each(["IFC4", "IFC2X3"] as const)("comes in as a recess in that face, one in each face too (%s)", (schema) => {
    for (const deg of [0, 25, 180]) {
      const { linked, wall, model, notes } = imported(file([LEFT, RIGHT], [], { schema, deg }));
      expect(linked).toEqual([]);
      expect(shapes(wall)).toEqual([LEFT_SHAPE, RIGHT_SHAPE]);
      expect(wall?.bodyProfile).toBeUndefined();
      expect(volume(model, wall!) / 1e6).toBeCloseTo((L * T * H - 2 * 2700 * 57 * 2400) / 1e6, 0);
      expect(notes).toContain("2 cuts that stop part way through a wall came in as recesses, in 1 wall");
      expect(validateModel(model)).toEqual([]);
    }
    expect(shapes(imported(file([RIGHT], [], { schema })).wall)).toEqual([RIGHT_SHAPE]);
  });

  it("has an id made of the wall's, the face and where it is: the same every time and in any order, and one a person can use", () => {
    const text = (strips: readonly Strip[]) => file(strips).replace(/(=IFCWALL\()'[^']*'/, `$1'${GUID}'`);
    const first = imported(text([LEFT, RIGHT])), turned = imported(text([RIGHT, LEFT]));
    expect(first.wall?.cuts?.map((c) => c.id)).toEqual(["2O2Fr-t4X7Zf8NOew3FLa1.L1500.0", "2O2Fr-t4X7Zf8NOew3FLa1.R1600.0"]);
    expect(turned.wall).toEqual(first.wall);
    const gone = all(() => executeCommand(first.model, { type: "set_wall_cut", wallId: first.wall!.id, cutId: "2O2Fr-t4X7Zf8NOew3FLa1.L1500.0", cut: null }));
    if (!gone.ok) throw new Error(gone.error.message);
    expect(shapes(gone.model.elements[first.wall!.id] as Wall)).toEqual([RIGHT_SHAPE]);
  });

  it("along the whole foot, and past an end, runs to the end wherever that goes", () => {
    expect(shapes(imported(file([{ ...LEFT, from: 0, to: L, top: 60 }])).wall)).toEqual([{ face: "left", bottomMm: 0, topMm: 60, depthMm: 57 }]);
    expect(shapes(imported(file([{ ...LEFT, to: L + 300 }])).wall)).toEqual([{ face: "left", fromMm: 1500, bottomMm: 0, topMm: 2400, depthMm: 57 }]);
  });

  it("with a point along one straight edge, and beside a cut that misses the wall", () => {
    const { linked, wall } = imported(file([{ ...LEFT, midPoint: true }, { ...LEFT, from: 6500, to: 6900 }]));
    expect(linked).toEqual([]);
    expect(shapes(wall)).toEqual([LEFT_SHAPE]);
  });

  it("beside a niche the file cuts with an opening, and a door clear of both", () => {
    const { linked, wall, model } = imported(file([{ ...LEFT, to: 2500 }], [{ ...NICHE, from: 3000, to: 3500 }], { door: { at: 5000, width: 900 } }));
    expect(linked).toEqual([]);
    expect(shapes(wall)).toEqual(expect.arrayContaining([{ ...LEFT_SHAPE, toMm: 2500 }, expect.objectContaining({ fromMm: 3000, depthMm: 80 })]));
    expect(wall?.cuts).toHaveLength(2);
    expect(Object.values(model.elements).filter((e) => e.kind === "opening")).toHaveLength(1);
  });

  it.each<[string, readonly Strip[], readonly Cut[], Extra, string]>([
    ["a groove that reaches neither face", [{ ...LEFT, y0: 20, y1: 70 }], [], {}, NOT_SAME],
    ["a stepped one, its back higher than its front", [{ ...LEFT, top: 500 }, { ...LEFT, y0: 0, y1: 43, top: 300 }], [], {}, NOT_SAME],
    ["one with a sloped top", [{ ...LEFT, slope: 0.1 }], [], {}, NOT_SAME],
    ["one whose outline crosses itself", [{ ...LEFT, crossed: true }], [], {}, NOT_SAME],
    ["one under the whole thickness beside one at a face", [LEFT, { from: 4800, to: 5200, y0: -100, y1: 100, top: 500 }], [], {}, NOT_SAME],
    ["two from the same place, one deeper and lower", [LEFT, { ...LEFT, y0: 0, top: 500 }], [], {}, "it overlaps another recess on the same face, and a wall here keeps them apart"],
    ["one under 5 mm deep", [{ ...LEFT, y0: 95.5 }], [], {}, "it goes under 0.197\" into the wall"],
    ["one with under 5 mm behind it", [{ ...LEFT, y0: -95.5 }], [], {}, "it leaves under 0.197\" of wall behind it"],
    ["two back to back with 4 mm between", [{ ...LEFT, y0: 2 }, { ...RIGHT, y1: -2 }], [], {}, "it leaves almost no wall between it and a recess in the other face"],
    ["one over a door", [LEFT], [], { door: { at: 4300, width: 900 } }, "it overlaps a door, a window or another opening, and a wall here keeps them apart"],
    ["one over a niche, though the niche is small", [LEFT], [{ from: 1600, to: 1660, bottom: 1000, top: 1060, y0: 30, y1: 150 }], {}, "it overlaps another recess on the same face, and a wall here keeps them apart"],
    ["one in a curtain wall", [LEFT], [], { more: (f, wall) => f.pset("MutinyBIM_Architecture", [wall], { WallFunction: "CURTAIN" }) }, "a glazed or curtain wall has no recesses here"],
    ["one in a wall with a sloped top", [LEFT], [], { body: clipped([LEFT], PLAIN, 0.05) }, "its wall's top or foot isn't level"],
  ])("keeps the wall linked: %s", (_what, strips, cuts, extra, why) => {
    const reason = why === NOT_SAME ? why : `its foot is cut under part of its thickness, and that isn't a recess a wall here can hold: ${why}`;
    for (const list of [strips, [...strips].reverse()]) {
      const { linked, walls } = imported(file(list, cuts, extra));
      expect(walls).toEqual([]);
      expect(linked).toContainEqual(reason);
    }
  });

  it("gives every reason, in the same words whichever the file lists first", () => {
    const pair = [{ ...LEFT, y0: 95.5 }, { ...RIGHT, y1: 95.5, to: 1400, from: 500 }];
    const both = [pair, [...pair].reverse()].map((s) => imported(file(s)).linked);
    expect(both[0]).toEqual([expect.stringMatching(/hold: it goes under .+ into the wall; it leaves under .+ of wall behind it$/)]);
    expect(both[1]).toEqual(both[0]);
  });

  it.each([
    ["mitred", [[0, -100], [6000, -100], [6200, 100], [0, 100]]],
    ["stepped", [[0, -100], [6000, -100], [6000, 0], [6200, 0], [6200, 100], [0, 100]]],
  ] as const)("at a %s end has to run past the whole end or stop clear of it", (_what, outline) => {
    const at = (from: number, to: number) => imported(wallFile([], { body: clipped([{ ...LEFT, from, to }], outline) }));
    expect(shapes(at(4000, 5900).wall)).toEqual([{ ...LEFT_SHAPE, fromMm: 4000, toMm: 5900 }]);
    expect(shapes(at(4000, 6300).wall)).toEqual([{ face: "left", fromMm: 4000, bottomMm: 0, topMm: 2400, depthMm: 57 }]);
    for (const [from, to] of [[4000, 6100], [6080, 6300]] as const) expect(at(from, to).linked).toEqual([expect.stringContaining("angled or stepped end")]);
  });

  it.each([0, 37])("meets a wall that came in earlier at a full corner, beside that wall's window, turned %i degrees", (deg) => {
    const a = (deg * Math.PI) / 180;
    // `x` along the new wall and `y` across it, in the file.
    const at = (x: number, y: number) => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)] as const;
    // The two walls run to each other's far side. The other one's window starts 10 mm from the corner.
    const text = file([LEFT, RIGHT], [], { deg, more: (t) => {
      const b = t.wall("Level 1", "B", at(5900, -100), 4000, T, H, 90 + deg);
      const middle = [...at(5900, 510), 900] as const, axis = [-Math.sin(a), Math.cos(a), 0] as const;
      const hole = t.add("IFCOPENINGELEMENT", `${t.guid()},$,'Opening',$,$,#${t.place(t.storeyPlacements.get("Level 1") ?? null, t.axis3(middle, undefined, axis))},#${t.body([t.extrude(t.rect(800, 400), 1200)])},$,.OPENING.`);
      t.add("IFCRELVOIDSELEMENT", `${t.guid()},$,$,$,#${b},#${hole}`);
      const w = t.product("Level 1", "IFCWINDOW", "Window", middle, t.body([t.extrude(t.rect(800, 60), 1200)]), "1200.,800.,.WINDOW.,.SINGLE_PANEL.,$", { tag: "W1", axis });
      t.add("IFCRELFILLSELEMENT", `${t.guid()},$,$,$,#${hole},#${w}`);
    } });
    const before = imported(text, { wallCutsBlocked: "the server can't store it" });
    expect(before.walls).toHaveLength(1);
    const now = imported(text, { model: before.model });
    expect(now.walls.map((w) => w.cuts?.length ?? 0).sort()).toEqual([0, 2]);
    // What was there keeps every stored field.
    const kept = Object.values(before.model.elements).filter((e) => e.kind === "wall" || e.kind === "opening");
    expect(kept).toHaveLength(2);
    expect(kept.map((e) => now.model.elements[e.id])).toEqual(kept);
    /** How many of the two walls are solid at a point of the file, `z` above the floor. */
    const solid = (x: number, y: number, z: number) => {
      const [px, py] = at(x, y);
      return now.walls.filter((w) => (hostSolidBlocks(now.model.elements, w, w.height, wallBodyProfile(w)) ?? [])
        .some((b) => z > b.z0 && z < b.z1 && pointInPolygon({ x: px, y: py }, b.outline, 0))).length;
    };
    // The corner, each side of its diagonal: filled once, at the window's height too.
    for (const z of [100, 1500, 2700]) for (const [x, y] of [[5850, -30], [5950, 30], [5980, -70], [5820, 70]] as const) expect([x, y, z, solid(x, y, z)]).toEqual([x, y, z, 1]);
    // The window's hole beside it, and the wall under and over that.
    expect([solid(5900, 130, 1500), solid(5900, 130, 500), solid(5900, 130, 2500)]).toEqual([0, 1, 1]);
    // The recess in each face, and the wall between them.
    expect([solid(3000, 80, 1000), solid(3000, 0, 1000), solid(3000, -80, 1000), solid(3000, 80, 2600)]).toEqual([0, 1, 0, 1]);
  });

  it("over the whole face, from foot to top, keeps the wall linked, whatever its profile", () => {
    const whole: Strip = { from: -10, to: L + 10, y0: 43, y1: 110, top: H + 10 };
    const rectangle = (t: IfcText) => {
      const plane = t.add("IFCPLANE", `#${t.axis3([0, 0, whole.top], [0, 0, -1])}`);
      const ring = t.polygon([[whole.from, whole.y0], [whole.to, whole.y0], [whole.to, whole.y1], [whole.from, whole.y1]]) - 1;
      const half = t.add("IFCPOLYGONALBOUNDEDHALFSPACE", `#${plane},.F.,#${t.axis3([0, 0, 0])},#${ring}`);
      return t.body([t.add("IFCBOOLEANCLIPPINGRESULT", `.DIFFERENCE.,#${t.extrude(t.rect(L, T, [L / 2, 0]), H)},#${half}`)], "Body", "Clipping");
    };
    for (const body of [clipped([whole]), rectangle]) {
      const { walls, linked } = imported(wallFile([], { body }));
      expect([walls, linked]).toEqual([[], [expect.stringContaining("it takes off the wall's whole face")]]);
    }
  });

  /** The wall written as one solid per layer (15, 170 and 15 thick from its right face), each with its own cuts. */
  const layered = (cuts: readonly (readonly Strip[])[]) => (t: IfcText) => {
    const solids = ([[-100, -85], [-85, 85], [85, 100]] as const).map(([y0, y1], i) => {
      let solid = t.extrude(t.polygon([[0, y0], [L, y0], [L, y1], [0, y1]]), H);
      for (const s of cuts[i] ?? []) {
        const plane = t.add("IFCPLANE", `#${t.axis3([s.from, 0, s.top], [0, 0, -1])}`);
        const ring = t.polygon([[s.from, s.y0], [s.to, s.y0], [s.to, s.y1], [s.from, s.y1]]);
        const half = t.add("IFCPOLYGONALBOUNDEDHALFSPACE", `#${plane},.F.,#${t.axis3([0, 0, 0])},#${ring - 1}`);
        solid = t.add("IFCBOOLEANCLIPPINGRESULT", `.DIFFERENCE.,#${solid},#${half}`);
      }
      return solid;
    });
    return t.body(solids, "Body", "Clipping");
  };
  const LOW_LEFT: Strip = { from: 0, to: L, y0: 55, y1: 130, top: 150 }, LOW_RIGHT: Strip = { ...LOW_LEFT, y0: -130, y1: -55 };

  it.each<[string, readonly (readonly Strip[])[]]>([
    ["the board at one face, its outline running on into the core", [[], [], [LOW_LEFT]]],
    ["the board at each face", [[LOW_RIGHT], [], [LOW_LEFT]]],
    ["the core, behind a whole board", [[], [{ ...LOW_LEFT, y0: 0 }], []]],
    ["the core and one board, by different outlines", [[], [LOW_LEFT], [{ ...LOW_LEFT, y0: 70 }]]],
    ["every layer, by the same outline", [[{ ...LOW_LEFT, y0: -90 }], [{ ...LOW_LEFT, y0: -90 }], [{ ...LOW_LEFT, y0: -90 }]]],
  ])("in one solid per layer, keeps the wall linked when its foot is cut under part of its thickness: %s", (_what, cuts) => {
    const { walls, linked } = imported(wallFile([], { body: layered(cuts) }));
    expect([walls, linked]).toEqual([[], [NOT_SAME]]);
  });

  it.each([["foot cut", 0], ["niche", 0], ["niche", 0.2]] as const)("in a file in feet, a low %s across a door's jamb is seen at every level, the wall %d ft above it", (as, up) => {
    // At most of these levels, rounded as a model keeps them, the door's foot is a hair under the wall's.
    for (const elevation of [3, 4.737, 8.211, 10, 11.686, 16.897, 20.371, 25.582, 29.057, 32.531]) {
      const t = IfcText.start("ft");
      t.storey("Level 1", elevation);
      let solid = t.extrude(t.rect(20, 0.5, [10, 0]), 9);
      if (as === "foot cut") {
        const plane = t.add("IFCPLANE", `#${t.axis3([0, 0, 1], [0, 0, -1])}`);
        const ring = t.polygon([[4, 0.1], [9, 0.1], [9, 0.25], [4, 0.25]]) - 1;
        solid = t.add("IFCBOOLEANCLIPPINGRESULT", `.DIFFERENCE.,#${solid},#${t.add("IFCPOLYGONALBOUNDEDHALFSPACE", `#${plane},.F.,#${t.axis3([0, 0, 0])},#${ring}`)}`);
      }
      const wall = t.product("Level 1", "IFCWALL", "Wall", [0, 0, up], t.body([solid], "Body", "Clipping"), ".STANDARD.");
      if (as === "niche") {
        const id = t.add("IFCOPENINGELEMENT", `${t.guid()},$,'Opening',$,$,#${t.place(t.storeyPlacements.get("Level 1") ?? null, t.axis3([6.5, 0.2, up]))},#${t.body([t.extrude(t.rect(5, 0.2), 1)])},$,.OPENING.`);
        t.add("IFCRELVOIDSELEMENT", `${t.guid()},$,$,$,#${wall},#${id}`);
      }
      t.door("Level 1", wall, [0, 0], 9, 3, 7, "D1");
      const { walls, linked } = imported(t.text(), { model: hostModel([{ id: "L1", name: "Level 1", elevationMm: Math.round(elevation * 304_800) / 1000 }]) });
      expect([elevation, walls.length]).toEqual([elevation, 0]);
      expect(linked).toContainEqual(expect.stringContaining("it overlaps a door, a window or another opening"));
    }
  });

  it("a small opening that can't be held is still left out with a note, never the foot cut", () => {
    const { linked, wall, notes } = imported(file([LEFT], [{ from: 5000, to: 5060, bottom: 1000, top: 1060, y0: -50, y1: 50 }]));
    expect(linked).toEqual([]);
    expect(shapes(wall)).toEqual([LEFT_SHAPE]);
    expect(notes).toContainEqual(expect.stringContaining("came in without the file's 1 opening"));
  });

  it("measures that allowance against the wall as the cuts leave it", () => {
    // The nine holes are 2.3% of what stands, but under 1% of the box the wall was cut from.
    const slab: Strip = { from: 0, to: 6000, y0: -20, y1: 100, top: 2700 };
    const holes = Array.from({ length: 9 }, (_, i) => ({ from: 200 + i * 600, to: 500 + i * 600, bottom: 1000, top: 1300, y0: -70, y1: -30 }));
    expect(imported(file([slab], holes)).linked).toEqual([expect.stringContaining("reaches neither face")]);
    expect(imported(file([slab], holes.slice(0, 6))).linked).toEqual([]);
  });

  it("a server that can't store recesses gets no such wall, whatever the cut's size", () => {
    const blocked = "the server can't store recesses in walls yet";
    for (const s of [LEFT, { ...LEFT, to: 1550, top: 50 }]) {
      const { linked, walls } = imported(file([s]), { wallCutsBlocked: blocked });
      expect([walls, linked]).toEqual([[], [blocked]]);
    }
  });
});
