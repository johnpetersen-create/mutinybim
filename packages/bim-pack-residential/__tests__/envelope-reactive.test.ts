/** @jest-environment node */
import { WHOLE_MODEL_READ_SCOPE } from "@permitzip/bim-pack/runtime";
import { ENVELOPE_TAKEOFF_READ } from "../src/reads";
import { MASTER_TAKEOFF_READ } from "../src/starters-takeoff/master-takeoff";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { PackSet, installedFirstPartyPacks, runPackCalc, runPackLint, withPackSet } from "@permitzip/bim-pack";
import {
  asElementId,
  asRevision,
  DEFAULT_SETTINGS,
  DEFAULT_UNIT_SYSTEM,
  executeCommand,
  lengthText,
  withUpgradePolicy,
  type BimElement,
  type Command,
  type Level,
  type ModelState,
  type Opening,
  type Wall,
} from "@permitzip/bim-kernel";
import {
  ARCH_SHARED_PARAM,
  computeModelEnvelopeTakeoff,
  RESIDENTIAL_CALC,
  RESIDENTIAL_LINT,
  RESIDENTIAL_PACK,
  RESIDENTIAL_PARAM,
  type EnvelopeTakeoff,
} from "../src";

const FT = 304.8;
const IN = 25.4;

const packSet = PackSet.create([...installedFirstPartyPacks(), RESIDENTIAL_PACK]);

const LEVEL: Level = {
  id: asElementId("lv1"),
  kind: "level",
  version: 1,
  authoredRev: {},
  name: "Level 1",
  elevationMm: 0,
};

function wall(
  id: string,
  start: { x: number; y: number },
  end: { x: number; y: number },
  heightMm: number,
  values: Readonly<Record<string, string | number | boolean>>,
): Wall {
  return {
    id: asElementId(id),
    kind: "wall",
    classId: "arch.wall",
    version: 1,
    authoredRev: {},
    start,
    end,
    thickness: 150,
    height: heightMm,
    wallType: "Exterior 2x6",
    placement: { kind: "line", levelId: LEVEL.id, start, end, startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "bottom" },
    values,
  };
}

function opening(
  id: string,
  host: Wall,
  openingType: "window" | "door",
  offsetMm: number,
  widthMm: number,
  heightMm: number,
  sillMm: number,
  values: Readonly<Record<string, string | number | boolean>> = {},
): Opening {
  const len = Math.hypot(host.end.x - host.start.x, host.end.y - host.start.y);
  const tx = (host.end.x - host.start.x) / len;
  const ty = (host.end.y - host.start.y) / len;
  return {
    id: asElementId(id),
    kind: "opening",
    classId: openingType === "door" ? "arch.door" : "arch.window",
    version: 1,
    authoredRev: {},
    openingType,
    mark: id.toUpperCase(),
    hostId: host.id,
    offset: offsetMm,
    width: widthMm,
    height: heightMm,
    position: { x: host.start.x + tx * offsetMm, y: host.start.y + ty * offsetMm },
    values: { "opening.sill_mm": sillMm, ...values },
  };
}

