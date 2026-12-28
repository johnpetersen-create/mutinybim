// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * #2336: the EnergyPlus compiler says where its input rests on defaults. Each
 * emitted surface records where its construction came from, each door and
 * window instance that took a default value or was left off is recorded, and
 * the warnings carry a bounded summary: one line per reason, a count and at
 * most five element ids. None of it is written into the epJSON.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import type { MaterialLayerSet, ModelState, Vec2 } from "@permitzip/bim-kernel";
import { twoLevels, type Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import { compileModelToEpJson, energyPlusDefaultNotes, extractThermalEnvelopeAndAssumptions, type EpJsonCompileResult } from "../src";

beforeAll(installFirstPartyAddOns);

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];

/** Two rooms, west and east, with a door in the wall between them and two windows in the south wall. */
function twoRooms(more: (m: Log) => void = () => {}, rooms: readonly [number, number, string][] = [[0, 4000, "west"], [4000, 8000, "east"]]): ModelState {
  const m = twoLevels("energyplus-default-notes");
  const shell = rect(0, 0, 8000, 3000);
  shell.forEach((start, i) => m.ok({
    type: "create_element", kind: "wall", elementId: `w${i}`, levelId: "L1",
    placement: { kind: "line", start, end: shell[(i + 1) % 4]! }, size: { thicknessMm: 200, heightMm: 3000 },
  }));
  m.ok({ type: "create_element", kind: "wall", elementId: "mid", levelId: "L1", placement: { kind: "line", start: { x: 4000, y: 0 }, end: { x: 4000, y: 3000 } }, size: { thicknessMm: 200, heightMm: 3000 } });
  m.ok({ type: "create_hosted", elementId: "door-mid", kind: "opening", openingType: "door", hostId: "mid", s: 1500, side: 1, size: { widthMm: 1000, heightMm: 2000 } });
  m.ok({ type: "create_hosted", elementId: "win-bare", kind: "opening", openingType: "window", hostId: "w0", s: 2000, side: 1, size: { widthMm: 1200, heightMm: 1200 } });
  m.ok({
    type: "create_hosted", elementId: "win-rated", kind: "opening", openingType: "window", hostId: "w0", s: 6000, side: 1,
    size: { widthMm: 1200, heightMm: 1200 }, values: { "architecture.thermal_transmittance": 1.8, "architecture.shgc": 0.3 },
  });
  m.ok({ type: "create_space", spaces: rooms.map(([x0, x1, id]) => ({ spaceId: id, number: id, name: id, levelId: "L1", outline: rect(x0, 0, x1, 3000) })) });
  more(m);
  return m.head;
}

const setValues = (m: Log, id: string, values: Record<string, unknown>) => m.ok({ type: "set_element_values", elementIds: [id], values });
const notesOf = (c: EpJsonCompileResult) => c.warnings.filter((w) => /^EnergyPlus (constructions|openings):/.test(w));
const evidenceOf = (c: EpJsonCompileResult, elementId: string) => [...c.surfaceConstructionEvidence.values()].filter((e) => e.sourceElementId === elementId);

