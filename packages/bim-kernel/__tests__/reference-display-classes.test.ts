/**
 * A linked model's category setting covers every IFC class the category
 * names: an older file writes most walls as IfcWallStandardCase, and "Walls:
 * Hidden" hides them too. An exact class set on its own is an exception. The
 * plan linework and the printed 3D context read the same rule.
 */
import {
  applyReferenceDisplay,
  changedReferenceCategories,
  linkedContextSolids,
  referenceDisplayPreset,
  resolveReferenceDisplay,
  withCategoriesShown,
  type LinkedSurfaceElement,
  type LinkedSurfaceSource,
  type ReferenceDisplay,
  type SheetReference,
} from "../src";

type Categories = NonNullable<ReferenceDisplay["categories"]>;

const PAIRS = [
  ["IFCWALL", "IFCWALLSTANDARDCASE"],
  ["IFCWALL", "IFCWALLELEMENTEDCASE"],
  ["IFCSLAB", "IFCSLABSTANDARDCASE"],
  ["IFCSLAB", "IFCSLABELEMENTEDCASE"],
  ["IFCDOOR", "IFCDOORSTANDARDCASE"],
  ["IFCWINDOW", "IFCWINDOWSTANDARDCASE"],
  ["IFCCOLUMN", "IFCCOLUMNSTANDARDCASE"],
  ["IFCBEAM", "IFCBEAMSTANDARDCASE"],
  ["IFCMEMBER", "IFCMEMBERSTANDARDCASE"],
  ["IFCPLATE", "IFCPLATESTANDARDCASE"],
  ["IFCFURNISHINGELEMENT", "IFCFURNITURE"],
  ["IFCFURNISHINGELEMENT", "IFCSYSTEMFURNITUREELEMENT"],
] as const;

const stored = (categories: Categories, halftone = true): ReferenceDisplay => ({ visible: true, halftone, categories });

const background = (...classes: string[]): SheetReference => ({
  pen: "medium",
  tone: "ink",
  plan: {
    id: "arch",
    source: { file: "arch.ifc", sha256: "0".repeat(64) },
    level: { name: "Level 1", elevationMm: 0 },
    cutHeightMm: 1200,
    bounds: { min: { x: 0, y: 0 }, max: { x: 10_000, y: 10_000 } },
    layers: classes.map((category, i) => ({ id: `l${i}`, discipline: "architecture" as const, kind: "cut" as const, category, segments: [0, i, 1000, i] })),
    labels: [],
  },
});

/** What a plan prints of each class: its tone, or nothing. */
function planTones(display: ReferenceDisplay | undefined, ...classes: string[]): Record<string, string> {
  const drawn = applyReferenceDisplay(background(...classes), resolveReferenceDisplay(display, "drawing", "architecture"));
  return Object.fromEntries((drawn?.plan.layers ?? []).map((l) => [l.category, drawn!.strokes?.[`${l.kind}:${l.category}`]?.tone ?? drawn!.tone]));
}

const at = (ifcClass: string, z0 = 0): LinkedSurfaceElement => ({ globalId: ifcClass, name: ifcClass, ifcClass, kind: "other", box: [0, 0, z0, 1000, 200, z0 + 500] }) as LinkedSurfaceElement;

/** The linked classes a printed 3D view draws, in a box whose middle is at 5 m. */
function printed3d(display: ReferenceDisplay | undefined, ...elements: LinkedSurfaceElement[]): string[] {
  const source = { linkId: "arch", modelId: "arch.ifc", label: "Architect", discipline: "architecture", elements } as LinkedSurfaceSource;
  const bounds = { min: { x: -1e4, y: -1e4, z: 0 }, max: { x: 1e4, y: 1e4, z: 1e4 } };
  return linkedContextSolids([source], { props: { references: display ? { arch: display } : {} } }, bounds).map((s) => s.owner.slice("linked:arch:".length));
}

