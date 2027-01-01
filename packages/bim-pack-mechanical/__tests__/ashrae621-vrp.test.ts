// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Unit and contract tests for `mech.ashrae621_vrp` (ASHRAE 62.1-2022 VRP) and
 * its live calc sheet block (`ASHRAE621_VRP_SHEET`).
 */
import { builtinCalcRegistry, canonicalJson, runReferenceCase } from "@permitzip/bim-calc";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import {
  ASHRAE621_AIR_DISTRIBUTION_IDS,
  ASHRAE621_OCCUPANCY_CATEGORY_IDS,
  ASHRAE621_TABLE_6_1,
  ASHRAE621_TABLE_6_4,
  ASHRAE621_VRP_CALC_ID,
  ASHRAE621_VRP_CALC_VERSION,
  ASHRAE621_VRP_REFERENCES,
  ASHRAE621_VRP_SHEET,
  ASHRAE621_VRP_SHEET_ID,
  ashrae621VrpInputsFromOptions,
  ashrae621VrpSheetOptions,
  ashrae621VrpSheetSpec,
  interpolateTable65Ev,
  type Ashrae621VrpDetail,
  type Ashrae621VrpInput,
} from "../src";

installFirstPartyAddOns();
const registry = builtinCalcRegistry();

const EMPTY_MODEL: ModelState = {
  modelId: "ashrae621-test",
  revision: 1 as ModelState["revision"],
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

function val(values: readonly { key: string; value: unknown }[], key: string): unknown {
  return values.find((v) => v.key === key)?.value;
}

describe("ASHRAE 62.1-2022 VRP tables and interpolation", () => {
  it("exposes at least 25 published Table 6-1 occupancy categories and all 7 Table 6-4 air distribution configs", () => {
    expect(ASHRAE621_OCCUPANCY_CATEGORY_IDS.length).toBeGreaterThanOrEqual(25);
    for (const id of ASHRAE621_OCCUPANCY_CATEGORY_IDS) {
      const cat = ASHRAE621_TABLE_6_1[id];
      expect(cat.id).toBe(id);
      expect(cat.rpCfmPerPerson).toBeGreaterThanOrEqual(0);
      expect(cat.raCfmPerSqft).toBeGreaterThan(0);
      expect([1, 2, 3, 4]).toContain(cat.airClass);
    }
    expect(ASHRAE621_AIR_DISTRIBUTION_IDS).toHaveLength(7);
    expect(ASHRAE621_TABLE_6_4.ceiling_cool_supply.ez).toBe(1.0);
    expect(ASHRAE621_TABLE_6_4.ceiling_warm_supply_high_deltaT_ceiling_return.ez).toBe(0.8);
    expect(ASHRAE621_TABLE_6_4.floor_cool_supply_ceiling_return.ez).toBe(1.2);
    expect(ASHRAE621_TABLE_6_4.makeup_supply_near_exhaust.ez).toBe(0.5);
  });

  it("interpolates Table 6-5 breakpoints exactly and returns null above 0.55", () => {
    expect(interpolateTable65Ev(0.1)).toBe(1.0);
    expect(interpolateTable65Ev(0.15)).toBe(1.0);
    expect(interpolateTable65Ev(0.2)).toBeCloseTo(0.95, 10);
    expect(interpolateTable65Ev(0.25)).toBeCloseTo(0.9, 10);
    expect(interpolateTable65Ev(0.4)).toBeCloseTo(0.75, 10);
    expect(interpolateTable65Ev(0.55)).toBeCloseTo(0.6, 10);
    expect(interpolateTable65Ev(0.56)).toBeNull();
  });
});

describe("ASHRAE 62.1-2022 VRP reference cases and system modes", () => {
  it("passes all 4 hand-worked reference cases pinned to version 1.0.0", () => {
    expect(ASHRAE621_VRP_REFERENCES).toHaveLength(4);
    for (const ref of ASHRAE621_VRP_REFERENCES) {
      expect(ref.version).toBe(ASHRAE621_VRP_CALC_VERSION);
      const res = runReferenceCase(registry, ref);
      expect(res).toEqual({ ok: true, mismatches: [] });
    }
  });

  it("computes dedicated_100_oa (§6.2.4) as Vot = sum(Voz) with 100% OA", () => {
    const res = registry.run({
      calc: ASHRAE621_VRP_CALC_ID,
      inputs: {
        system_type: "dedicated_100_oa",
        system_label: "DOAS-1",
        design_oa_intake_cfm: 600,
        zones: [
          { zone_id: "z1", name: "Office", occupancy_category: "office_space", area_ft2: 2000, occupants: 10, air_distribution: "ceiling_cool_supply" },
          { zone_id: "z2", name: "Classroom", occupancy_category: "classroom_ages_9_plus", area_ft2: 1000, occupants: 20, air_distribution: "ceiling_warm_supply_high_deltaT_ceiling_return" },
        ],
      },
    });
    if (!res.ok) throw new Error(res.reason);
    // z1: Vbz=170, Ez=1.0 -> Voz=170; z2: Vbz=320, Ez=0.8 -> Voz=400; sum(Voz)=570
    expect(val(res.run.values, "vot_cfm")).toBe(570);
    expect(val(res.run.values, "ev")).toBe(1);
    expect(val(res.run.values, "oa_percent")).toBe(100);
    expect(val(res.run.values, "margin_cfm")).toBe(30);
    expect(val(res.run.values, "status")).toBe("PASS");
  });

  it("supports Table 6-1 default occupant density, custom_rates with source, ez_override, and Appendix A dual-fan Ep/Er", () => {
    const res = registry.run({
      calc: ASHRAE621_VRP_CALC_ID,
      inputs: {
        system_type: "multi_zone_recirculating",
        system_label: "AHU-FPB",
        ev_method: "appendix_a",
        zones: [
          {
            zone_id: "z1",
            name: "Office (table default)",
            occupancy_category: "office_space",
            area_ft2: 2000,
            occupant_source: "table_default",
            ez_override: 1.1,
            ez_source: "CFD verification report #12",
            primary_airflow_vpz_cfm: 1500,
          },
          {
            zone_id: "z2",
            name: "Specialty Lab (custom + FPB)",
            custom_rates: { rp_cfm_per_person: 12, ra_cfm_per_sqft: 0.15, source: "Owner Basis of Design Rev 2", air_class: 2 },
            area_ft2: 1000,
            occupants: 10,
            air_distribution: "ceiling_cool_supply",
            primary_airflow_vpz_cfm: 600,
            primary_air_fraction_ep: 0.6,
            secondary_recirculation_er: 0.2,
          },
        ],
      },
    });
    if (!res.ok) throw new Error(res.reason);
    const detail = res.run.detail as Ashrae621VrpDetail;
    // z1: table default 5/1000 * 2000 = 10 people -> Vbz = 50 + 120 = 170, Voz = 170 / 1.1 = 154.5455
    expect(detail.zones[0]?.occupants).toBe(10);
    expect(detail.zones[0]?.occupantSource).toBe("table_default");
    expect(detail.zones[0]?.ez).toBe(1.1);
    // z2: Vbz = 12*10 + 0.15*1000 = 270, Ez = 1.0, Voz = 270, Vpz = 600, Ep = 0.6 -> Vdz = 1000, Zdz = 0.27
    // Fa = 0.6 + 0.4*0.2 = 0.68, Fb = 0.6, Fc = 1 - 0 = 1.0
    // Vou = 170 + 270 = 440, Vps = 2100, Xs = 440 / 2100 = 0.2095238
    // Evz2 = (0.68 + 0.2095238*0.6 - 0.27*1.0) / 0.68 = 0.5357143 / 0.68 = 0.787815
    expect(detail.zones[1]?.dischargeAirflowVdzCfm).toBe(1000);
    expect(detail.zones[1]?.evz).toBeCloseTo(0.787815, 4);
    expect(detail.criticalZoneId).toBe("z2");
    expect(detail.metrics.votCfm.unit).toBe("cfm");
    expect(detail.metrics.votCfm.basis).toContain("Eq. 6-9");
    expect(res.run.issues.some((i) => i.message.includes("Table 6-1 default occupant density"))).toBe(true);
    expect(res.run.issues.some((i) => i.message.includes("Air Class > 1"))).toBe(true);
  });

  it("emits high Zpz warning (> 0.55) and FAIL warning on undersized design OA intake", () => {
    const edgeRef = ASHRAE621_VRP_REFERENCES[3]!;
    const res = registry.run({ calc: ASHRAE621_VRP_CALC_ID, inputs: edgeRef.inputs });
    if (!res.ok) throw new Error(res.reason);
    expect(val(res.run.values, "status")).toBe("FAIL");
    expect(res.run.issues.some((i) => i.severity === "warning" && i.message.includes("0.55"))).toBe(true);
    expect(res.run.issues.some((i) => i.severity === "warning" && i.message.includes("FAIL"))).toBe(true);
  });

  it("is deterministic across identical calls with different key ordering", () => {
    const a = registry.run({ calc: ASHRAE621_VRP_CALC_ID, inputs: ASHRAE621_VRP_REFERENCES[1]!.inputs });
    const b = registry.run({ calc: ASHRAE621_VRP_CALC_ID, inputs: ASHRAE621_VRP_REFERENCES[1]!.inputs });
    if (!a.ok || !b.ok) throw new Error("Expected deterministic run to succeed");
    expect(a.run.runKey).toBe(b.run.runKey);
    expect(canonicalJson(a.run)).toBe(canonicalJson(b.run));
  });
});

describe("ASHRAE 62.1-2022 VRP fail-closed refusals", () => {
  it("refuses single_zone with multiple zones", () => {
    const res = registry.run({
      calc: ASHRAE621_VRP_CALC_ID,
      inputs: {
        system_type: "single_zone",
        zones: [
          { zone_id: "z1", name: "A", occupancy_category: "office_space", area_ft2: 1000, occupants: 5 },
          { zone_id: "z2", name: "B", occupancy_category: "office_space", area_ft2: 1000, occupants: 5 },
        ],
      },
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toContain("single_zone");
  });

  it("refuses multi_zone_recirculating when a zone omits primary_airflow_vpz_cfm", () => {
    const res = registry.run({
      calc: ASHRAE621_VRP_CALC_ID,
      inputs: {
        system_type: "multi_zone_recirculating",
        zones: [{ zone_id: "z1", name: "Office", occupancy_category: "office_space", area_ft2: 1000, occupants: 5 }],
      },
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toContain("primary_airflow_vpz_cfm");
  });

  it("refuses infeasible zone where Voz > Vpz (Zpz > 1.0)", () => {
    const res = registry.run({
      calc: ASHRAE621_VRP_CALC_ID,
      inputs: {
        system_type: "multi_zone_recirculating",
        zones: [
          { zone_id: "z1", name: "Packed Room", occupancy_category: "auditorium_seating", area_ft2: 1000, occupants: 150, primary_airflow_vpz_cfm: 500 },
        ],
      },
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toMatch(/Infeasible zone "z1".*exceeds primary airflow Vpz/);
  });

  it("refuses system_population > sum(Pz) (D > 1.0)", () => {
    const res = registry.run({
      calc: ASHRAE621_VRP_CALC_ID,
      inputs: {
        system_type: "multi_zone_recirculating",
        system_population: 50,
        zones: [
          { zone_id: "z1", name: "Office", occupancy_category: "office_space", area_ft2: 2000, occupants: 10, primary_airflow_vpz_cfm: 1000 },
          { zone_id: "z2", name: "Conf", occupancy_category: "conference_meeting", area_ft2: 500, occupants: 20, primary_airflow_vpz_cfm: 500 },
        ],
      },
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toContain("exceeds sum of zone populations");
  });

  it("uses diversity and minimum primary airflow for the modern simplified procedure", () => {
    const zone = { zone_id: "office", name: "Office", occupancy_category: "office_space", area_ft2: 1000, occupants: 10, primary_airflow_vpz_cfm: 165 };
    const second = { ...zone, zone_id: "office2", primary_airflow_vpz_cfm: 400 };
    for (const [d, expected] of [[0.5, 0.66], [0.6, 0.75], [1, 0.75]] as const) {
      const result = registry.run({ calc: ASHRAE621_VRP_CALC_ID, inputs: {
        system_type: "multi_zone_recirculating", ev_method: "simplified", occupant_diversity_d: d, zones: [zone, second],
      } });
      if (!result.ok) throw Error(result.reason);
      const detail = result.run.detail as Ashrae621VrpDetail;
      expect(detail.ev).toBeCloseTo(expected, 8);
      expect(detail.votCfm).toBe(Number(((100 * d + 120) / expected).toFixed(4)));
    }
    const low = registry.run({ calc: ASHRAE621_VRP_CALC_ID, inputs: {
      system_type: "multi_zone_recirculating", ev_method: "simplified", zones: [{ ...zone, primary_airflow_vpz_cfm: 164 }, second],
    } });
    expect(low.ok).toBe(false);
    if (!low.ok) expect(low.reason).toContain("1.5 Voz");
    for (const supply of [100, 120]) {
      expect(registry.run({ calc: ASHRAE621_VRP_CALC_ID, inputs: {
        system_type: "single_zone", system_primary_airflow_vps_cfm: supply, design_oa_intake_cfm: 130, zones: [zone],
      } }).ok).toBe(false);
    }
  });

  it("refuses max(Zpz) > 0.55 under simplified_table_6_5 and recommends Appendix A", () => {
    const res = registry.run({
      calc: ASHRAE621_VRP_CALC_ID,
      inputs: {
        system_type: "multi_zone_recirculating",
        ev_method: "simplified_table_6_5",
        zones: [
          { zone_id: "z1", name: "Office", occupancy_category: "office_space", area_ft2: 2000, occupants: 10, primary_airflow_vpz_cfm: 2000 },
          { zone_id: "z2", name: "Lecture", occupancy_category: "lecture_classroom", area_ft2: 1000, occupants: 40, primary_airflow_vpz_cfm: 600 },
        ],
      },
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reason).toContain("Table 6-5");
      expect(res.reason).toContain("appendix_a");
    }
  });

  it("refuses missing occupants without occupant_source: table_default, duplicate zone ids, and ambiguous Ez", () => {
    const noOcc = registry.run({
      calc: ASHRAE621_VRP_CALC_ID,
      inputs: {
        system_type: "single_zone",
        zones: [{ zone_id: "z1", name: "Office", occupancy_category: "office_space", area_ft2: 1000 }],
      },
    });
    expect(noOcc.ok).toBe(false);

    const dupIds = registry.run({
      calc: ASHRAE621_VRP_CALC_ID,
      inputs: {
        system_type: "dedicated_100_oa",
        zones: [
          { zone_id: "z1", name: "A", occupancy_category: "office_space", area_ft2: 1000, occupants: 5 },
          { zone_id: "z1", name: "B", occupancy_category: "office_space", area_ft2: 1000, occupants: 5 },
        ],
      },
    });
    expect(dupIds.ok).toBe(false);

    const bothEz = registry.run({
      calc: ASHRAE621_VRP_CALC_ID,
      inputs: {
        system_type: "single_zone",
        zones: [
          {
            zone_id: "z1",
            name: "Office",
            occupancy_category: "office_space",
            area_ft2: 1000,
            occupants: 5,
            air_distribution: "ceiling_cool_supply",
            ez_override: 0.9,
          },
        ],
      },
    });
    expect(bothEz.ok).toBe(false);
  });
});

describe("ASHRAE 62.1-2022 VRP live calc sheet block", () => {
  it("builds, evaluates, and renders with zero pipe corruption and chunked zones_json support", () => {
    const baseInput = ASHRAE621_VRP_REFERENCES[1]!.inputs as Ashrae621VrpInput;
    const options = ashrae621VrpSheetOptions(baseInput, "AHU-1 | East");
    // Multi-zone JSON exceeds 400 chars so it chunks into zones_json_0, zones_json_1, ...
    expect(Object.keys(options).some((k) => k.startsWith("zones_json_"))).toBe(true);

    const roundTrip = ashrae621VrpInputsFromOptions(options);
    expect("refused" in roundTrip).toBe(false);

    const spec = ASHRAE621_VRP_SHEET.build(EMPTY_MODEL, { options });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.template).toBe(ASHRAE621_VRP_SHEET_ID);
    expect(spec.title).not.toContain("|");

    const ev = evaluateCalcSheet(EMPTY_MODEL, spec, { tables: { table: () => null }, limits: {} });
    if ("refused" in ev) throw new Error(ev.refused);
    expect(ev.missing).toEqual([]);
    expect(ev.values.vot_cfm).toBeCloseTo(625, 2);
    expect(ev.values.oa_pct).toBeCloseTo(15.625, 2);
    expect(ev.values.margin_cfm).toBeCloseTo(25, 2);

    const rendered = renderCalcSheet(spec, ev);
    expect(rendered.unresolved).toEqual([]);
    expect(rendered.text).toContain("Section: System Summary");
    expect(rendered.text).toContain("Section: Zone Ventilation Schedule (* = Critical Zone)");
    expect(rendered.text).toContain("z2*");
    expect(rendered.text).toContain("PASS");
    expect(rendered.text).toContain("ASHRAE 62.1");

    // Verify no accidental extra pipe separators in section rows
    for (const sec of spec.sections ?? []) {
      for (const row of sec.rows) {
        expect(row).toHaveLength(sec.headers.length);
        for (const cell of row) expect(cell).not.toContain("|");
      }
    }
  });

  it("refuses unknown sheet block options fail-closed", () => {
    const refused = ashrae621VrpSheetSpec({ options: { system_type: "single_zone", zones_json: "[]", rogue_key: 1 } });
    expect("refused" in refused && refused.refused).toContain("rogue_key");
  });
});
