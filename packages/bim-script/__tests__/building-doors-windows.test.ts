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
import { building, defineScript, rendering, runScript, sliceModel, units, type DoorSpec } from "../src";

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

  it("names the glass of a window, a door, a storefront and a type, and refuses in words what isn't glass", async () => {
    const GLASS = "material.glazing_id", CLEAR = "architecture.clear_glazing";
    const script = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["wall", "opening", "element_type"] },
      parameters: {},
      run(ctx) {
        const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
        const line = { level, from: { x: units.mm(0), y: units.mm(0) }, to: { x: units.mm(6000), y: units.mm(0) }, height: units.mm(3000), thickness: units.mm(127) };
        const size = { width: units.mm(900), height: units.mm(1200) };
        const values = (id: string) => {
          const el = ctx.model.get(id);
          return ("values" in el ? el.values : undefined) ?? {};
        };
        const front = building.curtainWall(ctx, { ...line, glazingMaterial: CLEAR });
        expect(values(front)).toMatchObject({ [GLASS]: CLEAR, "material.id": "architecture.curtain_wall_glass" });
        const bronze = rendering.defineMaterial(ctx, { id: "project.bronze", name: "Bronze glass", category: "glazing", color: "#6b4a2f", opacity: 0.5 });
        const window = building.window(ctx, { wall: front, along: units.mm(1500), ...size, material: "architecture.wood_oak", glazingMaterial: bronze });
        expect(values(window)).toMatchObject({ [GLASS]: bronze, "material.id": "architecture.wood_oak" });
        const door = building.door(ctx, { wall: front, along: units.mm(4000), width: units.mm(900), height: units.mm(2100), glazingMaterial: CLEAR });
        expect(values(door)).toMatchObject({ [GLASS]: CLEAR });
        // Control: a window given no glass stores none.
        const plain = building.window(ctx, { wall: front, along: units.mm(2800), ...size });
        expect(values(plain)).not.toHaveProperty([GLASS]);
        ctx.edit({ type: "create_element_type", typeId: "clear", name: "Clear", forKinds: ["opening"], values: {} });
        rendering.setFaceMaterials(ctx, ["clear", plain], { glazing: CLEAR });
        expect(values("clear")).toEqual({ [GLASS]: CLEAR });
        expect(values(plain)).toMatchObject({ [GLASS]: CLEAR });

        const count = ctx.model.ofKind("opening").length;
        expect(() => building.window(ctx, { wall: front, along: units.mm(5300), ...size, glazingMaterial: "no.such" })).toThrow(/^building\.window: There is no material "no\.such" to use as the glass\. Choose one of category "glazing": /);
        expect(() => building.door(ctx, { wall: front, along: units.mm(5300), glazingMaterial: "architecture.wood_oak" })).toThrow(/^building\.door: .*can't be the glass: its category is/);
        expect(() => building.curtainWall(ctx, { ...line, glazingMaterial: "architecture.aluminum_frame" })).toThrow(/^building\.curtainWall: .*can't be the glass/);
        expect(() => rendering.setFaceMaterials(ctx, "clear", { glazing: "architecture.wood_oak" })).toThrow(/^rendering\.setFaceMaterials\.glazing: .*can't be the glass/);
        expect(ctx.model.ofKind("opening")).toHaveLength(count);
      },
    });
    const empty: ModelState = { modelId: "glass", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const out = await runScript(script, {
      slice: sliceModel(empty, script.manifest.reads, [], [ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, ELEMENT_TYPES_FEATURE]),
      values: {}, scriptHash: "sha256:glass",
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

  describe("a new door takes the same leaf sizes as it does once it's drawn, whatever it inherits", () => {
    const KEY = {
      operation: "architecture.door_operation", pocket: "architecture.door_pocket", handing: "architecture.door_handing",
      glazed: "architecture.glazed_leaf", rail: "architecture.door_bottom_rail_mm", stile: "architecture.door_stile_mm",
    } as const;
    type Case = readonly [what: string, type: Readonly<Record<string, string | number | boolean>>, own: Partial<DoorSpec>, takes: boolean];
    const CASES: readonly Case[] = [
      ["a pocket", { [KEY.pocket]: true }, { operation: "sliding_left" }, false],
      ["a pocket the door turns off", { [KEY.pocket]: true }, { operation: "sliding_left", pocket: false }, true],
      ["a pocket the door's own values turn off", { [KEY.pocket]: true }, { operation: "sliding_left", values: { [KEY.pocket]: false } }, true],
      ["a pocket the door's own values turn on", {}, { operation: "sliding_left", values: { [KEY.pocket]: true } }, false],
      ["a pocket and a slide", { [KEY.pocket]: true, [KEY.operation]: "SLIDING_TO_LEFT" }, {}, false],
      ["a pocket on a glazed door that swings", { [KEY.pocket]: true, [KEY.glazed]: true }, { operation: "SINGLE_SWING_LEFT" }, true],
      ["a slide", { [KEY.operation]: "SLIDING_TO_RIGHT" }, {}, true],
      ["a slide the door replaces with a solid swing", { [KEY.operation]: "SLIDING_TO_RIGHT" }, { operation: "SINGLE_SWING_LEFT" }, false],
      ["an operation in small letters", { [KEY.operation]: " sliding_to_left " }, {}, true],
      ["an operation that doesn't swing or slide", { [KEY.operation]: "ROLLINGUP", [KEY.glazed]: true }, {}, false],
      ["a blank operation", { [KEY.operation]: " ", [KEY.glazed]: true }, {}, true],
      ["a blank operation and a handing", { [KEY.operation]: "", [KEY.handing]: "RH", [KEY.glazed]: true }, {}, true],
      ["a glazed leaf", { [KEY.glazed]: true }, {}, true],
      ["a glazed leaf the door makes solid", { [KEY.glazed]: true }, { glazedLeaf: false }, false],
      ["nothing, in a storefront", {}, {}, true],
      ["a solid leaf, in a storefront", { [KEY.glazed]: false }, {}, false],
      ["double doors too narrow for the stiles", { [KEY.operation]: "DOUBLE_DOOR_SINGLE_SWING", [KEY.glazed]: true }, { width: units.mm(600) }, false],
      ["a bottom rail that leaves no room", { [KEY.glazed]: true, [KEY.rail]: 1950 }, {}, false],
      ["a bottom rail no door could have", { [KEY.glazed]: true, [KEY.rail]: 5000 }, {}, true],
      ["wider stiles", { [KEY.glazed]: true, [KEY.stile]: 200 }, {}, true],
    ];

    it("checks glazedLeaf against the operation the door will use", async () => {
      const script = defineScript({
        kind: "layout",
        reads: { levels: true, kinds: ["wall", "opening", "element_type"] },
        parameters: {},
        run(ctx) {
          const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
          const wall = building.wall(ctx, {
            level, from: { x: units.mm(0), y: units.mm(0) }, to: { x: units.mm(9000), y: units.mm(0) },
            thickness: units.mm(200), height: units.mm(3000),
          });
          const values = { [KEY.operation]: "DOUBLE_DOOR_FOLDING" };
          ctx.edit({ type: "create_element_type", typeId: "pair", name: "Folding pair", forKinds: ["opening"], size: { widthMm: 1800, heightMm: 2100 }, values });
          const spec = { wall, along: units.mm(2000), glazedLeaf: true };
          expect(() => building.door(ctx, { ...spec, typeId: "pair" })).toThrow(/door that swings/);
          expect(() => building.door(ctx, { ...spec, width: units.mm(1800), values })).toThrow(/door that swings/);
          const door = building.door(ctx, { ...spec, typeId: "pair", operation: "double", stile: units.mm(60) });
          expect(building.stile(ctx, door)).toBe(60);
          building.door(ctx, { wall, along: units.mm(6000), typeId: "pair" });
        },
      });
      const empty: ModelState = { modelId: "pair", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
      const out = await runScript(script, {
        slice: sliceModel(empty, script.manifest.reads, [], [ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, ELEMENT_TYPES_FEATURE]),
        values: {}, scriptHash: "sha256:pair",
      });
      expect(out.kind).toBe("edits");
    });

    it.each(CASES)("%s", async (what, values, own, takes) => {
      const script = defineScript({
        kind: "layout",
        reads: { levels: true, kinds: ["wall", "opening", "element_type"] },
        parameters: {},
        run(ctx) {
          const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
          const line = { level, from: { x: units.mm(0), y: units.mm(0) }, to: { x: units.mm(9000), y: units.mm(0) }, height: units.mm(3000) };
          const wall = what.endsWith("in a storefront") ? building.curtainWall(ctx, { ...line, thickness: units.mm(127) }) : building.wall(ctx, { ...line, thickness: units.mm(200) });
          ctx.edit({ type: "create_element_type", typeId: "t", name: "Door", forKinds: ["opening"], size: { widthMm: 900, heightMm: 2100 }, values });
          const tried = (run: () => void): string | null => {
            try {
              run();
              return null;
            } catch (e) {
              return e instanceof Error ? e.message : String(e);
            }
          };
          for (const [i, option, set, read] of [
            [0, "stile", building.setStile, building.stile],
            [1, "bottomRail", building.setBottomRail, building.bottomRail],
          ] as const) {
            const spec = { wall, typeId: "t", ...own };
            const drawn = building.door(ctx, { ...spec, along: units.mm(1000 + i * 4000) });
            const refusedOnceDrawn = tried(() => set(ctx, drawn, units.mm(125)));
            let id = "";
            const refusedWhenNew = tried(() => { id = building.door(ctx, { ...spec, along: units.mm(3000 + i * 4000), [option]: units.mm(125) }); });
            expect([option, refusedWhenNew === null]).toEqual([option, refusedOnceDrawn === null]);
            if (option === "stile") expect([refusedWhenNew, takes]).toEqual([takes ? null : expect.any(String), takes]);
            if (id) expect(read(ctx, id)).toBe(125);
          }
        },
      });
      const empty: ModelState = { modelId: "inherited", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
      const out = await runScript(script, {
        slice: sliceModel(empty, script.manifest.reads, [], [ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, ELEMENT_TYPES_FEATURE]),
        values: {}, scriptHash: "sha256:inherited",
      });
      expect(out.kind).toBe("edits");
    });
  });

  it("sets a door's or a door type's bottom rail, and refuses in words what can't be drawn", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["wall", "opening", "element_type"] },
      parameters: {},
      run(ctx) {
        const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
        const at = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });
        const wall = building.wall(ctx, { level, from: at(0, 0), to: at(9000, 0), thickness: units.mm(200), height: units.mm(3000) });
        const front = building.curtainWall(ctx, { level, from: at(0, 5000), to: at(9000, 5000), thickness: units.mm(127), height: units.mm(3000) });
        const spec = { wall, width: units.mm(900), height: units.mm(2100), bottomRail: units.mm(255) };
        expect(() => building.door(ctx, { ...spec, along: units.mm(1000) })).toThrow(/glazed leaf, or a sliding door/);
        expect(() => building.door(ctx, { ...spec, along: units.mm(1000), glazedLeaf: true, bottomRail: units.mm(1970) })).toThrow(/no room for glass/);
        expect(() => building.door(ctx, { ...spec, along: units.mm(1000), glazedLeaf: true, bottomRail: units.mm(5) })).toThrow(/at least/);
        const glazed = building.door(ctx, { ...spec, along: units.mm(1000), glazedLeaf: true, glazingDividers: { horizontal: [0.05] } });
        const sliding = building.door(ctx, { ...spec, along: units.mm(3000), operation: "sliding_left" });
        const inFront = building.door(ctx, { ...spec, wall: front, along: units.mm(3000) });
        for (const id of [glazed, sliding, inFront]) expect(building.bottomRail(ctx, id)).toBe(255);
        // 5% of the glass above a 1300 mm rail is under the bar and the 20 mm pane it needs below it.
        expect(() => building.setBottomRail(ctx, glazed, units.mm(1300))).toThrow(/dividers don't fit/);
        building.setBottomRail(ctx, [glazed, inFront], null);
        expect(building.bottomRail(ctx, glazed)).toBe(120);

        ctx.edit({ type: "create_element_type", typeId: "t", name: "Glazed", forKinds: ["opening"], size: { widthMm: 900, heightMm: 2100 }, values: { "architecture.glazed_leaf": true } });
        const typed = building.door(ctx, { wall, along: units.mm(5000), typeId: "t" });
        const low = building.door(ctx, { wall, along: units.mm(7000), typeId: "t", height: units.mm(1000) });
        building.setBottomRail(ctx, "t", units.mm(300));
        expect([typed, low].map((id) => building.bottomRail(ctx, id))).toEqual([300, 300]);
        // The type is 2100 mm high and could hold it. The low door that follows it can't.
        expect(() => building.setBottomRail(ctx, "t", units.mm(900))).toThrow(/no room for glass/);
        expect(() => building.setBottomRail(ctx, wall, units.mm(300))).toThrow(/bottom rail to set/);

        // The same for its stiles, which the rail over the glass matches.
        const leaf = { wall: front, width: units.mm(900), height: units.mm(2100), along: units.mm(6000) };
        expect(() => building.door(ctx, { ...leaf, wall, along: units.mm(1000), stile: units.mm(90) })).toThrow(/Use stile on a door with a glazed leaf/);
        expect(() => building.door(ctx, { ...leaf, stile: units.mm(390) })).toThrow(/no room for glass in a door .* wide/);
        expect(() => building.door(ctx, { ...leaf, stile: units.mm(200), operation: "double" })).toThrow(/no room for glass/);
        expect(() => building.door(ctx, { ...leaf, stile: units.mm(5) })).toThrow(/at least/);
        expect(() => building.door(ctx, { ...leaf, values: { "architecture.door_stile_mm": 90 } })).toThrow(/Set stile directly/);
        // The rail over the glass is a stile high too, so the two are checked together.
        expect(() => building.door(ctx, { ...leaf, stile: units.mm(125), bottomRail: units.mm(1910) })).toThrow(/no room for glass in a door .* high/);
        // A door that replaces both of its type's sizes is checked on the pair it ends up with.
        ctx.edit({ type: "create_element_type", typeId: "tall-rail", name: "Tall rail", forKinds: ["opening"], values: { "architecture.glazed_leaf": true, "architecture.door_bottom_rail_mm": 1950 } });
        const tall = { ...leaf, typeId: "tall-rail", along: units.mm(7500) };
        const both = building.door(ctx, { ...tall, stile: units.mm(125), bottomRail: units.mm(120) });
        expect([building.stile(ctx, both), building.bottomRail(ctx, both)]).toEqual([125, 120]);
        expect(() => building.door(ctx, { ...tall, stile: units.mm(125) })).toThrow(/Stiles .* and a bottom rail .* leave no room for glass in a door .* high/);
        const medium = building.door(ctx, { ...leaf, stile: units.mm(90), glazedLeaf: true, glazingDividers: { vertical: [0.1] } });
        expect([building.stile(ctx, medium), building.stile(ctx, inFront), building.bottomRail(ctx, medium)]).toEqual([90, 60, 120]);
        expect(() => building.setStile(ctx, medium, units.mm(250))).toThrow(/dividers don't fit between/);
        building.setStile(ctx, medium, null);
        expect(building.stile(ctx, medium)).toBe(60);
        building.setStile(ctx, "t", units.mm(125));
        expect([typed, low].map((id) => building.stile(ctx, id))).toEqual([125, 125]);
        expect(() => building.setStile(ctx, "t", units.mm(500))).toThrow(/no room for glass/);
        // A type's operation is read as its doors read it, however it's written.
        ctx.edit({ type: "create_element_type", typeId: "pair", name: "Pair", forKinds: ["opening"], size: { widthMm: 900, heightMm: 2100 }, values: { "architecture.glazed_leaf": true, "architecture.door_operation": " double_door_single_swing " } });
        expect(() => building.setStile(ctx, "pair", units.mm(200))).toThrow(/no room for glass/);
        expect(() => building.stile(ctx, wall)).toThrow(/not a door with a glazed leaf/);
      },
    });
    const empty: ModelState = { modelId: "rail", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const out = await runScript(script, {
      slice: sliceModel(empty, script.manifest.reads, [], [ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, ELEMENT_TYPES_FEATURE]),
      values: {}, scriptHash: "sha256:rail",
    });
    expect(out.kind).toBe("edits");
  });

  it.each([
    ["SLIDING_TO_RIGHT", "SLIDING_TO_LEFT"],
    ["FOLDING_TO_LEFT", "FOLDING_TO_RIGHT"],
    ["DOUBLE_DOOR_FOLDING", null],
  ] as const)("flips the inherited %s operation only when it has a hand", async (operation, opposite) => {
    const script = defineScript({
      kind: "layout", reads: { levels: true, kinds: ["wall", "opening", "element_type"] }, parameters: {},
      run(ctx) {
        const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
        const wall = building.wall(ctx, {
          level, from: { x: units.mm(0), y: units.mm(0) }, to: { x: units.mm(9000), y: units.mm(0) },
          thickness: units.mm(200), height: units.mm(3000),
        });
        const typeId = "typed-door";
        const size = { widthMm: 1000, heightMm: 2100 };
        const key = "architecture.door_operation";
        ctx.edit({ type: "create_element_type", typeId, name: "Door", forKinds: ["opening"], size, values: { [key]: operation } });
        const door = building.door(ctx, { wall, along: units.mm(1500), typeId });
        const flip = () => building.flipDoor(ctx, door, "hinge");
        if (opposite) {
          flip();
          expect(ctx.model.get(door)).toMatchObject({ values: { [key]: opposite } });
        } else {
          expect(flip).toThrow(/symmetric/);
        }
        // An instance override wins, without changing the shared type.
        const override = building.door(ctx, { wall, along: units.mm(4000), typeId, operation: "single_right" });
        building.flipDoor(ctx, override, "hinge");
        expect(ctx.model.get(override)).toMatchObject({ values: { [key]: "SINGLE_SWING_LEFT" } });
        expect(ctx.model.get(typeId)).toMatchObject({ values: { [key]: operation } });

        ctx.edit({ type: "create_element_type", typeId: "swing", name: "Glazed", forKinds: ["opening"], size,
          values: { "architecture.glazed_leaf": true, "architecture.door_handing": "RHR", "architecture.door_swing": "OUTWARD" } });
        const glazed = building.door(ctx, { wall, along: units.mm(6500), typeId: "swing", side: -1 });
        building.flipDoor(ctx, glazed, "both");
        expect(ctx.model.get(glazed)).toMatchObject({ values: {
          [key]: "SINGLE_SWING_LEFT", "host.side": 1, "architecture.door_swing": "INWARD", "architecture.door_handing": "LH",
        } });
      },
    });
    const empty: ModelState = { modelId: "typed", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const out = await runScript(script, {
      slice: sliceModel(empty, script.manifest.reads, [], [ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, ELEMENT_TYPES_FEATURE]),
      values: {}, scriptHash: "sha256:typed",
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

    const readTravel = (kinds: ("wall" | "opening" | "element_type")[]) => {
      const read = defineScript({
        kind: "layout", reads: { kinds }, parameters: {},
        run(ctx) {
          ctx.report("Swing", building.doorTravel(ctx, "d-double"));
          ctx.report("Lift", building.doorTravel(ctx, "d-overhead"));
        },
      });
      return runScript(read, {
        slice: sliceModel(model, read.manifest.reads, [], [ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, ELEMENT_TYPES_FEATURE]),
        values: {}, scriptHash: "sha256:read-door-travel",
      });
    };
    await expect(readTravel(["opening"])).rejects.toThrow(/Include "wall"/);
    const read = await readTravel(["opening", "wall", "element_type"]);
    expect(read).toMatchObject({ report: [
      { label: "Swing", value: [{ angleDeg: -90 }, { angleDeg: 90 }] },
      // Eight feet minus a 50 mm header and the top panel's 6 mm gap.
      { label: "Lift", value: [{ shiftMm: { x: 0, y: 0, z: expect.closeTo(2382.4, 2) } }] },
    ], batches: [] });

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
