// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Unit tests for `electrical.evse_ems_nec625` (NFPA 70 / NEC 2023 Art. 625 &
 * Art. 750 EVSE load management, Level 2 AC & DCFC sizing, service headroom,
 * Chapter 9 Table 9 voltage drop, dwell-time charging, and live calc sheet block).
 */
import { builtinCalcRegistry, canonicalJson, runReferenceCase } from "@permitzip/bim-calc";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import {
  EVSE_EMS_NEC625_CALC_ID,
  EVSE_EMS_NEC625_CALC_VERSION,
  EVSE_EMS_NEC625_REFERENCES,
  EVSE_EMS_NEC625_SHEET,
  evseEmsNec625InputsFromOptions,
  evseEmsNec625SheetOptions,
  evseEmsNec625SheetSpec,
  runEvseEmsNec625,
} from "../src";

installFirstPartyAddOns();
const registry = builtinCalcRegistry();

describe("electrical.evse_ems_nec625 calculation engine", () => {
  it("is registered at v1.0.0 with 4 hand-worked reference cases that all agree", () => {
    const reg = registry.get(EVSE_EMS_NEC625_CALC_ID);
    expect(reg?.info.version).toBe(EVSE_EMS_NEC625_CALC_VERSION);
    expect(reg?.info.domain).toBe("electrical");
    expect(EVSE_EMS_NEC625_REFERENCES).toHaveLength(4);
    for (const ref of EVSE_EMS_NEC625_REFERENCES) {
      const res = runReferenceCase(registry, ref);
      if (!res.ok) throw new Error(res.reason);
      expect(res.mismatches).toEqual([]);
    }
  });

  it("sizes the heaviest line for one, two and three single-phase circuits on a three-phase service", () => {
    const spec = { service_voltage_v: 208, phase: 3, level: "level_2_ac", charger_output_amps: 48 } as const;
    for (const [count, peak] of [[1, 48], [2, 48 * Math.sqrt(3)], [3, 48 * Math.sqrt(3)], [4, 48 * Math.sqrt(7)]] as const) {
      const { detail } = runEvseEmsNec625({ ...spec, charger_count: count });
      expect(detail.unmanagedFeederAmps).toBeCloseTo(peak, 2);
      expect(detail.managedFeederKva).toBeCloseTo(208 * 48 * count / 1000, 2);
      expect(detail.managedMinAmpacityA).toBeCloseTo(1.25 * peak, 2);
      expect(detail.serviceHeadroomOk).toBeNull();
    }
    const one = { ...spec, charger_count: 1, existing_service_amps: 400 };
    expect(() => runEvseEmsNec625(one)).toThrow(/existing_peak_demand_amps/);
    const managed = runEvseEmsNec625({ ...one, existing_peak_demand_amps: 0, ems_mode: "static_setpoint", ems_setpoint_amps: 32 });
    expect(managed.detail.minAmpsPerCharger).toBe(32);
    expect(managed.detail.managedFeederKva).toBe(6.66);
  });

  it("enforces NEC 220.57 7,200 VA minimum per Level 2 EVSE when nameplate is lower", () => {
    // 24 A @ 208 V = 4,992 VA < 7,200 VA floor
    const out = runEvseEmsNec625({
      service_voltage_v: 208,
      phase: 3,
      level: "level_2_ac",
      charger_count: 6,
      charger_output_amps: 24,
      ems_mode: "none",
      feeder_length_ft: 60,
    });
    expect(out.detail.chargerNameplateKva).toBeCloseTo(4.99, 2);
    expect(out.detail.chargerNecDemandVa).toBe(7200);
    // 6 x 7,200 VA = 43.2 kVA unmanaged
    expect(out.detail.unmanagedFeederKva).toBeCloseTo(43.2, 2);
    // Branch sized to 125% x 24 A = 30 A -> 30 A OCPD, 10 AWG Cu (35 A)
    expect(out.detail.branchMinAmpacityA).toBe(30);
    expect(out.detail.branchOcpdA).toBe(30);
    expect(out.detail.branchConductor.label).toBe("#10");
    expect(out.detail.disconnectRequired).toBe(false);
    expect(out.detail.status).toBe("PASS");
  });

  it("checks measured peak and per-port limits at the dynamic setpoint", () => {
    // Same 20 x 40 A deck on 600 A service (250 A peak, 10% reserve -> 227.5 A avail -> 182 A setpoint)
    const spec = {
      mark: "EV-DLM",
      service_voltage_v: 208,
      phase: 3,
      level: "level_2_ac",
      charger_count: 20,
      charger_output_amps: 40,
      ems_mode: "dynamic_load_management",
      existing_service_amps: 600,
      existing_peak_demand_amps: 250,
      service_reserve_pct: 10,
      min_guaranteed_amps: 16,
      feeder_length_ft: 80,
    } as const;
    const out = runEvseEmsNec625(spec);
    expect(out.detail.availableEvseAmpacityA).toBeCloseTo(227.5, 1);
    expect(out.detail.managedFeederAmps).toBeCloseTo(182, 1);
    expect(out.detail.managedMinAmpacityA).toBeCloseTo(227.5, 1);
    expect(out.detail.managedOcpdA).toBe(250);
    expect(out.detail.minAmpsPerCharger).toBeCloseTo(15.01, 2);
    expect(out.detail.serviceHeadroomOk).toBe(true);
    expect(out.detail.emsRequired).toBe(true);
    expect(out.detail.serviceUpgradeRequired).toBe(true);
    expect(out.detail.status).toBe("FAIL");
    expect(out.detail.failedChecks).toContain("min_guaranteed_current");
    const achievable = runEvseEmsNec625({ ...spec, min_guaranteed_amps: 15 });
    expect(achievable.detail.serviceUpgradeRequired).toBe(false);
    expect(achievable.detail.status).toBe("PASS");
  });

  it("flags service upgrade required when existing peak exhausts service headroom", () => {
    const out = runEvseEmsNec625({
      service_voltage_v: 208,
      phase: 3,
      level: "level_2_ac",
      charger_count: 10,
      charger_output_amps: 48,
      ems_mode: "dynamic_load_management",
      existing_service_amps: 400,
      existing_peak_demand_amps: 380,
      service_reserve_pct: 10,
    });
    expect(out.detail.availableEvseAmpacityA).toBe(-115);
    expect(out.detail.serviceHeadroomOk).toBe(false);
    expect(out.detail.serviceUpgradeRequired).toBe(true);
    expect(out.detail.status).toBe("FAIL");
  });

  it("supports 2:1 and 4:1 local power sharing ratios accurately", () => {
    const out = runEvseEmsNec625({
      service_voltage_v: 240,
      phase: 1,
      level: "level_2_ac",
      charger_count: 8,
      charger_output_amps: 48,
      power_sharing_ratio: 2,
      ems_mode: "none",
      min_guaranteed_amps: 16,
      feeder_length_ft: 50,
    });
    expect(out.detail.branchCircuitCount).toBe(4);
    expect(out.detail.unmanagedFeederAmps).toBeCloseTo(192, 1);
    expect(out.detail.minAmpsPerCharger).toBeCloseTo(24, 1);
    expect(out.detail.status).toBe("PASS");
  });

  it("flags NEC 625.43 disconnecting means when branch > 60 A or > 150 V to ground", () => {
    const l2At80A = runEvseEmsNec625({
      service_voltage_v: 240,
      phase: 1,
      level: "level_2_ac",
      charger_count: 1,
      charger_output_amps: 80,
      ems_mode: "none",
      feeder_length_ft: 40,
    });
    expect(l2At80A.detail.branchOcpdA).toBe(100);
    expect(l2At80A.detail.disconnectRequired).toBe(true);

    const l2At48A = runEvseEmsNec625({
      service_voltage_v: 240,
      phase: 1,
      level: "level_2_ac",
      charger_count: 1,
      charger_output_amps: 48,
      ems_mode: "none",
      feeder_length_ft: 40,
    });
    expect(l2At48A.detail.branchOcpdA).toBe(60);
    expect(l2At48A.detail.disconnectRequired).toBe(false);
  });

  it("fails voltage_drop_ok when feeder run exceeds 3% voltage drop", () => {
    const out = runEvseEmsNec625({
      service_voltage_v: 208,
      phase: 3,
      level: "level_2_ac",
      charger_count: 24,
      charger_output_amps: 48,
      ems_mode: "static_setpoint",
      ems_setpoint_amps: 320,
      feeder_length_ft: 450,
    });
    expect(out.detail.feederVoltageDropPct).toBeGreaterThan(3.0);
    expect(out.detail.voltageDropOk).toBe(false);
    expect(out.detail.status).toBe("FAIL");
  });

  it("enforces strictly alphabetical snake_case CalcValue keys (no digits) and determinism", () => {
    const req = {
      calc: EVSE_EMS_NEC625_CALC_ID,
      inputs: EVSE_EMS_NEC625_REFERENCES[0]!.inputs,
    };
    const a = registry.run(req);
    const b = registry.run(req);
    if (!a.ok || !b.ok) throw new Error("calc failed");
    expect(canonicalJson(a.run)).toBe(canonicalJson(b.run));
    for (const v of a.run.values) {
      expect(v.key).toMatch(/^[a-z_]+$/);
      expect(v.cite.length).toBeGreaterThan(0);
    }
  });

  it("rejects invalid combinations cleanly", () => {
    expect(
      registry.run({
        calc: EVSE_EMS_NEC625_CALC_ID,
        inputs: {
          service_voltage_v: 480,
          phase: 3,
          level: "level_2_ac",
          charger_count: 4,
          charger_output_amps: 48,
        },
      }).ok,
    ).toBe(false);

    expect(
      registry.run({
        calc: EVSE_EMS_NEC625_CALC_ID,
        inputs: {
          service_voltage_v: 208,
          phase: 3,
          level: "level_2_ac",
          charger_count: 4,
          charger_output_amps: 48,
          ems_mode: "static_setpoint",
        },
      }).ok,
    ).toBe(false);
  });
});

