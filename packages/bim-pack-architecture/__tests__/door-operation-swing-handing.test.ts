/**
 * @jest-environment node
 *
 * Verifies arch.door schema parameters (`door_operation`, `door_swing`,
 * `door_handing`), 2D plan graphics (`DOOR_PLAN_GRAPHICS`), 3D bodies
 * (`DOOR_BODY`), schedule fields (`swing`, `handing`, `swing_side`), and
 * `flipDoorOperation` across every IFC4 door operation type.
 */
import {
  DEFAULT_SETTINGS,
  executeCommand,
  withUpgradePolicy,
  type BimElement,
  type Command,
  type ModelState,
  type PlanGraphic,
  type Revision,
} from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import {
  ARCHITECTURE_FIELD_PROVIDER,
  ARCHITECTURE_PACK,
  ARCHITECTURE_PARAMETER_SET,
  DOOR_BODY,
  DOOR_HANDING_KEY,
  DOOR_OPERATION_KEY,
  DOOR_PLAN_GRAPHICS,
  DOOR_SWING_KEY,
  encodeGlazingDividers,
  GLAZING_DIVIDERS_KEY,
  flipDoorOperation,
  readGlazingDividers,
  resolveDoorHanding,
  resolveDoorOperation,
  resolveDoorSide,
} from "../src";

type Arc = Extract<PlanGraphic, { form: "arc" }>;
type Line = Extract<PlanGraphic, { form: "line" }>;
type Poly = Extract<PlanGraphic, { form: "polyline" }>;