function modelOf(elements: readonly BimElement[]): ModelState {
  return {
    modelId: "res-envelope",
    revision: asRevision(1),
    elements: Object.fromEntries(elements.map((e) => [e.id, e])),
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

const LEVEL_2: Level = { ...LEVEL, id: asElementId("lv2"), name: "Level 2", elevationMm: 10 * FT };

/** Draws through the kernel's own commands, so walls and openings carry the levels and partitions it stores. */
function draw(model: ModelState, commands: readonly Command[]): ModelState {
  return withPackSet(packSet, () =>
    withUpgradePolicy(
      () => true,
      () =>
        commands.reduce((at, command) => {
          const done = executeCommand(at, command);
          if (!done.ok) throw new Error(done.error.message);
          return done.model;
        }, model),
    ),
  );
}

type Values = Readonly<Record<string, string | number | boolean>>;

const drawWall = (id: string, levelId: string, start: readonly [number, number], end: readonly [number, number], heightFt: number, values: Values, baseOffsetFt = 0): Command => ({
  type: "create_element",
  elementId: id,
  kind: "wall",
  levelId,
  placement: { kind: "line", start: { x: start[0] * FT, y: start[1] * FT }, end: { x: end[0] * FT, y: end[1] * FT } },
  size: { thicknessMm: 150, heightMm: heightFt * FT },
  baseOffsetMm: baseOffsetFt * FT,
  values,
});

const drawOpening = (id: string, hostId: string, openingType: string, atFt: number, widthIn: number, heightIn: number, sillIn: number, values: Values = {}): Command => ({
  type: "create_hosted",
  elementId: id,
  kind: "opening",
  openingType,
  mark: id.toUpperCase(),
  hostId,
  s: atFt * FT,
  side: 1,
  size: { widthMm: widthIn * IN, heightMm: heightIn * IN },
  values: { "opening.sill_mm": sillIn * IN, ...values },
});

const LAP: Values = {
  [ARCH_SHARED_PARAM.isExternal]: true,
  [RESIDENTIAL_PARAM.claddingSystem]: "lap_siding",
  [RESIDENTIAL_PARAM.claddingExposureMm]: 7 * IN,
  [RESIDENTIAL_PARAM.claddingStockLengthMm]: 20 * FT,
};

const FLASHED: Values = { [RESIDENTIAL_PARAM.headFlashingSpecified]: true };

const lintOf = (m: ModelState, rule: string) => withPackSet(packSet, () => runPackLint(m, packSet)).filter((f) => f.rule === rule);

const takeoffOf = (m: ModelState, defaults: Parameters<typeof computeModelEnvelopeTakeoff>[1] = {}) =>
  withPackSet(packSet, () => computeModelEnvelopeTakeoff(m.elements, defaults));

/** A 24 ft gable end: 8 ft at the eaves, 14 ft at the ridge. */
const gableEnd = (values: Values): Wall => ({
  ...wall("w_gable", { x: 0, y: 0 }, { x: 24 * FT, y: 0 }, 8 * FT, { [ARCH_SHARED_PARAM.isExternal]: true, ...values }),
  bodyProfile: [
    { atMm: 0, baseMm: 0, topMm: 8 * FT },
    { atMm: 12 * FT, baseMm: 0, topMm: 14 * FT },
    { atMm: 24 * FT, baseMm: 0, topMm: 8 * FT },
  ],
});

const roofOf = (values: Readonly<Record<string, unknown>>): BimElement =>
  ({ id: "roof", kind: "architecture.roof", classId: "arch.roof", version: 1, authoredRev: {}, levelId: LEVEL.id, thicknessMm: 250, baseOffsetMm: 9 * FT, ...values }) as unknown as BimElement;

const ring = (...points: readonly (readonly [number, number])[]) => points.map(([x, y]) => ({ x: x * FT, y: y * FT }));

function houseBase(win1OffsetMm: number, win1WidthMm: number, bnbOffsetMm: number, bnbWidthMm: number) {
  const south = wall("w_south", { x: 0, y: 0 }, { x: 24 * FT, y: 0 }, 9 * FT, {
    [ARCH_SHARED_PARAM.isExternal]: true,
    [RESIDENTIAL_PARAM.claddingSystem]: "lap_siding",
    [RESIDENTIAL_PARAM.claddingExposureMm]: 7 * IN,
    [RESIDENTIAL_PARAM.claddingStockLengthMm]: 12 * FT,
    [RESIDENTIAL_PARAM.wrbRollWidthMm]: 9 * FT,
    [RESIDENTIAL_PARAM.wrbRollLengthMm]: 30 * FT,
    [RESIDENTIAL_PARAM.wrbHorizontalLapMm]: 6 * IN,
    [RESIDENTIAL_PARAM.wrbVerticalLapMm]: 6 * IN,
    [RESIDENTIAL_PARAM.casingWidthMm]: 3.5 * IN,
    [RESIDENTIAL_PARAM.casingStockLengthMm]: 10 * FT,
    [RESIDENTIAL_PARAM.headFlashingOverhangMm]: 0.5 * IN,
    [RESIDENTIAL_PARAM.cornerBoardWidthMm]: 5.5 * IN,
    [RESIDENTIAL_PARAM.cornerBoardStockLengthMm]: 10 * FT,
  });
  const east = wall("w_east", { x: 24 * FT, y: 0 }, { x: 24 * FT, y: 16 * FT }, 9 * FT, {
    [ARCH_SHARED_PARAM.isExternal]: true,
    [RESIDENTIAL_PARAM.claddingSystem]: "board_and_batten",
    [RESIDENTIAL_PARAM.claddingPanelWidthMm]: 12 * IN,
    [RESIDENTIAL_PARAM.claddingBattenSpacingMm]: 12 * IN,
    [RESIDENTIAL_PARAM.claddingBattenWidthMm]: 2.5 * IN,
    [RESIDENTIAL_PARAM.claddingStockLengthMm]: 10 * FT,
    [RESIDENTIAL_PARAM.wrbRollWidthMm]: 9 * FT,
    [RESIDENTIAL_PARAM.wrbRollLengthMm]: 30 * FT,
    [RESIDENTIAL_PARAM.wrbHorizontalLapMm]: 6 * IN,
    [RESIDENTIAL_PARAM.wrbVerticalLapMm]: 6 * IN,
    [RESIDENTIAL_PARAM.casingWidthMm]: 3.5 * IN,
    [RESIDENTIAL_PARAM.casingStockLengthMm]: 10 * FT,
    [RESIDENTIAL_PARAM.headFlashingOverhangMm]: 0.5 * IN,
    [RESIDENTIAL_PARAM.cornerBoardWidthMm]: 5.5 * IN,
    [RESIDENTIAL_PARAM.cornerBoardStockLengthMm]: 10 * FT,
  });
  const north = wall("w_north", { x: 24 * FT, y: 16 * FT }, { x: 0, y: 16 * FT }, 9 * FT, {
    [ARCH_SHARED_PARAM.isExternal]: true,
    [RESIDENTIAL_PARAM.claddingSystem]: "panel_siding",
    [RESIDENTIAL_PARAM.claddingPanelWidthMm]: 4 * FT,
    [RESIDENTIAL_PARAM.claddingPanelHeightMm]: 8 * FT,
  });
  const w1 = opening("win_lap", south, "window", win1OffsetMm, win1WidthMm, 48 * IN, 36 * IN, {
    [RESIDENTIAL_PARAM.headFlashingSpecified]: true,
  });
  const d1 = opening("door_main", south, "door", 18 * FT, 36 * IN, 80 * IN, 0, {
    [RESIDENTIAL_PARAM.headFlashingSpecified]: true,
  });
  const w2 = opening("win_bnb", east, "window", bnbOffsetMm, bnbWidthMm, 48 * IN, 36 * IN, {
    [RESIDENTIAL_PARAM.headFlashingSpecified]: true,
  });
  const roof = roofOf({
    outline: ring([-1, -1], [25, -1], [25, 17], [-1, 17]),
    form: "gable",
    slope: { directionDeg: 90, rise: 0.5 },
    values: {
      [RESIDENTIAL_PARAM.soffitDepthMm]: 12 * IN,
      [RESIDENTIAL_PARAM.fasciaHeightMm]: 7.25 * IN,
      [RESIDENTIAL_PARAM.friezeHeightMm]: 5.5 * IN,
      [RESIDENTIAL_PARAM.fasciaStockLengthMm]: 16 * FT,
    },
  });

  return modelOf([LEVEL, south, east, north, w1, d1, w2, roof]);
}

function byId(t: EnvelopeTakeoff, id: string) {
  const hit = t.walls.find((w) => w.wallId === id);
  if (!hit) throw new Error(`Missing wall ${id}`);
  return hit;
}

describe("reactive exterior cladding, WRB & opening trim", () => {
  it("updates lap siding, board-and-batten, WRB tape (separate from rolls), casing cut-stock, head flashing, and roof profiles", () => {
    const before = takeoffOf(houseBase(6 * FT, 30 * IN, 6 * FT, 24 * IN));
    const after = takeoffOf(houseBase(8 * FT, 72 * IN, 7.5 * FT, 60 * IN));

    const lapBefore = byId(before, "w_south");
    const lapAfter = byId(after, "w_south");
    const bnbBefore = byId(before, "w_east");
    const bnbAfter = byId(after, "w_east");
    const panelWall = byId(after, "w_north");

    // 16 courses. The door takes 11 whole ones and only notches the 12th; the window takes courses 7 to 12.
    expect(lapBefore.lapSiding!.netMm).toBeCloseTo(336 * FT, 0);
    expect(lapAfter.lapSiding!.netMm).toBeCloseTo(315 * FT, 0);
    expect(lapBefore.netAreaMm2 - lapAfter.netAreaMm2).toBeCloseTo(42 * IN * 48 * IN, 0);

    // Boards and battens wholly in the window's width stop below it and start again above; ones on its edge run past.
    expect(bnbBefore.boardAndBatten!.boards.netMm).toBeCloseTo(136 * FT, 0);
    expect(bnbAfter.boardAndBatten!.boards.netMm).toBeCloseTo(124 * FT, 0);
    expect(bnbBefore.boardAndBatten!).toMatchObject({ boardPieceCount: 18, battenPieceCount: 16 });
    expect(bnbAfter.boardAndBatten!).toMatchObject({ boardPieceCount: 21, battenPieceCount: 19 });
    expect(bnbBefore.boardAndBatten!.battens.netMm).toBeCloseTo(131 * FT, 0);
    expect(bnbAfter.boardAndBatten!.battens.netMm).toBeCloseTo(119 * FT, 0);

    expect(panelWall.panelSiding).toMatchObject({ fullPanelCount: 6, cutPanelCount: 6, totalPanelCount: 12 });

    // WRB field membrane stays independent of opening flashing tape.
    for (const t of [lapBefore, lapAfter]) {
      expect(t.wrb).toMatchObject({ courseCount: 1, rollCount: 1 });
      expect(t.wrb!.totalMembraneLengthMm).toBeCloseTo(24 * FT, 1);
    }
    expect(lapBefore.wrb!.flashingTape.perimeterMm).toBeCloseTo(388 * IN, 1);
    expect(lapAfter.wrb!.flashingTape.perimeterMm).toBeCloseTo(472 * IN, 1);
    expect(lapAfter.wrb!.flashingTape.lapReturnAreaMm2).toBeCloseTo(472 * IN * 6 * IN, 0);

    // Casing cut-stock is grouped by profile and reacts cleanly.
    expect(after.casingStockGroups).toHaveLength(1);
    expect(before.totals.casingNetMm).toBeCloseTo(531 * IN, 0);
    expect(after.totals.casingNetMm).toBeCloseTo(687 * IN, 0);

    const w1FlashBefore = before.openings.find((o) => o.openingId === "win_lap")!.headFlashingLengthMm;
    const w1FlashAfter = after.openings.find((o) => o.openingId === "win_lap")!.headFlashingLengthMm;
    expect(w1FlashAfter - w1FlashBefore).toBeCloseTo(42 * IN, 1);

    // Corner board width is wired into stock group profile label (in display units).
    expect(after.cornerBoards.cornerCount).toBe(2);
    expect(after.cornerBoards.stickCount).toBe(4);
    expect(after.cornerBoards.stockGroups[0]!.profileLabel).toContain(lengthText(5.5 * IN, DEFAULT_UNIT_SYSTEM));

    // Roof fascia & frieze heights are wired into labels/profiles (in display units).
    const roof = after.roofs[0]!;
    expect(roof.eaveLengthMm).toBeCloseTo(52 * FT, 1);
    expect(roof.rakeLengthMm).toBeCloseTo(36 * FT * Math.hypot(1, 0.5), 1);
    expect(roof.fasciaLabel).toContain(lengthText(7.25 * IN, DEFAULT_UNIT_SYSTEM));
    expect(roof.friezeLabel).toContain(lengthText(5.5 * IN, DEFAULT_UNIT_SYSTEM));
    // Each 26 ft eave is a 16 and a 10; each half rake is 10.06 ft.
    expect(roof.fasciaStock!.stickCount).toBe(8);
  });

  it("excludes collinear straight wall segments from corner board counts while counting real 90-degree corners", () => {
    const segA = wall("w_col_a", { x: 0, y: 0 }, { x: 10 * FT, y: 0 }, 8 * FT, {
      [RESIDENTIAL_PARAM.claddingSystem]: "lap_siding",
      [RESIDENTIAL_PARAM.claddingExposureMm]: 7 * IN,
      [RESIDENTIAL_PARAM.claddingStockLengthMm]: 12 * FT,
      [RESIDENTIAL_PARAM.cornerBoardStockLengthMm]: 10 * FT,
    });
    const segB = wall("w_col_b", { x: 10 * FT, y: 0 }, { x: 20 * FT, y: 0 }, 8 * FT, {
      [RESIDENTIAL_PARAM.claddingSystem]: "lap_siding",
      [RESIDENTIAL_PARAM.claddingExposureMm]: 7 * IN,
      [RESIDENTIAL_PARAM.claddingStockLengthMm]: 12 * FT,
      [RESIDENTIAL_PARAM.cornerBoardStockLengthMm]: 10 * FT,
    });
    const turn = wall("w_turn", { x: 20 * FT, y: 0 }, { x: 20 * FT, y: 12 * FT }, 8 * FT, {
      [RESIDENTIAL_PARAM.claddingSystem]: "lap_siding",
      [RESIDENTIAL_PARAM.claddingExposureMm]: 7 * IN,
      [RESIDENTIAL_PARAM.claddingStockLengthMm]: 12 * FT,
      [RESIDENTIAL_PARAM.cornerBoardStockLengthMm]: 10 * FT,
    });
    const takeoff = takeoffOf(modelOf([LEVEL, segA, segB, turn]));
    expect(takeoff.cornerBoards).toMatchObject({ cornerCount: 1, insideCornerCount: 0, stickCount: 2 });
  });

  it("keeps casing cut-stock groups separate when walls differ in casing width or stock length and honors zero WRB horizontal lap", () => {
    const wA = wall("w_a", { x: 0, y: 0 }, { x: 12 * FT, y: 0 }, 8 * FT, {
      [RESIDENTIAL_PARAM.claddingSystem]: "lap_siding",
      [RESIDENTIAL_PARAM.claddingExposureMm]: 7 * IN,
      [RESIDENTIAL_PARAM.claddingStockLengthMm]: 12 * FT,
      [RESIDENTIAL_PARAM.casingWidthMm]: 3.5 * IN,
      [RESIDENTIAL_PARAM.casingStockLengthMm]: 10 * FT,
      [RESIDENTIAL_PARAM.wrbRollWidthMm]: 9 * FT,
      [RESIDENTIAL_PARAM.wrbRollLengthMm]: 30 * FT,
      [RESIDENTIAL_PARAM.wrbHorizontalLapMm]: 0,
      [RESIDENTIAL_PARAM.claddingWastePct]: 10,
    });
    const wB = wall("w_b", { x: 0, y: 20 * FT }, { x: 12 * FT, y: 20 * FT }, 8 * FT, {
      [RESIDENTIAL_PARAM.claddingSystem]: "lap_siding",
      [RESIDENTIAL_PARAM.claddingExposureMm]: 7 * IN,
      [RESIDENTIAL_PARAM.claddingStockLengthMm]: 12 * FT,
      [RESIDENTIAL_PARAM.casingWidthMm]: 5.5 * IN,
      [RESIDENTIAL_PARAM.casingStockLengthMm]: 12 * FT,
    });
    const winA = opening("wa", wA, "window", 6 * FT, 36 * IN, 48 * IN, 36 * IN);
    const winB = opening("wb", wB, "window", 6 * FT, 36 * IN, 48 * IN, 36 * IN);
    const t = takeoffOf(modelOf([LEVEL, wA, wB, winA, winB]));
    expect(t.casingStockGroups).toHaveLength(2);
    expect(byId(t, "w_a").wrb!.flashingTape.lapReturnAreaMm2).toBe(0);
    // 14 courses of 12 ft; the window cuts courses 7 to 12 to two 4.5 ft pieces, one plank each. Wall A adds 10%.
    expect(t.totals).toMatchObject({ lapPlankCount: 28, orderLapPlankCount: 16 + 14 });
  });

  it("changes lap siding cut-stock piece lengths immediately on a pure horizontal move without resizing", () => {
    const tA = computeModelEnvelopeTakeoff(houseBase(12 * FT, 48 * IN, 6 * FT, 24 * IN).elements);
    const tB = computeModelEnvelopeTakeoff(houseBase(4 * FT, 48 * IN, 6 * FT, 24 * IN).elements);
    expect(byId(tA, "w_south").lapSiding!.pieces.map((p) => p.lengthMm)).not.toEqual(
      byId(tB, "w_south").lapSiding!.pieces.map((p) => p.lengthMm),
    );
  });

  it("uses cut-stock planning via cladding_order calc", () => {
    const res = runPackCalc(packSet, {
      calc: RESIDENTIAL_CALC.claddingOrder,
      inputs: {
        cladding_system: "lap_siding",
        wall_length_ft: 16,
        wall_height_ft: 9,
        exposure_in: 7,
        stock_length_ft: 12,
        casing_width_in: 3.5,
        head_flashing_overhang_in: 0.5,
        openings: [
          { id: "W1", opening_type: "window", offset_ft: 5, width_in: 36, height_in: 48, sill_in: 36 },
          { id: "W2", opening_type: "window", offset_ft: 11, width_in: 36, height_in: 48, sill_in: 36 },
        ],
      },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.run.values.find((v) => v.key === "casing_lf")?.value).toBeCloseTo((2 * 182) / 12, 1);
    expect(res.run.values.find((v) => v.key === "head_flashing_lf")?.value).toBeCloseTo((2 * (36 + 7 + 1)) / 12, 1);
  });

  it("honors explicit head_flashing_specified: false even with overhang set, and checks bounds & incomplete cladding", () => {
    const wClad = wall("w_bad_clad", { x: 0, y: 0 }, { x: 10 * FT, y: 0 }, 8 * FT, {
      [ARCH_SHARED_PARAM.isExternal]: true,
      [RESIDENTIAL_PARAM.claddingSystem]: "lap_siding",
    });
    const wNoSys = wall("w_no_sys", { x: 10 * FT, y: 0 }, { x: 20 * FT, y: 0 }, 8 * FT, {
      [ARCH_SHARED_PARAM.isExternal]: true,
    });
    const winExplicitFalse = opening("win_no_flash", wClad, "window", 4 * FT, 36 * IN, 48 * IN, 36 * IN, {
      [RESIDENTIAL_PARAM.headFlashingSpecified]: false,
      [RESIDENTIAL_PARAM.headFlashingOverhangMm]: 12.7,
    });
    const winOutOfBounds = opening("win_oob", wClad, "window", 9.5 * FT, 48 * IN, 48 * IN, 60 * IN, {
      [RESIDENTIAL_PARAM.headFlashingSpecified]: true,
    });

    const m = modelOf([LEVEL, wClad, wNoSys, winExplicitFalse, winOutOfBounds]);
    const takeoff = computeModelEnvelopeTakeoff(m.elements);
    expect(takeoff.openings.find((o) => o.openingId === "win_no_flash")?.headFlashingSpecified).toBe(false);

    const findings = withPackSet(packSet, () => runPackLint(m, packSet));
    const flash = findings.filter((f) => f.rule === RESIDENTIAL_LINT.exteriorOpeningFlashing);
    const bounds = findings.filter((f) => f.rule === RESIDENTIAL_LINT.exteriorOpeningBounds);
    expect(flash.some((f) => f.elementIds.includes("win_no_flash") && f.severity === "warning")).toBe(true);
    expect(bounds.some((f) => f.elementIds.includes("win_oob") && f.severity === "error" && f.message.includes("past the wall end"))).toBe(true);
    expect(bounds.some((f) => f.elementIds.includes("win_oob") && f.message.includes("above the wall top"))).toBe(true);

    const incomplete = findings.filter((f) => f.rule === RESIDENTIAL_LINT.claddingIncomplete);
    expect(incomplete.some((f) => f.elementIds.includes("w_bad_clad") && f.message.includes(RESIDENTIAL_PARAM.claddingExposureMm))).toBe(true);
    expect(incomplete.some((f) => f.elementIds.includes("w_no_sys") && f.message.includes("no residential cladding system"))).toBe(true);
  });

  it("cuts siding at the same height above the wall's base whatever its base offset", () => {
    const at = (baseFt: number) =>
      draw(modelOf([LEVEL]), [drawWall("w", "lv1", [0, 0], [20, 0], 9, LAP, baseFt), drawOpening("win", "w", "window", 10, 36, 48, 36, FLASHED)]);
    const flat = byId(takeoffOf(at(0)), "w");
    // 10 whole courses of 20 ft, and 6 beside the window in two 8.5 ft pieces, two to a plank.
    expect(flat.lapSiding!.pieces).toHaveLength(22);
    expect(flat.lapSiding!.netMm).toBeCloseTo(302 * FT, 0);
    expect(flat.lapSiding!.stickCount).toBe(16);
    for (const baseFt of [2, -3]) {
      const m = at(baseFt);
      const raised = byId(takeoffOf(m), "w");
      expect(raised.minBaseMm).toBeCloseTo(baseFt * FT, 1);
      expect(raised.lapSiding!.pieces.map((p) => p.lengthMm)).toEqual(flat.lapSiding!.pieces.map((p) => p.lengthMm));
      expect(raised.netAreaMm2).toBeCloseTo(flat.netAreaMm2, 0);
      expect(lintOf(m, RESIDENTIAL_LINT.exteriorOpeningFlashing)).toEqual([]);
    }
  });

  it("notches boards that an opening only partly overlaps and cuts the ones it takes whole", () => {
    const w = wall("w", { x: 0, y: 0 }, { x: 10 * FT, y: 0 }, 9 * FT, {
      [RESIDENTIAL_PARAM.claddingSystem]: "board_and_batten",
      [RESIDENTIAL_PARAM.claddingPanelWidthMm]: 12 * IN,
      [RESIDENTIAL_PARAM.claddingBattenSpacingMm]: 12 * IN,
      [RESIDENTIAL_PARAM.claddingBattenWidthMm]: 2.5 * IN,
      [RESIDENTIAL_PARAM.claddingStockLengthMm]: 9 * FT,
    });
    // 4 ft 3 in to 6 ft 3 in: one whole board between two notched ones.
    const bnb = byId(takeoffOf(modelOf([LEVEL, w, opening("win", w, "window", 5.25 * FT, 24 * IN, 48 * IN, 36 * IN)])), "w").boardAndBatten!;
    expect(bnb.boards.netMm).toBeCloseTo(86 * FT, 0);
    expect(bnb.boardPieceCount).toBe(11);
    expect(bnb.battens.netMm).toBeCloseTo(73 * FT, 0);
    expect(bnb.battenPieceCount).toBe(11);
  });

  it("covers a raked gable wall to its long points", () => {
    const lap = gableEnd({ [RESIDENTIAL_PARAM.claddingSystem]: "lap_siding", [RESIDENTIAL_PARAM.claddingExposureMm]: 12 * IN, [RESIDENTIAL_PARAM.claddingStockLengthMm]: 24 * FT });
    const lapPieces = byId(takeoffOf(modelOf([LEVEL, lap])), "w_gable").lapSiding!.pieces.map((p) => Math.round((p.lengthMm / FT) * 100) / 100);
    expect(lapPieces).toEqual([24, 24, 24, 24, 24, 24, 24, 24, 24, 20, 16, 12, 8, 4]);

    const boards = gableEnd({
      [RESIDENTIAL_PARAM.claddingSystem]: "board_and_batten",
      [RESIDENTIAL_PARAM.claddingPanelWidthMm]: 4 * FT,
      [RESIDENTIAL_PARAM.claddingBattenSpacingMm]: 4 * FT,
      [RESIDENTIAL_PARAM.claddingBattenWidthMm]: 2.5 * IN,
      [RESIDENTIAL_PARAM.claddingStockLengthMm]: 16 * FT,
    });
    const boardPieces = byId(takeoffOf(modelOf([LEVEL, boards])), "w_gable").boardAndBatten!.boards.pieces.map((p) => Math.round((p.lengthMm / FT) * 100) / 100);
    expect(boardPieces).toEqual([10, 12, 14, 14, 12, 10]);

    const panels = gableEnd({ [RESIDENTIAL_PARAM.claddingSystem]: "panel_siding", [RESIDENTIAL_PARAM.claddingPanelWidthMm]: 4 * FT, [RESIDENTIAL_PARAM.claddingPanelHeightMm]: 8 * FT });
    expect(byId(takeoffOf(modelOf([LEVEL, panels])), "w_gable").panelSiding).toMatchObject({ fullPanelCount: 6, cutPanelCount: 6 });

    // The top is 9 ft at this window's near jamb and 10 ft over its middle. Its head is at 9.5 ft.
    const poking = opening("win_rake", lap, "window", 4 * FT, 48 * IN, 48 * IN, 66 * IN, FLASHED);
    const inside = opening("win_ridge", lap, "window", 12 * FT, 48 * IN, 48 * IN, 66 * IN, FLASHED);
    const found = lintOf(modelOf([LEVEL, lap, poking, inside]), RESIDENTIAL_LINT.exteriorOpeningBounds);
    expect(found.map((f) => [...f.elementIds].sort())).toEqual([["w_gable", "win_rake"]]);
    expect(found[0]?.message).toContain(`${lengthText(0.5 * FT, DEFAULT_UNIT_SYSTEM)} above the wall top`);
  });

  it("wraps a 9 ft wall in one course of a 9 ft roll and counts rolls once for the model", () => {
    const wrap = (id: string, y: number, lengthFt: number, heightFt: number, rollWidthFt = 9) =>
      wall(id, { x: 0, y: y * FT }, { x: lengthFt * FT, y: y * FT }, heightFt * FT, {
        ...LAP,
        [RESIDENTIAL_PARAM.wrbRollWidthMm]: rollWidthFt * FT,
        [RESIDENTIAL_PARAM.wrbRollLengthMm]: 100 * FT,
        [RESIDENTIAL_PARAM.wrbHorizontalLapMm]: 6 * IN,
        [RESIDENTIAL_PARAM.wrbVerticalLapMm]: 6 * IN,
      });
    const four = takeoffOf(modelOf([LEVEL, ...[0, 20, 40, 60].map((y, i) => wrap(`w${i}`, y, 10, 9))]));
    expect(four.walls.map((w) => w.wrb!.courseCount)).toEqual([1, 1, 1, 1]);
    expect(four.totals).toMatchObject({ wrbRollCount: 1, orderWrbRollCount: 1 });

    // 120 ft of wall needs a second roll and one 6 in. splice.
    const long = takeoffOf(modelOf([LEVEL, wrap("a", 0, 60, 9), wrap("b", 20, 60, 9)]));
    expect(long.wrbRollGroups).toHaveLength(1);
    expect(long.wrbRollGroups[0]).toMatchObject({ rollCount: 2, orderRollCount: 2 });
    expect(long.wrbRollGroups[0]!.membraneMm).toBeCloseTo(120.5 * FT, 1);

    // One foot over the roll takes a second course. A 3 ft roll gains 2.5 ft a course after the first.
    const courses = (heightFt: number, rollFt: number) => takeoffOf(modelOf([LEVEL, wrap("w", 0, 10, heightFt, rollFt)])).walls[0]!.wrb!.courseCount;
    expect([courses(10, 9), courses(9, 3), courses(8, 3)]).toEqual([2, 4, 3]);
  });

  it("counts outside corners on each storey and leaves inside corners out, whichever way the walls were drawn", () => {
    const outline = [[0, 0], [0, 20], [10, 20], [10, 10], [30, 10], [30, 0]] as const;
    const storey = (level: Level, heightFt: number) =>
      outline.map((from, i) => drawWall(`${level.id}_${i}`, level.id, from, outline[(i + 1) % outline.length] ?? from, heightFt, { ...LAP, [RESIDENTIAL_PARAM.cornerBoardStockLengthMm]: 12 * FT }));
    const roomOn = (level: Level): BimElement => ({
      id: asElementId(`room_${level.id}`),
      kind: "room",
      version: 1,
      authoredRev: {},
      number: level.id,
      name: "Living",
      outline: ring(...outline),
      areaSqM: 37,
      placement: { kind: "area", levelId: level.id, outline: ring(...outline), offsetMm: 0, vertical: "bottom" },
    });
    // Drawn clockwise, so only the rooms say which side is outside.
    const t = takeoffOf(draw(modelOf([LEVEL, LEVEL_2, roomOn(LEVEL), roomOn(LEVEL_2)]), [...storey(LEVEL, 9), ...storey(LEVEL_2, 8)]));
    expect(t.cornerBoards).toMatchObject({ cornerCount: 10, insideCornerCount: 2, stickCount: 20 });
    const lengths = t.cornerBoards.stockGroups.flatMap((g) => g.pieces.map((p) => Math.round(p.lengthMm / FT)));
    expect([lengths.filter((l) => l === 9).length, lengths.filter((l) => l === 8).length]).toEqual([10, 10]);
    expect(t.notes.some((n) => n.startsWith("2 inside corners"))).toBe(true);
  });

  it("gives each wall's corner board its own stated size over its neighbour's and the caller's", () => {
    const board = (widthIn: number, stockFt: number): Values => ({ ...LAP, [RESIDENTIAL_PARAM.cornerBoardWidthMm]: widthIn * IN, [RESIDENTIAL_PARAM.cornerBoardStockLengthMm]: stockFt * FT });
    const a = wall("a", { x: 0, y: 0 }, { x: 10 * FT, y: 0 }, 9 * FT, board(5.5, 12));
    const b = wall("b", { x: 10 * FT, y: 0 }, { x: 10 * FT, y: 10 * FT }, 9 * FT, board(7.25, 10));
    const c = wall("c", { x: 10 * FT, y: 10 * FT }, { x: 0, y: 10 * FT }, 9 * FT, LAP);
    const defaults = { cornerBoardWidthMm: 3.5 * IN, cornerBoardStockLengthMm: 16 * FT };
    const sizes = (t: EnvelopeTakeoff) => t.cornerBoards.stockGroups.map((g) => [Math.round((g.widthMm ?? 0) / IN * 100) / 100, Math.round(g.stockLengthMm / FT), g.pieces.length]);
    expect(sizes(takeoffOf(modelOf([LEVEL, a, b, c]), defaults))).toEqual([[5.5, 12, 1], [7.25, 10, 3]]);
    expect(sizes(takeoffOf(modelOf([LEVEL, wall("a", a.start, a.end, 9 * FT, LAP), wall("b", b.start, b.end, 9 * FT, LAP)]), defaults))).toEqual([[3.5, 16, 2]]);
  });

  it("leaves plain openings uncased and unflashed openings out of the head flashing total", () => {
    const m = draw(modelOf([LEVEL]), [
      drawWall("w", "lv1", [0, 0], [30, 0], 9, { ...LAP, [RESIDENTIAL_PARAM.casingWidthMm]: 3.5 * IN, [RESIDENTIAL_PARAM.casingStockLengthMm]: 10 * FT }),
      drawOpening("yes", "w", "window", 5, 36, 48, 36, { [RESIDENTIAL_PARAM.headFlashingSpecified]: true }),
      drawOpening("no", "w", "window", 12, 36, 48, 36, { [RESIDENTIAL_PARAM.headFlashingSpecified]: false }),
      drawOpening("hole", "w", "opening", 20, 36, 48, 36),
    ]);
    const t = takeoffOf(m);
    expect(t.totals.headFlashingLengthMm).toBeCloseTo(43 * IN, 1);
    expect(t.totals.casingNetMm).toBeCloseTo(2 * (48 + 48 + 43 + 43) * IN, 0);
    expect(t.openings.find((o) => o.openingId === "hole")).toMatchObject({ casingPiecesMm: [], headFlashingLengthMm: 0, headFlashingSpecified: false });
    expect(t.walls[0]!.openingCount).toBe(3);
  });

  it("names the built-in sizes it assumed, and says to verify them", () => {
    const bare = draw(modelOf([LEVEL]), [drawWall("w", "lv1", [0, 0], [10, 0], 9, LAP), drawOpening("win", "w", "window", 5, 36, 48, 36, FLASHED)]);
    const notes = takeoffOf(bare).notes.join(" ");
    expect(notes).toContain("casing width");
    expect(notes).toContain("saw kerf");
    expect(notes).toContain("verify");
    expect(takeoffOf(bare, { casingWidthMm: 90, kerfMm: 3 }).notes).toEqual([]);
  });

  it("measures roof edges along each face's slope, skewed edges and slope zones included", () => {
    const shed = takeoffOf(modelOf([LEVEL, roofOf({ outline: ring([0, 0], [20, 0], [24, 10], [0, 10]), form: "shed", slope: { directionDeg: 90, rise: 0.5 }, values: { [RESIDENTIAL_PARAM.soffitDepthMm]: 12 * IN } })])).roofs[0]!;
    expect(shed.eaveLengthMm).toBeCloseTo(20 * FT, 0);
    expect(shed.highEdgeLengthMm).toBeCloseTo(24 * FT, 0);
    expect(shed.rakeLengthMm).toBeCloseTo(10 * Math.hypot(1, 0.5) * FT, 0);
    expect(shed.skewEdgeLengthMm).toBeCloseTo(Math.hypot(4, 10, 5) * FT, 0);
    expect(shed.fasciaLengthMm).toBeCloseTo((44 + 10 * Math.hypot(1, 0.5) + Math.hypot(4, 10, 5)) * FT, 0);

    const hip = takeoffOf(modelOf([LEVEL, roofOf({ outline: ring([0, 0], [30, 0], [30, 20], [0, 20]), form: "hip", slope: { directionDeg: 90, rise: 0.5 } })])).roofs[0]!;
    expect(hip.eaveLengthMm).toBeCloseTo(100 * FT, 0);
    expect(hip.fasciaLengthMm).toBeCloseTo(100 * FT, 0);

    // A flat bay beside a sloped one: only the sloped bay has an eave, a high edge and a rake.
    const zoned = takeoffOf(
      modelOf([
        LEVEL,
        roofOf({
          outline: ring([0, 0], [20, 0], [20, 10], [0, 10]),
          zones: [{ outline: ring([0, 0], [10, 0], [10, 10], [0, 10]), directionDeg: 0, rise: 0 }, { outline: ring([10, 0], [20, 0], [20, 10], [10, 10]), directionDeg: 90, rise: 0.5 }],
        }),
      ]),
    ).roofs[0]!;
    expect(zoned.flatEdgeLengthMm).toBeCloseTo(30 * FT, 0);
    expect(zoned.eaveLengthMm).toBeCloseTo(10 * FT, 0);
    expect(zoned.highEdgeLengthMm).toBeCloseTo(10 * FT, 0);
    expect(zoned.rakeLengthMm).toBeCloseTo(10 * Math.hypot(1, 0.5) * FT, 0);

    // A gable can't be drawn on an L, so its edges are refused in words instead of guessed.
    const bad = takeoffOf(modelOf([LEVEL, roofOf({ outline: ring([0, 0], [20, 0], [20, 10], [10, 10], [10, 20], [0, 20]), form: "gable", slope: { directionDeg: 90, rise: 0.5 } })]));
    expect(bad.roofs).toEqual([]);
    expect(bad.notes).toEqual(["Roof roof edges are not measured: its slopes don't cover its outline exactly."]);
  });
});

it("accepting a flashing warning leaves the same opening's later bounds error visible", () => {
  const host = wall("host", { x: 0, y: 0 }, { x: 10 * FT, y: 0 }, 8 * FT, LAP);
  const scene = (x: number) => modelOf([LEVEL, host, opening("window", host, "window", x, 4 * FT, 4 * FT, 2 * FT, {})]);
  const warning = lintOf(scene(5 * FT), RESIDENTIAL_LINT.exteriorOpeningFlashing)[0];
  if (!warning) throw new Error("Expected missing flashing");
  const after = withPackSet(packSet, () => {
    const engine = new LintEngine();
    engine.build(scene(9 * FT));
    return engine.check({ config: DEFAULT_LINT_CONFIG, accepted: new Set([warning.id]) });
  });
  expect(after.find((f) => f.rule === RESIDENTIAL_LINT.exteriorOpeningBounds)).toMatchObject({
    elementIds: ["host", "window"], severity: "error",
  });
  expect(after.some((f) => f.id === warning.id)).toBe(false);
});

it("reports no cladding, bounds or flashing finding on a demolished wall or its opening", () => {
  // No exposure or stock length, a window past the wall's end, and no head flashing.
  const host = wall("w", { x: 0, y: 0 }, { x: 10 * FT, y: 0 }, 9 * FT, {
    [ARCH_SHARED_PARAM.isExternal]: true,
    [RESIDENTIAL_PARAM.claddingSystem]: "lap_siding",
  });
  const win = opening("win", host, "window", 9.5 * FT, 4 * FT, 4 * FT, 3 * FT);
  const rules: readonly string[] = [RESIDENTIAL_LINT.claddingIncomplete, RESIDENTIAL_LINT.exteriorOpeningBounds, RESIDENTIAL_LINT.exteriorOpeningFlashing];
  const found = (w: Wall) => runPackLint(modelOf([LEVEL, w, win]), packSet).map((f) => f.rule).filter((rule) => rules.includes(rule)).sort();
  expect(found(host)).toEqual([...rules].sort());
  expect(found({ ...host, phaseDemolished: "phase-new" })).toEqual([]);
});

it("refuses excessive course, grid and cut counts before expanding an order", () => {
  const model = modelOf([LEVEL, wall("a", { x: 0, y: 0 }, { x: 12 * FT, y: 0 }, 8 * FT, { [ARCH_SHARED_PARAM.isExternal]: true })]);
  for (const envelope of [
    { claddingSystem: "lap_siding", exposureMm: 0.01, stockLengthMm: 20 * FT },
    { claddingSystem: "panel_siding", panelWidthMm: 5, panelHeightMm: 5 },
    { claddingSystem: "lap_siding", exposureMm: 7 * IN, stockLengthMm: 0.01 },
  ]) {
    withPackSet(packSet, () => {
      expect(ENVELOPE_TAKEOFF_READ.run(model, envelope)).toMatchObject({ refused: expect.stringContaining("units") });
      expect(MASTER_TAKEOFF_READ.run(model, { envelope }, WHOLE_MODEL_READ_SCOPE)).toMatchObject({ refused: expect.stringContaining("units") });
    });
  }
});
