/** @jest-environment node */
import { builtinPartType, withUpgradePolicy, type Command, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { lintEdit, activeLintRules, ruleNotChecked } from "../src";
import { config, engineFor, Model } from "./fixtures";

const rectangle = (x: number, y: number, width: number, depth: number) => [
  { x, y }, { x: x + width, y }, { x: x + width, y: y + depth }, { x, y: y + depth },
];
const SENSOR = builtinPartType("builtin:occupancy-sensor-ceiling@1")!.definition;
const { hosting: _says, ...SAYS_NOTHING } = SENSOR;
const options = { config: config() };

/**
 * One storey, 4 m to the deck. x 0 to 6 m: a room with a ceiling at 2.6 m. x 6 to 12 m: open to the deck, with a
 * cloud at 2.6 m from 9 m on. Past 12 m: nothing overhead.
 */
class Rooms extends Model {
  private readonly types = new Set<string>();
  constructor() {
    super();
    this.edit({ type: "create_ceiling", ceilings: [
      { ceilingId: "board", levelId: "lvl-1", heightMm: 2600, outline: rectangle(0, 0, 6000, 4000) },
      { ceilingId: "cloud", levelId: "lvl-1", heightMm: 2600, form: "cloud", outline: rectangle(9000, 0, 3000, 4000) },
    ] });
    this.edit({ type: "create_level", levelId: "lvl-deck", name: "Deck", elevationMm: 4200 });
    this.edit({ type: "create_element", elementId: "deck", kind: "slab", levelId: "lvl-deck", size: { thicknessMm: 200 }, placement: { kind: "area", outline: rectangle(0, 0, 12000, 4000) } });
  }
  edit(command: Command): string[] {
    return withUpgradePolicy(() => true, () => this.ok(command));
  }
  device(id: string, x: number, offsetMm: number, definition: PartTypeDefinition = SENSOR): string[] {
    const typeId = `test:${definition.category}-${definition.hosting ?? "blank"}`;
    const first = !this.types.has(typeId);
    this.types.add(typeId);
    return this.edit({ type: "place_part", partId: id, typeId, ...(first ? { partType: definition } : {}), levelId: "lvl-1", position: { x, y: 2000 }, offsetMm, mark: id });
  }
  found(): Record<string, string> {
    return Object.fromEntries(engineFor(this.head).check(options).filter((f) => f.rule === "no-host").map((f) => [f.elementIds[0], f.message]));
  }
}

it("finds a ceiling device with nothing at its height, and one above its room's ceiling", () => {
  const m = new Rooms();
  m.device("on-ceiling", 1000, 2560);
  m.device("mid-air", 2000, 1500);
  m.device("on-the-floor", 3000, 0);
  m.device("in-plenum", 4000, 3300);
  m.device("on-deck-over-ceiling", 5000, 3960);
  m.device("on-open-deck", 7000, 3960);
  m.device("on-deck-over-cloud", 10000, 3960);
  m.device("on-cloud", 11000, 2560);
  m.device("outside", 14000, 2560);
  expect(m.found()).toEqual({
    "mid-air": expect.stringMatching(/no ceiling, slab or roof within/),
    "on-the-floor": expect.stringMatching(/no ceiling, slab or roof within/),
    "in-plenum": expect.stringMatching(/above its ceiling/),
    "on-deck-over-ceiling": expect.stringMatching(/above its ceiling/),
    outside: expect.stringMatching(/no ceiling, slab or roof within/),
  });
});

it("says a mounting plane is only a height, and goes quiet once the ceiling is drawn at it", () => {
  const m = new Rooms();
  m.edit({ type: "create_mounting_plane", planeId: "plane", levelId: "lvl-1", name: "Cloud backing", heightMm: 2600, corner1: { x: 13000, y: 0 }, corner2: { x: 16000, y: 4000 } });
  m.device("os", 14000, 0);
  m.edit({ type: "place_part", partId: "hung", typeId: "test:electrical_device-ceiling", levelId: "lvl-1", position: { x: 14500, y: 2000 }, planeId: "plane", mark: "hung" });
  expect(m.found()["hung"]).toBe('hung hangs at mounting plane "Cloud backing", but no ceiling, slab or roof is drawn there. Draw what it hangs from');
  m.edit({ type: "create_ceiling", ceilings: [{ ceilingId: "backing", levelId: "lvl-1", heightMm: 2600, form: "cloud", outline: rectangle(13000, 0, 3000, 4000) }] });
  expect(Object.keys(m.found())).toEqual(["os"]);
});

it("leaves alone a device whose type says something else, and counts one whose type says nothing", () => {
  const m = new Rooms();
  m.device("wall-box", 2000, 1500, { ...SENSOR, hosting: "wall_face" });
  m.device("pendant", 2500, 1500, { ...SENSOR, category: "lighting_fixture", hosting: "free" });
  m.device("vav", 3000, 3300, { ...SAYS_NOTHING, category: "mechanical_equipment" });
  m.device("light", 4000, 3300, { ...SAYS_NOTHING, category: "lighting_fixture" });
  m.device("horn", 5000, 3300, SAYS_NOTHING);
  expect(m.found()).toEqual({});

  const rule = activeLintRules().find((r) => r.id === "no-host")!;
  const skipped = ruleNotChecked(rule, m.head);
  expect(skipped).toMatchObject({ rule: "no-host", count: 2, message: expect.stringMatching(/^not checked for a ceiling: 2 lights, electrical devices or air terminals, .*hosting to "ceiling"/) });
  expect([...(skipped?.elementIds ?? [])].sort()).toEqual(["horn", "light"]);
  expect(ruleNotChecked(rule, m.head, (el) => el.id === "vav")).toBeNull();
  expect(engineFor(m.head).availability(config()).find((r) => r.rule === "no-host")?.notChecked?.count).toBe(2);
});

/** The new no-host findings one edit reports, as the editor and a script preview see them. */
function newAfter(m: Rooms, command: Command): string[] {
  const before = m.head;
  const engine = engineFor(before);
  const changedIds = m.edit(command);
  const block = lintEdit(engine, { before, after: m.head, changedIds, options, budgetMs: Infinity });
  expect(block.status).toBe("ok");
  return block.new.filter((f) => f.rule === "no-host").flatMap((f) => f.ids);
}

describe("checks a device again when only something it reads changes", () => {
  it("a ceiling, or the slab over it", () => {
    const m = new Rooms();
    m.device("on-ceiling", 1000, 2560);
    m.device("on-open-deck", 7000, 3960);
    expect(m.found()).toEqual({});
    expect(newAfter(m, { type: "edit_ceiling", ceilingId: "board", heightMm: 2200 })).toEqual(["on-ceiling"]);
    expect(newAfter(m, { type: "delete_elements", ids: ["deck"], policy: "disconnect" })).toEqual(["on-open-deck"]);
  });

  it("its type, once someone says it mounts on a ceiling", () => {
    const m = new Rooms();
    m.device("blank", 2000, 1500, SAYS_NOTHING);
    expect(m.found()).toEqual({});
    expect(newAfter(m, { type: "save_part_types", label: "Mounts on a ceiling", types: [{ typeId: "test:electrical_device-blank", definition: SENSOR }] })).toEqual(["blank"]);
  });

  it("a roof over it", () => {
    const m = new Rooms();
    const roof = (thicknessMm: number): Command => ({
      type: "create_element", kind: "architecture.roof", elementId: "roof", levelId: "lvl-deck", size: { thicknessMm }, values: { "architecture.roof_form": "flat" },
      placement: { kind: "area", outline: rectangle(13000, 0, 6000, 4000) },
    });
    m.edit(roof(200));
    m.device("under-roof", 16000, 4160);
    expect(m.found()).toEqual({});
    expect(newAfter(m, { type: "delete_elements", ids: ["roof"], policy: "disconnect" })).toEqual(["under-roof"]);
  });

  it("the mounting plane it hangs at, or the level the deck is on", () => {
    const m = new Rooms();
    m.edit({ type: "create_mounting_plane", planeId: "plane", levelId: "lvl-1", name: "Grid", heightMm: 2560, corner1: { x: 0, y: 0 }, corner2: { x: 6000, y: 4000 } });
    m.device("on-open-deck", 7000, 3960);
    m.edit({ type: "place_part", partId: "hung", typeId: "test:electrical_device-ceiling", levelId: "lvl-1", position: { x: 1000, y: 2000 }, planeId: "plane", mark: "hung" });
    expect(m.found()).toEqual({});
    expect(newAfter(m, { type: "set_mounting_plane", planeId: "plane", heightMm: 1500 })).toEqual(["hung"]);
    expect(newAfter(m, { type: "update_level", levelId: "lvl-deck", elevationMm: 5200 })).toEqual(["on-open-deck"]);
  });

  it("its own level", () => {
    const m = new Rooms();
    m.device("on-open-deck", 7000, 3960);
    expect(newAfter(m, { type: "update_level", levelId: "lvl-1", elevationMm: -1000 })).toEqual(["on-open-deck"]);
  });

  it("the order of the phases it and the deck are in", () => {
    const m = new Rooms();
    m.device("on-open-deck", 7000, 3960);
    for (const phaseId of ["p-1", "p-2", "p-3"]) m.edit({ type: "create_phase", phaseId, name: phaseId });
    m.edit({ type: "set_element_phases", ids: ["on-open-deck"], phaseCreated: "p-2" });
    m.edit({ type: "set_element_phases", ids: ["deck"], phaseCreated: "p-1", phaseDemolished: "p-3" });
    expect(m.found()).toEqual({});
    // Now the deck is gone before the device goes in.
    expect(newAfter(m, { type: "update_phase", phaseId: "p-2", after: "p-3" })).toEqual(["on-open-deck"]);
  });
});