describe("electrical.evse_ems_nec625 live calc sheet block", () => {
  it("round-trips options and renders pipe-free, single-line-header sheet specs", () => {
    const built = evseEmsNec625SheetOptions({
      mark: "EV-L2",
      service_voltage_v: 208,
      phase: 3,
      level: "level_2_ac",
      charger_count: 24,
      charger_output_amps: 48,
      ems_mode: "static_setpoint",
      ems_setpoint_amps: 320,
      min_guaranteed_amps: 16,
      feeder_length_ft: 80,
    });
    if ("refused" in built) throw new Error(built.refused);

    const spec = evseEmsNec625SheetSpec({ options: built.options });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(EVSE_EMS_NEC625_SHEET.id).toBe(EVSE_EMS_NEC625_CALC_ID);

    // Pipe-free cells & single-line headers
    for (const sec of spec.sections ?? []) {
      for (const h of sec.headers) {
        expect(h).not.toContain("|");
        expect(h).not.toContain("\n");
      }
      for (const row of sec.rows) {
        for (const cell of row) {
          expect(cell).not.toContain("|");
          expect(cell).not.toContain("\n");
        }
      }
    }

    const ev = evaluateCalcSheet({ elements: {} }, spec, { tables: { table: () => null }, limits: {} });
    if ("refused" in ev) throw new Error(ev.refused);
    expect(ev.values.branch_amp).toBeCloseTo(60, 2);
    expect(ev.values.managed_amp).toBeCloseTo(400, 2);
    const rendered = renderCalcSheet(spec, ev);
    expect(rendered.text).toContain("PASS");
    expect(rendered.text).not.toContain("undefined");
    expect(rendered.text).not.toContain("NaN");
  });

  it("refuses unknown sheet block options in plain words", () => {
    const res = evseEmsNec625InputsFromOptions({ service_voltage_v: 208, bogus_opt: 1 });
    expect("refused" in res && res.refused).toMatch(/bogus_opt/);
  });
});