describe("a category covers the classes it names", () => {
  it.each(PAIRS)("%s hidden leaves %s off a plan", (category, ifcClass) => {
    expect(planTones(stored({ [category]: { visible: false } }), category, ifcClass, "IFCROOF")).toEqual({ IFCROOF: "halftone" });
  });

  it.each(PAIRS)("%s in full colour inks %s on a plan", (category, ifcClass) => {
    expect(planTones(stored({ [category]: { halftone: false } }), category, ifcClass, "IFCROOF")).toEqual({ [category]: "ink", [ifcClass]: "ink", IFCROOF: "halftone" });
  });

  it.each(PAIRS)("%s hidden leaves %s off a printed 3D view", (category, ifcClass) => {
    expect(printed3d(stored({ [category]: { visible: false } }), at(category), at(ifcClass), at("IfcRailing"))).toEqual(["IfcRailing"]);
  });
});

describe("an exact class set on its own is an exception, field by field", () => {
  it("a colour-only exception does not bring hidden walls back", () => {
    const display = stored({ IFCWALL: { visible: false }, IFCWALLSTANDARDCASE: { halftone: false } });
    expect(planTones(display, "IFCWALL", "IFCWALLSTANDARDCASE")).toEqual({});
    expect(printed3d(display, at("IfcWall"), at("IfcWallStandardCase"))).toEqual([]);
  });

  it("a class set to show draws inside a hidden category, in plans and in printed 3D", () => {
    const display = stored({ IFCWALLSTANDARDCASE: { visible: true }, IFCWALL: { visible: false } });
    expect(planTones(display, "IFCWALL", "IFCWALLSTANDARDCASE")).toEqual({ IFCWALLSTANDARDCASE: "halftone" });
    expect(printed3d(display, at("IfcWall"), at("IfcWallStandardCase"))).toEqual(["IfcWallStandardCase"]);
  });

  it("only the exact class hidden hides only that class", () => {
    const display = stored({ IFCWALLSTANDARDCASE: { visible: false } });
    expect(planTones(display, "IFCWALL", "IFCWALLSTANDARDCASE")).toEqual({ IFCWALL: "halftone" });
    expect(printed3d(display, at("IfcWall"), at("IfcWallStandardCase"))).toEqual(["IfcWall"]);
  });

  it("overhead slabs still need a stored request: the exact class first, then its category", () => {
    const slab = at("IfcSlabStandardCase", 8000);
    expect(printed3d(undefined, slab)).toEqual([]);
    expect(printed3d(stored({ IFCSLAB: { halftone: false } }), slab)).toEqual([]);
    expect(printed3d(stored({ IFCSLAB: { visible: true } }), slab)).toEqual(["IfcSlabStandardCase"]);
    expect(printed3d(stored({ IFCSLAB: { visible: true }, IFCSLABSTANDARDCASE: { halftone: false } }), slab)).toEqual(["IfcSlabStandardCase"]);
    expect(printed3d(stored({ IFCSLAB: { visible: true }, IFCSLABSTANDARDCASE: { visible: false } }), slab)).toEqual([]);
  });
});

describe("lines drawn inside an element follow its category", () => {
  it("a joint with a pen of its own takes the category's tone and keeps the pen", () => {
    const ref: SheetReference = { ...background("IFCWALL", "IFCWALL:LAYER_JOINT"), strokes: { cut: { pen: "wide", tone: "ink" }, "cut:IFCWALL:LAYER_JOINT": { pen: "thin", tone: "ink" } } };
    const draw = (display: ReferenceDisplay) => applyReferenceDisplay(ref, resolveReferenceDisplay(display, "drawing", "architecture"))?.strokes;
    expect(draw(stored({ IFCWALL: { halftone: false } }))).toMatchObject({ "cut:IFCWALL": { pen: "wide", tone: "ink" }, "cut:IFCWALL:LAYER_JOINT": { pen: "thin", tone: "ink" } });
    expect(draw(stored({ IFCWALL: { halftone: true } }, false))).toMatchObject({ "cut:IFCWALL": { pen: "wide", tone: "halftone" }, "cut:IFCWALL:LAYER_JOINT": { pen: "thin", tone: "halftone" } });
  });
});

