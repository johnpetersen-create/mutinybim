/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** #228: smoke and CO devices against stated requirements. Every room, limit and source below is made up for this test. */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { builtinPartType, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { DETECTION_SENSES, detectionReview, fireAlarmStarterTypes, type DetectionRequirement } from "@permitzip/bim-pack-electrical";
import { defineScript, fireAlarm, runScript, sliceModel, units, type DetectionSpec, type ScriptDefinition, type ScriptOutput } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import { searchReference } from "../src/reference";
import example from "../examples/detection-review";

installFirstPartyAddOns();
const empty: ModelState = { modelId: "detection", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
async function run(script: ScriptDefinition, model = empty): Promise<ScriptOutput> {
  const slice = sliceModel(model, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:detection" }));
}
const edit = (m: ModelState, command: object): ModelState => withUpgradePolicy(() => true, () => {
  const r = executeCommand(m, command as Command);
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
});
const rect = (x0: number, x1: number, y1 = 4000) => [{ x: x0, y: 0 }, { x: x1, y: 0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
const SMOKE = fireAlarmStarterTypes("test").find((t) => t.id.includes("smoke"))?.definition;
/** A combination alarm on no panel: it states what it senses, and has no fire-alarm role. */
const COMBO = {
  familyName: "Combination alarm", typeName: "Sample", category: "electrical_device", typeParams: [{ name: "fire_alarm_senses", label: "Senses", kind: "text" }, { name: "fire_alarm_listing", label: "Listing", kind: "text" }],
  typeValues: { fire_alarm_senses: "smoke, CO", fire_alarm_listing: "Sample listing" }, instanceParams: [], tagFields: ["mark"], connectors: [],
  geometry: [{ kind: "cylinder", center: [0, 0, 0], radius: 70, height: 40, axis: "z" }], symbol: [{ kind: "circle", center: [0, 0], radius: 100 }], source: { kind: "script" },
};
const place = (partId: string, typeId: string, x: number, more: object = {}) => ({ type: "place_part", partId, typeId, levelId: "L1", position: { x, y: 2000 }, offsetMm: 2350, mark: partId.toUpperCase(), ...more });
/** Two rooms, 4 m each, with 2.4 m ceilings. The bedroom has a listed smoke detector. The hall has a combination alarm. */
const base = (): ModelState => [
  { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 1000 },
  { type: "create_space", spaces: [{ spaceId: "bed", number: "1", name: "Bedroom", levelId: "L1", outline: rect(0, 4000) }, { spaceId: "hall", number: "2", name: "Hall", levelId: "L1", outline: rect(4000, 8000) }] },
  { type: "create_ceiling", ceilings: [{ ceilingId: "c1", levelId: "L1", outline: rect(0, 8000), heightMm: 2400 }] },
  place("s1", "t-smoke", 2000, { partType: SMOKE, values: { fire_alarm_listing: "Sample listing" } }),
  place("a1", "t-combo", 6000, { partType: COMBO }),
].reduce(edit, empty);
const need = (spaceId: string, more: Partial<DetectionRequirement> = {}): DetectionRequirement => ({ spaceId, senses: DETECTION_SENSES, source: "Sample standard", belowCeilingMaxMm: 300, fromWallMinMm: 100, ...more });
const ask = (m: ModelState, r: DetectionRequirement) => Object.fromEntries(detectionReview(m.elements, [r]).requirements.map((a) => [a.sense, [a.status, ...a.others.flatMap((o) => o.problems)]]));

describe("detectionReview", () => {
  it("lists devices by space and gives no verdict where nobody stated a requirement", () => {
    const r = detectionReview(base().elements);
    expect(r.spaces.map((s) => [s.space, s.devices.map((d) => [d.mark, d.senses, d.belowCeilingMm, d.fromWallMm])])).toEqual([["1 Bedroom", [["S1", ["smoke"], 50, 2000]]], ["2 Hall", [["A1", ["smoke", "co"], 50, 2000]]]]);
    expect(r).toMatchObject({ requirements: [], spacesWithNoRequirement: ["bed", "hall"] });
  });

  it("credits the Potter head for CO only and keeps the generic detector unlisted", () => {
    const withDetector = (id: string) => {
      const entry = builtinPartType(id);
      if (!entry) throw new Error(`Missing ${id}`);
      const m = edit(base(), place("co1", id, 2500, { partType: entry.definition }));
      return detectionReview(m.elements, [need("bed")]);
    };
    const product = withDetector("builtin:fire-alarm-co-detector-potter-pad100-cd@1");
    expect(product.spaces.flatMap(s => s.devices).find(d => d.id === "co1")).toMatchObject({ senses: ["co"], listing: "UL 2075" });
    expect(product.requirements.find(r => r.sense === "co")).toMatchObject({ status: "as_stated", meets: ["co1"] });
    const generic = withDetector("builtin:fire-alarm-co-detector@1");
    expect(generic.requirements.find(r => r.sense === "co")).toMatchObject({ status: "unknown", others: [{ problems: ["listing_not_stated"] }] });
  });

  it("does not credit a deleted detector type, including a combination alarm", () => {
    const m = base();
    const remove = (id: string): ModelState => {
      const type = m.elements[id];
      if (type?.kind !== "part_type") throw new Error(id);
      const retired: typeof type & { deleted: true } = { ...type, deleted: true };
      return { ...m, elements: { ...m.elements, [id]: retired } };
    };
    expect(ask(remove("t-smoke"), need("bed")).smoke).toEqual(["not_as_stated"]);
    expect(ask(remove("t-combo"), need("hall"))).toEqual({ smoke: ["not_as_stated"], co: ["not_as_stated"] });
  });

  it("refuses a room whose level has been deleted", () => {
    const m = base();
    const level = m.elements.L1;
    if (level?.kind !== "level") throw new Error("missing level");
    const elements = { ...m.elements, L1: { ...level, deleted: true } };
    expect(() => detectionReview(elements, [need("hall")])).toThrow(/isn't a space/);
    expect(detectionReview(elements).outsideAnySpace.map((d) => d.id)).toEqual(["a1", "s1"]);
  });

  it("answers smoke and CO apart, and counts one combination device for both", () => {
    expect(ask(base(), need("bed"))).toEqual({ smoke: ["as_stated"], co: ["not_as_stated"] });
    expect(ask(base(), need("hall"))).toEqual({ smoke: ["as_stated"], co: ["as_stated"] });
    expect(ask(base(), need("hall", { count: 2 }))).toEqual({ smoke: ["not_as_stated"], co: ["not_as_stated"] });
  });

  it("follows a room that changes: the detector is now too near its wall, or in another room", () => {
    const to = (x: number) => edit(edit(base(), { type: "delete_elements", ids: ["bed", "hall"], policy: "disconnect" }), { type: "create_space", spaces: [{ spaceId: "bed", number: "1", name: "Bedroom", levelId: "L1", outline: rect(0, x) }, { spaceId: "hall", number: "2", name: "Hall", levelId: "L1", outline: rect(x, 8000) }] });
    expect(ask(to(2060), need("bed")).smoke).toEqual(["not_as_stated", "too_close_to_wall"]);
    // At the limit exactly.
    expect(ask(to(2100), need("bed")).smoke).toEqual(["as_stated"]);
    expect(ask(to(1500), need("bed")).smoke).toEqual(["not_as_stated"]);
  });

  it("measures to the ceiling over it, and can't tell under a sloped ceiling or none", () => {
    const m = base();
    const ceiling = (more: object) => edit(edit(m, { type: "delete_elements", ids: ["c1"], policy: "disconnect" }), { type: "create_ceiling", ceilings: [{ ceilingId: "c2", levelId: "L1", outline: rect(0, 8000), heightMm: 2400, ...more }] });
    const open = ceiling({ form: "open_to_structure" });
    expect(ask(open, need("bed")).smoke).toEqual(["unknown", "no_ceiling_over_it"]);
    const covered = edit(open, { type: "create_ceiling", ceilings: [{ ceilingId: "c3", levelId: "L1", outline: rect(0, 8000), heightMm: 2700 }] });
    expect(ask(covered, need("bed")).smoke).toEqual(["not_as_stated", "too_far_below_ceiling"]);
    expect(ask(ceiling({ heightMm: 2700 }), need("bed")).smoke).toEqual(["not_as_stated", "too_far_below_ceiling"]);
    expect(ask(ceiling({ heightMm: 2650 }), need("bed")).smoke).toEqual(["as_stated"]);
    expect(ask(m, need("bed", { belowCeilingMinMm: 100 })).smoke).toEqual(["not_as_stated", "too_close_to_ceiling"]);
    expect(ask(edit(m, { type: "delete_elements", ids: ["c1"], policy: "disconnect" }), need("bed")).smoke).toEqual(["unknown", "no_ceiling_over_it"]);
    expect(ask(ceiling({ form: "sloped", slope: { pitch: 0.1, directionDeg: 90 } }), need("bed")).smoke).toEqual(["unknown", "sloped_ceiling"]);
  });

  it("can't tell without a listing, and stops counting a device that is replaced", () => {
    const m = [{ type: "create_phase", phaseId: "p2", name: "Refit" }, { type: "set_element_phases", ids: ["s1"], phaseDemolished: "p2" }].reduce(edit, base());
    expect(detectionReview(m.elements).demolished).toEqual(["s1"]);
    expect(ask(m, need("bed")).smoke).toEqual(["not_as_stated"]);
    expect(ask(edit(m, place("s2", "t-smoke", 2500)), need("bed")).smoke).toEqual(["unknown", "listing_not_stated"]);
    expect(ask(edit(m, place("s2", "t-smoke", 2500, { values: { fire_alarm_listing: "Other" } })), need("bed")).smoke).toEqual(["as_stated"]);
  });
});

describe("fireAlarm.detection", () => {
  it("runs its example", async () => {
    const rows = (await run(example)).report?.[0]?.value as { space: string; sense: string; status: string; others: string[] }[];
    expect(rows.map((r) => [r.space, r.sense, r.status, ...r.others])).toEqual([
      ["DS-1 Bedroom", "smoke", "as_stated"], ["DS-1 Bedroom", "co", "not_as_stated"],
      ["DS-2 Hall", "smoke", "not_as_stated", "DS-S2: too_close_to_wall"], ["DS-2 Hall", "co", "unknown", "DS-C1: listing_not_stated"],
    ]);
  });

  it("refuses in plain words, and with a read that leaves something out", async () => {
    const asking = (spec: unknown, reads: ScriptDefinition["manifest"]["reads"] = { all: true }) => run(defineScript({ kind: "layout", reads, parameters: {}, run(ctx) { ctx.report("Answer", fireAlarm.detection(ctx, spec as DetectionSpec)); } }), base());
    const one = { space: "Hall", senses: ["co"], source: "Sample" };
    await expect(asking({ requirements: [one] })).resolves.toBeDefined();
    await expect(asking({ requirements: [{ ...one, space: "Attic" }] })).rejects.toThrow(/no space "Attic"/);
    await expect(asking({ requirements: [{ ...one, source: " " }] })).rejects.toThrow(/comes from/);
    await expect(asking({ requirements: [{ ...one, senses: ["heat"] }] })).rejects.toThrow(/"smoke", "co" or both/);
    await expect(asking({ requirements: [{ ...one, count: 0 }] })).rejects.toThrow(/whole number/);
    await expect(asking({ requirements: [{ ...one, belowCeiling: { min: units.mm(300), max: units.mm(100) } }] })).rejects.toThrow(/min is more than/);
    await expect(asking({ requirements: [{ ...one, limit: 1 }] })).rejects.toThrow(/limit/);
    await expect(asking({}, { kinds: ["part", "part_type"] })).rejects.toThrow(/ceiling/);
  });

  it("is a read too, with the same answer, and is found by what people ask", async () => {
    let out: unknown;
    const reading = (input: unknown, reads: ScriptDefinition["manifest"]["reads"]) => run(defineScript({ kind: "layout", reads, parameters: {}, run(ctx) { out = ctx.read("fire_alarm.detection", input); ctx.report("Answer", 1); } }), base());
    await reading({ requirements: [need("hall")] }, { all: true });
    expect(out).toEqual(JSON.parse(JSON.stringify(detectionReview(base().elements, [need("hall")]))));
    await expect(reading({ requirements: [need("nowhere")] }, { all: true })).rejects.toThrow(/isn't a space/);
    expect(searchReference("carbon monoxide detector", 6).map((h) => h.name)).toContain("fireAlarm.detection");
  });
});
