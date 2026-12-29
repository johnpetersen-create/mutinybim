// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * What a part mounts on, asked in one place (`partHosting`). A model keeps the copy of a type it was first placed with, so
 * a light saved before the library said "ceiling" is blank. It is read from the library now, and nothing in the model moves.
 */
import {
  DEFAULT_SETTINGS, PARTS_HUNG_HOSTING_FEATURE, builtinPartType, builtinPartTypes, isWallFaceMountable, partGroupName, partHosting, snapsToWall, supersededBuiltinPartTypes, withUpgradePolicy,
  type Command, type LibraryEntry, type ModelState, type PartInstance, type PartTypeDefinition,
} from "@permitzip/bim-kernel";
import { planCommit } from "@permitzip/bim-kernel";
import { collectLuminaires, evaluateEgressPhotometrics, evaluateNormalPhotometrics } from "@permitzip/bim-pack-electrical";
import { TREATMENT_GROUP } from "@permitzip/bim-pack-architecture";
import { installFirstPartyAddOns } from "../src";

installFirstPartyAddOns();

const ALL: readonly LibraryEntry[] = [...builtinPartTypes(), ...supersededBuiltinPartTypes()];
const TROFFER = builtinPartType("builtin:troffer-2x4-led@1")!;
const TERMINAL = ALL.find((e) => e.definition.category === "air_terminal" && e.definition.hosting === undefined)!;

/** Whether a server from before the hung mountings would turn this library type away. */
const tooNewForOlderServer = ({ id, definition }: LibraryEntry): boolean =>
  new Site().try({ type: "save_part_types", types: [{ typeId: id, definition }] }, (feature) => feature !== PARTS_HUNG_HOSTING_FEATURE)?.includes("hang below a ceiling") ?? false;

/** The type as a model saved it before the library said what it mounts on. */
function old({ hosting: _said, ...definition }: PartTypeDefinition): PartTypeDefinition {
  return definition;
}
/** A type with a mounting a newer version wrote. */
const newer = (definition: PartTypeDefinition, hosting = "on_a_track"): PartTypeDefinition => JSON.parse(JSON.stringify({ ...definition, hosting }));

const from = (definition: PartTypeDefinition, source: PartTypeDefinition["source"]): PartTypeDefinition => ({ ...definition, source });
/** What a person or a script made, saved under a library id. The part editor stamps its own parts "builtin" too. */
const NOT_THE_LIBRARYS: readonly (readonly [string, PartTypeDefinition["source"]])[] = [
  ["a script", { kind: "script" }],
  ["a cut sheet", { kind: "cut_sheet", fileName: "pendant.pdf" }],
  ["a new part in the part editor", { kind: "builtin", libraryVersion: "part-editor" }],
  ["a copy the part editor converted", { kind: "builtin", libraryVersion: "part-editor-solid-copy" }],
];
/** A copy saved from an earlier library. */
const EARLIER: PartTypeDefinition["source"] = { kind: "builtin", libraryVersion: "2025.1.0" };

