// SPDX-License-Identifier: Apache-2.0
import { defineCalc } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { computeWallEnvelope } from "../envelope";
import { ENVELOPE_SCREENING_DEFAULTS } from "../envelope-types";
import { CLADDING_SYSTEMS, ENVELOPE_SCREENING_NOTICE, RESIDENTIAL_CALC, RESIDENTIAL_PACK_ID } from "../ids";
import { FT_MM, IN_MM, MM2_PER_FT2, round2 } from "../shared";

export const claddingOrderInput = z.strictObject({
  cladding_system: z.enum(CLADDING_SYSTEMS),
  wall_length_ft: z.number().positive(),
  wall_height_ft: z.number().positive(),
  exposure_in: z.number().positive().optional(),
  stock_length_ft: z.number().positive().optional(),
  panel_width_in: z.number().positive().optional(),
  panel_height_in: z.number().positive().optional(),
  batten_spacing_in: z.number().positive().optional(),
  batten_width_in: z.number().positive().optional(),
  waste_pct: z.number().min(0).max(50).default(0),
  wrb_roll_width_ft: z.number().positive().optional(),
  wrb_roll_length_ft: z.number().positive().optional(),
  casing_width_in: z.number().positive().default(ENVELOPE_SCREENING_DEFAULTS.casingWidthMm.mm / IN_MM),
  head_flashing_overhang_in: z.number().min(0).default(0.5),
  openings: z
    .array(
      z.strictObject({
        id: z.string().min(1),
        opening_type: z.enum(["window", "door"]).default("window"),
        offset_ft: z.number().positive(),
        width_in: z.number().positive(),
        height_in: z.number().positive(),
        sill_in: z.number().min(0).optional(),
        head_flashing_specified: z.boolean().optional(),
      }),
    )
    .default([]),
});

export type CladdingOrderInput = z.output<typeof claddingOrderInput>;

export const CLADDING_ORDER_EXAMPLE: z.input<typeof claddingOrderInput> = {
  cladding_system: "lap_siding",
  wall_length_ft: 20,
  wall_height_ft: 9,
  exposure_in: 7,
  stock_length_ft: 12,
  wrb_roll_width_ft: 9,
  wrb_roll_length_ft: 100,
  openings: [{ id: "W1", opening_type: "window", offset_ft: 10, width_in: 36, height_in: 48, sill_in: 36 }],
};

