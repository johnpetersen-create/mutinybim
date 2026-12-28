// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * An expansion tank against the water it stands for. Worked by hand, with water at 62.41 lb/cu ft at 50 °F and
 * 61.38 at 140 °F: 100 gal grows by 100 × (62.41 / 61.38 − 1) = 1.68 gal. Between 65 and 125 psi a tank charged to
 * 65 takes 1 − 79.7 / 139.7 = 43.0% of its volume, so it needs 3.9 gal. Left at 40 psi, 54.7 / 79.7 − 54.7 / 139.7
 * = 29.5%, so it needs 5.7 gal, and a 5 gal tank that was big enough isn't.
 */
import { asElementId, builtinPartType, DEFAULT_SETTINGS, planCommit, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { expansionTankCheck, expansionTankSpec, reviewExpansionTank, reviewHotWaterLoop, tankAcceptance, type ExpansionTankReview } from "../src";

beforeAll(() => installFirstPartyAddOns());

const FT = 304.8;
const IN = 25.4;
const DCW = { id: "sys-dcw", kind: "domestic_cold_water", name: "Cold" };
const DHW = { id: "sys-dhw", kind: "domestic_hot_water", name: "Hot" };
const copper = (inches: number) => ({ shape: "pipe", nominalMm: inches * IN, material: "copper" });

class Room {
  head: ModelState = { modelId: "expansion", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  constructor() { this.ok({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }); }
  ok(command: object): this {
    const d = withUpgradePolicy(() => true, () => planCommit(this.head, [], { idempotencyKey: `k-${this.head.revision}`, baseRevision: this.head.revision, actor: { id: "a", name: "A", kind: "human" }, command: command as Command }, () => "2026-12-27T00:00:00.000Z", []));
    if (!d.ok) throw new Error(d.error.message);
    this.head = d.model;
    return this;
  }
  part(id: string, slug: string, x: number, y: number, z = 0): this {
    const typeId = `builtin:plumbing-${slug}@1`;
    const type = this.head.elements[typeId] ? undefined : builtinPartType(typeId)?.definition;
    return this.ok({ type: "place_part", partId: id, typeId, ...(type ? { partType: type } : {}), levelId: "L1", position: { x: x * FT, y: y * FT }, offsetMm: z * FT, mark: id });
  }
  join(id: string, prefix: string): this {
    return this.ok({ type: "connect_into", from: [{ elementId: id, port: "cw" }], into: "cw-s1", idPrefix: prefix });
  }
}

/** A backflow preventer at 5 ft, the tank at 14 ft and the 100 gal heater at 32 ft on one main. */
function room(): Room {
  return new Room()
    .part("RPZ-1", "rpz", 5, 6, 3).part("WH-1", "water-heater-tank", 32, 0).part("ET-1", "expansion-tank", 14, 10)
    .ok({ type: "route_run", idPrefix: "cw", levelId: "L1", domain: "pipe", size: copper(2), elevationMm: 3 * FT, system: DCW, from: { kind: "part", partId: "RPZ-1", connectorId: "out" }, points: [{ x: 8 * FT, y: 6 * FT }, { x: 40 * FT, y: 6 * FT }] })
    .join("ET-1", "tank").join("WH-1", "heater");
}
const SAID = { coldF: 50, hotF: 140, fillPressurePsi: 65, maxPressurePsi: 125 };
function review(r: Room, more: Record<string, unknown> = SAID): ExpansionTankReview {
  const out = reviewExpansionTank(r.head, { tank: "ET-1", ...more });
  if ("refused" in out) throw new Error(out.refused);
  return out;
}
const found = (r: Room, more?: Record<string, unknown>) => review(r, more).problems.map((x) => x.problem);

describe("plumbing.review_expansion_tank", () => {
  it("finds the heater through the pipe and checks the tank as it is charged", () => {
    const r = review(room());
    expect(r).toMatchObject({ tankGal: 5, prechargePsi: 40, prechargeFrom: "type", heaters: [{ id: "WH-1", storageGal: 100 }], pipes: [], heatedGal: 100, status: "too_small" });
    expect(r.expansionGal).toBeCloseTo(1.68, 1);
    expect(r.requiredGal).toBeCloseTo(3.9, 1);
    expect(r.requiredAsChargedGal).toBeCloseTo(5.7, 1);
    expect(r.problems.map((p) => p.problem)).toEqual(["charge_not_fill"]);
    expect(r.problems[0]?.message).toBe("ET-1 is charged to 40 psi (its library type's figure). The cold fill is 65 psi. Verify cold static pressure at the tank before matching the charge. Charged like that it would need 5.7 gal, and it is 5 gal.");
    // Charged to the water, the same tank is enough.
    expect(review(room(), { ...SAID, prechargePsi: 65 })).toMatchObject({ prechargeFrom: "call", status: "enough", problems: [] });
  });

  it("adds the drawn hot pipe and what isn't drawn", () => {
    const hot = room().ok({ type: "route_run", idPrefix: "hw", levelId: "L1", domain: "pipe", size: copper(2), system: DHW, from: { kind: "part", partId: "WH-1", connectorId: "hw" }, points: [{ x: 32 * FT - 100, y: 20 * FT }, { x: 132 * FT - 100, y: 20 * FT }] });
    const r = review(hot, { ...SAID, addedGal: 10 });
    // 2 in. type L copper is 1.985 in. inside: 0.1608 gal a foot. 100 ft and the riser.
    expect(r.pipes).toHaveLength(1);
    expect(r.pipes[0]!.gal).toBeGreaterThan(16.1);
    expect(r.pipes[0]!.gal).toBeLessThan(21);
    expect(r.heatedGal).toBeCloseTo(110 + r.pipes[0]!.gal, 6);
  });

  it("counts a disconnected hot branch only after it joins the heater, and watches that branch", () => {
    const hot = room().ok({ type: "route_run", idPrefix: "hw", levelId: "L1", domain: "pipe", size: copper(2), system: DHW, from: { kind: "part", partId: "WH-1", connectorId: "hw" }, points: [{ x: 32 * FT - 100, y: 20 * FT }, { x: 132 * FT - 100, y: 20 * FT }] });
    const before = review(hot).heatedGal!;
    hot.ok({ type: "route_run", idPrefix: "spare", levelId: "L1", domain: "pipe", size: copper(2), system: DHW, elevationMm: 8 * FT,
      points: [{ x: 70 * FT, y: 30 * FT }, { x: 70 * FT, y: 130 * FT }] });
    const block = () => {
      const spec = expansionTankSpec(hot.head, { subjectId: asElementId("ET-1"), options: SAID });
      if ("refused" in spec) throw new Error(spec.refused);
      return spec;
    };
    expect(review(hot).heatedGal).toBeCloseTo(before, 6);
    expect(block().reads).not.toContain("spare-s1");
    const main = Object.values(hot.head.elements).find((e) => e.kind === "run_segment" && e.id.startsWith("hw-") && Math.abs(e.start.x - e.end.x) > 90 * FT);
    hot.ok({ type: "connect_into", from: [{ elementId: "spare-s1", port: "start" }], into: main!.id, idPrefix: "tie" });
    expect(block().reads).toContain("spare-s1");
    // The 100 ft of 1.985 in ID copper alone adds 16.08 gal, plus the short tie-in.
    expect(review(hot).heatedGal).toBeGreaterThan(before + 16);
    expect(review(hot).heatedGal).toBeLessThan(before + 21);
  });

  it("counts a closed return through a pump on two return systems, once, but no unrelated pipe", () => {
    const r = room().ok({
      type: "route_run", idPrefix: "hw", levelId: "L1", domain: "pipe", size: copper(2), system: DHW,
      from: { kind: "part", partId: "WH-1", connectorId: "hw" },
      points: [{ x: 32 * FT - 100, y: 20 * FT }, { x: 132 * FT - 100, y: 20 * FT }],
    });
    const main = r.head.elements["hw-s2"];
    if (main?.kind !== "run_segment") throw new Error("expected the hot main");
    const z = main.start.z;
    const options = { ...SAID, prechargePsi: 65 };
    const before = review(r, options);
    expect(before.status).toBe("enough");
    const back = { id: "sys-return", kind: "domestic_hot_water_return", name: "Return" };
    r.part("RP-1", "recirc-pump", 12, 0, 560 / FT);
    r.ok({
      type: "route_run", idPrefix: "back", levelId: "L1", domain: "pipe", size: copper(2), system: back,
      from: { kind: "run_branch", segmentId: main.id }, to: { kind: "part", partId: "RP-1", connectorId: "in" },
      points: [
        { x: 120 * FT, y: 20 * FT, elevationMm: z }, { x: 120 * FT, y: 30 * FT, elevationMm: z },
        { x: 8 * FT, y: 30 * FT, elevationMm: z }, { x: 8 * FT, y: 0, elevationMm: z }, { x: 8 * FT, y: 0, elevationMm: 560 },
      ],
    });
    // The return already branches from the heater's hot supply, even before the pump discharge is connected.
    expect(review(r, options).heatedGal).toBeGreaterThan(before.heatedGal! + 24);
    r.ok({
      type: "route_run", idPrefix: "feed", levelId: "L1", domain: "pipe", size: copper(2), system: { ...back, id: "sys-feed", name: "After pump" },
      from: { kind: "part", partId: "RP-1", connectorId: "out" }, to: { kind: "part", partId: "WH-1", connectorId: "hwr" },
      points: [{ x: 20 * FT, y: 0, elevationMm: 560 }],
    });
    const loop = reviewHotWaterLoop(r.head, { heater: "WH-1" });
    expect(loop).toMatchObject({ loop: "complete", returnBranches: 1 });
    const full = review(r, options);
    // Type L copper, 1.985 in ID. Exclude the 8 in pump body and the 431 mm between the heater centre and its return tapping.
    const returnGal = (10 + 112 + 30 + 24 - 8 / 12 + (560 - z - 431) / FT) * 12 * Math.PI * (1.985 / 2) ** 2 / 231;
    expect(full.heatedGal).toBeCloseTo(before.heatedGal! + returnGal, 3);
    expect(full.pipes).toHaveLength(3);
    expect(full.status).toBe("too_small");
    for (const system of [back, { ...DHW, id: "other-hot" }]) {
      r.ok({
        type: "route_run", idPrefix: "unused-" + system.id, levelId: "L1", domain: "pipe", size: copper(2), system, elevationMm: 9 * FT,
        points: [{ x: 40 * FT, y: 88 * FT }, { x: 140 * FT, y: 88 * FT }],
      });
    }
    expect(review(r, options)).toEqual(full);
    const spec = expansionTankSpec(r.head, { subjectId: asElementId("ET-1"), options });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.reads).toEqual(expect.arrayContaining(["RP-1", "sys-return", "sys-feed", "back-s1", "back-s2", "back-s3", "back-s4"]));
    expect(spec.reads).not.toContain("unused-sys-return-s1");
    expect(spec.reads).not.toContain("other-hot");
  });

  it("explains a shortage at the actual charge even within the pressure tolerance", () => {
    const r = room();
    const options = { ...SAID, addedGal: 27, prechargePsi: 64 };
    const result = review(r, options);
    expect(result.requiredGal).toBeCloseTo(4.97, 2);
    expect(result.requiredAsChargedGal).toBeCloseTo(5.03, 2);
    expect(result.status).toBe("too_small");
    expect(result.problems).toMatchObject([{ problem: "charge_not_fill", message: expect.stringContaining("5.03 gal") }]);
    const spec = expansionTankSpec(r.head, { subjectId: asElementId("ET-1"), options });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.inputs.find((i) => i.key === "problems")).toMatchObject({ bind: { value: 1 }, basis: "see below" });
    const slight = review(r, { ...options, addedGal: 26.25 });
    expect(slight.requiredAsChargedGal).toBeGreaterThan(5);
    expect(slight.requiredAsChargedGal).toBeLessThan(5.005);
    expect(slight.problems[0]?.message).toContain("too small");
    expect(review(r, { ...options, addedGal: 0 })).toMatchObject({ status: "enough", problems: [] });
  });

  it.each([
    ["WH-1", "capacity_gal", 0, "heater_volume_missing"],
    ["WH-1", "capacity_gal", -40, "heater_volume_missing"],
    ["ET-1", "volume_gal", 0, "input_missing"],
    ["ET-1", "precharge_psi", -5, "charge_missing"],
    ["ET-1", "precharge_psi", "unknown", "charge_missing"],
  ] as const)("does not substitute type data for invalid %s %s = %s", (id, key, value, problem) => {
    const r = room();
    const part = r.head.elements[id];
    if (part?.kind !== "part") throw new Error(id);
    r.head = { ...r.head, elements: { ...r.head.elements, [id]: { ...part, values: { ...part.values, [key]: value } } } };
    expect(review(r)).toMatchObject({ requiredAsChargedGal: null, status: "not_known" });
    expect(found(r)).toContain(problem);
  });

  it("reads what the systems state, and names what nobody has", () => {
    const stated = room().ok({ type: "set_system_design", systemId: "sys-dcw", design: { pipe: { supplyPressurePsi: 60, waterTempF: 45 } } });
    expect(review(stated, {})).toMatchObject({ coldF: 45, fillPressurePsi: 60, hotF: null, maxPressurePsi: null, requiredGal: null, status: "not_known" });
    expect(review(stated, {}).problems.find((p) => p.problem === "input_missing")?.message).toBe("Can't check ET-1's volume yet: add the stored hot water temperature, the maximum system pressure.");
    const fallback = review(stated, { maxPressurePsi: 125, hotF: 140 });
    expect(fallback.notChecked.join(" ")).toContain("elevation and regulators");
    expect(fallback.problems[0]?.message).toContain("assumes a supply of 60 psi");
    // The call wins.
    expect(review(stated, SAID).notChecked.join(" ")).not.toContain("elevation and regulators");
    expect(review(stated, SAID)).toMatchObject({ coldF: 50, fillPressurePsi: 65 });
    expect(found(room(), { ...SAID, maxPressurePsi: 60 })).toContain("input_wrong");
  });

  it("finds a check valve between the tank and the heater, and not one beyond them", () => {
    // Both tees are on one pipe, 9 ft and 27 ft from the backflow preventer. A valve on it doesn't split it.
    const valveAt = (feet: number) => room().ok({ type: "place_run_accessory", accessoryId: "CV-1", segmentId: "cw-s1", atMm: feet * FT, family: "pipe.valve.check" });
    const cut = review(valveAt(18));
    expect(cut.problems[0]).toMatchObject({ problem: "cut_off", elementIds: ["ET-1", "WH-1"] });
    expect(cut.status).toBe("not_known");
    expect(found(valveAt(4))).toEqual(["charge_not_fill"]);
    expect(found(valveAt(32))).toEqual(["charge_not_fill"]);
    const ball = room().ok({ type: "place_run_accessory", accessoryId: "BV-1", segmentId: "cw-s1", atMm: 18 * FT, family: "pipe.valve.ball" });
    expect(found(ball)).toEqual(["charge_not_fill"]);
  });

  it("says when the tank is on nothing, on no heater, or shares its water", () => {
    expect(found(new Room().part("ET-1", "expansion-tank", 0, 0))).toEqual(["not_connected", "charge_not_fill"]);
    const alone = new Room().part("ET-1", "expansion-tank", 14, 10).ok({ type: "route_run", idPrefix: "cw", levelId: "L1", domain: "pipe", size: copper(2), elevationMm: 3 * FT, system: DCW, points: [{ x: 0, y: 6 * FT }, { x: 40 * FT, y: 6 * FT }] }).join("ET-1", "tank");
    expect(found(alone)).toEqual(["no_heater", "charge_not_fill"]);
    expect(found(room().part("ET-2", "expansion-tank", 24, 10).join("ET-2", "two"))).toContain("other_tanks");
    // A tankless heater stores nothing.
    expect(review(new Room().part("ET-1", "expansion-tank", 14, 10).part("WH-1", "water-heater-gas-tankless", 32, 0, 5)
      .ok({ type: "route_run", idPrefix: "cw", levelId: "L1", domain: "pipe", size: copper(2), elevationMm: 3 * FT, system: DCW, points: [{ x: 0, y: 6 * FT }, { x: 40 * FT, y: 6 * FT }] }).join("ET-1", "tank").join("WH-1", "heater")).heaters).toEqual([{ id: "WH-1", mark: "WH-1", storageGal: 0 }]);
  });

  it("prints as a block, in either unit system, and refuses what it can't read", () => {
    const r = room();
    const block = (options: Record<string, string | number | boolean>, subjectId = "ET-1", m = r.head) => expansionTankSpec(m, { subjectId: asElementId(subjectId), options });
    const spec = block(SAID);
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.sections?.map((s) => s.title)).toEqual(["Water that heats up", "To sort out"]);
    expect(spec.reads).toEqual(expect.arrayContaining(["ET-1", "WH-1", "RPZ-1", "sys-dcw", "builtin:plumbing-expansion-tank@1"]));
    const metric = block(SAID, "ET-1", { ...r.head, settings: { ...r.head.settings, unitSystem: "metric" } as ModelState["settings"] });
    if ("refused" in metric) throw new Error(metric.refused);
    expect(metric.inputs.find((i) => i.key === "tank")).toMatchObject({ unit: "L", bind: { value: 18.9 } });
    expect(metric.inputs.find((i) => i.key === "hot")).toMatchObject({ unit: "°C", bind: { value: 60 } });
    expect(JSON.stringify(metric.sections)).not.toMatch(/psi|gal|°F/);
    expect(block({ relief: 150 })).toMatchObject({ refused: expect.stringContaining("relief is not an option") });
    expect(block(SAID, "WH-1")).toEqual({ refused: "WH-1 is not an expansion tank in this read." });
    expect(reviewExpansionTank(r.head, { tank: "ET-1", coldF: 10 })).toMatchObject({ refused: expect.stringContaining("32 to 212") });
    expect(reviewExpansionTank(r.head, { tank: "ET-1" }, { holdsAll: (k: string) => k !== "run_fitting" } as never)).toMatchObject({ refused: expect.stringContaining("reads.kinds") });
  });
});