/** Commits like a model server does, keeping the history undo needs. */
class Site {
  head: ModelState = { modelId: "old-types", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  private readonly log: Parameters<typeof planCommit>[1][number][] = [];
  try(command: Command, reads: (feature: string) => boolean = () => true): string | null {
    return withUpgradePolicy(reads, () => {
      const d = planCommit(this.head, this.log, { idempotencyKey: `key-${this.head.revision}-${command.type}`, baseRevision: this.head.revision, actor: { id: "person", name: "Person", kind: "human" }, command });
      if (!d.ok) return d.error.message;
      this.head = d.model;
      this.log.push(d.changeset);
      return null;
    });
  }
  ok(command: Command): void {
    expect(this.try(command)).toBeNull();
  }
  part(id: string): PartInstance {
    const el = this.head.elements[id];
    if (el?.kind !== "part") throw new Error(`no part ${id}`);
    return el;
  }
}

describe("what a part mounts on", () => {
  it("is the saved value, then the library's for that built-in, then what its category usually does", () => {
    expect(partHosting(TROFFER.id, TROFFER.definition)).toEqual({ mode: "ceiling", from: "type" });
    expect(partHosting(TROFFER.id, old(TROFFER.definition))).toEqual({ mode: "ceiling", from: "library" });
    expect(partHosting(TROFFER.id, { ...TROFFER.definition, hosting: "free" })).toEqual({ mode: "free", from: "type" });
    expect(partHosting(TERMINAL.id, TERMINAL.definition)).toEqual({ mode: "ceiling", from: "category" });
    expect(partHosting(TERMINAL.id, { ...TERMINAL.definition, hosting: "free" })).toEqual({ mode: "free", from: "type" });
  });

  it("stays unknown for a type a person or firm made, and for one that reuses a library id for something else", () => {
    expect(partHosting("firm:troffer", old(TROFFER.definition))).toBeUndefined();
    expect(partHosting(TROFFER.id, { ...old(TROFFER.definition), category: "generic" })).toBeUndefined();
  });

  it.each(NOT_THE_LIBRARYS)("stays unknown under a library id and its category when %s made it", (_, source) => {
    expect(partHosting(TROFFER.id, from(old(TROFFER.definition), source))).toBeUndefined();
    expect(partHosting(TROFFER.id, from(TROFFER.definition, source))).toEqual({ mode: "ceiling", from: "type" });
    // A junction box snaps because the library says wall; its shape alone doesn't.
    const box = ALL.find((e) => e.definition.hosting === "wall_face" && !isWallFaceMountable(old(e.definition)))!;
    expect(snapsToWall(box.id, old(box.definition))).toBe(true);
    expect(snapsToWall(box.id, from(old(box.definition), source))).toBe(false);
  });

  it("is read from the library for a copy saved from an earlier one", () => {
    expect(partHosting(TROFFER.id, from(old(TROFFER.definition), EARLIER))).toEqual({ mode: "ceiling", from: "library" });
  });

  it("keeps the air terminal default when the connector has no direction", () => {
    const connector = TERMINAL.definition.connectors[0]!;
    const withDirection = (direction: [number, number, number]): PartTypeDefinition =>
      ({ ...TERMINAL.definition, connectors: [{ ...connector, direction }] });
    expect(partHosting(TERMINAL.id, withDirection([0, 0, 0]))).toEqual({ mode: "ceiling", from: "category" });
    expect(partHosting(TERMINAL.id, withDirection([1, 0, 0]))).toBeUndefined();
  });

  it("can report a library fallback without auto-snapping a mounting this version does not know", () => {
    expect(partHosting("firm:pendant", newer(TROFFER.definition))).toBeUndefined();
    expect(partHosting(TROFFER.id, newer(TROFFER.definition))).toEqual({ mode: "ceiling", from: "library" });
    const box = builtinPartType("builtin:duplex-receptacle@1")!;
    expect(isWallFaceMountable(newer(box.definition))).toBe(false);
    expect(snapsToWall(box.id, newer(box.definition))).toBe(false);
    expect(snapsToWall(box.id, old(box.definition))).toBe(true);
  });

  it("the library says ceiling only for lights that can't mount another way, and leaves the rest blank", () => {
    const lights = ALL.filter((e) => e.definition.category === "lighting_fixture");
    const by = (hosting: PartTypeDefinition["hosting"]) => [...new Set(lights.filter((e) => e.definition.hosting === hosting).map((e) => e.definition.familyName))].sort();
    expect(by("ceiling")).toEqual(["Downlight, recessed LED", "Troffer, recessed LED"]);
    expect(by(undefined)).toEqual(["Exit sign, LED", "Linear pendant, LED"]);
  });

  it("says what hangs below a ceiling and what goes above it, without saving anything new", () => {
    const families = (mode: string) => {
      const found = ALL.filter((e) => partHosting(e.id, e.definition)?.mode === mode);
      // The answer is the library's own: the definition a model saves is as blank as before, so an older server takes it.
      expect(found.filter((e) => e.definition.hosting !== undefined || tooNewForOlderServer(e))).toEqual([]);
      return [...new Set(found.map((e) => e.definition.familyName))].sort();
    };
    expect(families("suspended")).toEqual(["Linear pendant, LED", "Pipe hanger, clevis", "Strut hanger, one rod", "Trapeze hanger, strut and rods"]);
    expect(families("ceiling_space")).toEqual(["Inline cabinet exhaust fan", "Inline centrifugal fan", "Inline centrifugal fan, outdoor air", "VAV terminal unit, single duct"]);
    expect(partHosting("firm:vav", ALL.find((e) => e.id === "builtin:vav-8@2")!.definition)).toBeUndefined();
  });

  it.each(["suspended", "ceiling_space"] as const)("saves %s on a type of your own only where every connected app can store it", (hosting) => {
    const mine = { ...from(old(TROFFER.definition), { kind: "script" }), hosting };
    const save = (definition: PartTypeDefinition): Command => ({ type: "save_part_types", types: [{ typeId: "firm:light", definition }] });
    const older = (s: Site, command: Command) => s.try(command, (feature) => feature !== PARTS_HUNG_HOSTING_FEATURE);
    const s = new Site();
    expect(older(s, save(mine))).toMatch(/can't be saved yet.*hang below a ceiling or go above it/);
    s.ok(save(mine));
    expect(partHosting("firm:light", mine)).toEqual({ mode: hosting, from: "type" });
    // One that is already there can still be renamed, or given a mounting the older app knows.
    expect(older(s, save({ ...mine, typeName: "Renamed" }))).toBeNull();
    expect(older(s, save(old(mine)))).toMatch(/would drop how it is mounted/);
    expect(older(s, save({ ...mine, hosting: "ceiling" }))).toBeNull();
  });

  it("gives every built-in the same answer from an old blank copy as from the library's own", () => {
    for (const { id, definition } of ALL) {
      expect([id, partHosting(id, old(definition))?.mode]).toEqual([id, partHosting(id, definition)?.mode]);
      expect([id, snapsToWall(id, old(definition))]).toEqual([id, snapsToWall(id, definition)]);
    }
  });
});

describe("placing a library type into a model that has its old copy", () => {
  const place = (partId: string, partType: PartTypeDefinition, typeId = TROFFER.id): Command => ({ type: "place_part", partId, typeId, partType, levelId: "L1", position: { x: 0, y: 0 }, offsetMm: 2700 });
  const site = (saved: PartTypeDefinition, typeId = TROFFER.id) => {
    const s = new Site();
    s.ok({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    s.ok(place("first", saved, typeId));
    return s;
  };

  it("is accepted when the library's mounting is the only difference, and the saved copy stays as it is", () => {
    const s = site(old(TROFFER.definition));
    const before = s.head.elements[TROFFER.id];
    s.ok(place("second", TROFFER.definition));
    expect(s.part("second").typeId).toBe(TROFFER.id);
    expect(s.head.elements[TROFFER.id]).toEqual(before);
  });

  it.each([
    ["another mounting than the library's", old(TROFFER.definition), { ...TROFFER.definition, hosting: "floor" as const }],
    ["anything else different too", old(TROFFER.definition), { ...TROFFER.definition, typeName: "Another size" }],
    ["a saved mounting that isn't blank", { ...TROFFER.definition, hosting: "free" as const }, TROFFER.definition],
    ["a blank sent over a saved mounting", TROFFER.definition, old(TROFFER.definition)],
    ["a saved mounting a newer version wrote", newer(TROFFER.definition), TROFFER.definition],
  ])("is refused as before with %s", (_, saved, sent) => {
    expect(site(saved).try(place("second", sent))).toContain("already has a different part type");
  });

  it("is accepted over a copy saved from an earlier library, which stays as it is", () => {
    const s = site(from(old(TROFFER.definition), EARLIER));
    const before = s.head.elements[TROFFER.id];
    s.ok(place("second", TROFFER.definition));
    expect(s.head.elements[TROFFER.id]).toEqual(before);
  });

  it.each(NOT_THE_LIBRARYS)("is refused as before under a library id when %s made the saved type", (_, source) => {
    const saved = from(old(TROFFER.definition), source);
    expect(site(saved).try(place("second", { ...saved, hosting: "ceiling" }))).toContain("already has a different part type");
    expect(site(saved).try(place("second", TROFFER.definition))).toContain("already has a different part type");
  });

  it("is refused as before when the sent type isn't the library's either", () => {
    expect(site(old(TROFFER.definition)).try(place("second", from(TROFFER.definition, { kind: "script" })))).toContain("already has a different part type");
  });

  it("is refused as before for a type a firm made", () => {
    expect(site(old(TROFFER.definition), "firm:troffer").try(place("second", TROFFER.definition, "firm:troffer"))).toContain("already has a different part type");
  });
});

describe("an old copy of a type the library now puts on a wall", () => {
  // Its shape alone doesn't say wall, so today nothing but a person's drag may put it on one.
  const MOVED_ONLY_BY_DRAG = ALL.filter((e) => e.definition.hosting === "wall_face" && !isWallFaceMountable(old(e.definition)));

  it("stays where it is put, off the wall, through moves, copies and undo", () => {
    expect(MOVED_ONLY_BY_DRAG.length).toBeGreaterThan(20);
    for (const { id, definition } of MOVED_ONLY_BY_DRAG) {
      const s = new Site();
      s.ok({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
      s.ok({ type: "add_architecture", levelId: "L1", walls: [{ wallId: "w", start: { x: 0, y: 0 }, end: { x: 8000, y: 0 }, thicknessMm: 150, heightMm: 3000 }], rooms: [], openings: [], casework: [] });
      s.ok({ type: "place_part", partId: "p", typeId: id, partType: old(definition), levelId: "L1", position: { x: 2000, y: 1500 }, offsetMm: 1200 });
      const put = s.part("p");
      const near = { x: 2100, y: 130 };
      const by = { x: near.x - put.position.x, y: near.y - put.position.y };
      s.ok({ type: "move_elements", ids: ["p"], delta: by });
      expect([id, s.part("p")]).toEqual([id, expect.objectContaining({ position: near, rotationDeg: put.rotationDeg })]);
      expect(s.part("p").host).toBeUndefined();
      s.ok({ type: "undo", revision: s.head.revision });
      expect(s.part("p")).toMatchObject({ position: put.position, rotationDeg: put.rotationDeg });
      expect(s.part("p").host).toBeUndefined();
      s.ok({ type: "copy_elements", ids: ["p"], newIds: ["copy"], delta: by });
      expect(s.part("copy")).toMatchObject({ position: near, rotationDeg: put.rotationDeg });
      expect(s.part("copy").host).toBeUndefined();
    }
  });
});

it.each([["Wall pack on cables", "wall"], ["Area light on cables", "pole"], ["Bollard on cables", "bollard"]])("lights %s as a pendant when it hangs", (familyName, inferred) => {
  const s = new Site();
  s.ok({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  const place = (partId: string, definition: PartTypeDefinition): Command =>
    ({ type: "place_part", partId, typeId: `firm:${partId}`, partType: definition, levelId: "L1", position: { x: 0, y: 0 }, offsetMm: 2400 });
  const mine = { ...from(old(TROFFER.definition), { kind: "script" }), familyName };
  s.ok(place("blank", mine));
  s.ok(place("hung", { ...mine, hosting: "suspended" }));
  expect(Object.fromEntries(collectLuminaires(s.head, 1).map((l) => [l.id, l.mountKind]))).toEqual({ blank: inferred, hung: "pendant" });
});

describe("a mounting only a newer version knows, saved in a model", () => {
  it("does not attach a future mounting to a wall during an ordinary move", () => {
    const s = new Site();
    const box = builtinPartType("builtin:duplex-receptacle@1")!;
    const id = box.id;
    s.ok({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    s.ok({ type: "add_architecture", levelId: "L1", walls: [{ wallId: "w", start: { x: 0, y: 0 }, end: { x: 8000, y: 0 }, thicknessMm: 150, heightMm: 3000 }], rooms: [], openings: [], casework: [] });
    s.ok({ type: "place_part", partId: "p", typeId: id, partType: old(box.definition), levelId: "L1", position: { x: 2000, y: 1500 }, offsetMm: 1200 });
    const saved = s.head.elements[id];
    if (saved?.kind !== "part_type") throw new Error("no type");
    const definition = newer(box.definition);
    s.head = { ...s.head, elements: { ...s.head.elements, [id]: { ...saved, definition } } };
    s.ok({ type: "move_elements", ids: ["p"], delta: { x: 100, y: -1200 } });
    expect(s.part("p").host).toBeUndefined();
    expect(s.part("p").position).toEqual({ x: 2100, y: 300 });
    expect(s.head.elements[id]).toMatchObject({ definition: { hosting: "on_a_track" } });
  });

  it("is kept through a save, a move, a copy and undo, and reads as blank", () => {
    const type = newer(TROFFER.definition);
    const s = new Site();
    s.ok({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    s.ok({ type: "place_part", partId: "p", typeId: "firm:light", partType: old(TROFFER.definition), levelId: "L1", position: { x: 0, y: 0 }, offsetMm: 2700 });
    const saved = s.head.elements["firm:light"];
    if (saved?.kind !== "part_type") throw new Error("no type");
    // As a file from a newer version holds it.
    s.head = JSON.parse(JSON.stringify({ ...s.head, elements: { ...s.head.elements, "firm:light": { ...saved, definition: type } } }));
    const kept = () => expect(JSON.parse(JSON.stringify(s.head)).elements["firm:light"].definition).toEqual(type);
    s.ok({ type: "move_elements", ids: ["p"], delta: { x: 500, y: 0 } });
    s.ok({ type: "copy_elements", ids: ["p"], newIds: ["copy"], delta: { x: 1000, y: 0 } });
    expect(s.part("copy").typeId).toBe("firm:light");
    kept();
    s.ok({ type: "undo", revision: s.head.revision });
    s.ok({ type: "place_part", partId: "next", typeId: "firm:light", levelId: "L1", position: { x: 3000, y: 0 }, offsetMm: 2700 });
    kept();
    expect(partHosting("firm:light", type)).toBeUndefined();
  });
});

describe("lighting results", () => {
  const LIGHTS = ALL.filter((e) => e.definition.category === "lighting_fixture" && partHosting(e.id, old(e.definition))?.from === "library");

  it("are the same number for number from an old blank copy of every light the library now answers for", () => {
    expect(LIGHTS.length).toBeGreaterThan(5);
    const timeless = (value: unknown) => JSON.parse(JSON.stringify(value, (key, v: unknown) => (key === "elapsedMs" ? undefined : v)));
    const results = (typeId: string, partType: PartTypeDefinition) => {
      const s = new Site();
      const room = [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 4000 }, { x: 0, y: 4000 }];
      s.ok({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
      s.ok({ type: "add_architecture", levelId: "L1", walls: room.map((start, i) => ({ wallId: `w${i}`, start, end: room[(i + 1) % 4]!, thicknessMm: 150, heightMm: 3000 })), rooms: [{ roomId: "r", number: "101", name: "Corridor", outline: room }], openings: [], casework: [] });
      s.ok({ type: "create_ceiling", ceilings: [{ ceilingId: "c", levelId: "L1", heightMm: 2600, outline: room }] });
      s.ok({ type: "place_part", partId: "p", typeId, partType, levelId: "L1", position: { x: 3000, y: 2000 }, offsetMm: 2600 });
      return timeless([evaluateNormalPhotometrics(s.head, { gridSpacingFt: 2 }), evaluateEgressPhotometrics(s.head)]);
    };
    for (const { id, definition } of LIGHTS) {
      const today = results(id, definition);
      expect(JSON.stringify(today)).toContain('"avgFc"');
      expect([id, results(id, old(definition))]).toEqual([id, today]);
    }
    console.info(`compared ${LIGHTS.length} lights: ${LIGHTS.map((l) => l.id).join(", ")}`);
  });

  it("and no built-in is an acoustic panel, so none of those results can change either", () => {
    expect(ALL.filter((e) => partGroupName(e.definition) === TREATMENT_GROUP)).toEqual([]);
  });
});
