// SPDX-License-Identifier: Apache-2.0

import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { asElementId, type ModelState } from "@permitzip/bim-kernel";
import {
  compileModelToEpJson,
  evaluateAnalyticalDesignDaySpaces,
  extractThermalEnvelopeAndAssumptions,
  GAIN_KIND_SCHEDULE_PARAM,
  GAIN_SCHEDULE_PARAM,
  GAINS_ALWAYS_ON,
  LIGHT_MOUNTINGS,
  personSensibleW,
  resolveRoomGainInputs,
  roomGainSchedulesByKind,
  SPACE_GAIN_PARAM,
} from "@permitzip/bim-pack-thermal";

type Values = Readonly<Record<string, string | number>>;
type Objects = Record<string, Record<string, Record<string, unknown>>>;

describe("what people, lights and equipment give off", () => {
  it("comes from the room, then its use, then a general default, and says which", () => {
    const none = resolveRoomGainInputs(undefined, undefined);
    expect(none.people).toMatchObject({ activity: "light_work", heatW: { value: 120, source: "default", unverified: true }, sensibleFraction: { value: null }, radiantFraction: { value: 0.3, unverified: false } });
    expect(none.lighting).toMatchObject({ mounting: null, returnFraction: { value: 0 }, radiantFraction: { value: 0.42, source: "default", unverified: true }, visibleFraction: { value: 0.18 }, convectiveFraction: 0.4 });
    expect(none.equipment).toMatchObject({ radiantFraction: { value: 0.3, source: "default", unverified: true }, latentFraction: { value: 0 }, ventedFraction: { value: 0 }, convectiveFraction: 0.7 });

    const office = resolveRoomGainInputs({}, "office_space");
    expect([office.people.heatW, office.equipment.radiantFraction]).toMatchObject([{ value: 120, source: "space_use", unverified: false }, { value: 0.5, source: "space_use", unverified: false }]);
    expect(resolveRoomGainInputs({}, "gym_play_area").people).toMatchObject({ activity: "exercise", heatW: { value: 369, unverified: true } });
    expect(resolveRoomGainInputs({}, "kitchen_cooking").equipment).toMatchObject({ radiantFraction: { value: 0.3 }, latentFraction: { value: 0.25 }, ventedFraction: { value: 0 }, convectiveFraction: 0.45 });

    const own = resolveRoomGainInputs({ [SPACE_GAIN_PARAM.peopleHeatW]: 95, [SPACE_GAIN_PARAM.peopleSensiblePct]: 60 }, "gym_play_area").people;
    expect(own).toMatchObject({ activity: null, heatW: { value: 95, source: "authored", unverified: false }, sensibleFraction: { value: 0.6, source: "authored" } });
  });

  it("splits lights by their mounting, and every split adds to one", () => {
    for (const mounting of Object.keys(LIGHT_MOUNTINGS)) {
      const { lighting } = resolveRoomGainInputs({ [SPACE_GAIN_PARAM.lightMounting]: mounting }, undefined);
      const parts = [lighting.returnFraction.value, lighting.radiantFraction.value, lighting.visibleFraction.value, lighting.convectiveFraction];
      expect(parts.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 6);
      expect(lighting.radiantFraction).toMatchObject({ source: "authored", unverified: false });
    }
    // Shares nobody stated keep their proportions in what the stated one leaves.
    expect(resolveRoomGainInputs({ [SPACE_GAIN_PARAM.lightingToReturnPct]: 30 }, undefined).lighting).toMatchObject({ returnFraction: { value: 0.3 }, radiantFraction: { value: 0.294 }, visibleFraction: { value: 0.126 }, convectiveFraction: 0.28 });
    expect(resolveRoomGainInputs({ [SPACE_GAIN_PARAM.equipmentVentedPct]: 20 }, "kitchen_cooking").equipment).toMatchObject({ ventedFraction: { value: 0.2 }, latentFraction: { value: 0.2 }, radiantFraction: { value: 0.24 }, convectiveFraction: 0.36 });
    expect(resolveRoomGainInputs({ [SPACE_GAIN_PARAM.equipmentVentedPct]: 100 }, "office_space").equipment).toMatchObject({ ventedFraction: { value: 1 }, radiantFraction: { value: 0 }, convectiveFraction: 0 });
  });

  it("names a stated value it can't use and keeps the default", () => {
    const bad = resolveRoomGainInputs({
      [SPACE_GAIN_PARAM.peopleActivity]: "sprinting", [SPACE_GAIN_PARAM.peopleHeatW]: 0, [SPACE_GAIN_PARAM.peopleSensiblePct]: 140,
      [SPACE_GAIN_PARAM.lightingRadiantPct]: 80, [SPACE_GAIN_PARAM.lightingVisiblePct]: 40,
      [SPACE_GAIN_PARAM.equipmentLatentPct]: 60, [SPACE_GAIN_PARAM.equipmentVentedPct]: 60,
    }, "office_space");
    expect(bad.problems).toHaveLength(5);
    expect({ ...bad, problems: [] }).toEqual(resolveRoomGainInputs({}, "office_space"));
  });

  it("gives off less sensible heat in a warmer room, by EnergyPlus's own correlation", () => {
    // Engineering Reference 26.1, equation 17.5, worked by hand at 120 W and 24 °C.
    expect(personSensibleW(120, 24)).toBeCloseTo(69.53, 2);
    expect(personSensibleW(120, 20)).toBeGreaterThan(personSensibleW(120, 27));
    expect(personSensibleW(120, 24, 0.5)).toBe(60);
    expect(personSensibleW(120, 60)).toBe(0);
  });
});

