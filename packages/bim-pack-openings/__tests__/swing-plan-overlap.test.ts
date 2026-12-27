/** @jest-environment node */
// openings.door_swing_plan_overlap (Gauntlet m24): furniture or casework overlapping, in plan, the swing drawn for a door.
import { runPackLint, withPackSet } from "@permitzip/bim-pack";
import { fieldProviderRegistry, type ModelState } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine, lintEdit } from "@permitzip/bim-lint";
import { LAYOUT_RULE_IDS } from "../src";
import { SWING_RULES } from "../src/rules/swing";
import { apply, emptyModel, level, openingsSet, wall, withElement } from "./helpers/model";

const set = openingsSet();
const RULE = LAYOUT_RULE_IDS.swingPlanOverlap;

// W-1 runs from (0, 0) to (3000, 0), 200 thick. D-1 is 900 wide, centred at x 1500; side 1 opens toward +y.
function door(values: Record<string, unknown> = {}, side: 1 | -1 = 1): Record<string, unknown> {
  return { type: "create_hosted", elementId: "D-1", kind: "opening", openingType: "door", mark: "D-1", hostId: "W-1", s: 1500, side, size: { widthMm: 900, heightMm: 2100 }, values };
}

function piece(id: string, x: number, y: number, size = 600, category = "casework", levelId = "L1", label = "base cabinet", heightMm = 900): Record<string, unknown> {
  return { type: "create_element", elementId: id, levelId, kind: "component", category, placement: { kind: "point", position: { x, y }, rotationDeg: 0 }, size: { widthMm: size, depthMm: size, heightMm }, label };
}

function model(doorRaw: Record<string, unknown>, pieces: readonly Record<string, unknown>[], extra: readonly unknown[] = []): ModelState {
  return apply(set, emptyModel("openings-swing"), [level, ...extra, wall("W-1", 0), doorRaw, ...pieces]);
}

const hits = (m: ModelState) =>
  runPackLint(m, set)
    .filter((f) => f.rule === RULE)
    .map((f) => f.elementIds.filter((id) => id !== "D-1").join("+"))
    .sort();

