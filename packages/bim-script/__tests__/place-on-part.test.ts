/** @jest-environment node */
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type PartInstance, type PartTypeDefinition, type Revision } from "@permitzip/bim-kernel";
import { clientProtocol, peerHas, PROTOCOL_FEATURES, serverProtocol } from "@permitzip/bim-sync";
import { defineScript, equipment, runScript, searchReference, sliceModel, units } from "../src";

const box = (familyName: string, typeMark: string, category: PartTypeDefinition["category"], size: [number, number, number]): PartTypeDefinition => ({
  familyName,
  typeName: "Standard",
  typeMark,
  category,
  geometry: [{ kind: "box", center: [0, 0, size[2] / 2], size }],
  symbol: [{ kind: "rect", center: [0, 0], size: [size[0], size[1]] }],
  connectors: [],
  typeParams: [],
  instanceParams: [],
  typeValues: {},
  tagFields: ["mark"],
  source: { kind: "builtin", libraryVersion: "1.0.0" },
});

function runCmds(m: ModelState, cmds: readonly Command[], policy: (feature: string) => boolean = () => true): ModelState {
  return withUpgradePolicy(
    policy,
    () => {
      let cur = m;
      for (const c of cmds) {
        const r = executeCommand(cur, c);
        if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
        cur = { ...r.model, revision: (cur.revision + 1) as Revision };
      }
      return cur;
    },
  );
}

describe("equipment.place onPart", () => {
  it("mounts a card reader on a bollard, and the reader follows the bollard", async () => {
    let m = runCmds({ modelId: "on-part", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }, [
      { type: "create_level", levelId: "L1", name: "Site", elevationMm: 0 },
      { type: "save_part_types", types: [{ typeId: "site.bollard", definition: box("Site Bollard", "B-1", "generic", [150, 150, 1000]) }, { typeId: "site.reader", definition: box("Card Reader", "CR-1", "electrical_device", [80, 40, 120]) }] },
    ]);
    const script = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["part", "part_type"] },
      parameters: {},
      run(ctx) {
        const bollard = equipment.place(ctx, { level: "L1", type: "site.bollard", at: { x: units.ft(10), y: units.ft(5) }, mark: "B-1", id: "bol-1" });
        equipment.place(ctx, { level: "L1", type: "site.reader", onPart: bollard.id, at: { x: units.ft(10), y: units.mm(1524 + 75) }, height: units.mm(900), mark: "CR-1", id: "cr-1" });
      },
    });
    const res = await runScript(script, { slice: { ...sliceModel(m, script.manifest.reads), features: Object.values(PROTOCOL_FEATURES) }, values: {}, scriptHash: "on-part" });
    if (res.kind !== "edits") throw new Error(`expected edits, got ${JSON.stringify(res)}`);
    m = runCmds(m, res.batches);
    const reader = () => m.elements["cr-1"] as PartInstance;
    expect(reader()).toMatchObject({ position: { x: 3048, y: 1599 }, offsetMm: 900, host: { kind: "part", elementId: "bol-1", at: { x: 0, y: 75 }, heightMm: 900 } });
    m = runCmds(m, [{ type: "move_elements", ids: ["bol-1"], delta: { x: 1000, y: 0 } }]);
    expect(reader().position).toEqual({ x: 4048, y: 1599 });
  });

  it("is accepted on a live model server: the server and client of this release advertise it", async () => {
    // What a real hub checks: every feature the edit writes must be advertised
    // by the server and by the connected clients, not every feature switched on.
    const live = (feature: string) => peerHas(serverProtocol(), feature) && peerHas(clientProtocol(), feature);
    const m = runCmds({ modelId: "on-part-live", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }, [
      { type: "create_level", levelId: "L1", name: "Site", elevationMm: 0 },
      { type: "save_part_types", types: [{ typeId: "site.bollard", definition: box("Site Bollard", "B-1", "generic", [150, 150, 1000]) }, { typeId: "site.reader", definition: box("Card Reader", "CR-1", "electrical_device", [80, 40, 120]) }] },
    ], live);
    const script = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["part", "part_type"] },
      parameters: {},
      run(ctx) {
        const bollard = equipment.place(ctx, { level: "L1", type: "site.bollard", at: { x: units.ft(10), y: units.ft(5) }, mark: "B-1", id: "bol-1" });
        equipment.place(ctx, { level: "L1", type: "site.reader", onPart: bollard.id, at: { x: units.ft(10), y: units.mm(1524 + 75) }, height: units.mm(900), mark: "CR-1", id: "cr-1" });
      },
    });
    const res = await runScript(script, { slice: { ...sliceModel(m, script.manifest.reads), features: serverProtocol().features }, values: {}, scriptHash: "on-part-live" });
    if (res.kind !== "edits") throw new Error(`expected edits, got ${JSON.stringify(res)}`);
    const after = runCmds(m, res.batches, live);
    expect((after.elements["cr-1"] as PartInstance).host).toMatchObject({ kind: "part", elementId: "bol-1" });
  });
});

