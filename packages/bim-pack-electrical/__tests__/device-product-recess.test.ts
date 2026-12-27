/**
 * @jest-environment node
 *
 * A manufacturer body replaces the generic back box, so it declares its own
 * wall pocket. The box must not clash with the wall it is set in, and anything
 * the pocket can't hold still must.
 */
import {
  asElementId,
  builtinPartType,
  builtinPartTypes,
  DEFAULT_SETTINGS,
  executeCommand,
  partTypeDefinitionSchema,
  wallRecessOf,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type PartTypeDefinition,
} from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { deviceProducts, earlierDeviceProducts } from "../src/library/device-products";
/** `builtin:duplex-receptacle-leviton-5362-sw@1` as published before it gained a wall pocket, captured from that code. */
import pinnedV1 from "./fixtures/duplex-receptacle-leviton-5362-sw-v1.json";

const IN = 25.4;

function apply(model: ModelState, command: Command): ModelState {
  const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}

function product(name: string): PartTypeDefinition {
  return deviceProducts([builtinPartType(`builtin:${name}@1`)!])[0]!.definition;
}

/** Whether the device clashes hard with the wall it is mounted on. */
function clashes(partType: PartTypeDefinition, { thicknessMm = 120, faceOffsetMm = 0 } = {}): boolean {
  let model: ModelState = { modelId: "m", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  model = apply(model, { type: "create_level", levelId: "l1", name: "Level 1", elevationMm: 0 });
  model = apply(model, {
    type: "create_element", elementId: "wall", kind: "wall", levelId: "l1",
    size: { thicknessMm, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 0, y: 4000 } },
  });
  model = apply(model, {
    type: "place_part", partId: "device", typeId: "type", partType, levelId: "l1", position: { x: 0, y: 1000 }, offsetMm: 500, mark: "D1",
    host: { kind: "wall_face", elementId: "wall", stationMm: 1000, side: 1, faceOffsetMm },
  });
  const engine = new LintEngine();
  engine.build(model, []);
  return engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" } })
    .some((f) => f.rule === "clash-hard" && f.elementIds.includes(asElementId("device")) && f.elementIds.includes(asElementId("wall")));
}

const SWITCHES_AND_RECEPTACLES = [
  "switch-single-pole", "switch-three-way", "switch-four-way", "switch-dimmer",
  "duplex-receptacle", "gfci-receptacle", "controlled-receptacle", "countertop-receptacle",
  "quad-receptacle", "receptacle-nema-6-20r", "receptacle-twist-lock",
];