export const CLADDING_ORDER_CALC = defineCalc({
  id: RESIDENTIAL_CALC.claddingOrder,
  version: "1.1.0",
  domain: RESIDENTIAL_PACK_ID,
  title: "Residential wall cladding, WRB & trim order",
  summary:
    "Cut-stock planned lap siding planks, board-and-batten boards/battens, panel sheets, WRB rolls, exterior casing linear feet, and head flashing for one wall with live openings.",
  codeFamily: null,
  needsModel: false,
  input: claddingOrderInput,
  example: CLADDING_ORDER_EXAMPLE,
  run(raw) {
    const input = claddingOrderInput.parse(raw);
    const takeoff = computeWallEnvelope({
      id: "calc_wall",
      lengthMm: input.wall_length_ft * FT_MM,
      heightMm: input.wall_height_ft * FT_MM,
      claddingSystem: input.cladding_system,
      ...(input.exposure_in !== undefined ? { exposureMm: input.exposure_in * IN_MM } : {}),
      ...(input.stock_length_ft !== undefined ? { stockLengthMm: input.stock_length_ft * FT_MM } : {}),
      ...(input.panel_width_in !== undefined ? { panelWidthMm: input.panel_width_in * IN_MM } : {}),
      ...(input.panel_height_in !== undefined ? { panelHeightMm: input.panel_height_in * IN_MM } : {}),
      ...(input.batten_spacing_in !== undefined ? { battenSpacingMm: input.batten_spacing_in * IN_MM } : {}),
      ...(input.batten_width_in !== undefined ? { battenWidthMm: input.batten_width_in * IN_MM } : {}),
      wastePct: input.waste_pct,
      ...(input.wrb_roll_width_ft !== undefined ? { wrbRollWidthMm: input.wrb_roll_width_ft * FT_MM } : {}),
      ...(input.wrb_roll_length_ft !== undefined ? { wrbRollLengthMm: input.wrb_roll_length_ft * FT_MM } : {}),
      casingWidthMm: input.casing_width_in * IN_MM,
      headFlashingOverhangMm: input.head_flashing_overhang_in * IN_MM,
      openings: input.openings.map((o) => ({
        id: o.id,
        openingType: o.opening_type,
        offsetMm: o.offset_ft * FT_MM,
        widthMm: o.width_in * IN_MM,
        heightMm: o.height_in * IN_MM,
        ...(o.sill_in !== undefined ? { sillMm: o.sill_in * IN_MM } : {}),
        ...(o.head_flashing_specified !== undefined ? { headFlashingSpecified: o.head_flashing_specified } : {}),
      })),
    });

    const netFt2 = takeoff.netAreaMm2 / MM2_PER_FT2;
    const flashingFt = takeoff.openings.reduce((s, o) => s + o.headFlashingLengthMm, 0) / FT_MM;
    const casingFt = takeoff.openings.reduce((s, o) => s + o.casingPiecesMm.reduce((a, b) => a + b, 0), 0) / FT_MM;

    const methodCite = {
      source: "method" as const,
      code: "MutinyBIM residential envelope",
      edition: null,
      clause: "cut-stock planner",
      detail: "Planned using @permitzip/bim-kernel planStock on live course/strip intervals with opening deductions.",
      text: "Cut-stock cladding planner via @permitzip/bim-kernel planStock on live wall/opening intervals",
    };

    const values = [
      { key: "net_area", label: "Net clad wall area", value: round2(netFt2), unit: "ft2" as const, cite: [methodCite] },
      ...(takeoff.lapSiding
        ? [{ key: "lap_planks", label: "Lap siding stock planks", value: takeoff.lapSiding.orderStickCount, unit: "ea" as const, cite: [methodCite] }]
        : []),
      ...(takeoff.boardAndBatten
        ? [
            { key: "boards", label: "Board-and-batten boards", value: takeoff.boardAndBatten.boards.orderStickCount, unit: "ea" as const, cite: [methodCite] },
            { key: "battens", label: "Board-and-batten battens", value: takeoff.boardAndBatten.battens.orderStickCount, unit: "ea" as const, cite: [methodCite] },
          ]
        : []),
      ...(takeoff.panelSiding
        ? [{ key: "panels", label: "Cladding panel sheets", value: takeoff.panelSiding.orderPanelCount, unit: "ea" as const, cite: [methodCite] }]
        : []),
      ...(takeoff.wrb
        ? [{ key: "wrb_rolls", label: "WRB rolls", value: takeoff.wrb.orderRollCount, unit: "ea" as const, cite: [methodCite] }]
        : []),
      { key: "casing_lf", label: "Exterior casing total cut length", value: round2(casingFt), unit: "ft" as const, cite: [methodCite] },
      { key: "head_flashing_lf", label: "Head flashing total length", value: round2(flashingFt), unit: "ft" as const, cite: [methodCite] },
    ];

    return {
      values,
      steps: [
        {
          label: "Wall geometry",
          detail: `${input.wall_length_ft} ft × ${input.wall_height_ft} ft wall (${input.openings.length} opening${input.openings.length === 1 ? "" : "s"}), net clad area ${netFt2.toFixed(1)} ft².`,
          cite: [methodCite],
        },
        {
          label: "Trim & flashing",
          detail: `Exterior casing total ${casingFt.toFixed(2)} ft; head flashing total ${flashingFt.toFixed(2)} ft.`,
          cite: [methodCite],
        },
        {
          label: "Values to verify",
          detail: `Casing ${input.casing_width_in} in. wide, head flashing ${input.head_flashing_overhang_in} in. past it each side${takeoff.wrb ? `, WRB laps ${takeoff.wrb.horizontalLapMm / IN_MM} in. horizontal and ${takeoff.wrb.verticalLapMm / IN_MM} in. vertical` : ""}, saw kerf ${ENVELOPE_SCREENING_DEFAULTS.kerfMm.mm / IN_MM} in. Any you did not state: ${ENVELOPE_SCREENING_NOTICE}`,
          cite: [methodCite],
        },
      ],
      issues: [],
      detail: takeoff,
    };
  },
});
