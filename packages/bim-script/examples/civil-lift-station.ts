// SPDX-License-Identifier: Apache-2.0
// Size a municipal duplex sanitary sewer lift station wet well & force main per
// Ten States Standards Ch. 40 & WEF MOP FD-4 and place a live calculation sheet
// block on sheet C-503. Preliminary synthetic design example only.
import { civil, defineScript, documents, units, type CivilSanitaryLiftStationSpec } from "@permitzip/bim-script";

const LIFT_STATION_SPEC: CivilSanitaryLiftStationSpec = {
  mark: "LS-1",
  peak_flow_gpm: 300,
  average_flow_gpm: 100,
  pump_configuration: "duplex_100_100",
  wastewater_type: "raw_sewage",
  force_main_length_ft: 1200,
  force_main_diameter_in: 6,
  pipe_material: "pvc_c900",
  c_factor: 120,
  minor_loss_k: 4.5,
  wet_well_diameter_ft: 8,
  active_depth_ft: 2.5,
  bottom_elev_ft: 80,
  pump_off_elev_ft: 82,
  influent_invert_elev_ft: 87.5,
  discharge_invert_ft: 112,
  rim_elev_ft: 98,
  groundwater_elev_ft: 90,
  wall_thickness_in: 8,
  base_thickness_in: 12,
  top_thickness_in: 8,
  base_projection_in: 12,
};

export default defineScript({
  kind: "layout",
  reads: { calc: ["civil.sanitary_lift_station"], kinds: ["sheet", "drawing_item"] },
  notes: {
    publicNote: "Add Ten States / WEF MOP FD-4 sanitary lift station LS-1 sizing sheet C-503.",
  },
  parameters: {},
  run(ctx) {
    ctx.label("Sanitary lift station wet well & force main sizing (C-503)");
    const result = civil.sanitaryLiftStation(ctx, LIFT_STATION_SPEC);
    const block = civil.sanitaryLiftStationBlock(LIFT_STATION_SPEC);

    const sheet = documents.sheet(ctx, {
      number: "C-503",
      name: "SANITARY LIFT STATION SIZING",
      discipline: "civil",
    });
    const blockId = documents.placeCalcBlock(
      ctx,
      sheet,
      block.template,
      { x: units.mm(25), y: units.mm(25) },
      {
        title: "SANITARY LIFT STATION LS-1 (TEN STATES / WEF MOP FD-4)",
        options: block.options,
      },
    );

    ctx.report("Sanitary lift station LS-1", {
      status: result.status,
      designPeakGpm: result.detail.designPeakGpm,
      firmCapacityGpm: result.detail.firmCapacityGpm,
      velocitySingleFps: Math.round(result.detail.velocitySingleFps * 1000) / 1000,
      tdhAgedFt: Math.round(result.detail.tdhAgedFt * 100) / 100,
      tdhNewFt: Math.round(result.detail.tdhNewFt * 100) / 100,
      selectedMotorHp: result.detail.selectedMotorHp,
      actualMinCycleMin: Math.round(result.detail.actualMinCycleMin * 100) / 100,
      retentionTimeMin: Math.round(result.detail.retentionTimeMin * 100) / 100,
      flotationFs: result.detail.flotationFs === null ? null : Math.round(result.detail.flotationFs * 1000) / 1000,
      sheetId: sheet,
      blockId,
    });
  },
});
