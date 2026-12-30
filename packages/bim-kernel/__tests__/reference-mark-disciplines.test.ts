/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Which sections and elevations a plan shows marks for. The plan lists disciplines in `showReferenceDisciplines`, the
 * section or elevation lists plans in `showInDisciplines`. In both, "all" is every discipline and a parent covers its
 * children, as in the same list's other uses (member labels, framing above the cut).
 */
import {
  buildViewScene, DEFAULT_SETTINGS, planReferenceViews, referencingSheet, sheetDependsOn, withUpgradePolicy,
  type ModelState, type Revision, type ViewElement,
} from "../src";
import { disciplineListCovers } from "../src/disciplines/registry";
import { Log } from "./a13a-fixtures";

const FT = 304.8;
type Raw = Parameters<Log["ok"]>[0];
type Props = Readonly<Record<string, unknown>>;
const at = (x: number, y: number) => ({ x: x * FT, y: y * FT });
function run(commands: readonly Raw[]): ModelState {
  const log = new Log({ modelId: "reference-marks", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });
  for (const c of commands) log.ok(c);
  return log.head;
}

const cut = (viewId: string, viewType: "section" | "elevation", y: number, props: Props = {}, showInDisciplines?: readonly string[]): Raw => ({
  type: "create_view", viewId, name: viewId, viewType,
  props: { ...props, section: { start: at(2, y), end: at(18, y), direction: 1, depthMm: 5 * FT, ...(showInDisciplines ? { showInDisciplines } : {}) } },
});
const plan = (props: Props): Raw => ({ type: "create_view", viewId: "plan", name: "Plan", viewType: "floor_plan", crop: { min: at(0, 0), max: at(20, 20) }, props: { level: "Level 1", ...props } });
const LEVEL: Raw = { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 };
const MARKED: readonly Raw[] = [
  LEVEL,
  cut("building", "section", 4),
  cut("framing", "section", 8, { discipline: "structure" }),
  cut("alarm", "elevation", 12, { discipline: "fire_alarm" }),
];

const marks = (model: ModelState) => planReferenceViews(model, model.elements["plan"] as ViewElement).map((v) => v.id).sort();
const shown = (props: Props, views = MARKED) => marks(run([...views, plan(props)]));

describe("a plan's showReferenceDisciplines", () => {
  it("shows every discipline's section and elevation marks for \"all\"", () => {
    expect(shown({ discipline: "electrical", showReferenceDisciplines: ["all"] })).toEqual(["alarm", "building", "framing"]);
    expect(shown({ discipline: "electrical", showReferenceDisciplines: ["electrical", "all"] })).toEqual(["alarm", "building", "framing"]);
    expect(shown({ showReferenceDisciplines: ["all"] })).toEqual(shown({}));
  });

  it("shows only what is listed otherwise, and none for an empty list", () => {
    expect(shown({ discipline: "electrical", showReferenceDisciplines: ["structure"] })).toEqual(["framing"]);
    expect(shown({ discipline: "electrical", showReferenceDisciplines: ["architecture"] })).toEqual(["building"]);
    expect(shown({ discipline: "electrical", showReferenceDisciplines: [] })).toEqual([]);
  });

  it("covers a discipline's children, not its parent", () => {
    expect(shown({ showReferenceDisciplines: ["fire_protection"] })).toEqual(["alarm"]);
    expect(shown({ showReferenceDisciplines: ["fire_sprinkler"] })).toEqual([]);
  });

  it("prints them, and reprints the plan's sheet when a marked section moves to another sheet", () => {
    const model = run([
      ...MARKED, plan({ discipline: "electrical", showReferenceDisciplines: ["all"] }),
      { type: "create_sheet", sheetId: "s1", number: "E-101", name: "Plan" },
      { type: "place_viewport", viewportId: "vp-plan", sheetId: "s1", viewId: "plan", center: { x: 300, y: 300 } },
      { type: "create_sheet", sheetId: "s2", number: "S-301", name: "Sections" },
      { type: "place_viewport", viewportId: "vp-framing", sheetId: "s2", viewId: "framing", center: { x: 300, y: 300 } },
    ]);
    expect(buildViewScene(model, "plan").scene.primitives.some((p) => p.kind === "text" && p.text === "S-301")).toBe(true);
    expect(sheetDependsOn(model, "s1")("vp-framing", model.elements["vp-framing"])).toBe(true);
  });

  it("filters sections and elevations by the discipline locked by their template", () => {
    const views: readonly Raw[] = [
      LEVEL,
      { type: "create_view_template", viewTemplateId: "t1", name: "Framing", locks: ["discipline"], props: { discipline: "structure" } },
      cut("section", "section", 4, { viewTemplateId: "t1" }),
      cut("elevation", "elevation", 8, { viewTemplateId: "t1", discipline: "electrical" }),
    ];
    expect(shown({ showReferenceDisciplines: ["structure"] }, views)).toEqual(["elevation", "section"]);
    expect(shown({ showReferenceDisciplines: ["architecture", "electrical"] }, views)).toEqual([]);
  });

  it("reads the list from the plan's view template", () => {
    const model = run([
      ...MARKED,
      { type: "create_view_template", viewTemplateId: "t1", name: "Coordination", locks: ["discipline"], props: { discipline: "electrical", showReferenceDisciplines: ["all"] } },
      plan({ discipline: "electrical", showReferenceDisciplines: [], viewTemplateId: "t1" }),
    ]);
    expect(marks(model)).toEqual(["alarm", "building", "framing"]);
  });
});

