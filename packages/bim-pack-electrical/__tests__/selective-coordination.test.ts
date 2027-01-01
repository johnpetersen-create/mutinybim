// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Tests for `electrical.selective_coordination` (NEC 2023 §§700.32, 701.32,
 * 708.54, 517.31(G) and IEEE Std 242 Buff Book) and its live calculation
 * sheet block.
 */
import { PackSet, installedFirstPartyPacks, runPackCalc } from "@permitzip/bim-pack";
import { calcSheetRowProblems, calcSheetTemplates } from "@permitzip/bim-kernel/calc-sheets";
import {
  SELECTIVE_COORDINATION_ID,
  SELECTIVE_COORDINATION_REFERENCES,
  SELECTIVE_COORDINATION_SHEET,
  selectiveCoordinationInputsFromOptions,
  selectiveCoordinationSheetOptions,
  selectiveCoordinationSheetSpec,
  type SelectiveCoordinationDetail,
} from "../src";

const PACK_SET = PackSet.create(installedFirstPartyPacks());
const runCalc = (inputs: unknown) =>
  runPackCalc(PACK_SET, { calc: SELECTIVE_COORDINATION_ID, inputs });

describe("electrical.selective_coordination solver & registry", () => {
  it("runs all 4 hand-worked reference cases deterministically through the calc registry", () => {
    expect(SELECTIVE_COORDINATION_REFERENCES).toHaveLength(4);
    expect(SELECTIVE_COORDINATION_REFERENCES.some((c) => c.edge)).toBe(true);

    for (const ref of SELECTIVE_COORDINATION_REFERENCES) {
      const a = runCalc(ref.inputs);
      const b = runCalc(ref.inputs);
      if (!a.ok || !b.ok) throw new Error(a.ok ? (b.ok ? "" : b.reason) : a.reason);
      expect(a.run.runKey).toBe(b.run.runKey);
      expect(JSON.stringify(a.run)).toBe(JSON.stringify(b.run));
    }
  });

  it("passes NEC 700.32 Class J / RK1 / L fuse pairs at >= 2:1 ratio and fails below 2:1", () => {
    const pass = runCalc({
      system_class: "emergency_700",
      available_fault_ka: 35,
      upstream_device_type: "fuse_class_j",
      upstream_rating_a: 400,
      downstream_device_type: "fuse_class_j",
      downstream_rating_a: 200,
    });
    if (!pass.ok) throw new Error(pass.reason);
    const dPass = pass.run.detail as SelectiveCoordinationDetail;
    expect(dPass.ratio.actual).toBeCloseTo(2.0, 4);
    expect(dPass.ratio.required).toBeCloseTo(2.0, 4);
    expect(dPass.ratio.pass).toBe(true);
    expect(dPass.instantaneous.overlap).toBe(false);
    expect(dPass.status).toBe("pass");

    const fail = runCalc({
      system_class: "emergency_700",
      available_fault_ka: 35,
      upstream_device_type: "fuse_class_rk1",
      upstream_rating_a: 300,
      downstream_device_type: "fuse_class_j",
      downstream_rating_a: 200,
    });
    if (!fail.ok) throw new Error(fail.reason);
    const dFail = fail.run.detail as SelectiveCoordinationDetail;
    expect(dFail.ratio.actual).toBeCloseTo(1.5, 4);
    expect(dFail.ratio.pass).toBe(false);
    expect(dFail.status).toBe("fail");
    expect(dFail.recommendations.length).toBeGreaterThan(0);
  });

  it("enforces 4:1 generic selectivity ratio for Class RK5 fuses", () => {
    const failRk5 = runCalc({
      system_class: "standby_701",
      available_fault_ka: 25,
      upstream_device_type: "fuse_class_rk5",
      upstream_rating_a: 200,
      downstream_device_type: "fuse_class_rk5",
      downstream_rating_a: 100,
    });
    if (!failRk5.ok) throw new Error(failRk5.reason);
    const dFail = failRk5.run.detail as SelectiveCoordinationDetail;
    expect(dFail.ratio.required).toBe(4);
    expect(dFail.ratio.pass).toBe(false);
    expect(dFail.status).toBe("fail");

    const passRk5 = runCalc({
      system_class: "standby_701",
      available_fault_ka: 25,
      upstream_device_type: "fuse_class_rk5",
      upstream_rating_a: 400,
      downstream_device_type: "fuse_class_rk5",
      downstream_rating_a: 100,
    });
    if (!passRk5.ok) throw new Error(passRk5.reason);
    const dPass = passRk5.run.detail as SelectiveCoordinationDetail;
    expect(dPass.ratio.actual).toBe(4);
    expect(dPass.ratio.pass).toBe(true);
    expect(dPass.status).toBe("pass");
  });

  it("flags thermal-magnetic MCCB instantaneous pickup overlap as fail on NEC 700/701/708", () => {
    for (const system_class of ["emergency_700", "standby_701", "cops_708"] as const) {
      const res = runCalc({
        system_class,
        available_fault_ka: 22,
        upstream_device_type: "mccb_thermal_magnetic",
        upstream_rating_a: 400,
        upstream_instantaneous_pickup_mult: 10,
        downstream_device_type: "mccb_thermal_magnetic",
        downstream_rating_a: 100,
        downstream_instantaneous_pickup_mult: 8,
      });
      if (!res.ok) throw new Error(res.reason);
      const d = res.run.detail as SelectiveCoordinationDetail;
      expect(d.codeFloorTimeS).toBe(0.01);
      expect(d.instantaneous.overlap).toBe(true);
      expect(d.instantaneous.overlapExemptBelowFloor).toBe(false);
      expect(d.status).toBe("fail");
      expect(res.run.issues.some((i) => i.severity === "error" && /Instantaneous trip overlap/i.test(i.message))).toBe(true);
    }
  });

  it("distinguishes NEC 517.31(G) sub-0.10 s overlap pass vs >= 0.10 s overlap fail", () => {
    // Sub-0.10 s overlap: downstream clears in 0.025 s at 4.0 kA pickup -> PASS with warning
    const exempt = runCalc({
      system_class: "healthcare_517",
      available_fault_ka: 22,
      upstream_device_type: "mccb_thermal_magnetic",
      upstream_rating_a: 400,
      upstream_instantaneous_pickup_mult: 10,
      downstream_device_type: "mccb_thermal_magnetic",
      downstream_rating_a: 100,
      downstream_instantaneous_pickup_mult: 8,
    });
    if (!exempt.ok) throw new Error(exempt.reason);
    const dExempt = exempt.run.detail as SelectiveCoordinationDetail;
    expect(dExempt.codeFloorTimeS).toBe(0.1);
    expect(dExempt.instantaneous.overlap).toBe(true);
    expect(dExempt.instantaneous.overlapExemptBelowFloor).toBe(true);
    expect(dExempt.status).toBe("pass");
    expect(exempt.run.issues.some((i) => i.severity === "warning")).toBe(true);

    // Overlap above 0.10 s: upstream pickup at 1.2 kA while downstream 200 A breaker is still thermal (> 0.10 s) -> FAIL
    const violates517 = runCalc({
      system_class: "healthcare_517",
      available_fault_ka: 22,
      upstream_device_type: "mccb_thermal_magnetic",
      upstream_rating_a: 300,
      upstream_instantaneous_pickup_mult: 4,
      downstream_device_type: "mccb_thermal_magnetic",
      downstream_rating_a: 200,
      downstream_instantaneous_pickup_mult: 10,
    });
    if (!violates517.ok) throw new Error(violates517.reason);
    const dFail = violates517.run.detail as SelectiveCoordinationDetail;
    expect(dFail.instantaneous.overlap).toBe(true);
    expect(dFail.instantaneous.overlapExemptBelowFloor).toBe(false);
    expect(dFail.status).toBe("fail");
  });

  it("evaluates LSIG short-time delay margin against CTI and warns on MCCB instantaneous disabled", () => {
    const tooShort = runCalc({
      system_class: "emergency_700",
      available_fault_ka: 30,
      upstream_device_type: "mccb_electronic_lsig",
      upstream_rating_a: 800,
      upstream_instantaneous_enabled: false,
      upstream_short_time_delay_s: 0.1,
      downstream_device_type: "mccb_electronic_lsig",
      downstream_rating_a: 200,
    });
    if (!tooShort.ok) throw new Error(tooShort.reason);
    const dShort = tooShort.run.detail as SelectiveCoordinationDetail;
    expect(dShort.minClearingMarginS).toBeCloseTo(0.07, 3);
    expect(dShort.marginCompliant).toBe(false);
    expect(dShort.status).toBe("fail");
    expect(tooShort.run.issues.some((i) => i.severity === "warning" && /short-time withstand/i.test(i.message))).toBe(true);
    expect(dShort.recommendations.some((rec) => /short-time delay/i.test(rec))).toBe(true);

    const adequate = runCalc({
      system_class: "emergency_700",
      available_fault_ka: 30,
      upstream_device_type: "iccb_power_breaker",
      upstream_rating_a: 800,
      upstream_instantaneous_enabled: false,
      upstream_short_time_delay_s: 0.3,
      downstream_device_type: "mccb_electronic_lsig",
      downstream_rating_a: 200,
    });
    if (!adequate.ok) throw new Error(adequate.reason);
    const dOk = adequate.run.detail as SelectiveCoordinationDetail;
    expect(dOk.minClearingMarginS).toBeCloseTo(0.27, 3);
    expect(dOk.status).toBe("pass");
    expect(adequate.run.issues).toHaveLength(0);
  });

  it("supports configurable target_coordination_time_s for general_industrial and flags reverse grading", () => {
    const ind = runCalc({
      system_class: "general_industrial",
      available_fault_ka: 18,
      target_coordination_time_s: 0.25,
      upstream_device_type: "mccb_thermal_magnetic",
      upstream_rating_a: 400,
      downstream_device_type: "mccb_thermal_magnetic",
      downstream_rating_a: 100,
    });
    if (!ind.ok) throw new Error(ind.reason);
    const dInd = ind.run.detail as SelectiveCoordinationDetail;
    expect(dInd.codeFloorTimeS).toBe(0.25);
    expect(dInd.status).toBe("pass");

    const rev = runCalc({
      system_class: "general_industrial",
      available_fault_ka: 10,
      upstream_device_type: "fuse_class_j",
      upstream_rating_a: 100,
      downstream_device_type: "fuse_class_j",
      downstream_rating_a: 200,
    });
    if (!rev.ok) throw new Error(rev.reason);
    expect((rev.run.detail as SelectiveCoordinationDetail).status).toBe("fail");
    expect(rev.run.issues.some((i) => /Reverse grading/i.test(i.message))).toBe(true);
  });

  it("refuses invalid combinations cleanly", () => {
    // Disabling instantaneous on thermal-magnetic MCCB
    expect(
      runCalc({
        system_class: "emergency_700",
        available_fault_ka: 22,
        upstream_device_type: "mccb_thermal_magnetic",
        upstream_rating_a: 400,
        upstream_instantaneous_enabled: false,
        downstream_device_type: "mccb_thermal_magnetic",
        downstream_rating_a: 100,
      }).ok,
    ).toBe(false);

    // Breaker-only options on fuse
    expect(
      runCalc({
        system_class: "emergency_700",
        available_fault_ka: 22,
        upstream_device_type: "fuse_class_j",
        upstream_rating_a: 400,
        upstream_short_time_delay_s: 0.2,
        downstream_device_type: "fuse_class_j",
        downstream_rating_a: 200,
      }).ok,
    ).toBe(false);

    // Custom target_coordination_time_s on code-mandated emergency_700
    expect(
      runCalc({
        system_class: "emergency_700",
        available_fault_ka: 22,
        target_coordination_time_s: 0.2,
        upstream_device_type: "fuse_class_j",
        upstream_rating_a: 400,
        downstream_device_type: "fuse_class_j",
        downstream_rating_a: 200,
      }).ok,
    ).toBe(false);

    // Instantaneous pickup <= short-time pickup
    expect(
      runCalc({
        system_class: "emergency_700",
        available_fault_ka: 22,
        upstream_device_type: "mccb_electronic_lsig",
        upstream_rating_a: 800,
        upstream_instantaneous_enabled: true,
        upstream_short_time_pickup_mult: 6,
        upstream_instantaneous_pickup_mult: 5,
        downstream_device_type: "mccb_electronic_lsig",
        downstream_rating_a: 200,
      }).ok,
    ).toBe(false);
  });
});

