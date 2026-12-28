/**
 * @jest-environment node
 *
 * `wall-top-structure-gap` under a floor framed by a steel or wood framing set: a 16 ft x 12 ft floor whose thin deck is
 * the only slab, so its bearing walls stop one joist depth short of it. The joists run east at 16 in and rest on both walls.
 */
import type { ModelState } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { DEFAULT_LINT_CONFIG, LintEngine, lintEdit } from "@permitzip/bim-lint";
import { structural, units, type ScriptContext } from "@permitzip/bim-script";
import { apply, edit, floor, IN, read, wall, WALL_TOP } from "../../bim-pack-structural/__tests__/fixtures/steel-deck";

const { in: inch } = units;
const short = (model: ModelState, minGapIn?: number) => withModelStatePacks(model, () => {
  const engine = new LintEngine();
  engine.build(model, []);
  const config = minGapIn === undefined ? DEFAULT_LINT_CONFIG : {
    ...DEFAULT_LINT_CONFIG, rule_overrides: { "wall-top-structure-gap": { params: { min_gap_in: minGapIn } } },
  };
  return engine.check({ config }).filter((f) => f.rule === "wall-top-structure-gap").map((f) => f.elementIds.find((id) => id !== "FL2")).sort();
});
const bearing = (top = WALL_TOP) => (ctx: ScriptContext) => { wall(ctx, "wW", [2.75, 0], [2.75, 144], top); wall(ctx, "wE", [189.25, 0], [189.25, 144], top); };
/** 2x10 joists are 9-1/4 in deep. */
const WOOD_TOP = 120 - 0.75 - 9.25;
const wood = async (walls: (ctx: ScriptContext) => void) => edit(await floor({ holes: [], walls, skipFrame: true }), (ctx) => {
  structural.frameFloor(ctx, { floor: "FL2", id: "WF", joistSize: "2x10", spacing: inch(16), direction: 0, supports: ["wW-1", "wE-1"], headerPlies: 2, trimmerPlies: 2 });
});

describe("wall tops under a framed floor", () => {
  it("leaves walls that carry steel joists alone, and reports them once the framing is gone", async () => {
    expect(short(await floor({ holes: [] }))).toEqual([]);
    expect(short(await floor({ holes: [], skipFrame: true }))).toEqual(["wE-1", "wW-1"]);
  });

  it.each([
    { name: "reports 32 inches past the last joist", removeAtIn: [128], expected: ["wE-1", "wW-1"] },
    { name: "reports 32 inches before the first joist", removeAtIn: [16], expected: ["wE-1", "wW-1"] },
    { name: "reports joists 64 inches apart between stations", removeAtIn: [48, 64, 80], expected: ["wE-1", "wW-1"] },
    { name: "allows joists 48 inches apart", removeAtIn: [48, 64], expected: [] },
  ])("$name after editing saved steel framing", async ({ removeAtIn, expected }) => {
    const saved = await edit(await floor({ holes: [] }), (ctx) => void structural.saveSteelFloor(ctx, "SF"));
    // Strip the perimeter tracks so only the joists bear. The stations at 18, 54, 90 and 126 inches
    // all have a joist within two feet, even when part of the wall between them or at an end does not.
    const members = read(saved, "SF").members;
    const ids = members.filter((m) => m.role !== "joist" || removeAtIn.includes(Math.round(m.a.y / IN))).map((m) => m.id);
    expect(ids).toHaveLength(4 + removeAtIn.length);
    const edited = apply(saved, [{ type: "delete_elements", ids, policy: "disconnect" }]);
    expect(short(edited)).toEqual(expected);
  });

  it("rechecks both wall heads when only the saved joist type becomes too short", async () => {
    const saved = await edit(await floor({ holes: [] }), (ctx) => void structural.saveSteelFloor(ctx, "SF"));
    const members = read(saved, "SF").members;
    const tracks = members.filter((m) => m.role !== "joist").map((m) => m.id);
    const before = apply(saved, [{ type: "delete_elements", ids: tracks, policy: "disconnect" }]);
    const joist = before.elements[members.find((m) => m.role === "joist")?.id ?? ""];
    if (joist?.kind !== "part") throw new Error("missing saved joist");
    const type = before.elements[joist.typeId];
    if (type?.kind !== "part_type") throw new Error("missing joist type");
    // Saved joists run along local Y. Retract each end one foot from its bearing.
    const geometry = type.definition.geometry.map((piece) => {
      if (piece.kind !== "extrusion") throw new Error("expected a steel section");
      const profile = piece.profile.map(([x, y]): [number, number] => {
        if (typeof x !== "number" || typeof y !== "number") throw new Error("expected fixed section dimensions");
        return [x, y + (y === 0 ? 12 : -12) * IN];
      });
      return { ...piece, profile };
    });
    const after = apply(before, [{ type: "save_part_types", types: [{ typeId: type.id, definition: { ...type.definition, geometry } }] }]);
    const engine = new LintEngine();
    const options = { config: DEFAULT_LINT_CONFIG };
    engine.build(before, []);
    const gaps = () => engine.check(options).filter((f) => f.rule === "wall-top-structure-gap").map((f) => f.elementIds.find((id) => id !== "FL2")).sort();
    expect(gaps()).toEqual([]);
    const change = lintEdit(engine, { before, after, changedIds: [type.id], options, budgetMs: 120_000 });
    expect(change.status).toBe("ok");
    const rebuilt = short(after);
    expect(rebuilt).toEqual(["wE-1", "wW-1"]);
    expect(gaps()).toEqual(rebuilt);
    expect(change.new.filter((f) => f.rule === "wall-top-structure-gap")).toHaveLength(2);
  });

  it("does the same for wood joists", async () => {
    expect(short(await wood(bearing(WOOD_TOP)))).toEqual([]);
    expect(short(await floor({ holes: [], walls: bearing(WOOD_TOP), skipFrame: true }))).toEqual(["wE-1", "wW-1"]);
  });

  it("still reports a partition between two joists that nothing rests on", async () => {
    // Joists stand at 32 and 48 in; the partition runs the same way at 40.
    const partition = (ctx: ScriptContext) => { bearing()(ctx); wall(ctx, "wP", [36, 40], [156, 40]); };
    expect(short(await floor({ holes: [], walls: partition }))).toEqual(["wP-1"]);
  });

  it("still reports bearing walls that stop an inch below their joists", async () => {
    expect(short(await floor({ holes: [], walls: bearing(WALL_TOP - 1) }))).toEqual(["wE-1", "wW-1"]);
  });

  it("honors a fit allowance smaller than a millimeter where joists meet a wall", async () => {
    const below = await floor({ holes: [], walls: bearing(WALL_TOP - 0.02) });
    expect(short(below, 0.01)).toEqual(["wE-1", "wW-1"]);
    expect(short(below, 0.02)).toEqual([]);
    expect(short(await floor({ holes: [] }), 0)).toEqual([]);
  });
});