describe("manufacturer device wall pockets", () => {
  it.each([...SWITCHES_AND_RECEPTACLES, "hardwired-connection"])("%s sits in its pocket without clashing", (name) => {
    expect(clashes(product(name))).toBe(false);
  });

  it.each([
    ["switch-single-pole", 26.1], ["switch-dimmer", 35.8], ["gfci-receptacle", 26], ["switch-four-way", 22.8], ["receptacle-twist-lock", 42.8],
  ])("%s declares its own body depth, %s mm", (name, depthMm) => {
    expect(wallRecessOf(product(name))?.depthMm).toBe(depthMm);
  });

  it.each(["switch-single-pole", "switch-dimmer", "gfci-receptacle", "duplex-receptacle"])("%s still clashes when a solid reaches past the pocket", (name) => {
    const type = product(name);
    const { widthMm, depthMm, offsetMm } = wallRecessOf(type)!;
    const deeper: PartTypeDefinition = { ...type, geometry: [...type.geometry, { kind: "box", center: [0, -(depthMm + IN) / 2, offsetMm], size: [10, depthMm + IN, 10] }] };
    const wider: PartTypeDefinition = { ...type, geometry: [...type.geometry, { kind: "box", center: [0, -5, offsetMm], size: [widthMm + IN, 10, 10] }] };
    expect(clashes(deeper)).toBe(true);
    expect(clashes(wider)).toBe(true);
  });

  it("still clashes in a wall too thin for the box, or set in from the face", () => {
    expect(clashes(product("switch-single-pole"), { thicknessMm: 25 })).toBe(true);
    expect(clashes(product("switch-single-pole"), { faceOffsetMm: -10 })).toBe(true);
  });

  it("adds no pocket where the generic device has none", () => {
    for (const name of ["ceiling-receptacle", "junction-box-4sq", "equipment-connection-2p", "exterior-wall-pack-led"]) {
      expect(wallRecessOf(product(name))).toBeNull();
    }
  });

  it("publishes each pocketed body as @2 and leaves the pinned @1 as it was", () => {
    const bases = builtinPartTypes();
    const current = deviceProducts(bases).filter((entry) => wallRecessOf(entry.definition));
    const earlier = earlierDeviceProducts(bases);
    expect(earlier).toHaveLength(12);
    expect(earlier.map((e) => e.id)).toEqual(current.map((e) => e.id.replace(/@2$/, "@1")));
    for (const [i, old] of earlier.entries()) {
      expect(current[i]!.id.endsWith("@2")).toBe(true);
      expect(wallRecessOf(old.definition)).toBeNull();
      // The published catalogue serves both, and only @2 is offered for new placements.
      expect(builtinPartType(old.id)!.definition).toEqual(old.definition);
      expect(builtinPartType(current[i]!.id)!.definition).toEqual(current[i]!.definition);
      expect(builtinPartTypes().map((e) => e.id)).not.toContain(old.id);
    }
  });

  it("lets a model that pins @1 take @2 beside it", () => {
    const id = "builtin:duplex-receptacle-leviton-5362-sw";
    let model: ModelState = { modelId: "m", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    model = apply(model, { type: "create_level", levelId: "l1", name: "Level 1", elevationMm: 0 });
    for (const [n, version] of [[1, "@1"], [2, "@2"]] as const) {
      model = apply(model, { type: "place_part", partId: `d${n}`, typeId: id + version, partType: builtinPartType(id + version)!.definition, levelId: "l1", position: { x: 0, y: n * 1000 }, offsetMm: 500, mark: `D${n}` });
    }
    expect(model.elements[id + "@1"]).toBeDefined();
    expect(model.elements[id + "@2"]).toBeDefined();
  });

  it("keeps a pinned @1 as published while @2 sits flush beside it, and a solid past the @2 pocket still clashes", () => {
    const v1Id = "builtin:duplex-receptacle-leviton-5362-sw@1";
    const v2Id = "builtin:duplex-receptacle-leviton-5362-sw@2";
    const testId = "test:duplex-past-its-pocket";
    const published = partTypeDefinitionSchema.parse(pinnedV1);
    const v2 = builtinPartType(v2Id)!.definition;
    expect(builtinPartType(v1Id)!.definition).toEqual(published);
    expect(wallRecessOf(published)).toBeNull();
    expect(wallRecessOf(v2)).toEqual({ widthMm: 33.3, heightMm: 103.2, depthMm: 21.1, offsetMm: 60 });
    const { depthMm, offsetMm } = wallRecessOf(v2)!;
    // Modified geometry takes its own type id: a pinned id never changes definition.
    const past: PartTypeDefinition = { ...v2, geometry: [...v2.geometry, { kind: "box", center: [0, -(depthMm + IN) / 2, offsetMm], size: [10, depthMm + IN, 10] }] };

    let model: ModelState = { modelId: "m", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    model = apply(model, { type: "create_level", levelId: "l1", name: "Level 1", elevationMm: 0 });
    model = apply(model, {
      type: "create_element", elementId: "wall", kind: "wall", levelId: "l1",
      size: { thicknessMm: 120, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 0, y: 4000 } },
    });
    const place = (partId: string, typeId: string, partType: PartTypeDefinition, stationMm: number) => {
      model = apply(model, {
        type: "place_part", partId, typeId, partType, levelId: "l1", position: { x: 0, y: stationMm }, offsetMm: 500, mark: partId,
        host: { kind: "wall_face", elementId: "wall", stationMm, side: 1, faceOffsetMm: 0 },
      });
    };
    const clashing = () => {
      const engine = new LintEngine();
      engine.build(model, []);
      const hits = engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" } })
        .filter((f) => f.rule === "clash-hard" && f.elementIds.includes(asElementId("wall")));
      return ["old", "flush", "past"].filter((id) => hits.some((f) => f.elementIds.includes(asElementId(id))));
    };
    const stored = (id: string) => (model.elements[id] as { definition?: PartTypeDefinition } | undefined)?.definition;

    place("old", v1Id, published, 500);
    place("flush", v2Id, v2, 1500);
    expect(stored(v1Id)).toEqual(published);
    expect(stored(v2Id)).toEqual(v2);
    expect(stored(v1Id)).not.toEqual(stored(v2Id));
    // The pocketless body still reports, as it always did; the pocketed one does not.
    expect(clashing()).toEqual(["old"]);

    place("past", testId, past, 2500);
    expect(clashing()).toEqual(["old", "past"]);
    expect(stored(v1Id)).toEqual(published);
    expect(wallRecessOf(stored(v1Id)!)).toBeNull();
  });
});