describe("tankAcceptance", () => {
  it("follows Boyle's law on either side of the fill pressure", () => {
    // Gauge pressures picked so the absolute ones are 60, 80 and 120 psi.
    const g = (absolute: number) => absolute - 14.696;
    expect(tankAcceptance(g(80), g(80), g(120))).toBeCloseTo(1 / 3, 9);
    expect(tankAcceptance(g(60), g(80), g(120))).toBeCloseTo(0.75 - 0.5, 9);
    expect(tankAcceptance(g(100), g(80), g(120))).toBeCloseTo(1 / 6, 9);
    expect(tankAcceptance(g(130), g(80), g(120))).toBe(0);
  });
  it("checks the absolute pressure factor independently of the water expansion table", () => {
    // Amtrol 9017-112 (03/19), p. 2. Its rounded expansion table uses 0.0179 at 150 °F,
    // giving 9.0 gal with a rounded factor of 2.1. The density calculation gives about 2.015%.
    const r = expansionTankCheck({ systemGal: 240, coldF: 40, hotF: 150, fillPsi: 60, maxPsi: 125, tankGal: 9 });
    if (r.kind !== "checked") throw new Error(r.message);
    expect(r.requiredGal / r.expansionGal).toBeCloseTo((125 + 14.7) / (125 - 60), 3);
    expect(r.expansionGal).toBeCloseTo(4.84, 2);
    expect(r.requiredGal).toBeCloseTo(10.39, 2);
    expect(r.ok).toBe(false);
  });

  it("never returns negative expansion or certifies invalid input", () => {
    const base = { systemGal: 100, coldF: 32, hotF: 38, fillPsi: 50, maxPsi: 125, tankGal: 2 };
    expect(expansionTankCheck(base)).toMatchObject({ kind: "checked", expansionGal: 0, requiredGal: 0 });
    for (const change of [{ coldF: 31 }, { hotF: 250 }, { fillPsi: -5 }, { prechargePsi: -5 }, { tankGal: 0 }, { systemGal: -10 }, { maxPsi: NaN }, { tankGal: Infinity }]) {
      expect(expansionTankCheck({ ...base, ...change }).kind).toBe("needs_input");
    }
  });

  it("leaves the check as it was when no charge is given", () => {
    const base = { systemGal: 50, coldF: 50, hotF: 140, fillPsi: 50, maxPsi: 125, tankGal: 2 };
    expect(expansionTankCheck({ ...base, prechargePsi: 50 })).toEqual(expansionTankCheck(base));
    expect(expansionTankCheck({ ...base, prechargePsi: 125 })).toMatchObject({ kind: "needs_input", message: expect.stringContaining("takes no water") });
  });
});
