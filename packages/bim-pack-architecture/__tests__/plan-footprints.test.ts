/**
 * @jest-environment node
 *
 * Furniture and casework footprints in floor plans (#1311). A plan draws them when its own setting asks
 * (`ViewProps.componentFootprints`). New building plans start with it on; a stored plan without the setting
 * draws exactly what it always did. Fails before the change: no plan drew any piece of furniture or casework.
 */
import { buildViewScene, commandSchema, DEFAULT_SETTINGS, executeCommand, planCommit, VIEW_COMPONENT_FOOTPRINTS_FEATURE, withUpgradePolicy, type Changeset, type Command, type ModelState, type Primitive, type Revision, type ViewElement } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { ARCHITECTURE_PACK } from "../src";

type Line = Extract<Primitive, { kind: "line" }>;

const inPack = <T>(fn: () => T, reads: (feature: string) => boolean = () => true): T =>
  withPackSet(PackSet.create([ARCHITECTURE_PACK]), () => withUpgradePolicy(reads, fn));

function run(commands: readonly unknown[], start?: ModelState, reads?: (feature: string) => boolean): ModelState {
  return inPack(() => {
    let cur: ModelState = start ?? { modelId: "footprints", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    for (const command of commands) {
      const res = executeCommand(cur, commandSchema.parse(command) as Command);
      if (!res.ok) throw new Error(res.error.message);
      cur = { ...res.model, revision: (cur.revision + 1) as Revision };
    }
    return cur;
  }, reads);
}

const LEVEL = { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 };
const piece = (elementId: string, category: string, x: number, more: { size?: object; rotationDeg?: number; baseOffsetMm?: number } = {}) => ({
  type: "create_element", elementId, levelId: "L1", kind: "component", category,
  placement: { kind: "point", position: { x, y: 2000 }, ...(more.rotationDeg ? { rotationDeg: more.rotationDeg } : {}) },
  ...(more.baseOffsetMm ? { baseOffsetMm: more.baseOffsetMm } : {}),
  size: more.size ?? { widthMm: 1800, depthMm: 900 },
});
const plan = (props: object = {}, viewType = "floor_plan") => ({
  type: "create_view", viewId: "plan", name: "Plan", viewType, crop: { min: { x: -1000, y: -1000 }, max: { x: 12000, y: 6000 } }, props: { level: "Level 1", scale: 50, ...props },
});
const ROOM = [LEVEL, piece("table", "furniture", 2000), piece("base", "casework", 6000)];

const lines = (m: ModelState): Line[] => inPack(() => buildViewScene(m, "plan").scene.primitives.filter((p): p is Line => p.kind === "line"));
const settingOf = (m: ModelState) => (m.elements.plan as ViewElement).props?.componentFootprints;
/** Corner points of a set of lines, model mm about the crop centre (paper mm × scale, y up), rounded. */
const corners = (ls: readonly Line[]): string[] => {
  const pts = ls.flatMap((l) => [l.a, l.b]);
  const cx = (Math.min(...pts.map((p) => p.x)) + Math.max(...pts.map((p) => p.x))) / 2;
  const cy = (Math.min(...pts.map((p) => p.y)) + Math.max(...pts.map((p) => p.y))) / 2;
  return [...new Set(pts.map((p) => `${Math.round((p.x - cx) * 50) + 0},${Math.round((cy - p.y) * 50) + 0}`))].sort();
};

describe("furniture and casework footprints in plans", () => {
  it("draws both in a new floor plan at their size", () => {
    const m = run([...ROOM, plan()]);
    expect(settingOf(m)).toEqual({ furniture: true, casework: true });
    expect(lines(m)).toHaveLength(8);
    expect(lines(m).every((l) => l.dash === undefined && l.tone === undefined)).toBe(true);
    expect(corners(lines(run([LEVEL, piece("table", "furniture", 2000), plan()])))).toEqual(["-900,-450", "-900,450", "900,-450", "900,450"].sort());
  });

  it("leaves a stored plan with no setting as it was", () => {
    const m = run([...ROOM, plan()]);
    const view = m.elements.plan as ViewElement;
    const { componentFootprints: _setting, ...props } = view.props ?? {};
    expect(lines({ ...m, elements: { ...m.elements, plan: { ...view, props } as ViewElement } })).toEqual([]);
  });

  it("starts on for building plans only, and a plan for another discipline can ask, in halftone", () => {
    expect(settingOf(run([...ROOM, plan({ discipline: "architecture" })]))).toEqual({ furniture: true, casework: true });
    for (const discipline of ["plumbing", "structure"]) {
      const m = run([...ROOM, plan({ discipline })]);
      expect(settingOf(m)).toBeUndefined();
      expect(lines(m)).toEqual([]);
    }
    const plumbing = run([...ROOM, plan({ discipline: "plumbing", componentFootprints: { casework: true } })]);
    expect(lines(plumbing)).toHaveLength(4);
    expect(lines(plumbing).every((l) => l.tone === "halftone")).toBe(true);
  });

  it("switches furniture and casework separately", () => {
    const m = run([...ROOM, plan()]);
    const set = (componentFootprints: object) => run([{ type: "set_view_properties", viewId: "plan", props: { componentFootprints } }], m);
    expect(lines(set({ furniture: true }))).toHaveLength(4);
    expect(lines(set({ casework: true }))).toHaveLength(4);
    expect(lines(set({ furniture: false, casework: false }))).toEqual([]);
  });

  it("stores one switch without the other, and undo leaves both unset again", () => {
    const start = run([...ROOM, plan({ discipline: "plumbing" })]);
    const commit = (m: ModelState, command: object, history: readonly Changeset[]) => inPack(() => {
      const actor = { id: "u", name: "U", kind: "human" as const };
      const r = planCommit(m, [], { actor, idempotencyKey: `k${m.revision}`, baseRevision: m.revision, command: commandSchema.parse(command) as Command }, undefined, history);
      if (!r.ok) throw new Error(r.error.message);
      return r;
    });
    const on = commit(start, { type: "set_view_properties", viewId: "plan", props: { componentFootprints: { casework: true } } }, []);
    expect(settingOf(on.model)).toStrictEqual({ casework: true });
    expect(lines(on.model)).toHaveLength(4);
    const undone = commit(on.model, { type: "undo", revision: on.changeset.revision }, [on.changeset]);
    expect(settingOf(undone.model)).toBeUndefined();
    const copy = run([{ type: "duplicate_view", viewId: "plan", newViewId: "copy" }], on.model);
    expect((copy.elements.copy as ViewElement).props?.componentFootprints).toStrictEqual({ casework: true });
  });

  it("lets a plan keep its own furniture switch under a template that only sets casework", () => {
    const template = { type: "create_view_template", viewTemplateId: "tpl", name: "Casework", viewTypes: ["floor_plan"], props: { componentFootprints: { casework: false } }, locks: ["pack_props"] };
    const m = run([...ROOM, plan(), template, { type: "set_view_properties", viewId: "plan", props: { viewTemplateId: "tpl" } }]);
    // The table, from the plan's own switch; no cabinet, from the template's.
    expect(lines(m)).toHaveLength(4);
    expect(settingOf(m)).toEqual({ furniture: true, casework: true });
  });

  it("turns the outline with the piece", () => {
    const m = run([LEVEL, piece("table", "furniture", 2000, { rotationDeg: 90 }), plan()]);
    expect(corners(lines(m))).toEqual(["-450,-900", "-450,900", "450,-900", "450,900"].sort());
    const skew = run([LEVEL, piece("table", "furniture", 2000, { rotationDeg: 30 }), plan()]);
    // Counter-clockwise in the model: the high corner leans left of the low right one.
    expect(corners(lines(skew))).toContain("554,840");
  });

  it("draws an upper cabinet above the cut plane dashed, by the view's own cut height", () => {
    const upper = piece("upper", "casework", 6000, { size: { widthMm: 1200, depthMm: 350, heightMm: 700 }, baseOffsetMm: 1400 });
    const m = run([LEVEL, upper, plan()]);
    expect(lines(m)).toHaveLength(4);
    expect(lines(m).every((l) => l.dash?.length)).toBe(true);
    const higher = run([{ type: "set_view_properties", viewId: "plan", props: { cutHeightMm: 1500 } }], m);
    expect(lines(higher)).toHaveLength(4);
    expect(lines(higher).every((l) => l.dash === undefined)).toBe(true);
  });

  it("measures the cut from the piece's own floor on an upper level", () => {
    const L2 = { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 4000 };
    const desk = { ...piece("desk", "furniture", 2000), levelId: "L2" };
    const upper = { ...piece("upper", "casework", 6000, { size: { widthMm: 1200, depthMm: 350, heightMm: 700 }, baseOffsetMm: 1400 }), levelId: "L2" };
    const drawn = lines(run([LEVEL, L2, desk, upper, plan({ level: "Level 2" })]));
    expect(drawn.filter((l) => l.dash === undefined)).toHaveLength(4);
    expect(drawn.filter((l) => l.dash?.length)).toHaveLength(4);
  });

  it("leaves out a piece wholly outside the view range", () => {
    const upper = piece("upper", "casework", 6000, { size: { widthMm: 1200, depthMm: 350, heightMm: 700 }, baseOffsetMm: 1400 });
    expect(lines(run([LEVEL, upper, plan({ cutHeightMm: 600, viewTopMm: 1200, viewTopRef: "associated_level" })]))).toEqual([]);
    expect(lines(run([LEVEL, piece("table", "furniture", 2000), plan({ viewBottomMm: 1000 })]))).toEqual([]);
  });

  it("draws the part of a long counter that reaches into a plan it is centred outside of", () => {
    const counter = (x: number) => run([LEVEL, piece("counter", "casework", x, { size: { widthMm: 6000, depthMm: 600 } }), plan()]);
    // The plan's crop ends at x = 12000: two long edges and one end show of a counter centred at 13500.
    expect(lines(counter(13_500))).toHaveLength(3);
    expect(lines(counter(20_000))).toEqual([]);
  });

  it("clips a piece's tag with it, but only on a plan that draws the piece", () => {
    const tag = { type: "add_drawing_item", itemId: "tag", ownerId: "plan", shape: "tag", points: [{ x: 4000, y: 3000 }], tag: { elementId: "table", template: "auto", leader: false } };
    const m = run([LEVEL, piece("table", "furniture", 2000), plan({ viewBottomMm: 1000 }), tag]);
    const texts = (props: object) => {
      const view = m.elements.plan as ViewElement;
      const { componentFootprints: _setting, ...rest } = view.props ?? {};
      const stored = { ...m, elements: { ...m.elements, plan: { ...view, props: { ...rest, ...props } } as ViewElement } };
      return inPack(() => buildViewScene(stored, "plan").scene.primitives.filter((p) => p.kind === "text"));
    };
    // A plan stored before the setting printed the tag whatever its range, and still does.
    expect(texts({})).toHaveLength(1);
    expect(texts({ componentFootprints: { casework: true } })).toHaveLength(1);
    expect(texts({ componentFootprints: { furniture: true } })).toEqual([]);
  });

  it("draws a piece demolished in the view's phase dashed, and leaves it out of the phase after", () => {
    const phases = [
      { type: "create_phase", phaseId: "ph-old", name: "Before" },
      { type: "create_phase", phaseId: "ph-new", name: "Now", after: "ph-old" },
      { type: "create_phase", phaseId: "ph-later", name: "After", after: "ph-new" },
      { type: "set_element_phases", ids: ["table"], phaseCreated: "ph-old", phaseDemolished: "ph-new" },
      { type: "set_element_phases", ids: ["base"], phaseCreated: "ph-old" },
    ];
    const at = (phaseId: string) => lines(run([...ROOM, ...phases, plan({ phaseId })]));
    expect(at("ph-old").filter((l) => l.dash === undefined)).toHaveLength(8);
    expect(at("ph-new").filter((l) => l.dash?.length)).toHaveLength(4);
    expect(at("ph-new")).toHaveLength(8);
    expect(at("ph-later")).toHaveLength(4);
  });

  it("follows Visibility/Graphics for Components and one element hidden in the view", () => {
    const m = run([...ROOM, plan()]);
    const set = (props: object) => lines(run([{ type: "set_view_properties", viewId: "plan", props }], m));
    expect(set({ categoryOverrides: { "arch.component": { visible: false } } })).toEqual([]);
    expect(set({ categoryOverrides: { "arch.component": { halftone: true } } }).every((l) => l.tone === "halftone")).toBe(true);
    expect(set({ hiddenElementIds: ["table"] })).toHaveLength(4);
  });

  it("keeps ceiling plans, other components and older model servers as they were", () => {
    expect(settingOf(run([...ROOM, plan({}, "ceiling_plan")]))).toBeUndefined();
    expect(() => run([...ROOM, plan({ componentFootprints: { casework: true } }, "ceiling_plan")])).toThrow(/floor plan/);
    expect(lines(run([LEVEL, piece("finish", "floor_finish", 2000), plan()]))).toEqual([]);
    const older = (feature: string) => feature !== VIEW_COMPONENT_FOOTPRINTS_FEATURE;
    expect(settingOf(run([...ROOM, plan()], undefined, older))).toBeUndefined();
    expect(() => run([...ROOM, plan({ componentFootprints: { casework: true } })], undefined, older)).toThrow(/older version/);
  });
});