describe("equipment.place onPointComponent", () => {
  it("uses the current component position and gates the new mount independently", async () => {
    const m = runCmds({ modelId: "point-host", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }, [
      { type: "create_level", levelId: "L1", name: "Site", elevationMm: 0 },
      { type: "create_element", kind: "component", elementId: "post", levelId: "L1", placement: { kind: "point", position: { x: 200, y: 100 } } },
      { type: "move_elements", ids: ["post"], delta: { x: 50, y: 0 } },
      { type: "save_part_types", types: [{ typeId: "site.reader", definition: box("Site Reader", "CR-1", "electrical_device", [80, 40, 120]) }] },
    ]);
    const script = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["component", "part", "part_type"] },
      parameters: {},
      run(ctx) {
        equipment.place(ctx, { level: "L1", type: "site.reader", onPointComponent: "post", height: units.mm(900), id: "reader" });
      },
    });
    const res = await runScript(script, { slice: { ...sliceModel(m, script.manifest.reads), features: serverProtocol().features }, values: {}, scriptHash: "on-point" });
    if (res.kind !== "edits") throw new Error(JSON.stringify(res));
    const live = (feature: string) => peerHas(serverProtocol(), feature) && peerHas(clientProtocol(), feature);
    const after = runCmds(m, res.batches, live);
    expect(after.elements.reader).toMatchObject({ position: { x: 250, y: 100 }, offsetMm: 900, host: { kind: "point_component", elementId: "post" } });
    expect(() => runCmds(m, res.batches, (f) => live(f) && f !== PROTOCOL_FEATURES.partsPointComponentHost)).toThrow(/updated server/i);
  });
});

describe("equipment.place discipline", () => {
  const model = runCmds({ modelId: "part-owner", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }, [
    { type: "create_level", levelId: "L1", name: "Site", elevationMm: 0 },
    { type: "save_part_types", types: [{ typeId: "site.post", definition: box("Post", "P", "generic", [100, 100, 800]) }] },
  ]);
  async function place(discipline: string) {
    const script = defineScript({
      kind: "layout", reads: { levels: true, kinds: ["part_type"] }, parameters: {},
      run(ctx) {
        const common = { level: "L1", type: "site.post", zone: "Yard" };
        equipment.place(ctx, { ...common, id: "one", at: { x: units.mm(1000), y: units.mm(0) }, discipline });
        equipment.place(ctx, { ...common, id: "two", at: { x: units.mm(2000), y: units.mm(0) } });
      },
    });
    const out = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], serverProtocol().features), values: {}, scriptHash: "part-owner" });
    if (out.kind !== "edits") throw new Error(JSON.stringify(out));
    return runCmds(model, out.batches);
  }

  it.each(["fire_protection", "electrical"])("files one post under %s and leaves the other at its category default", async (discipline) => {
    const { elements } = await place(discipline);
    expect(elements.one?.partition).toEqual({ level: "Site", zone: "Yard", discipline });
    expect(elements.two?.partition).toEqual({ level: "Site", zone: "Yard", discipline: "architecture" });
  });

  it("keeps the kernel refusal for an unregistered discipline", async () => {
    await expect(place("missing_trade")).rejects.toThrow(/isn't a discipline this model knows/);
  });

  it("finds placement by discipline", () => {
    expect(searchReference("part discipline", 3).map((hit) => hit.name)).toContain("equipment.place");
  });
});

it("places a beam-mounted device with a measured station and one-way plan following", async () => {
  const m = runCmds({ modelId: "on-beam", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }, [
    { type: "create_level", levelId: "L1", name: "Site", elevationMm: 0 },
    { type: "create_element", kind: "beam", elementId: "rail", levelId: "L1",
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 1000, y: 0 } }, size: { widthMm: 100, depthMm: 200 } },
    { type: "save_part_types", types: [{ typeId: "sample.probe", definition: box("Probe", "P", "electrical_device", [50, 50, 30]) }] },
  ]);
  const script = defineScript({
    kind: "layout", reads: { levels: true, kinds: ["part", "part_type", "beam"] },
    run(ctx) {
      equipment.place(ctx, { level: "L1", type: "sample.probe", id: "sensor",
        at: { x: units.mm(100), y: units.mm(75) }, onBeam: { beam: "rail", station: units.m(0.1), followXY: true } });
    },
  });
  const res = await runScript(script, { slice: { ...sliceModel(m, script.manifest.reads), features: serverProtocol().features }, values: {}, scriptHash: "on-beam" });
  if (res.kind !== "edits") throw new Error(JSON.stringify(res));
  const placed = runCmds(m, res.batches);
  expect(placed.elements.sensor).toMatchObject({ host: { kind: "element", elementId: "rail", stationMm: 100, followXY: true } });
  expect(placed.elements.rail).toEqual(m.elements.rail);
  const moved = runCmds(placed, [{ type: "move_elements", ids: ["rail"], delta: { x: 0, y: 50 } }]);
  expect(moved.elements.sensor).toMatchObject({ position: { x: 100, y: 125 } });
  expect(searchReference("followXY", 3).some(h => h.name === "equipment.place")).toBe(true);
});
