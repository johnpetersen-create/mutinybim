/**
 * @jest-environment node
 *
 * A column, a footing, a continuous footing, a pile cap, a pier, a beam, a slab and a roof deck drawn with nothing but
 * their size each print a key on a structural plan: no tag placed, no type made, no view setting.
 */
import { buildViewScene, DEFAULT_SETTINGS, executeCommand, sceneToSvg, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { installedFirstPartyPacks } from "@permitzip/bim-pack";
import { installFirstPartyAddOns } from "../src";

installFirstPartyAddOns();
const FT = 304.8;
const at = (x: number, y: number) => ({ x: x * FT, y: y * FT });
const area = (x: number) => [at(x, 0), at(x + 30, 0), at(x + 30, 30), at(x, 30)];

describe("structural keys with nothing asked for", () => {
  let m: ModelState = { modelId: "defaults", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const inPacks = <R>(fn: () => R): R => withPackSet(PackSet.create([...installedFirstPartyPacks()]), fn);
  const run = (c: unknown) => {
    const r = inPacks(() => withUpgradePolicy(() => true, () => executeCommand(m, c as Command)));
    if (!r.ok) throw new Error(r.error.message);
    m = { ...r.model, revision: (m.revision + 1) as Revision };
  };
  const foundation = (elementId: string, category: string, classId: string, x: number, w: number, d: number, values: object) =>
    run({ type: "create_element", elementId, kind: "component", category, classId, levelId: "L1", placement: { kind: "point", position: at(x, -20) }, size: { widthMm: w * FT, depthMm: d * FT }, values });
  const printed = (viewId: string) => JSON.stringify(inPacks(() => buildViewScene(m, viewId).scene));

  beforeAll(() => {
    run({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    run({ type: "create_level", levelId: "R", name: "Roof", elevationMm: 15 * FT });
    foundation("f", "footing", "struct.footing_pad", 0, 5, 5, { "struct.footing_thickness_mm": 18 * 25.4 });
    foundation("cf", "footing", "struct.footing", 30, 20, 2, { "struct.footing_thickness_mm": 12 * 25.4 });
    foundation("pc", "footing", "struct.pile_cap", 60, 6, 6, { "struct.footing_thickness_mm": 36 * 25.4 });
    foundation("pl", "pile", "struct.pile", 80, 1.333, 1.333, { "struct.pile_length_mm": 40 * FT });
    run({ type: "create_element", elementId: "c", kind: "column", classId: "struct.column_steel", levelId: "L1", placement: { kind: "point", position: at(100, -20) }, size: { widthMm: 203, depthMm: 203, heightMm: 15 * FT }, values: { "struct.section": "W10X33" } });
    run({ type: "create_element", elementId: "b", kind: "beam", classId: "struct.beam_steel", levelId: "R", placement: { kind: "line", start: at(0, -20), end: at(30, -20) }, values: { "struct.section": "W14X22" } });
    run({ type: "create_element", elementId: "s", kind: "slab", levelId: "L1", placement: { kind: "area", outline: area(0) }, size: { thicknessMm: 6 * 25.4 } });
    run({ type: "create_element", elementId: "d", kind: "slab", classId: "struct.roof_deck", levelId: "R", placement: { kind: "area", outline: area(40) }, size: { thicknessMm: 1.5 * 25.4 } });
    for (const [viewId, level] of [["v1", "Level 1"], ["v2", "Roof"]]) run({ type: "create_view", viewId, name: viewId, viewType: "floor_plan", props: { level, scale: 96, discipline: "structure" } });
  });

  it("the foundation plan names every footing, cap, pier and column, and notes the slab", () => {
    const words = printed("v1");
    for (const mark of ["F5.0", "CF2.0-1.0", "PC1", "P1", "W10X33"]) expect(words).toContain(`"${mark}"`);
    expect(words).toContain("CONC SLAB REINF WITH ________,");
  });

  it("the roof plan names the beam and the roof deck, not the column below", () => {
    const words = printed("v2");
    expect(words).toContain('"W14X22"');
    expect(words).toContain("________ MTL DECK");
    expect(words).not.toContain('"W10X33"');
  });
});

describe("a slab a composite deck symbol notes", () => {
  it("loses its own note only on a view that draws the symbol", () => withPackSet(PackSet.create([...installedFirstPartyPacks()]), () => withUpgradePolicy(() => true, () => {
    let m: ModelState = { modelId: "composite", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const run = (c: unknown) => {
      const r = executeCommand(m, c as Command);
      if (!r.ok) throw new Error(r.error.message);
      m = { ...r.model, revision: (m.revision + 1) as Revision };
    };
    run({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    run({ type: "create_element", elementId: "s", kind: "slab", levelId: "L1", placement: { kind: "area", outline: area(0) }, size: { thicknessMm: 6 * 25.4 } });
    for (const viewId of ["with", "other", "hidden"]) run({ type: "create_view", viewId, name: viewId, viewType: "floor_plan", props: { level: "Level 1", scale: 96, discipline: "structure", ...(viewId === "hidden" ? { hiddenElementIds: ["sym-hidden"] } : {}) } });
    for (const [itemId, ownerId] of [["sym", "with"], ["sym-hidden", "hidden"]]) run({ type: "add_drawing_item", itemId, ownerId, shape: "component", points: [at(15, 15)], component: { symbolId: "structural.deck_composite", options: { linkedSlab: "s" } } });
    const notes = ["with", "other", "hidden"].map((viewId) => (sceneToSvg(buildViewScene(m, viewId).scene).match(/CONC SLAB REINF/g) ?? []).length);
    expect(notes).toEqual([0, 1, 1]);
  })));
});

describe("a column is named only on the plan of the level it starts on", () => {
  type Piece = { from: "L1" | "L2" | "R"; section: string; base?: number; height: number };
  // Level 1 at 0 ft, Level 2 at 12 ft, Roof at 24 ft, Parapet at 32 ft.
  const plans = (pieces: readonly Piece[]): Record<string, string[]> =>
    withPackSet(PackSet.create([...installedFirstPartyPacks()]), () => withUpgradePolicy(() => true, () => {
      let m: ModelState = { modelId: "columns", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
      const run = (c: unknown) => {
        const r = executeCommand(m, c as Command);
        if (!r.ok) throw new Error(r.error.message);
        m = { ...r.model, revision: (m.revision + 1) as Revision };
      };
      const levels = [["L1", "Level 1", 0], ["L2", "Level 2", 12], ["R", "Roof", 24], ["P", "Parapet", 32]] as const;
      for (const [levelId, name, ft] of levels) run({ type: "create_level", levelId, name, elevationMm: ft * FT });
      for (const [i, c] of pieces.entries()) run({ type: "create_element", elementId: `c${i}`, kind: "column", classId: "struct.column_steel", levelId: c.from, placement: { kind: "point", position: at(0, 0) }, baseOffsetMm: (c.base ?? 0) * FT, size: { widthMm: 203, depthMm: 203, heightMm: c.height * FT }, values: { "struct.section": c.section } });
      const out: Record<string, string[]> = {};
      for (const [levelId, level] of levels) {
        run({ type: "create_view", viewId: `v-${levelId}`, name: level, viewType: "floor_plan", crop: { min: at(-20, -20), max: at(20, 20) }, props: { level, scale: 96, discipline: "structure" } });
        const words = sceneToSvg(buildViewScene(m, `v-${levelId}`).scene).match(/>W\d+X\d+</g) ?? [];
        if (words.length) out[levelId] = words.map((w) => w.slice(1, -1));
      }
      return out;
    }));

  it("ground to roof in one piece: the ground plan only", () => {
    expect(plans([{ from: "L1", section: "W14X90", height: 24 }])).toEqual({ L1: ["W14X90"] });
  });
  it("Level 2 to roof: the Level 2 plan only", () => {
    expect(plans([{ from: "L2", section: "W12X65", height: 12 }])).toEqual({ L2: ["W12X65"] });
  });
  it("roof to parapet, as for a screen wall: the roof plan only", () => {
    expect(plans([{ from: "R", section: "W8X31", height: 8 }])).toEqual({ R: ["W8X31"] });
  });
  it("spliced at Level 2 to another size: each piece where it starts, nothing on the roof", () => {
    expect(plans([{ from: "L1", section: "W14X90", height: 12 }, { from: "L2", section: "W12X65", height: 12 }])).toEqual({ L1: ["W14X90"], L2: ["W12X65"] });
  });
  it("spliced 4 ft above the Level 2 floor, right where its plan is cut, and wherever the upper piece is measured from: still Level 2", () => {
    const expected = { L1: ["W14X90"], L2: ["W12X65"] };
    expect(plans([{ from: "L1", section: "W14X90", height: 16 }, { from: "L2", base: 4, section: "W12X65", height: 8 }])).toEqual(expected);
    expect(plans([{ from: "L1", section: "W14X90", height: 16 }, { from: "L1", base: 16, section: "W12X65", height: 8 }])).toEqual(expected);
    expect(plans([{ from: "L1", section: "W14X90", height: 15 }, { from: "L1", base: 15, section: "W12X65", height: 9 }])).toEqual(expected);
  });
});