describe("a setting that changes nothing isn't a change", () => {
  const changed = (categories: Categories, surface: "drawing" | "3d" = "3d") => changedReferenceCategories(stored(categories), surface);

  it("leaves out an empty entry and a plain show", () => {
    expect(changed({ IFCPUMP: {}, IFCWALL: { visible: true }, IFCWALLSTANDARDCASE: { visible: true } })).toEqual([]);
    expect(changedReferenceCategories(undefined, "3d")).toEqual([]);
  });

  it("keeps a colour, a hide, a show inside a hidden category and a request for overhead", () => {
    const categories: Categories = { IFCPUMP: { halftone: true }, IFCWALL: { visible: false }, IFCWALLSTANDARDCASE: { visible: true }, IFCSLAB: { visible: true } };
    expect(changed(categories)).toEqual(Object.keys(categories));
    expect(changed(categories, "drawing")).toEqual(["IFCPUMP", "IFCWALL", "IFCWALLSTANDARDCASE"]);
  });

  it("does not make a link read Custom", () => {
    expect(referenceDisplayPreset(stored({ IFCPUMP: {}, IFCWALL: { visible: true } }))).toBe("halftone");
    expect(referenceDisplayPreset(stored({ IFCSLAB: { visible: true } }))).toBe("custom");
  });

  it("is not left behind when hidden categories show again", () => {
    const shown = withCategoriesShown(stored({ IFCWALL: { visible: false }, IFCWALLSTANDARDCASE: { visible: true }, IFCSLAB: { visible: true } }));
    expect(shown).toEqual(stored({ IFCSLAB: { visible: true } }));
  });

  it("Show all leaves nothing of a hidden Walls and the walls shown inside it", () => {
    const shown = withCategoriesShown(stored({ IFCWALL: { visible: false }, IFCWALLSTANDARDCASE: { visible: true } }));
    expect(shown).toEqual({ visible: true, halftone: true });
    expect(printed3d(shown, at("IfcWall"), at("IfcWallStandardCase"))).toEqual(["IfcWall", "IfcWallStandardCase"]);
  });

  it("Show all keeps an overhead request on a class inside hidden Floors", () => {
    const shown = withCategoriesShown(stored({ IFCSLAB: { visible: false }, IFCSLABSTANDARDCASE: { visible: true } }));
    expect(shown).toEqual(stored({ IFCSLABSTANDARDCASE: { visible: true } }));
    expect(printed3d(shown, at("IfcSlab", 8000), at("IfcSlabStandardCase", 8000))).toEqual(["IfcSlabStandardCase"]);
  });

  it("Show all keeps the colour of walls shown inside hidden Walls", () => {
    expect(withCategoriesShown(stored({ IFCWALL: { visible: false, halftone: true }, IFCWALLSTANDARDCASE: { visible: true, halftone: false } }))).toEqual(
      stored({ IFCWALL: { halftone: true }, IFCWALLSTANDARDCASE: { visible: true, halftone: false } }),
    );
  });
});

describe("what stays as it was", () => {
  it("curtain walls, stair flights and roofs keep drawing when Walls, Floors and stairs are hidden", () => {
    const display = stored({ IFCWALL: { visible: false }, IFCSLAB: { visible: false }, IFCSTAIR: { visible: false } });
    expect(Object.keys(planTones(display, "IFCCURTAINWALL", "IFCSTAIRFLIGHT", "IFCROOF"))).toEqual(["IFCCURTAINWALL", "IFCSTAIRFLIGHT", "IFCROOF"]);
    expect(printed3d(display, at("IfcCurtainWall"), at("IfcStairFlight"))).toEqual(["IfcCurtainWall", "IfcStairFlight"]);
  });

  it("a link with nothing stored keeps its defaults: halftone on paper, grey architecture and coloured services in 3D", () => {
    for (const discipline of ["architecture", "mep"]) expect(resolveReferenceDisplay(undefined, "drawing", discipline)).toMatchObject({ visible: true, halftone: true, categories: {} });
    expect(resolveReferenceDisplay(undefined, "3d", "architecture")).toMatchObject({ halftone: true, transparencyPct: 30, categories: {} });
    expect(resolveReferenceDisplay(undefined, "3d", "mep")).toMatchObject({ halftone: false, transparencyPct: 0, categories: {} });
  });

  it("one element hidden by GlobalId leaves the rest of its class", () => {
    const display: ReferenceDisplay = { visible: true, halftone: true, hiddenElements: ["old"] };
    expect(printed3d(display, { ...at("IfcWallStandardCase"), globalId: "old" }, { ...at("IfcWallStandardCase"), globalId: "kept" })).toEqual(["kept"]);
  });
});
