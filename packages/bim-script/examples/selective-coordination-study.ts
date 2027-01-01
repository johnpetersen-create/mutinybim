/**
 * NEC 2023 / IEEE Std 242 (Buff Book) OCPD Selective Coordination Study:
 * compares a compliant NEC 700.32 emergency Class J fuse feeder pair
 * (SC-EM-01: 400 A over 200 A at 35 kA, 2:1 ratio PASS) side-by-side against
 * a non-compliant thermal-magnetic MCCB pair (SC-EM-02: 400 A over 100 A at
 * 22 kA, instantaneous pickup overlap FAIL), records the protective-device
 * coordination decision in the Provenance Storybook, and places both live
 * calculation sheet blocks onto sheet E-711 with verified non-overlapping
 * paper layout.
 *
 * Run: npm run example -- selective-coordination-study
 */
import {
  defineScript,
  documents,
  electrical,
  units,
  type ElectricalSelectiveCoordinationSpec,
} from "@permitzip/bim-script";

const compliantFuseSpec: ElectricalSelectiveCoordinationSpec = {
  systemClass: "emergency_700",
  availableFaultKa: 35,
  systemVoltageV: 480,
  upstreamDeviceType: "fuse_class_j",
  upstreamRatingA: 400,
  downstreamDeviceType: "fuse_class_j",
  downstreamRatingA: 200,
  upstreamMark: "ATS-EM1 / F-400",
  downstreamMark: "EM-DP1 / F-200",
  mark: "SC-EM-01",
  basis: "NEC 700.32 Emergency Feeder - 2:1 Class J Current-Limiting Fuse Pair",
};

const overlappingMccbSpec: ElectricalSelectiveCoordinationSpec = {
  systemClass: "emergency_700",
  availableFaultKa: 22,
  systemVoltageV: 480,
  upstreamDeviceType: "mccb_thermal_magnetic",
  upstreamRatingA: 400,
  upstreamInstantaneousPickupMult: 10,
  downstreamDeviceType: "mccb_thermal_magnetic",
  downstreamRatingA: 100,
  downstreamInstantaneousPickupMult: 8,
  upstreamMark: "MDP-EM / CB-400",
  downstreamMark: "EM-LP1 / CB-100",
  mark: "SC-EM-02",
  basis: "NEC 700.32 Existing Thermal-Magnetic MCCB Pair (Instantaneous Overlap Check)",
};

export default defineScript({
  kind: "layout",
  reads: { kinds: ["sheet", "drawing_item"], calc: ["electrical.selective_coordination"] },
  parameters: {
    sheet: { type: "text", default: "E-711", label: "Sheet number" },
  },
  notes: {
    publicNote:
      "Evaluate NEC 700.32 emergency OCPD selective coordination for compliant Class J fuse pair (SC-EM-01) and non-compliant thermal-magnetic MCCB pair (SC-EM-02) and place live calculation blocks on sheet E-711.",
  },
  run(ctx, params) {
    ctx.label("Create NEC 700.32 / IEEE 242 selective coordination calculation sheet");
    ctx.note({
      publicNote:
        "Evaluated SC-EM-01 (400 A / 200 A Class J fuses at 35 kA, PASS) and SC-EM-02 (400 A / 100 A thermal-magnetic MCCBs at 22 kA, FAIL) per NEC 2023 700.32 and IEEE Std 242 and placed live calculation blocks on sheet E-711.",
    });

    const passRun = electrical.selectiveCoordination(ctx, compliantFuseSpec);
    const failRun = electrical.selectiveCoordination(ctx, overlappingMccbSpec);
    if (!passRun.ok) throw new Error(`SC-EM-01 calc failed: ${passRun.reason}`);
    if (!failRun.ok) throw new Error(`SC-EM-02 calc failed: ${failRun.reason}`);

    ctx.decisions.record({
      subject: { kind: "model" },
      key: "emergency_ocpd_selective_coordination_basis",
      value: "NEC 2023 700.32 full-range (0.01 s) with 2:1 Class J fuses or UL 1066 ICCB LSIG",
      reasoning:
        "SC-EM-01 (400 A / 200 A Class J fuse pair at 35 kA) achieves full-range selectivity via 2:1 current-limiting fuse ratio; SC-EM-02 (400 A / 100 A thermal-magnetic MCCBs at 22 kA) exhibits instantaneous magnetic trip overlap at 4.0 kA and requires conversion to Class J fuses or LSIG ICCB with short-time delay.",
      publicNote:
        "Adopted NEC 2023 700.32 full-range selective coordination basis for emergency distribution feeders.",
      decidedBy: "electrical_engineer",
    });

    const sheetNumber = String(params.sheet || "E-711");
    const sheet = documents.sheet(ctx, {
      number: sheetNumber,
      name: "SELECTIVE COORDINATION STUDY (NEC 700.32 / IEEE 242)",
      discipline: "electrical",
    });

    const passBlock = electrical.selectiveCoordinationBlock(compliantFuseSpec);
    const failBlock = electrical.selectiveCoordinationBlock(overlappingMccbSpec);

    const passItemId = documents.placeCalcBlock(
      ctx,
      sheet,
      passBlock.template,
      { x: units.mm(25), y: units.mm(25) },
      {
        title: "SC-EM-01 — CLASS J FUSE PAIR (400 A / 200 A, 35 kA) [PASS]",
        options: passBlock.options,
      },
    );
    const failItemId = documents.placeCalcBlock(
      ctx,
      sheet,
      failBlock.template,
      { x: units.mm(445), y: units.mm(25) },
      {
        title: "SC-EM-02 — THERMAL-MAG MCCB PAIR (400 A / 100 A, 22 kA) [FAIL]",
        options: failBlock.options,
      },
    );

    const layout = documents.inspectSheetLayout(ctx, sheet);
    ctx.report("Selective coordination study", {
      sheetNumber,
      passItemId,
      failItemId,
      passValues: Object.fromEntries(passRun.run.values.map((v) => [v.key, v.value])),
      failValues: Object.fromEntries(failRun.run.values.map((v) => [v.key, v.value])),
      layout: {
        overlaps: layout.overlaps.length,
        outOfBounds: layout.outOfBounds.length,
        items: layout.items.length,
      },
    });
  },
});