describe("EnergyPlus compiler notes on default values (#2336)", () => {
  it("records the source of every emitted surface's construction, matching the epJSON", () => {
    const bare = compileModelToEpJson(twoRooms());
    const doc = JSON.parse(bare.jsonText) as { "BuildingSurface:Detailed": Record<string, { construction_name: string }> };
    const emitted = doc["BuildingSurface:Detailed"];
    expect(bare.surfaceConstructionEvidence.size).toBe(Object.keys(emitted).length);
    for (const row of bare.surfaceConstructionEvidence.values()) {
      expect(emitted[row.epSurfaceName]?.construction_name).toBe(row.constructionName);
      expect(row.source).toBe("category-default");
    }
    // The evidence stays beside the output: no field of it is in the document.
    expect(bare.jsonText).not.toMatch(/category-default|surfaceConstructionEvidence|openingDefaults/);
  });

  it("names each construction source and why a declared layer set was not used", () => {
    const model = twoRooms((m) => {
      setValues(m, "w0", { "material.layer_set": "architecture.ext_wall_stucco_r20" });
      setValues(m, "w1", { "thermal.r_value": 1.75 });
      setValues(m, "w2", { "thermal.u_value": 0.5 });
      setValues(m, "w3", { "material.layer_set": "synthetic-unregistered" });
      setValues(m, "mid", { "material.layer_set": "architecture.ext_wall_stucco_r20", "thermal.u_value": 3 });
    });
    const c = compileModelToEpJson(model);
    const one = (id: string) => {
      const rows = evidenceOf(c, id);
      expect(rows.length).toBeGreaterThan(0);
      return rows;
    };
    expect(one("w0").every((e) => e.source === "layer-set" && e.layerSet?.status === "used")).toBe(true);
    expect(one("w1").every((e) => e.source === "surface-r" && e.layerSet === undefined)).toBe(true);
    expect(one("w2").every((e) => e.source === "surface-u")).toBe(true);
    expect(one("w3").every((e) => e.source === "category-default" && e.layerSet?.status === "not-registered")).toBe(true);
    // An authored U far above the layers' wins; the compiler says the layer set was replaced.
    expect(one("mid").every((e) => e.source === "surface-u" && e.layerSet?.status === "authored-value-wins")).toBe(true);

    const notes = notesOf(c);
    expect(notes).toContain("EnergyPlus constructions: 1 surface(s) declare a layer set that no active add-on registers. Element examples: w3.");
    expect(notes).toContain("EnergyPlus constructions: 2 surface(s) declare a layer set that an authored R or U value replaced. Element examples: mid.");
    expect(notes.find((n) => n.includes("category default"))).toMatch(/^EnergyPlus constructions: 5 surface\(s\) used a category default construction .*Element examples: east:floor, east:roof, w3, west:floor, west:roof\.$/);
    expect(notes.some((n) => /\bw0\b|\bw1\b|\bw2\b/.test(n))).toBe(false);
  });

  it("names a catalogue material that fills the wall as its own source", () => {
    const c = compileModelToEpJson(twoRooms((m) => setValues(m, "w1", { "material.id": "architecture.cmu_concrete" })));
    expect(evidenceOf(c, "w1").map((e) => e.source)).toEqual(["material"]);
    expect(notesOf(c).some((n) => /\bw1\b/.test(n))).toBe(false);
  });

  it("says when a layer set from the catalogue has no usable layer or an incomplete one", () => {
    const empty: MaterialLayerSet = { id: "synthetic-empty", layers: [{ materialId: "architecture.cmu_concrete", thicknessMm: 0 }] };
    const partial: MaterialLayerSet = { id: "synthetic-partial", layers: [{ materialId: "synthetic.no_such_material", thicknessMm: 100 }] };
    const model = twoRooms((m) => {
      setValues(m, "w1", { "material.layer_set": "synthetic-empty" });
      setValues(m, "w3", { "material.layer_set": "synthetic-partial", "thermal.r_value": 2 });
    });
    const c = compileModelToEpJson(model, { materialLayerSets: new Map([[empty.id, empty], [partial.id, partial]]) });
    expect(evidenceOf(c, "w1").map((e) => [e.source, e.layerSet?.status])).toEqual([["category-default", "no-usable-layers"]]);
    expect(evidenceOf(c, "w3").map((e) => [e.source, e.layerSet?.status])).toEqual([["surface-r", "incomplete"]]);
    expect(notesOf(c)).toEqual(expect.arrayContaining([
      "EnergyPlus constructions: 1 surface(s) declare a layer set with no layer thicker than 0 mm. Element examples: w1.",
      "EnergyPlus constructions: 1 surface(s) declare a layer set with a layer missing its material or conductivity. Element examples: w3.",
    ]));
  });

  it("counts door and window instances on default values, not openings with their own", () => {
    const c = compileModelToEpJson(twoRooms((m) => {
      m.ok({ type: "create_hosted", elementId: "win-bad-shgc", kind: "opening", openingType: "window", hostId: "w2", s: 2000, side: 1, size: { widthMm: 1000, heightMm: 1000 }, values: { "architecture.thermal_transmittance": 1.6, "architecture.shgc": 1.5 } });
    }));
    // The door between the rooms is written on both faces: two instances of one element.
    expect(c.openingDefaults.filter((o) => o.reason === "door-u").map((o) => o.spaceId).sort()).toEqual(["east", "west"]);
    expect(notesOf(c).filter((n) => n.startsWith("EnergyPlus openings"))).toEqual([
      "EnergyPlus openings: 2 opening instance(s) used the default door U-factor (no usable value). Element examples: door-mid.",
      "EnergyPlus openings: 1 opening instance(s) used the default window U-factor (no usable value). Element examples: win-bare.",
      "EnergyPlus openings: 2 opening instance(s) used the default window SHGC (no usable value). Element examples: win-bad-shgc, win-bare.",
    ]);
    expect(c.openingDefaults.some((o) => o.elementId === "win-rated")).toBe(false);

    const rated = compileModelToEpJson(twoRooms((m) => {
      setValues(m, "door-mid", { "architecture.thermal_transmittance": 2.2 });
      setValues(m, "win-bare", { "architecture.thermal_transmittance": 1.8, "architecture.shgc": 0.3 });
    }));
    expect(notesOf(rated).filter((n) => n.startsWith("EnergyPlus openings"))).toEqual([]);
    expect(rated.openingDefaults).toEqual([]);
  });

  it("stays the same length however many surfaces use a default", () => {
    const strip = (n: number): [number, number, string][] => Array.from({ length: n }, (_, i) => [i * (8000 / n), (i + 1) * (8000 / n), `r${String(i).padStart(2, "0")}`]);
    const small = notesOf(compileModelToEpJson(twoRooms(() => {}, strip(2))));
    const large = notesOf(compileModelToEpJson(twoRooms(() => {}, strip(8))));
    expect(large.length).toBe(small.length);
    const line = large.find((n) => n.includes("category default"))!;
    const examples = line.split("Element examples: ")[1]!.replace(/ and \d+ more\.$/, "").split(", ");
    expect(examples).toHaveLength(5);
    expect(line).toMatch(/ and \d+ more\.$/);
  });

  it("scopes the notes to the rooms asked for, and an empty list to none", () => {
    const model = twoRooms();
    const c = compileModelToEpJson(model);
    expect(energyPlusDefaultNotes(c)).toEqual(notesOf(c));
    const west = energyPlusDefaultNotes(c, new Set(["west"]));
    expect(west).toContain("EnergyPlus openings: 1 opening instance(s) used the default door U-factor (no usable value). Element examples: door-mid.");
    expect(west.some((n) => n.includes("win-bare"))).toBe(true);
    const east = energyPlusDefaultNotes(c, new Set(["east"]));
    expect(east.some((n) => n.includes("win-bare"))).toBe(false);
    expect(east.find((n) => n.includes("category default"))).toMatch(/^EnergyPlus constructions: 6 surface\(s\)/);
    expect(energyPlusDefaultNotes(c, new Set())).toEqual([]);
    expect(energyPlusDefaultNotes(c, new Set(["no-such-room"]))).toEqual([]);

    // The envelope report applies the same room filter as its own rows.
    expect(extractThermalEnvelopeAndAssumptions(model, { spaceIds: new Set(["east"]) }).compilerNotes).toEqual(east);
    expect(extractThermalEnvelopeAndAssumptions(model).compilerNotes).toEqual(notesOf(c));
  });
});
