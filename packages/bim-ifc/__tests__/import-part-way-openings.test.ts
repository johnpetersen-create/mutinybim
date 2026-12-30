/**
 * @jest-environment node
 *
 * An opening that stops part way through its wall (a niche, a recessed cabinet, a pocket), or one the file calls a
 * recess, comes in as a recess in that face of the wall when it is a box square to it. When a cut can't be held as the
 * file has it, a small one is left out with a note, as before, and a larger one keeps the whole wall linked with the
 * reason, never drawn without it. Made-up files only.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { executeCommand, landImport, landImportChunk, importRefusals, hostSolidBlocks, measureElement, planIfcImport, signedPolygonArea, validateModel, wallCutsOf, withUpgradePolicy, WALLS_CUTS_FEATURE, type ModelState, type Wall } from "@permitzip/bim-kernel";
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
    expect(notes).toContain("1 opening that stops part way through a wall came in as a recess");
  });

  it.each(["IFC4", "IFC2X3"] as const)("keeps a pipe hole wholly inside a recess and removes their shared volume once (%s)", (schema) => {
    const pocket = { from: 1000, to: 1060, bottom: 1000, top: 1060, y0: 60, y1: 100, guid: "0ZZ".padStart(22, "0") };
    const pipe = { from: 1015, to: 1045, bottom: 1015, top: 1045, y0: -150, y1: 150, guid: "1ZZ".padStart(22, "0") };
    for (const cuts of [[pocket, pipe], [pipe, pocket]]) {
      const { model, wall, notes, linked } = imported(wallFile(cuts, { schema }));
      expect(linked).toEqual([]);
      expect(notes.filter((n) => n.includes("came in without"))).toEqual([]);
      expect(notes).toContain("1 opening that stops part way through a wall came in as a recess");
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
    expect(notes).toContain("3 openings that stop part way through a wall came in as recesses, in 1 wall");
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
      expect(big.linked).toEqual([expect.stringContaining("(it only cuts the wall's angled or stepped end)")]);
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