describe("a section or elevation's showInDisciplines", () => {
  const only = (list: readonly string[], discipline?: string, viewType: "section" | "elevation" = "section") =>
    shown(discipline ? { discipline } : {}, [LEVEL, cut("one", viewType, 8, {}, list)]);

  it("puts the mark on every discipline's plans for \"all\" or when absent", () => {
    expect(only(["all"], "electrical")).toEqual(["one"]);
    expect(only(["all"])).toEqual(["one"]);
    expect(shown({ discipline: "plumbing" }, [LEVEL, cut("one", "elevation", 8)])).toEqual(["one"]);
  });

  it("puts it on the listed disciplines' plans otherwise, children included, and hides on every plan for []", () => {
    expect(only(["structure"], "electrical")).toEqual([]);
    expect(only(["architecture"], "plumbing", "elevation")).toEqual([]);
    expect(only(["architecture"], "architecture", "elevation")).toEqual(["one"]);
    expect(only(["electrical"], "electrical")).toEqual(["one"]);
    expect(only(["fire_protection"], "fire_alarm")).toEqual(["one"]);
    expect(only([], "electrical")).toEqual([]);
    expect(only([], "plumbing", "elevation")).toEqual([]);
    expect(only([])).toEqual([]);
  });
});

describe("a plan's hideUnplacedMarks (#1294)", () => {
  it("hides marks of sections and elevations not placed on any sheet, and shows them once placed", () => {
    const base: readonly Raw[] = [
      ...MARKED,
      plan({ discipline: "plumbing", hideUnplacedMarks: true }),
      { type: "create_sheet", sheetId: "s-plumb", number: "P-101", name: "Plumbing Plan" },
      { type: "place_viewport", viewportId: "vp-plan", sheetId: "s-plumb", viewId: "plan", center: { x: 300, y: 300 } },
      { type: "create_sheet", sheetId: "s-arch", number: "A-301", name: "Elevations" },
      { type: "place_viewport", viewportId: "vp-alarm", sheetId: "s-arch", viewId: "alarm", center: { x: 300, y: 300 } },
    ];
    const m = run(base);
    expect(marks(m)).toEqual(["alarm"]);
    // Without hideUnplacedMarks all three show.
    expect(shown({ discipline: "plumbing" })).toEqual(["alarm", "building", "framing"]);
    // Placing a previously unplaced section on a sheet invalidates P-101 and shows its mark.
    const placedModel = run([
      ...base,
      { type: "place_viewport", viewportId: "vp-framing", sheetId: "s-arch", viewId: "framing", center: { x: 500, y: 300 } },
    ]);
    expect(marks(placedModel)).toEqual(["alarm", "framing"]);
    expect(sheetDependsOn(m, "s-plumb")("vp-framing", placedModel.elements["vp-framing"])).toBe(true);
    // Deleting the sheet that held alarm hides alarm's mark again.
    const deletedSheet = run([...base, { type: "delete_sheet", sheetId: "s-arch" }]);
    expect(marks(deletedSheet)).toEqual([]);
  });

  it("and a mark's own plans count the same whatever disciplines' objects the plan shows only", () => {
    const upgraded = (props: Props) => withUpgradePolicy(() => true, () => marks(run([
      ...MARKED, cut("listed", "section", 16, {}, ["structure"]), plan({ discipline: "plumbing", ...props }),
      { type: "create_sheet", sheetId: "s-arch", number: "A-301", name: "Sections" },
      ...["alarm", "listed"].map((viewId): Raw => ({ type: "place_viewport", viewportId: `vp-${viewId}`, sheetId: "s-arch", viewId, center: { x: 300, y: 300 } })),
    ])));
    for (const showOnly of [{}, { showOnlyDisciplines: ["structure"] }, { showOnlyDisciplines: ["plumbing"], showOnlyUnidentified: false }]) {
      expect(upgraded(showOnly)).toEqual(["alarm", "building", "framing"]);
      expect(upgraded({ ...showOnly, hideUnplacedMarks: true })).toEqual(["alarm"]);
    }
  });

  it("reads hideUnplacedMarks from a bound view template locking annotations", () => {
    const m = run([
      ...MARKED,
      { type: "create_view_template", viewTemplateId: "t-ann", name: "Clean Plan", locks: ["annotations"], props: { hideUnplacedMarks: true } },
      plan({ discipline: "plumbing", hideUnplacedMarks: false, viewTemplateId: "t-ann" }),
      { type: "create_sheet", sheetId: "s-arch", number: "A-301", name: "Sections" },
      { type: "place_viewport", viewportId: "vp-building", sheetId: "s-arch", viewId: "building", center: { x: 300, y: 300 } },
    ]);
    expect(marks(m)).toEqual(["building"]);
  });

  it("preserves custom section crop when updating only section metadata via set_view_properties", () => {
    const m = run([
      LEVEL,
      {
        type: "create_view", viewId: "elev", name: "South Elev", viewType: "elevation",
        crop: { min: { x: 100, y: -500 }, max: { x: 3000, y: 4000 } },
        props: { section: { start: at(2, 8), end: at(18, 8), direction: 1, depthMm: 5 * FT } },
      },
      {
        type: "set_view_properties", viewId: "elev",
        props: { section: { start: at(2, 8), end: at(18, 8), direction: 1, depthMm: 5 * FT, showInDisciplines: ["architecture"] } },
      },
    ]);
    const elev = m.elements["elev"] as ViewElement;
    expect(elev.cropMin).toEqual({ x: 100, y: -500 });
    expect(elev.cropMax).toEqual({ x: 3000, y: 4000 });
    expect(elev.props?.section?.showInDisciplines).toEqual(["architecture"]);
  });
});