describe("openings.door_swing_plan_overlap", () => {
  it("flags casework in a single swing, names the door and the piece, and leaves a piece beside the door alone (m24)", () => {
    const m = model(door({ "architecture.door_operation": "SINGLE_SWING_LEFT" }), [piece("C-IN", 1500, 600), piece("C-BESIDE", 2600, 500)]);
    expect(hits(m)).toStrictEqual(["C-IN"]);
    const [f] = runPackLint(m, set).filter((x) => x.rule === RULE);
    expect([f?.severity, [...(f?.elementIds ?? [])].sort()]).toStrictEqual(["warning", ["C-IN", "D-1"]]);
    expect(f?.message).toBe("D-1: base cabinet C-IN overlaps the door's leaf swing in plan; height not checked, so if it stands on the floor the leaf can't open fully.");
  });

  it("follows the hinge side: a piece out from the right jamb blocks a right-hand door, not a left-hand one", () => {
    // Right hinge (1905, 100): the piece's near corner (1850, 650) is 553 away. Left hinge (1095, 100): 855, past its reach.
    const strike = piece("C-1", 1800, 700, 100);
    expect(hits(model(door({ "architecture.door_operation": "SINGLE_SWING_RIGHT" }), [strike]))).toStrictEqual(["C-1"]);
    expect(hits(model(door({ "architecture.door_operation": "SINGLE_SWING_LEFT" }), [strike]))).toStrictEqual([]);
  });

  it("follows the side it opens to", () => {
    const behind = piece("C-1", 1500, -600);
    expect(hits(model(door({ "architecture.door_operation": "SINGLE_SWING_LEFT" }, 1), [behind]))).toStrictEqual([]);
    expect(hits(model(door({ "architecture.door_operation": "SINGLE_SWING_LEFT" }, -1), [behind]))).toStrictEqual(["C-1"]);
  });

  it("checks both sides of a double-acting door, and both leaves of a pair", () => {
    expect(hits(model(door({ "architecture.door_operation": "DOUBLE_SWING_LEFT" }), [piece("C-1", 1300, -600)]))).toStrictEqual(["C-1"]);
    expect(hits(model(door({ "architecture.door_operation": "DOUBLE_DOOR_SINGLE_SWING" }), [piece("C-L", 1150, 400, 200), piece("C-R", 1850, 400, 200)]))).toStrictEqual(["C-L", "C-R"]);
  });

  it("says the swing wasn't checked when the handing that picks its hinge can't be read", () => {
    // No operation, so only the handing says which jamb the leaf hangs on. A guess would clear a right-hand door.
    const m = model(door(), [piece("C-1", 1800, 700, 100)]);
    withPackSet(set, () => {
      const field = fieldProviderRegistry().field("arch.door", "handing");
      const side = fieldProviderRegistry().field("arch.door", "swing_side");
      const reads = [jest.spyOn(field!, "read" as never).mockImplementationOnce((() => { throw new Error("provider failed"); }) as never), jest.spyOn(side!, "read" as never).mockReturnValue("inward" as never)];
      try {
        const engine = new LintEngine(SWING_RULES);
        engine.build(m);
        expect(engine.check({ config: DEFAULT_LINT_CONFIG })).toMatchObject([{ rule: RULE, elementIds: ["D-1"], subject: "not-checked", message: "D-1's leaf swing not checked. The check failed: its handing couldn't be read" }]);
      } finally {
        reads.forEach((r) => r.mockRestore());
      }
    });
  });

  it("doesn't assess a door that slides, or an operation that doesn't say how the door moves", () => {
    const front = piece("C-1", 1500, 600);
    expect(hits(model(door({ "architecture.door_operation": "SLIDING_TO_LEFT" }), [front]))).toStrictEqual([]);
    expect(hits(model(door({ "architecture.door_operation": "USERDEFINED" }), [front]))).toStrictEqual([]);
  });

  it.each(["SLIDING_TO_LEFT", "SLIDING_TO_RIGHT", "DOUBLE_DOOR_SLIDING", "FOLDING_TO_LEFT", "FOLDING_TO_RIGHT", "DOUBLE_DOOR_FOLDING", "REVOLVING", "ROLLINGUP"])(
    "gives a door with no leaf swing (%s) no plan-overlap warning, even with casework across its whole front",
    (op) => {
      // Pocket doors (#394): the operation list has no pocket value today, and a pocket door is drawn as a sliding one.
      // A cabinet filling the space a swing would take must stay quiet for every operation that doesn't swing.
      const front = [piece("C-L", 1200, 500), piece("C-R", 1800, 500), piece("C-B", 1500, -500)];
      expect(hits(model(door({ "architecture.door_operation": "SINGLE_SWING_LEFT" }), front))).toStrictEqual(["C-L", "C-R"]);
      expect(hits(model(door({ "architecture.door_operation": op }), front))).toStrictEqual([]);
    },
  );

  it("counts furniture and casework on the door's level only", () => {
    const l2 = { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 3000 };
    const m = model(door({ "architecture.door_operation": "SINGLE_SWING_LEFT" }), [piece("F-1", 1300, 500, 200, "furniture"), piece("CL-1", 1700, 500, 200, "ceiling"), piece("C-UP", 1500, 600, 600, "casework", "L2")], [l2]);
    expect(hits(m)).toStrictEqual(["F-1"]);
  });

  it("doesn't flag a piece that only touches the leaf's open position", () => {
    // Hinge at (1095, 100), leaf 810 long: open, it lies along x = 1095 from y 100 to 910. A piece flush to its far side.
    expect(hits(model(door({ "architecture.door_operation": "SINGLE_SWING_LEFT" }), [piece("C-1", 795, 500)]))).toStrictEqual([]);
    // Past the leaf's tip, beyond its reach.
    expect(hits(model(door({ "architecture.door_operation": "SINGLE_SWING_LEFT" }), [piece("C-2", 1500, 1300)]))).toStrictEqual([]);
  });

  it("finds and clears a moved cabinet like a full check without rereading a distant cabinet", () => {
    const initial = model(door({ "architecture.door_operation": "SINGLE_SWING_LEFT" }), [
      piece("C-MOVE", 1500, 4000),
      piece("C-FAR", 1500, 80_000),
    ]);
    const far = initial.elements["C-FAR"];
    if (far?.kind !== "component") throw new Error("Missing far cabinet");
    const readFarSize = jest.fn(() => far.size);
    const before = withElement(initial, { ...far, get size() { return readFarSize(); } });
    const placement = (y: number) => ({
      type: "set_element_placement", elementId: "C-MOVE",
      placement: { kind: "point", levelId: "L1", position: { x: 1500, y }, offsetMm: 0, rotationDeg: 35 },
    });
    const near = apply(set, before, [placement(600)]);
    const againFar = apply(set, near, [placement(4000)]);
    const config = DEFAULT_LINT_CONFIG;
    const engine = new LintEngine(SWING_RULES);
    engine.build(before);
    expect(engine.check({ config })).toEqual([]);
    readFarSize.mockClear();
    const gained = lintEdit(engine, { before, after: near, changedIds: ["C-MOVE"], options: { config }, budgetMs: 1000 });
    const warmNear = engine.check({ config });
    const resolved = lintEdit(engine, { before: near, after: againFar, changedIds: ["C-MOVE"], options: { config }, budgetMs: 1000 });
    expect(gained.status).toBe("ok");
    expect(resolved.status).toBe("ok");
    expect(readFarSize).not.toHaveBeenCalled();
    const found = runPackLint(near, set).filter((f) => f.rule === RULE);
    expect(warmNear).toEqual(found);
    expect(hits(near)).toEqual(["C-MOVE"]);
    expect(hits(againFar)).toEqual([]);
    expect(gained.new.map((f) => [f.rule, f.ids])).toEqual(found.map((f) => [f.rule, f.elementIds]));
    expect(resolved.resolved).toEqual(found.map((f) => f.id));
  });

  it("still flags a wall-hung cabinet above the door head: height is not checked, and the message says so", () => {
    // Control pinning the limit: a 350 deep, 700 tall wall cabinet meant to hang over the door's swing. The model keeps
    // no height or base offset for a component, so the rule can't tell it from a floor cabinet; it fires, as a plan overlap.
    const m = model(door({ "architecture.door_operation": "SINGLE_SWING_LEFT" }), [piece("C-WALL", 1500, 500, 350, "casework", "L1", "wall cabinet", 700)]);
    const [f, ...rest] = runPackLint(m, set).filter((x) => x.rule === RULE);
    expect(rest).toStrictEqual([]);
    expect(f?.severity).toBe("warning");
    expect(f?.message).toBe("D-1: wall cabinet C-WALL overlaps the door's leaf swing in plan; height not checked, so if it stands on the floor the leaf can't open fully.");
    expect(f?.message).toContain("height not checked");
  });
});