function run(commands: readonly Command[]): ModelState {
  let cur: ModelState = { modelId: "door-ops", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  for (const command of commands) {
    const res = executeCommand(cur, command);
    if (!res.ok) throw new Error(`${command.type} failed: ${res.error.code} — ${res.error.message}`);
    cur = { ...res.model, revision: (cur.revision + 1) as Revision };
  }
  return cur;
}

function makeDoorModel(values: Record<string, string | number | boolean> = {}, side: 1 | -1 = 1, widthMm = 1800, s = 3000, heightMm = 2100): ModelState {
  return withPackSet(PackSet.create([ARCHITECTURE_PACK]), () =>
    withUpgradePolicy(
      () => true,
      () =>
        run([
          { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
          { type: "create_element", elementId: "w", kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } },
          { type: "create_hosted", elementId: "d", kind: "opening", openingType: "door", mark: "D1", hostId: "w", s, side, size: { widthMm, heightMm }, values },
        ]),
    ),
  );
}

const planOf = (m: ModelState): readonly PlanGraphic[] =>
  DOOR_PLAN_GRAPHICS.planGraphics(m.elements.d!, { elements: m.elements, scale: 100, levelId: "L1", detail: "medium", drawing: "view", lookingUp: false, connectedTo: () => null }) ?? [];

const bodyOf = (m: ModelState) => DOOR_BODY.solids(m.elements.d!, { elements: m.elements, floorMm: 0 }) ?? [];

const arcs = (g: readonly PlanGraphic[]) => g.filter((x): x is Arc => x.form === "arc");
const lines = (g: readonly PlanGraphic[]) => g.filter((x): x is Line => x.form === "line");
const polys = (g: readonly PlanGraphic[]) => g.filter((x): x is Poly => x.form === "polyline" && x.closed);

describe("arch.door operation, swing, and handing", () => {
  it("registers door_operation, door_swing, and door_handing parameters on arch.door", () => {
    const keys = ARCHITECTURE_PARAMETER_SET.parameters.filter((p) => p.classes.includes("arch.door")).map((p) => p.key);
    expect(keys).toContain(DOOR_OPERATION_KEY);
    expect(keys).toContain(DOOR_SWING_KEY);
    expect(keys).toContain(DOOR_HANDING_KEY);
  });

  it.each(["SINGLE_SWING_LEFT", "SINGLE_SWING_RIGHT"])("keeps the %s plan symbol with a framed pane", (op) => {
    const solid = makeDoorModel({ [DOOR_OPERATION_KEY]: op });
    const glazed = makeDoorModel({ [DOOR_OPERATION_KEY]: op, "architecture.glazed_leaf": true });
    expect(planOf(glazed)).toEqual(planOf(solid));
    expect(arcs(planOf(glazed))).toHaveLength(1);
    expect(bodyOf(glazed).filter((part) => part.look === "glazing")).toHaveLength(1);
    const small = makeDoorModel({ [DOOR_OPERATION_KEY]: op, "architecture.glazed_leaf": true }, 1, 200);
    expect(bodyOf(small).some((part) => part.look === "glazing")).toBe(false);
  });

  it("divides only the clear opening, keeping the swing and a single hosted leaf", () => {
    const values = { "architecture.glazed_leaf": true, [DOOR_OPERATION_KEY]: "SINGLE_SWING_RIGHT" };
    const control = makeDoorModel(values, -1, 1000);
    const layout = encodeGlazingDividers({ horizontal: [0.4], vertical: [0.25, 0.75] }, 1000, 2100);
    const model = makeDoorModel({ ...values, [GLAZING_DIVIDERS_KEY]: layout }, -1, 1000);
    expect(planOf(model)).toEqual(planOf(control));
    expect(model.elements.d).toMatchObject({ kind: "opening", hostId: "w", mark: "D1" });
    const parts = bodyOf(model);
    expect(parts.filter(p => p.look === "glazing")).toHaveLength(6);
    // The undivided opening runs from 2610 to 3390 along the wall and 120 to 1990 up.
    const boxes = parts.map(({ shape, look }) => {
      if (shape.form !== "prism") throw new Error("Expected a rectangular door part");
      const [a, , b] = shape.outline;
      return [a!.x, b!.x, shape.z0, shape.z1, b!.y - a!.y, look];
    });
    for (const [left, right] of [[2610, 2790], [2820, 3180], [3210, 3390]]) {
      expect(boxes).toContainEqual([left, right, 120, 853, 6, "glazing"]);
      expect(boxes).toContainEqual([left, right, 853, 883, 45, "closure"]);
      expect(boxes).toContainEqual([left, right, 883, 1990, 6, "glazing"]);
    }
    expect(boxes).toContainEqual([2790, 2820, 120, 1990, 45, "closure"]);
    expect(boxes).toContainEqual([3180, 3210, 120, 1990, 45, "closure"]);
    expect(parts).toHaveLength(bodyOf(control).length - 1 + 6 + 5);
  });

  it("allows exactly 20 mm across a horizontal-only grid and rejects anything narrower", () => {
    // Two 50 mm jambs and two 60 mm stiles leave a 20 mm clear width.
    const layout = { horizontal: [0.5] };
    expect(() => encodeGlazingDividers(layout, 239.9, 2100)).toThrow(/pane/i);
    const saved = encodeGlazingDividers(layout, 240, 2100);
    const model = makeDoorModel({ "architecture.glazed_leaf": true, [GLAZING_DIVIDERS_KEY]: saved }, 1, 240);
    const panes = bodyOf(model).filter((part) => part.look === "glazing");
    expect(panes).toHaveLength(2);
    for (const { shape } of panes) {
      if (shape.form !== "prism") throw new Error("Expected a glass prism");
      expect(shape.outline[1]!.x - shape.outline[0]!.x).toBeCloseTo(20);
    }
  });

  it.each([
    { width: 240, height: 2100, offset: 1000.1, sill: 0, layout: { horizontal: [0.5] } },
    { width: 1000, height: 250, offset: 3000, sill: 900.1, layout: { vertical: [0.5] } },
  ])("keeps minimum panes at wall offset $offset and sill $sill", ({ width, height, offset, sill, layout }) => {
    const values = {
      "architecture.glazed_leaf": true,
      "opening.sill_mm": sill,
      [GLAZING_DIVIDERS_KEY]: encodeGlazingDividers(layout, width, height),
    };
    const model = makeDoorModel(values, 1, width, offset, height);
    expect(bodyOf(model).filter(part => part.look === "glazing")).toHaveLength(2);
  });

  it("rejects invalid centres and uses one pane if stored dividers no longer fit", () => {
    for (const vertical of [[0], [1], [NaN], [0.01], [0.99], [0.6, 0.5], [0.5, 0.5], [0.5, 0.54], [0.1, 0.2, 0.3, 0.4, 0.5, 0.6]]) {
      expect(() => encodeGlazingDividers({ vertical }, 1000, 2100)).toThrow(/divider/);
    }
    // The two centres are exactly 50 mm apart in a 625 mm clear opening.
    expect(() => encodeGlazingDividers({ vertical: [0.28, 0.36] }, 845, 2100)).not.toThrow();
    const layout = encodeGlazingDividers({ vertical: [0.1] }, 1000, 2100);
    expect(readGlazingDividers(layout, 1000, 2100)).toEqual({ vertical: [0.1] });
    for (const stored of ['{"vertical":["0.5"]}', '{"horizontal":[null]}', '{"vertical":null}', "[0.5]", "null"]) {
      expect(readGlazingDividers(stored, 1000, 2100)).toBeNull();
    }
    const control = bodyOf(makeDoorModel({ "architecture.glazed_leaf": true }, 1, 500));
    for (const stored of [layout, "bad JSON", '{"vertical":"0.5"}', '{"other":[0.5]}', "{}"]) {
      const model = makeDoorModel({ "architecture.glazed_leaf": true, [GLAZING_DIVIDERS_KEY]: stored }, 1, 500);
      expect(bodyOf(model)).toEqual(control);
    }
  });

  it("renders DOUBLE_SWING_LEFT / RIGHT as single-leaf double-acting (2 opposite arcs, 1 centered 3D leaf)", () => {
    const left = makeDoorModel({ [DOOR_OPERATION_KEY]: "DOUBLE_SWING_LEFT" }, 1, 1000);
    const leftArcs = arcs(planOf(left));
    expect(leftArcs).toHaveLength(2);
    expect(leftArcs.map((a) => a.center.y).sort((a, b) => a - b)).toEqual([-100, 100]);
    expect(leftArcs[0]?.center.x).toBe(leftArcs[1]?.center.x);
    expect(leftArcs[0]?.radiusMm).toBe(910); // full clear width (1000 - 2*45)
    // 3D: 3 frame pieces + 1 centered leaf = 4 boxes (NOT 2 leaves!)
    expect(bodyOf(left)).toHaveLength(4);

    const right = makeDoorModel({ [DOOR_OPERATION_KEY]: "DOUBLE_SWING_RIGHT" }, 1, 1000);
    const rightArcs = arcs(planOf(right));
    expect(rightArcs).toHaveLength(2);
    expect(rightArcs[0]?.center.x).toBeGreaterThan(leftArcs[0]!.center.x);
    expect(bodyOf(right)).toHaveLength(4);
  });

  it("renders DOUBLE_DOOR_DOUBLE_SWING with 4 arcs (both leaves swinging both ways) and 2 3D leaves", () => {
    const m = makeDoorModel({ [DOOR_OPERATION_KEY]: "DOUBLE_DOOR_DOUBLE_SWING" }, 1, 1800);
    const a = arcs(planOf(m));
    expect(a).toHaveLength(4);
    expect(a.filter((x) => x.center.y === 100)).toHaveLength(2);
    expect(a.filter((x) => x.center.y === -100)).toHaveLength(2);
    // 3D: 3 frame boxes + 2 half leaves = 5
    expect(bodyOf(m)).toHaveLength(5);
  });

  it("renders SWING_FIXED_LEFT and SWING_FIXED_RIGHT with active swing leaf + fixed sidelite in 2D and 3D", () => {
    const l = makeDoorModel({ [DOOR_OPERATION_KEY]: "SWING_FIXED_LEFT" }, 1, 1500);
    const lArcs = arcs(planOf(l));
    expect(lArcs).toHaveLength(1);
    expect(lArcs[0]?.radiusMm).toBeCloseTo((1500 - 90) * 0.6, 1);
    // 3D has frame + mullion + active leaf + glazing sidelite + bottom kickplate
    expect(bodyOf(l).some((p) => p.look === "glazing")).toBe(true);

    const r = makeDoorModel({ [DOOR_OPERATION_KEY]: "SWING_FIXED_RIGHT" }, 1, 1500);
    const rArcs = arcs(planOf(r));
    expect(rArcs).toHaveLength(1);
    expect(rArcs[0]!.center.x).toBeGreaterThan(lArcs[0]!.center.x);
  });

  it("distinguishes SLIDING_TO_LEFT, SLIDING_TO_RIGHT, and DOUBLE_DOOR_SLIDING with directional arrows", () => {
    const sl = planOf(makeDoorModel({ [DOOR_OPERATION_KEY]: "SLIDING_TO_LEFT" }, 1, 1800));
    const sr = planOf(makeDoorModel({ [DOOR_OPERATION_KEY]: "SLIDING_TO_RIGHT" }, 1, 1800));
    const sd = planOf(makeDoorModel({ [DOOR_OPERATION_KEY]: "DOUBLE_DOOR_SLIDING" }, 1, 2400));
    expect(arcs(sl)).toEqual([]);
    // Single-slider arrow has 3 line segments (shaft + 2 wings); arrow tip points -x for LEFT and +x for RIGHT
    const slShaft = lines(sl)[0]!;
    const srShaft = lines(sr)[0]!;
    expect(slShaft.b.x).toBeLessThan(slShaft.a.x);
    expect(srShaft.b.x).toBeGreaterThan(srShaft.a.x);
    // Double bi-parting slider has 4 panel polylines (+ mask + 2 jambs = 7) and 2 arrows (6 lines)
    expect(polys(sd)).toHaveLength(7);
    expect(lines(sd)).toHaveLength(6);
  });

  it("renders FOLDING_TO_LEFT, FOLDING_TO_RIGHT, DOUBLE_DOOR_FOLDING, ROLLINGUP (dashed tracks), and REVOLVING", () => {
    const fl = lines(planOf(makeDoorModel({ [DOOR_OPERATION_KEY]: "FOLDING_TO_LEFT" }, 1, 1200)));
    const fr = lines(planOf(makeDoorModel({ [DOOR_OPERATION_KEY]: "FOLDING_TO_RIGHT" }, 1, 1200)));
    const fd = lines(planOf(makeDoorModel({ [DOOR_OPERATION_KEY]: "DOUBLE_DOOR_FOLDING" }, 1, 1800)));
    expect(fl[0]?.a.x).toBeLessThan(3000);
    expect(fr[0]?.a.x).toBeGreaterThan(3000);
    expect(fd).toHaveLength(6); // 2 symmetric pairs x (2 fold leaves + 1 dashed track)

    const roll = lines(planOf(makeDoorModel({ [DOOR_OPERATION_KEY]: "ROLLINGUP" }, 1, 3000)));
    expect(roll).toHaveLength(3);
    expect(roll.every((l) => l.dash === "dashed")).toBe(true);

    const revModel = makeDoorModel({ [DOOR_OPERATION_KEY]: "REVOLVING" }, 1, 2200);
    const revPlan = planOf(revModel);
    expect(arcs(revPlan)).toHaveLength(2); // full circular drum
    expect(lines(revPlan)).toHaveLength(2); // 4-wing cross
    expect(bodyOf(revModel).filter((p) => p.look === "glazing")).toHaveLength(2);
  });

  it("honors door_swing (OUTWARD/INWARD), door_handing (LH/RH/LHR/RHR), explicit host.side override, and schedule fields", () => {
    const outward = makeDoorModel({ [DOOR_SWING_KEY]: "OUTWARD" }, 1, 900);
    expect(resolveDoorSide(outward.elements.d!, outward.elements)).toBe(-1);
    expect(arcs(planOf(outward))[0]?.center.y).toBe(-100);

    const rhr = makeDoorModel({ [DOOR_HANDING_KEY]: "RHR" }, 1, 900);
    expect(resolveDoorOperation(rhr.elements.d!, rhr.elements)).toBe("SINGLE_SWING_RIGHT");
    expect(resolveDoorSide(rhr.elements.d!, rhr.elements)).toBe(-1);
    expect(resolveDoorHanding(rhr.elements.d!, rhr.elements)).toBe("RHR");
    const rhrArc = arcs(planOf(rhr))[0]!;
    expect(rhrArc.center.x).toBeGreaterThan(3000);
    expect(rhrArc.center.y).toBe(-100);

    // Explicit host.side overrides door_swing
    const forced = makeDoorModel({ [DOOR_SWING_KEY]: "OUTWARD", "host.side": 1 }, 1, 900);
    expect(resolveDoorSide(forced.elements.d!, forced.elements)).toBe(1);

    // Fields provide swing, handing, and swing_side even for default doors
    const def = makeDoorModel({}, 1, 900);
    const fieldOf = (path: string) => ARCHITECTURE_FIELD_PROVIDER.fields?.find((f) => f.path === path && f.classes.includes("arch.door"))?.read?.(def.elements.d as BimElement, { elements: def.elements });
    expect(fieldOf("swing")).toBe("Single swing left");
    expect(fieldOf("handing")).toBe("LH");
    expect(fieldOf("swing_side")).toBe("Inward (+1)");

    // flipDoorOperation covers all handed operations and returns null for symmetric ones
    expect(flipDoorOperation("SINGLE_SWING_LEFT")).toBe("SINGLE_SWING_RIGHT");
    expect(flipDoorOperation("DOUBLE_SWING_RIGHT")).toBe("DOUBLE_SWING_LEFT");
    expect(flipDoorOperation("SWING_FIXED_LEFT")).toBe("SWING_FIXED_RIGHT");
    expect(flipDoorOperation("SLIDING_TO_LEFT")).toBe("SLIDING_TO_RIGHT");
    expect(flipDoorOperation("FOLDING_TO_RIGHT")).toBe("FOLDING_TO_LEFT");
    expect(flipDoorOperation("DOUBLE_DOOR_SINGLE_SWING")).toBeNull();
    expect(flipDoorOperation("ROLLINGUP")).toBeNull();
    expect(flipDoorOperation("REVOLVING")).toBeNull();
  });

  // #302: a stored handing that isn't text can't be read. It used to be skipped and the handing worked out from the
  // operation, so the schedule showed LH and a left-hand hardware set passed on a value nobody could read.
  it.each([[7], [true], [{ hand: "RH" }], [["LH"]]])("a stored handing %p, which isn't text, gives no handing (not the operation's)", (bad) => {
    const base = makeDoorModel({ [DOOR_OPERATION_KEY]: "SINGLE_SWING_LEFT" }, 1, 900);
    const d = base.elements.d as Extract<BimElement, { kind: "opening" }>;
    // Stored by hand: the command checks the choice, a damaged or imported record doesn't have to.
    const elements = { ...base.elements, d: { ...d, values: { ...d.values, [DOOR_HANDING_KEY]: bad } } as unknown as BimElement };
    const field = ARCHITECTURE_FIELD_PROVIDER.fields?.find((f) => f.path === "handing" && f.classes.includes("arch.door"));
    expect(resolveDoorHanding(elements.d!, elements)).toBeNull();
    expect(field?.read?.(elements.d!, { elements })).toBeNull();
  });

  it("a door with no stored handing still takes it from the operation and swing side", () => {
    const noHanding: readonly Record<string, string>[] = [{}, { [DOOR_HANDING_KEY]: "" }];
    for (const absent of noHanding) {
      const left = makeDoorModel({ [DOOR_OPERATION_KEY]: "SINGLE_SWING_LEFT", ...absent }, 1, 900);
      expect(resolveDoorHanding(left.elements.d!, left.elements)).toBe("LH");
      const farRight = makeDoorModel({ [DOOR_OPERATION_KEY]: "SINGLE_SWING_RIGHT", ...absent }, -1, 900);
      expect(resolveDoorHanding(farRight.elements.d!, farRight.elements)).toBe("RHR");
    }
  });
});
