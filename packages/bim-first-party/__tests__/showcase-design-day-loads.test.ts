/**
 * @jest-environment node
 *
 * Sheet M-301: the loads and airflows of the rooms RTU-1 serves are the
 * design-day calculation's own output for the model, saved the way any run
 * saves them, with no assumption about which equipment treats outdoor air.
 */
import { elementsOfKind, renderFieldBlock, siteOf } from "@permitzip/bim-kernel";
import { evaluateAnalyticalDesignDaySpaces, savedAirflowBasis, savedAirflowIsOutOfDate } from "@permitzip/bim-pack-thermal";
import { convert } from "@permitzip/bim-units";
import { createShowcaseDemoModel } from "../src/seed";
import { SHOWCASE_LOAD_ROOMS } from "../src/seed/showcase-design-day-loads";

describe("Showcase M-301: design-day loads worked from the model", () => {
  const model = createShowcaseDemoModel("showcase-design-day-loads");
  const saved = elementsOfKind(model.elements, "load_point").filter((lp) => lp.id.startsWith("lp-thermal-"));
  const block = (id: string): string => {
    const item = model.elements[id];
    if (item?.kind !== "drawing_item" || !item.block) throw new Error(`Missing ${id}`);
    return renderFieldBlock(model, item.block).text;
  };

  it("uses Richmond 2021 station 724010, with the coincident dry bulb on the humid day", () => {
    const site = siteOf(model);
    expect(site.climate?.source).toContain("ASHRAE 2021, WMO 724010 (1994-2019)");
    expect(site.designConditions?.find((c) => c.basis === "peak_enthalpy")).toMatchObject({
      enthalpyKJPerKg: 79.8, dryBulbC: 31.9, dailyRangeC: 10.3, month: 7,
    });
  });

  it("saves each room's calculated airflow with how it was sized", () => {
    const solved = evaluateAnalyticalDesignDaySpaces({ model, allowedSpaceIds: new Set(SHOWCASE_LOAD_ROOMS) }).spaces;
    expect(saved).toHaveLength(SHOWCASE_LOAD_ROOMS.length);
    for (const room of solved) {
      const lp = saved.find((l) => l.anchor?.kind === "space" && l.anchor.id === room.spaceId);
      if (!lp) throw new Error(`no saved load for ${room.spaceId}`);
      expect(lp.values.cfm).toBeCloseTo(convert(room.supplyAirflowM3PerS, "m3/s", "cfm"), 1);
      expect(savedAirflowIsOutOfDate(lp)).toBe(false);
      expect(savedAirflowBasis(lp)?.coolingSupplyDeltaTC).toBeCloseTo(11.1, 5);
    }
  });

  it("uses the unit serving the seven loaded rooms and withholds a verdict at excess airflow", () => {
    const coil = block("blk-m301-psych");
    // By hand, from the 2,244 CFM of the earlier 73 W of sensible heat a person. A person now gives the room 70.0 W at
    // 75 °F (120 W, EnergyPlus Engineering Reference eq. 17.5), and 68.6 W in 201 (seated and quiet, 108 W).
    // 201: 18.9 × 4.4 = 83 W less. The other six, 18.08 people at their peak hours × 3 = 54 W less.
    // 137 W = 467 Btu/h, over 1.05 × 20 °F = 22 CFM less: 2,222 CFM.
    // Design people, whole and rounded up: 102 and 202 −0.63 each, 103 and 203 +0.76 each, 105 +0.66, 201 +0.10.
    // 0.92 × 70.0 + 0.10 × 68.6 = 71 W = 244 Btu/h, over 21 = 12 CFM more: 2,234 CFM.
    // The roof's eave, 762 mm deep and 610 mm above the head of 201's south window, shades that window at the 3 PM peak:
    // the sun is 47.7° up and its shadow drops past the 1,676 mm window. Direct sun there is 102 W/m² × 4.09 m² × SHGC 0.34 =
    // 142 W. The room's sensible peak moves on to 4 PM, 140 W lower = 476 Btu/h, over 21 = 23 CFM less.
    // The eave over the west window drops its shadow short of the glass.
    // Including sun through the full exterior curtain glass changes only 103 (net of
    // its door) and 104 (south and east), adding 850 CFM at their sensible peaks: 2,234 − 23 + 850 = 3,061 CFM.
    // D-107 adds solar gain to 103 at noon. Its 1.067 × 2.438 m of glass at SHGC 0.34
    // admits about 410 W/m² × 2.601 m² × 0.34 = 363 W. At 20 °F supply difference
    // that adds 59 CFM to the sum of the room peaks, independent of outdoor air.
    expect(coil).toContain("RTU-1 Room sum / Scheduled | 3,120 / 2,000 | CFM");
    // 303 CFM uncorrected outdoor air / 3,120 supply gives Xs ≈ 0.097. With the
    // conference room fraction 0.1985, Ev ≈ 0.899. 303 / 0.899 ≈ 337 CFM
    // using rounded inputs. The sheet rounds only after applying the efficiency.
    expect(coil).toContain("Vot / Scheduled OA | 338 / 400 | CFM");
    expect(coil).toContain("room airflow exceeds RTU-1 scheduled supply");
    expect(coil).toContain("HYPOTHETICAL COIL • RETURN + RAW OUTDOOR AIR • NO RECOVERY");
    expect(coil).toContain("400 CFM OA only • Do not add to coil");
    expect(coil).not.toMatch(/Data Hall|PASS:|FAIL:|MEETS|Cooling Capacity Check/);
    const loads = block("blk-m301-loads");
    expect(loads).toContain("Cooling totals and intensity cover 7 of 20 rooms with saved loads (2,142 ft²)");
  });

  it("prints what the airflow assumes and no out-of-date mark", () => {
    const loads = block("blk-m301-loads");
    expect(loads).toContain("Assumes supply air 20 °F below the room in cooling and 34 °F above it in heating");
    expect(loads).not.toContain("out of date");
    expect(loads).toContain("Verify outdoor air delivery and treatment");
    expect(loads).not.toMatch(/on the coil/i);
    expect(block("blk-m301-psych")).not.toContain("out of date");
    const note = model.elements["note-m301-basis"];
    if (note?.kind !== "drawing_item") throw new Error("Missing the M-301 basis note");
    // 201 by hand: 19 people × 108 W = 2,052 W, with the 2,485 W of sun, lights, plug, envelope and infiltration: 4.54 kW.
    expect(JSON.stringify(note.note?.paragraphs)).toContain("COMBINED PEAK: 4.54 KW ROOM + 1.95 KW OUTDOOR AIR (118 CFM)");
    expect(JSON.stringify(note.note?.paragraphs)).not.toMatch(/at the coil/i);
    expect(JSON.stringify(note.note?.paragraphs)).toMatch(/201 CONFERENCE COOLING AIRFLOW: ROOM SENSIBLE [\d,]+ BTU\/H ÷ \(1\.05 × 20°F\) = \d+ CFM WITH 55°F SUPPLY AIR, OR \d+ CFM WITH 60°F/);
  });

  it("shows the simultaneous room peak without selecting equipment from an unverified outdoor air path", () => {
    const coil = block("blk-m301-psych");
    expect(coil).toMatch(/CAN'T CHECK: RTU-1: .*outdoor air/i);
    expect(coil).not.toMatch(/PASS:|FAIL:|Coil Total Load/);
    const peak = Number(coil.match(/Rooms at one hour \| ([\d,]+)/)?.[1]?.replaceAll(",", ""));
    const solved = evaluateAnalyticalDesignDaySpaces({ model, allowedSpaceIds: new Set(SHOWCASE_LOAD_ROOMS) }).spaces;
    // Compare all seven rooms at the same hour, even though the schedule starts from the L1 zone.
    const hourly = new Map<string, number>();
    for (const room of solved) {
      for (const h of room.coolingHours) {
        const key = h.conditionId + "/" + h.hour;
        hourly.set(key, (hourly.get(key) ?? 0) + h.roomSensibleW + h.roomLatentW);
      }
    }
    expect(peak).toBe(Math.round(convert(Math.max(...hourly.values()), "W", "Btu/h")));
    expect(block("blk-m301-loads")).toContain("SUM OF ROOM PEAKS");
  });
});