describe("electrical.selective_coordination live calc sheet block", () => {
  it("registers cleanly in CALC_SHEET_POINT with pipe-free cells and matches CALC_POINT", () => {
    expect(calcSheetRowProblems([SELECTIVE_COORDINATION_SHEET])).toEqual([]);
    const templates = calcSheetTemplates();
    expect(templates.some((t) => t.id === SELECTIVE_COORDINATION_ID)).toBe(true);

    const options = selectiveCoordinationSheetOptions({
      system_class: "emergency_700",
      available_fault_ka: 35,
      system_voltage_v: 480,
      upstream_device_type: "fuse_class_j",
      upstream_rating_a: 400,
      downstream_device_type: "fuse_class_j",
      downstream_rating_a: 200,
      upstream_mark: "ATS-EM1 / F-400",
      downstream_mark: "EM-DP1 / F-200",
      mark: "SC-EM-01",
      basis: "NEC 700.32 Emergency Feeder | Submittal Basis",
    });

    const spec = selectiveCoordinationSheetSpec({ options });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.template).toBe(SELECTIVE_COORDINATION_ID);
    expect(spec.title).toContain("[PASS]");

    // Verify zero pipe characters inside any cell or header
    for (const sec of spec.sections ?? []) {
      for (const h of sec.headers) expect(h).not.toContain("|");
      for (const row of sec.rows) {
        for (const cell of row) expect(cell).not.toContain("|");
      }
    }
    // Verify all CalcSheetInput and CalcSheetStep keys are alphabetical snake_case without digits
    for (const inp of spec.inputs) expect(inp.key).toMatch(/^[a-z_]+$/);
    for (const st of spec.steps) expect(st.key).toMatch(/^[a-z_]+$/);
  });

  it("refuses unknown sheet options cleanly", () => {
    const res = selectiveCoordinationInputsFromOptions({
      system_class: "emergency_700",
      available_fault_ka: 35,
      unknown_param: 123,
    });
    expect("refused" in res && res.refused).toContain("unknown_param");
  });
});