it("one test answers what a list takes in", () => {
  expect(disciplineListCovers(["all"], "civil")).toBe(true);
  expect(disciplineListCovers(["mechanical", "fire_protection"], "fire_alarm")).toBe(true);
  expect(disciplineListCovers(["fire_alarm"], "fire_protection")).toBe(false);
  expect(disciplineListCovers([], "civil")).toBe(false);
});

describe("the sheet a section's title points back to", () => {
  /** Six plans on sheets A-1 to A-6. Only the last one's crop reaches the section "far"; the other sections cross them all. */
  const placed = (sections: number): ModelState => run([
    LEVEL,
    { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 4000 },
    ...Array.from({ length: sections }, (_, i) => cut(`near-${i}`, "section", 1 + i / 10, { level: "Level 1" })),
    cut("far", "section", 40, { level: "Level 1" }),
    ...[1, 2, 3, 4, 5, 6].flatMap((n): Raw[] => [
      { type: "create_view", viewId: `plan-${n}`, name: `Plan ${n}`, viewType: "floor_plan", crop: { min: at(0, 0), max: at(20, n === 6 ? 50 : 20) }, props: { level: "Level 1" } },
      { type: "create_sheet", sheetId: `s${n}`, number: `A-${n}`, name: `Plan ${n}` },
      { type: "place_viewport", viewportId: `vp-${n}`, sheetId: `s${n}`, viewId: `plan-${n}`, center: { x: 300, y: 300 } },
    ]),
  ]);
  /** The answer for "far", and how often it read a level. A Showcase sheet once read the levels again for every plan and section pair. */
  const ask = (sections: number, markerOnly = false) => {
    const saved = placed(sections);
    const cut = saved.elements["far"] as ViewElement;
    const model = markerOnly ? { ...saved, elements: { ...saved.elements, far: { ...cut, props: { ...cut.props, level: undefined, markerLevelId: "L1" } } } } : saved;
    let levelReads = 0;
    const elements = new Proxy({ ...model.elements }, {
      get: (record, id, self) => {
        if (id === "L1") levelReads += 1;
        return Reflect.get(record, id, self) as unknown;
      },
    });
    const counted = { ...model, elements };
    const far = model.elements["far"] as ViewElement;
    referencingSheet(counted, far); // builds the shared indexes
    levelReads = 0;
    const found = referencingSheet(counted, far);
    return { sheet: found?.sheetNumber, levelReads };
  };

  it("is found without reading the levels again for each plan and section", () => {
    const few = ask(2);
    expect(few.sheet).toBe("A-6");
    expect(few.levelReads).toBe(0); // the first ask read the levels; modelLevels keeps them for the revision
    expect(ask(20)).toEqual(few);
    expect(ask(20, true)).toEqual({ ...few, levelReads: few.levelReads + 1 }); // One id lookup across six plans.
    expect(few.levelReads).toBeLessThan(6); // fewer than one per plan
  });

  it("follows the section's own level, and is empty when no plan shows it", () => {
    const model = placed(2);
    const far = model.elements["far"] as ViewElement;
    const moved: ViewElement = { ...far, props: { ...far.props, level: "Level 2" } };
    expect(referencingSheet({ ...model, elements: { ...model.elements, far: moved } }, moved)).toBeNull();
    expect(referencingSheet(model, model.elements["plan-6"] as ViewElement)).toBeNull();
    expect(referencingSheet(model, model.elements["near-0"] as ViewElement)?.sheetNumber).toBe("A-1");
  });
});

it.each(["section", "elevation"] as const)("keeps a source-only %s mark off other same-floor plans", (viewType) => {
  const source = { ...plan({}), viewId: "source", name: "Source" };
  const model = run([LEVEL, plan({}), source, ...[false, true].map((limited) => ({
    type: "create_view" as const, viewType, viewId: limited ? "limited" : "shared", name: limited ? "Limited" : "Shared",
    props: { section: { start: at(2, 5), end: at(18, 5), direction: 1 as const, depthMm: 5 * FT,
      referencingViewId: "source", ...(limited ? { markOnSourceOnly: true } : {}) } },
  }))]);
  expect(marks(model)).toEqual(["shared"]);
  expect(planReferenceViews(model, model.elements["source"] as ViewElement).map(v => v.id).sort()).toEqual(["limited", "shared"]);
});
