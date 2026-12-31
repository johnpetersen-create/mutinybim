/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** #232: mounts an edit left behind. Before this, `hostState` called every one of the "after" rows seated. */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, executeCommand, hostState, reviewHosts, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, defineScript, runScript, sliceModel, type HostReviewSpec, type ScriptDefinition, type ScriptOutput } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import { searchReference } from "../src/reference";
import example from "../examples/host-review";

installFirstPartyAddOns();
const empty: ModelState = { modelId: "host-review-kit", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
async function run(script: ScriptDefinition): Promise<ScriptOutput> {
  const slice = sliceModel(empty, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:host-review-kit" }));
}
const edit = (m: ModelState, command: object): ModelState => withUpgradePolicy(() => true, () => {
  const r = executeCommand(m, command as Command);
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
});
const p = (x: number, y: number) => ({ x, y });
const part = (typeName: string, hosting?: string, accessory = false) => ({
  familyName: "Box", typeName, category: "generic", ...(hosting ? { hosting } : {}),
  typeParams: accessory ? [{ name: "opening_accessory", label: "Opening accessory", kind: "boolean" }] : [], typeValues: accessory ? { opening_accessory: true } : {},
  instanceParams: [], tagFields: ["mark"], connectors: [], geometry: [{ kind: "box", center: [0, 0, 100], size: [300, 200, 200] }], symbol: [{ kind: "rect", center: [0, 0], size: [300, 200] }],
  source: { kind: "script" },
});
const line = (end: number) => ({ kind: "line", levelId: "L1", start: p(0, 0), end: p(end, 0), startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "bottom" });
const slab = (east: number, offsetMm = 0, holes?: unknown) => ({ kind: "area", levelId: "L1", outline: [p(0, 1000), p(east, 1000), p(east, 6000), p(0, 6000)], offsetMm, vertical: "top", ...(holes ? { holes } : {}) });

/** A 6 m wall, 3 m high, and a slab: PW hangs 2.5 m up at 5 m along, and PS stands at 5 m, 3 m. */
function base(wallType = part("wall", "wall_face")): ModelState {
  return [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 1000 },
    { type: "create_element", elementId: "w", kind: "wall", levelId: "L1", placement: { kind: "line", start: p(0, 0), end: p(6000, 0) }, size: { thicknessMm: 150, heightMm: 3000 } },
    { type: "create_element", elementId: "s", kind: "slab", levelId: "L1", placement: { kind: "area", outline: [p(0, 1000), p(6000, 1000), p(6000, 6000), p(0, 6000)] }, size: { thicknessMm: 150 } },
    { type: "place_part", partId: "pw", typeId: "tw", partType: wallType, levelId: "L1", position: p(5000, 75), offsetMm: 2500, mark: "PW", host: { kind: "wall_face", elementId: "w", stationMm: 5000, side: 1 } },
    { type: "place_part", partId: "ps", typeId: "ts", partType: part("slab"), levelId: "L1", position: p(5000, 3000), offsetMm: 0, mark: "PS", host: { kind: "slab", elementId: "s" } },
  ].reduce(edit, empty);
}
const row = (m: ModelState, id: string) => reviewHosts(m, [id])[0];
const door = (s: number, heightMm: number) => ({ type: "create_hosted", elementId: "d", kind: "opening", openingType: "door", hostId: "w", s, side: 1, size: { widthMm: 900, heightMm } });

describe("reviewHosts", () => {
  it("passes mounts that sit on their hosts, and ones that moved with them", () => {
    const m = base();
    expect(reviewHosts(m)).toMatchObject([{ partId: "ps", status: "sound", reason: null }, { partId: "pw", status: "sound" }]);
    expect(row(edit(m, { type: "move_elements", ids: ["w"], delta: p(0, 500) }), "pw")).toMatchObject({ status: "sound" });
  });

  it("finds a wall made shorter or lower than its mount, which the seat check passes", () => {
    const m = base();
    const short = edit(m, { type: "set_element_placement", elementId: "w", placement: line(4000) });
    const pw = short.elements.pw;
    if (pw?.kind !== "part") throw new Error("no part");
    expect(hostState(short, pw).status).toBe("seated");
    expect(row(short, "pw")).toMatchObject({ status: "detached", reason: "past_wall_end", byMm: 1000, hostId: "w" });
    expect(row(edit(m, { type: "set_element_placement", elementId: "w", placement: line(6000), heightMm: 2000 }), "pw")).toMatchObject({ status: "detached", reason: "above_wall_top", byMm: 500 });
  });

  it("finds an opening cut where a mount hangs, and passes one below it, one beside it and a part made to go in it", () => {
    const m = base();
    expect(row(edit(m, door(5000, 2700)), "pw")).toMatchObject({ status: "detached", reason: "in_wall_opening", openingId: "d" });
    expect(row(edit(m, door(5000, 2100)), "pw")).toMatchObject({ status: "sound" });
    expect(row(edit(m, door(3000, 2700)), "pw")).toMatchObject({ status: "sound" });
    expect(row(edit(base(part("closer", "wall_face", true)), door(5000, 2700)), "pw")).toMatchObject({ status: "sound" });
  });

  it("reads the door head at the centre of an opening on a sloping wall", () => {
    // The mount is at 5 m and 2500 mm high. The foot rises 100 mm/m. A 2 m door
    // centred at 4.7 m ends 30 mm below the mount, one at 5.3 m ends 30 mm above.
    const sloped = edit(base(), { type: "set_element_placement", elementId: "w", placement: { ...line(6000), endOffsetMm: 600 } });
    expect(row(edit(sloped, door(4700, 2000)), "pw")).toMatchObject({ status: "sound" });
    expect(row(edit(sloped, door(5300, 2000)), "pw")).toMatchObject({ reason: "in_wall_opening", openingId: "d" });
  });

  it("ignores removed openings and never calls a removed host sound", () => {
    const model = edit(base(), door(5000, 2700));
    const without = (id: string) => {
      const el = model.elements[id];
      if (!el) throw new Error("Missing fixture record");
      const removed = { ...el, deleted: true };
      return { ...model, elements: { ...model.elements, [id]: removed } };
    };
    expect(row(without("d"), "pw")).toMatchObject({ status: "sound" });
    expect(row(without("w"), "pw")).toMatchObject({ status: "detached", reason: "host_gone" });
    expect(row(without("s"), "ps")).toMatchObject({ status: "detached", reason: "host_gone" });
    expect(() => reviewHosts(without("pw"), ["pw"])).toThrow(/"pw" isn't a placed part/);
    expect(reviewHosts(without("pw")).map((r) => r.partId)).toEqual(["ps"]);
  });

  it("ignores an opening made after the mount was taken down", () => {
    const m = edit(base(), door(5000, 2700));
    const phased = [
      { type: "create_phase", phaseId: "p1", name: "Old wing" }, { type: "create_phase", phaseId: "p2", name: "Later work" },
      { type: "set_element_phases", ids: ["pw", "w"], phaseCreated: "p1" }, { type: "set_element_phases", ids: ["d"], phaseCreated: "p2" },
    ].reduce(edit, m);
    expect(row(phased, "pw")).toMatchObject({ reason: "in_wall_opening" });
    expect(row(edit(phased, { type: "set_element_phases", ids: ["pw"], phaseDemolished: "p2" }), "pw")).toMatchObject({ status: "sound" });
  });

  it("finds a host that is demolished while its mount stays", () => {
    const phases = [{ type: "create_phase", phaseId: "p1", name: "Old wing" }, { type: "create_phase", phaseId: "p2", name: "Later work" }];
    const m = [...phases, { type: "set_element_phases", ids: ["pw", "w", "ps", "s"], phaseCreated: "p1" }].reduce(edit, base());
    const gone = { status: "detached", reason: "host_demolished" };
    const set = (from: ModelState, ids: string[], change: object) => edit(from, { type: "set_element_phases", ids, ...change });
    expect(reviewHosts(m).map((r) => r.status)).toEqual(["sound", "sound"]);
    expect(row(set(m, ["w"], { phaseDemolished: "p2" }), "pw")).toMatchObject({ ...gone, hostId: "w" });
    expect(row(set(m, ["s"], { phaseDemolished: "p2" }), "ps")).toMatchObject({ ...gone, hostId: "s" });
    // Put up in the phase that takes the wall down, for good or for that phase only.
    const wallGone = set(m, ["w"], { phaseDemolished: "p2" });
    expect(row(set(wallGone, ["pw"], { phaseCreated: "p2" }), "pw")).toMatchObject(gone);
    expect(row(set(wallGone, ["pw"], { phaseCreated: "p2", phaseDemolished: "p2" }), "pw")).toMatchObject(gone);
    // Both taken down together, the mount taken down first, or the mount added later: all fine.
    expect(row(set(m, ["w", "pw"], { phaseDemolished: "p2" }), "pw")).toMatchObject({ status: "sound" });
    expect(row(set(m, ["pw"], { phaseDemolished: "p2" }), "pw")).toMatchObject({ status: "sound" });
    expect(row(set(m, ["pw"], { phaseCreated: "p2" }), "pw")).toMatchObject({ status: "sound" });
    // An existing part on a wall nobody gave a phase isn't a finding.
    expect(row(set(m, ["w"], { phaseCreated: "p2" }), "pw")).toMatchObject({ status: "sound" });
  });

  it("never calls a mount sound on a phase the model doesn't have", () => {
    const m = base();
    const w = m.elements.w;
    if (!w) throw new Error("no wall");
    expect(row({ ...m, elements: { ...m.elements, w: { ...w, phaseDemolished: "missing" } } }, "pw")).toMatchObject({ status: "detached", reason: "host_demolished" });
  });

  it("finds a slab cut back from under a part, lowered, opened or deleted", () => {
    const m = base();
    const to = (placement: object) => row(edit(m, { type: "set_element_placement", elementId: "s", placement }), "ps");
    expect(to(slab(3000))).toMatchObject({ status: "detached", reason: "off_slab" });
    // Its near edge still bears: 4.85 to 5.15 m, on a slab that stops at 4.9 m.
    expect(to(slab(4900))).toMatchObject({ status: "sound" });
    expect(to(slab(6000, -300))).toMatchObject({ status: "out_of_place", reason: "off_host", byMm: 300 });
    expect(to(slab(6000, 300))).toMatchObject({ status: "out_of_place", reason: "sunk_into_host", byMm: 300 });
    expect(to(slab(6000, 0, [[p(4500, 2500), p(5500, 2500), p(5500, 3500), p(4500, 3500)]]))).toMatchObject({ status: "detached", reason: "over_opening" });
    expect(row(edit(m, { type: "delete_elements", ids: ["s"], policy: "disconnect" }), "ps")).toMatchObject({ status: "detached", reason: "host_gone" });
  });

  it("finds a roof made steeper or cut open under what stands on it", () => {
    const outline = [p(0, 10_000), p(8000, 10_000), p(8000, 14_000), p(0, 14_000)];
    const roof = (rise: number) => ({ type: "create_element", elementId: "r", kind: "architecture.roof", levelId: "L1", placement: { kind: "area", outline }, size: { thicknessMm: 200 }, values: { "architecture.roof_form": "shed", "architecture.slope_rise": rise, "architecture.slope_direction_deg": 90 } });
    const m = [
      roof(0.1),
      { type: "place_part", partId: "pr", typeId: "ts", levelId: "L1", position: p(4000, 13_000), offsetMm: 0, mark: "PR" },
      { type: "set_part_host", ids: ["pr"], host: { kind: "slab", elementId: "r" } },
    ].reduce(edit, base());
    expect(row(m, "pr")).toMatchObject({ status: "sound" });
    // A roof's slope is changed by making the roof again. 0.1 more rise for each unit across: 300 mm at 3 m up the slope, or 100 mm at 1 m down from its top.
    const steeper = row([{ type: "delete_elements", ids: ["r"], policy: "disconnect" }, roof(0.2)].reduce(edit, m), "pr");
    expect(steeper).toMatchObject({ status: "out_of_place", hostId: "r" });
    expect([100, 300]).toContain(Math.round((steeper?.byMm ?? 0) / 10) * 10);
    const placement = { kind: "area", levelId: "L1", outline, offsetMm: 0, vertical: "bottom", holes: [[p(3500, 12_500), p(4500, 12_500), p(4500, 13_500), p(3500, 13_500)]] };
    expect(row(edit(m, { type: "set_element_placement", elementId: "r", placement }), "pr")).toMatchObject({ status: "detached", reason: "over_opening" });
  });

  it("says a linked host wasn't read, puts the worst first and refuses an id that isn't a part", () => {
    const linked = edit(base(), { type: "set_part_host", ids: ["ps"], host: { kind: "linked", referenceId: "ref", name: "Roof", topMm: 1000 } });
    expect(row(linked, "ps")).toMatchObject({ status: "linked_not_read", reason: "linked_host", hostId: null });
    expect(reviewHosts(edit(linked, door(5000, 2700))).map((r) => r.partId)).toEqual(["pw", "ps"]);
    expect(() => reviewHosts(linked, ["w"])).toThrow(/"w" isn't a placed part/);
  });
});

describe("building.hostReview", () => {
  it("runs its example: three mounts sound, then three left behind", async () => {
    const [before, after] = ((await run(example)).report ?? []).map((r) => r.value);
    expect(before).toMatchObject({ counts: { sound: 3 }, items: [] });
    expect(after).toMatchObject({ counts: { detached: 3, sound: 0 } });
    const items = (after as { items: { mark: string; reason: string }[] }).items;
    expect(Object.fromEntries(items.map((i) => [i.mark, i.reason]))).toEqual({ "B-1": "in_wall_opening", "B-2": "past_wall_end", "B-3": "off_slab" });
  });

  it("is found by what people ask, and refuses in plain words", async () => {
    expect(searchReference("detached equipment", 5).map((h) => h.name)).toContain("building.hostReview");
    const asking = (spec: unknown) => defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) { building.hostReview(ctx, spec as HostReviewSpec); } });
    await expect(run(asking({ parts: ["gone"] }))).rejects.toThrow(/"gone" isn't a placed part/);
    await expect(run(asking({ fix: true }))).rejects.toThrow(/fix/);
  });
});
