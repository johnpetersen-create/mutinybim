/**
 * @jest-environment node
 *
 * Verifies `building.door`, `building.flipDoor`, and `building.window` typed
 * operation / swing / hinge / handing / partitioning support through `runScript`.
 */
import {
  DEFAULT_SETTINGS,
  ELEMENTS_CORE_FEATURE,
  ELEMENTS_CREATE_FEATURE,
  ELEMENT_TYPES_FEATURE,
  executeCommand,
  WALLS_TOP_CONSTRAINT_FEATURE,
  withUpgradePolicy,
  type ModelState,
  type Opening,
  type Revision,
} from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { building, defineScript, runScript, sliceModel, units } from "../src";

describe("building.door, building.flipDoor, and building.window script ergonomics", () => {
  beforeAll(() => {
    installFirstPartyAddOns();
  });

  it.each([
    ["imperial", `0'-0 13/16"`, `0'-1 3/16"`],
    ["metric", "20 mm", "30 mm"],
  ] as const)("creates, reads and resets divided glazing in %s without changing the door or its type", async (unitSystem, clearance, width) => {
    const spacing = `at least ${clearance} of glass beside each ${width} divider`;
    const script = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["wall", "opening", "element_type"] },
      parameters: {},
      run(ctx) {
        const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
        const wall = building.wall(ctx, {
          level, from: { x: units.mm(0), y: units.mm(0) }, to: { x: units.mm(5000), y: units.mm(0) },
          thickness: units.mm(200), height: units.mm(3000),
        });
        const spec = { wall, along: units.mm(1500), width: units.mm(900) };
        const layout = { horizontal: [0.4], vertical: [0.5] };
        expect(() => building.door(ctx, { ...spec, glazingDividers: layout })).toThrow(/glazed/i);
        expect(() => building.door(ctx, { ...spec, glazedLeaf: true, operation: "double", glazingDividers: layout })).toThrow(/single swing/);
        expect(() => building.door(ctx, { ...spec, values: { "architecture.glazing_dividers": "bad" } })).toThrow(/glazingDividers/);
        expect(() => building.door(ctx, { ...spec, glazedLeaf: true, glazingDividers: { vertical: [0.5, 0.51] } })).toThrow(spacing);
        const door = building.door(ctx, { ...spec, glazedLeaf: true, glazingDividers: layout });
        building.flipDoor(ctx, door, "hinge");
        expect(building.glazingDividers(ctx, door)).toEqual(layout);
        expect(() => building.setGlazingDividers(ctx, door, { horizontal: [0.999] })).toThrow(spacing);
        expect(building.glazingDividers(ctx, door)).toEqual(layout);

        ctx.edit({ type: "create_element_type", typeId: "glazed", name: "Glazed door", forKinds: ["opening"],
          size: { widthMm: 900, heightMm: 2100 },
          values: { "architecture.glazed_leaf": true, "architecture.glazing_dividers": '{"vertical":[0.6]}' } });
        // The inherited centre is valid at 900 mm but leaves 17 mm on the right at 300 mm.
        const narrow = { wall, along: units.mm(3500), typeId: "glazed", width: units.mm(300) };
        expect(() => building.door(ctx, narrow)).toThrow(/dividers.*fit/i);
        expect(ctx.model.ofKind("opening")).toHaveLength(1);
        const typed = building.door(ctx, { wall, along: units.mm(3500), typeId: "glazed", glazingDividers: layout });
        expect(building.glazingDividers(ctx, typed)).toEqual(layout);
        building.setGlazingDividers(ctx, typed, {});
        expect(building.glazingDividers(ctx, typed)).toEqual({});
        building.setGlazingDividers(ctx, typed, null);
        expect(building.glazingDividers(ctx, typed)).toEqual({ vertical: [0.6] });
        building.setGlazingDividers(ctx, typed, { horizontal: [0.3, 0.7] });
        expect(building.glazingDividers(ctx, typed)).toEqual({ horizontal: [0.3, 0.7] });
        expect(ctx.model.ofKind("opening")).toHaveLength(2);
        const cleared = building.door(ctx, { ...narrow, along: units.mm(4400), glazingDividers: {} });
        expect(building.glazingDividers(ctx, cleared)).toEqual({});
        expect(() => building.setGlazingDividers(ctx, cleared, null)).toThrow(/dividers.*fit/i);
        expect(building.glazingDividers(ctx, cleared)).toEqual({});
      },
    });
    const empty: ModelState = { modelId: "divided", revision: 0 as Revision, elements: {}, connections: [], settings: { ...DEFAULT_SETTINGS, unitSystem } };
    const out = await runScript(script, {
      slice: sliceModel(empty, script.manifest.reads, [], [ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, ELEMENT_TYPES_FEATURE]),
      values: {}, scriptHash: "sha256:divided",
    });
    expect(out.kind).toBe("edits");
  });

  it("stores a storefront's mullion settings on the wall or its type, and refuses in words what can't be built", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["wall", "element_type"] },
      parameters: {},
      run(ctx) {
        const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
        const line = { level, from: { x: units.mm(0), y: units.mm(0) }, to: { x: units.mm(6000), y: units.mm(0) }, height: units.mm(3000), thickness: units.mm(127) };
        const front = building.curtainWall(ctx, { ...line, id: "front", mullions: { positions: [units.mm(4000), units.ft(5)], width: units.in(2), transoms: [] } });
        const values = (id: string) => {
          const el = ctx.model.get(id);
          return "values" in el ? el.values : undefined;
        };
        expect(values(front)).toMatchObject({
          "architecture.mullion_positions": "1524, 4000", "architecture.mullion_width": 50.8, "architecture.transom_heights": "none",
        });
        // Its own positions would win, so a spacing alone is refused and nothing changes.
        expect(() => building.setMullions(ctx, front, { spacing: units.mm(900) })).toThrow(/Mullion positions.*in place of.*Mullion spacing.*Clear/);
        expect(values(front)).not.toHaveProperty(["architecture.mullion_spacing"]);
        building.setMullions(ctx, front, { positions: null, spacing: units.mm(900) });
        expect(values(front)).not.toHaveProperty(["architecture.mullion_positions"]);
        expect(values(front)).toHaveProperty(["architecture.mullion_spacing"], 900);
        ctx.edit({ type: "create_element_type", typeId: "t", name: "Storefront", forKinds: ["wall"], values: { "architecture.wall_function": "CURTAIN" } });
        building.setMullions(ctx, "t", { transoms: [units.mm(2100)] });
        expect(values("t")).toHaveProperty(["architecture.transom_heights"], "2100");

        const plain = building.wall(ctx, { ...line, id: "plain", from: { x: units.mm(0), y: units.mm(5000) }, to: { x: units.mm(6000), y: units.mm(5000) } });
        expect(() => building.setMullions(ctx, plain, { width: units.mm(50) })).toThrow(/not a storefront/);
        expect(() => building.setMullions(ctx, front, { spacing: units.mm(900), positions: [units.mm(900)] })).toThrow(/not both/);
        expect(() => building.setMullions(ctx, front, { spacing: units.mm(20) })).toThrow(/at least/);
        expect(() => building.setMullions(ctx, front, { width: units.mm(900) })).toThrow(/face width/);
        expect(() => building.setMullions(ctx, front, { positions: [] })).toThrow(/at least one/);
        expect(() => building.setMullions(ctx, front, { transoms: [units.mm(2100), units.mm(2100)] })).toThrow(/same/);
      },
    });
    const empty: ModelState = { modelId: "mullions", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const out = await runScript(script, {
      slice: sliceModel(empty, script.manifest.reads, [], [ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, ELEMENT_TYPES_FEATURE]),
      values: {}, scriptHash: "sha256:mullions",
    });
    expect(out.kind).toBe("edits");
  });

  it("writes canonical door operation, swing, hinge, handing, fireRating, flipDoor, and window partitioning", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["wall", "opening"] },
      parameters: {},
      run(ctx) {
        const l1 = building.level(ctx, { name: "Level 1", elevation: units.ft(0), id: "L1" });
        const walls = building.walls(ctx, {
          level: l1,
          points: [
            { x: units.ft(0), y: units.ft(0) },
            { x: units.ft(40), y: units.ft(0) },
            { x: units.ft(40), y: units.ft(20) },
            { x: units.ft(0), y: units.ft(20) },
          ],
          closed: true,
          thickness: units.in(8),
          height: units.ft(10),
        });
        building.door(ctx, {
          id: "d-double",
          wall: walls.element(1),
          along: units.ft(8),
          width: units.ft(6),
          height: units.ft(7),
          mark: "D1",
          operation: "double",
          swing: "outward",
          fireRating: "90 min",
          external: true,
        });
        expect(() => building.door(ctx, {
          wall: walls.element(1), along: units.ft(14), width: units.ft(4), height: units.ft(7), operation: "sliding_double", glazedLeaf: true,
        })).toThrow(/door that swings/);
        const dFlip = building.door(ctx, {
          id: "d-flip",
          wall: walls.element(1),
          along: units.ft(20),
          width: units.in(36),
          height: units.in(84),
          mark: "D2",
          handing: "RHR",
          glazedLeaf: true,
        });
        building.flipDoor(ctx, dFlip, "both");
        building.door(ctx, {
          id: "d-overhead",
          wall: walls.element(1),
          along: units.ft(32),
          width: units.ft(10),
          height: units.ft(8),
          mark: "D3",
          operation: "overhead",
          frameDepth: units.in(6),
        });
        building.window(ctx, {
          id: "w-dh",
          wall: walls.element(2),
          along: units.ft(10),
          width: units.ft(4),
          height: units.ft(5),
          sill: units.ft(3),
          mark: "W1",
          partitioning: "double_hung",
          external: true,
        });
      },
    });

    const empty: ModelState = { modelId: "dw-script", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const out = await runScript(script, {
      slice: sliceModel(empty, script.manifest.reads, [], [ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, WALLS_TOP_CONSTRAINT_FEATURE]),
      values: {},
      scriptHash: "sha256:door-window-test",
    });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") throw new Error("expected edits output");

    let model = empty;
    withUpgradePolicy(
      () => true,
      () => {
        for (const batch of out.batches) {
          for (const cmd of batch.commands) {
            const r = executeCommand(model, cmd);
            if (!r.ok) throw new Error(`${cmd.type}: ${r.error.message}`);
            model = { ...r.model, revision: (model.revision + 1) as Revision };
          }
        }
      },
    );

    const dDouble = model.elements["d-double"] as Opening;
    expect(dDouble.values).toMatchObject({
      "architecture.door_operation": "DOUBLE_DOOR_SINGLE_SWING",
      "architecture.door_swing": "OUTWARD",
      "host.side": -1,
      "arch.fire_rating": "90 min",
      "architecture.is_external": true,
    });

    // Started as RHR (SINGLE_SWING_RIGHT, side -1), flipped "both" -> SINGLE_SWING_LEFT, side 1, LH!
    const dFlipped = model.elements["d-flip"] as Opening;
    expect(dFlipped.values).toMatchObject({
      "architecture.door_operation": "SINGLE_SWING_LEFT",
      "host.side": 1,
      "architecture.door_handing": "LH",
      "architecture.glazed_leaf": true,
    });

    const dOverhead = model.elements["d-overhead"] as Opening;
    expect(dOverhead.values?.["architecture.door_operation"]).toBe("ROLLINGUP");
    expect(dOverhead.values?.["architecture.frame_depth"]).toBeCloseTo(6 * 25.4, 1);

    const wDh = model.elements["w-dh"] as Opening;
    expect(wDh.values).toMatchObject({
      "architecture.window_partitioning": "DOUBLE_PANEL_HORIZONTAL",
      "architecture.is_external": true,
    });
  });
});