describe("the same inputs in EnergyPlus, the quick estimate and the report", () => {
  const base = createShowcaseDemoModel();
  const OFFICE = "sp-104";
  const withValues = (values: Values): ModelState => {
    const el = base.elements[asElementId(OFFICE)]!;
    if (el.kind !== "space") throw new Error("expected a room");
    return { ...base, elements: { ...base.elements, [el.id]: { ...el, values: { ...el.values, ...values } } } } as ModelState;
  };
  const stated = withValues({
    [SPACE_GAIN_PARAM.peopleHeatW]: 95, [SPACE_GAIN_PARAM.lightMounting]: "recessed_lens",
    [SPACE_GAIN_PARAM.equipmentLatentPct]: 20, [SPACE_GAIN_PARAM.equipmentVentedPct]: 30, [SPACE_GAIN_PARAM.equipmentRadiantPct]: 25,
    [GAIN_KIND_SCHEDULE_PARAM.equipment]: GAINS_ALWAYS_ON,
  });

  it("writes the room's own heat, splits and hours to the EnergyPlus objects", () => {
    const doc = compileModelToEpJson(stated).epJson as unknown as Objects;
    const own = (type: string) => Object.entries(doc[type]!).find(([name]) => name.endsWith(`_${OFFICE}`))![1];
    expect(own("People")).toMatchObject({ activity_level_schedule_name: "Activity_95W", sensible_heat_fraction: "Autocalculate", fraction_radiant: 0.3, number_of_people_schedule_name: "InternalGains_occ_showcase_office" });
    expect(doc["Schedule:Constant"]!.Activity_95W).toEqual({ schedule_type_limits_name: "ActivityLevel", hourly_value: 95 });
    expect(own("Lights")).toMatchObject({ return_air_fraction: 0.56, fraction_radiant: 0.12, fraction_visible: 0.2, schedule_name: "InternalGains_occ_showcase_office" });
    expect(own("ElectricEquipment")).toMatchObject({ fraction_latent: 0.2, fraction_lost: 0.3, fraction_radiant: 0.25, schedule_name: "InternalGains_DesignDay" });
  });

  it("counts them in the quick estimate, latent apart and the vented share left out", () => {
    const solve = (model: ModelState) => evaluateAnalyticalDesignDaySpaces({ model, allowedSpaceIds: new Set([OFFICE]) }).spaces[0]!;
    const [before, after] = [solve(withValues({ [GAIN_KIND_SCHEDULE_PARAM.equipment]: GAINS_ALWAYS_ON })), solve(stated)];
    const at = (r: typeof before) => r.coolingHours!.find((h) => h.conditionId === before.coolingHours![0]!.conditionId && h.hour === 12)!;
    const room = base.elements[asElementId(OFFICE)]!;
    if (room.kind !== "space") throw new Error("expected a room");
    const equipmentW = after.components.equipmentW / 0.7;
    const people = extractThermalEnvelopeAndAssumptions(stated).spaceAssumptions.find((r) => r.spaceId === OFFICE)!;
    const persons = people.occupants;
    const setpointC = ((people.coolingSetpointF - 32) * 5) / 9;
    const [sensible120, sensible95] = [personSensibleW(120, setpointC), personSensibleW(95, setpointC)];
    expect(before.components.equipmentW).toBeCloseTo(equipmentW, 0);
    expect(at(before).roomSensibleW - at(after).roomSensibleW).toBeCloseTo(equipmentW * 0.5 + persons * (sensible120 - sensible95), 0);
    expect(at(after).roomLatentW - at(before).roomLatentW).toBeCloseTo(equipmentW * 0.2 - persons * (120 - sensible120 - (95 - sensible95)), 0);
  });

  it("reports each input with its source, and the hours of each of the three", () => {
    const row = extractThermalEnvelopeAndAssumptions(stated).spaceAssumptions.find((r) => r.spaceId === OFFICE)!;
    expect(row.gains.people).toMatchObject({ activity: null, heatW: { value: 95, source: "authored" }, hours: { source: "unit" } });
    expect(row.gains.lighting).toMatchObject({ mounting: "recessed_lens", hours: { source: "unit" } });
    expect(row.gains.equipment).toMatchObject({ ventedFraction: { value: 0.3, source: "authored" }, hours: { source: "room", coolingDay: "All day" } });
  });

  it("warns with the room's name when a stated value can't be used", () => {
    const { warnings } = compileModelToEpJson(withValues({ [SPACE_GAIN_PARAM.lightMounting]: "on_a_string" }));
    expect(warnings.filter((w) => w.includes("104") && w.includes("on_a_string"))).toHaveLength(1);
  });

  it("lets one kind have its own hours, then the room's shared ones, then the unit's", () => {
    const id = asElementId(OFFICE);
    const key = (model: ModelState) => {
      const g = roomGainSchedulesByKind(model);
      return [g.people, g.lighting, g.equipment].map((k) => k.bySpace.get(id)?.key ?? (k.stated.has(id) ? GAINS_ALWAYS_ON : null));
    };
    expect(key(base)).toEqual(Array(3).fill("occ_showcase_office"));
    expect(key(withValues({ [GAIN_SCHEDULE_PARAM]: "occ_showcase_datacenter_24x7", [GAIN_KIND_SCHEDULE_PARAM.people]: "occ_showcase_office" }))).toEqual(["occ_showcase_office", "occ_showcase_datacenter_24x7", "occ_showcase_datacenter_24x7"]);
    const typo = roomGainSchedulesByKind(withValues({ [GAIN_KIND_SCHEDULE_PARAM.lighting]: "night_shift" }));
    expect(typo.warnings.filter((w) => w.includes("night_shift"))).toEqual([expect.stringContaining("so its lights run all day")]);
  });
});
