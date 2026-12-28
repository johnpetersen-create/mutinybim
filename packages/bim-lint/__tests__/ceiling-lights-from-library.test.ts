// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * A recessed light saved before the library said it goes in a ceiling is checked like a new one, and its message says what
 * to do. A light whose type says nothing, or says something only a newer version knows, is counted instead of guessed at.
 */
import { builtinPartType, withUpgradePolicy, type Command, type PartInstance, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { activeLintRules, ruleNotChecked } from "../src";
import { config, engineFor, Model } from "./fixtures";

installFirstPartyAddOns();

const TROFFER = builtinPartType("builtin:troffer-2x4-led@1")!;
const PENDANT = builtinPartType("builtin:linear-pendant-led@1")!;
const old = ({ hosting: _said, ...definition }: PartTypeDefinition): PartTypeDefinition => definition;
const rectangle = (x: number, y: number, w: number, h: number) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];

type Connector = PartTypeDefinition["connectors"][number];
const NECK: Connector = { id: "neck", label: "Neck", domain: "duct", systemKind: "supply_air", position: [0, 0, 100], direction: [0, 0, 1], shape: "rect", width: 300, height: 150, flowDirection: "in" };
const SIDE: Connector = { ...NECK, direction: [0, -1, 0] };
const grille = (connectors: readonly Connector[], hosting?: PartTypeDefinition["hosting"]): PartTypeDefinition => ({
  familyName: "Grille", typeName: "12x6", category: "air_terminal", typeParams: [], typeValues: {}, instanceParams: [], tagFields: ["mark"], symbol: [{ kind: "rect", center: [0, 0], size: [350, 100], units: "model" }], source: { kind: "script" },
  connectors: [...connectors], geometry: [{ kind: "box", size: [350, 100, 200], center: [0, 0, 100] }], ...(hosting ? { hosting } : {}),
});

/** One storey with a ceiling at 2.6 m over x 0 to 6 m, and nothing overhead past it. */
class Rooms extends Model {
  constructor() {
    super();
    this.edit({ type: "create_ceiling", ceilings: [{ ceilingId: "board", levelId: "lvl-1", heightMm: 2600, outline: rectangle(0, 0, 6000, 4000) }] });
  }
  edit(command: Command): void {
    withUpgradePolicy(() => true, () => this.ok(command));
  }
  light(id: string, x: number, typeId: string, definition: PartTypeDefinition): void {
    const first = this.head.elements[typeId] === undefined;
    this.edit({ type: "place_part", partId: id, typeId, ...(first ? { partType: definition } : {}), levelId: "lvl-1", position: { x, y: 2000 }, offsetMm: 2600, mark: id });
  }
  found(): Record<string, string> {
    return Object.fromEntries(engineFor(this.head).check({ config: config(), onlyRules: ["no-host"] }).map((f) => [f.elementIds[0], f.message]));
  }
  notChecked(): readonly string[] {
    return ruleNotChecked(activeLintRules().find((r) => r.id === "no-host")!, this.head)?.elementIds ?? [];
  }
}

it.each([["as the library makes it now", TROFFER.definition], ["saved before the library said ceiling", old(TROFFER.definition)]])("checks a recessed light %s, and says what to do", (_, definition) => {
  const m = new Rooms();
  m.light("in-ceiling", 2000, TROFFER.id, definition);
  m.light("no-ceiling", 9000, TROFFER.id, definition);
  expect(m.found()).toEqual({ "no-ceiling": expect.stringMatching(/^no-ceiling has no ceiling, slab or roof within .+ of it\. Draw the ceiling it goes in, or change its height to meet one$/) });
  expect(m.notChecked()).toEqual([]);
});

it("counts a light whose type doesn't say, a firm's own blank type, and a mounting only a newer version knows", () => {
  const m = new Rooms();
  m.light("firm-light", 9500, "firm:troffer", old(TROFFER.definition));
  m.light("newer", 10000, "firm:cable-hung", JSON.parse(JSON.stringify({ ...PENDANT.definition, hosting: "on_a_track" })));
  expect(m.found()).toEqual({});
  expect([...m.notChecked()].sort()).toEqual(["firm-light", "newer"]);
});

it("asks no ceiling of a light that hangs or goes above one, and counts it as checked", () => {
  const m = new Rooms();
  m.light("pendant", 9000, PENDANT.id, PENDANT.definition);
  m.light("cable-hung", 9500, "firm:cable-hung", { ...PENDANT.definition, hosting: "suspended" });
  m.light("above", 10000, "firm:above", { ...PENDANT.definition, hosting: "ceiling_space" });
  expect(m.found()).toEqual({});
  expect(m.notChecked()).toEqual([]);
});

it.each<[string, PartTypeDefinition["source"]]>([
  ["a script", { kind: "script" }],
  ["the part editor", { kind: "builtin", libraryVersion: "part-editor" }],
])("counts a pendant %s made and saved under the troffer's id, and reports it once it says ceiling", (_, source) => {
  const place = (definition: PartTypeDefinition) => {
    const m = new Rooms();
    m.light("hung", 9000, TROFFER.id, definition);
    return { found: Object.keys(m.found()), notChecked: m.notChecked() };
  };
  const pendant = { ...PENDANT.definition, source };
  expect(place(pendant)).toEqual({ found: [], notChecked: ["hung"] });
  expect(place({ ...pendant, hosting: "ceiling" })).toEqual({ found: ["hung"], notChecked: [] });
});

describe("an air terminal whose type doesn't say what it mounts on", () => {
  const place = (definition: PartTypeDefinition, extra: { readonly mount?: PartInstance["mount"]; readonly rotationDeg?: number } = {}) => {
    const m = new Rooms();
    m.edit({ type: "place_part", partId: "grille", typeId: "test:grille", partType: definition, levelId: "lvl-1", position: { x: 9000, y: 2000 }, offsetMm: 2300, mark: "G-1", rotationDeg: extra.rotationDeg ?? 0, ...(extra.mount ? { mount: extra.mount } : {}) });
    return { found: Object.keys(m.found()), notChecked: m.notChecked() };
  };
  const WARNED = { found: ["grille"], notChecked: [] };
  const COUNTED = { found: [], notChecked: ["grille"] };

  it("is counted, not reported, when its neck faces sideways, whichever way it is turned", () => {
    for (const rotationDeg of [0, 37, 90, 180]) expect(place(grille([SIDE]), { rotationDeg })).toEqual(COUNTED);
  });

  it("is checked as before when its neck faces up, and with several connectors or none", () => {
    expect(place(grille([NECK]))).toEqual(WARNED);
    expect(place(grille([SIDE, { ...SIDE, id: "neck-2" }]))).toEqual(WARNED);
    expect(place(grille([]))).toEqual(WARNED);
  });

  it("goes by the way the neck faces as the part is mounted", () => {
    expect(place(grille([NECK]), { mount: "on_side" })).toEqual(COUNTED);
    expect(place(grille([{ ...NECK, direction: [1, 0, 0] }]), { mount: "on_side" })).toEqual(WARNED);
  });

  it("is overruled by its type whenever the type says", () => {
    expect(place(grille([SIDE], "ceiling"))).toEqual(WARNED);
    expect(place(grille([NECK], "wall_face"))).toEqual({ found: [], notChecked: [] });
    expect(place(grille([SIDE], "wall_face"))).toEqual({ found: [], notChecked: [] });
  });

  it("is told what to set", () => {
    const m = new Rooms();
    m.edit({ type: "place_part", partId: "grille", typeId: "test:grille", partType: grille([SIDE]), levelId: "lvl-1", position: { x: 9000, y: 2000 }, offsetMm: 2300 });
    expect(ruleNotChecked(activeLintRules().find((r) => r.id === "no-host")!, m.head)?.message).toMatch(/^not checked for a ceiling: 1 light, electrical device or air terminal, .*"wall_face"/);
  });
});

it("names no trade in the reason it can't run", () => {
  const m = new Model();
  const reason = engineFor(m.head).availability(config()).find((r) => r.rule === "no-host")?.reason;
  expect(reason).toBe("No ceilings in this model or its linked models to check against");
});
