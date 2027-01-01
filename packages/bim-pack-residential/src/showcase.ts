// SPDX-License-Identifier: Apache-2.0
/**
 * Opt-in Showcase sheet (`RES-101`) for hosts that load `bim-pack-residential`
 * by choice (`MUTINYBIM_OPT_IN_ADDONS=bim-pack-residential` or `optIn: [addOnPack]`).
 * Returns detached raw kernel commands so the host validates and applies them with its
 * own command schema. Nothing here runs unless a host asks for it.
 *
 * The sheet places a synthetic 20 ft x 14 ft cottage with a gable roof and a 12 ft x 8 ft
 * south composite ledger deck clear of the main Showcase site (42 m south by default):
 * - RES-D1: exterior south entry door with head flashing specified.
 * - RES-W1: south exterior window without head flashing specified (triggers
 *   `residential.exterior_opening_flashing`).
 * - RES-W2: north bedroom egress window meeting the IRC R310.2.1 grade-floor clear-opening
 *   exception (no egress warning).
 * - Deck slab 34 in. (864 mm) above grade without guard railing or ledger flashing specified
 *   (triggers `residential.deck_guard_required` and `residential.deck_ledger_flashing`).
 * Every dimension and setting is synthetic and is not permit compliance guidance.
 */
import type { ModelState, PackReadDef, PackRefusal } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { ARCH_ROOF_KIND, ARCH_SHARED_PARAM, RESIDENTIAL_PARAM, RESIDENTIAL_SCREENING_SHEET_ID, RESIDENTIAL_TAKEOFF_SHEET_ID } from "./ids";
import { DECK_PARAM } from "./decks/parameters";
import { INTERIOR_PARAM } from "./interiors/parameters";
import { ROOF_FOUNDATION_PARAM } from "./roofing-foundation/parameters";

export const RESIDENTIAL_SHOWCASE_READ_ID = "residential.showcase_commands" as const;

export const RESIDENTIAL_SHOWCASE_SHEET = {
  number: "RES-101",
  name: "RESIDENTIAL (OPT-IN ADD-ON): ENVELOPE, DECK & IRC SCREENING",
} as const;

export const RESIDENTIAL_SHOWCASE_MARKS = {
  "RES-D1": "south exterior entry door with head flashing specified",
  "RES-W1": "south window missing head flashing (residential.exterior_opening_flashing)",
  "RES-W2": "north sleeping-room egress window meeting the at-grade clear-opening threshold",
} as const;

export interface ResidentialShowcaseOptions {
  /** Existing host level ID where the cottage, deck, and roof are placed. */
  readonly levelId: string;
  /** Host level name for the plan view's `props.level` (defaults to `"Level 1"`). */
  readonly levelName?: string;
  /** Southwest cottage corner in millimetres (defaults to `{ x: 0, y: -42_000 }`, clear of Showcase). */
  readonly origin?: { readonly x: number; readonly y: number };
  /** Element/view/sheet ID prefix (default `"res"`). Non-default prefixes also suffix marks and sheet numbers. */
  readonly idPrefix?: string;
}

export function residentialShowcaseCommands(
  options: ResidentialShowcaseOptions,
): readonly Record<string, unknown>[] {
  const { levelId } = options;
  const levelName = options.levelName ?? "Level 1";
  const { x, y } = options.origin ?? { x: 0, y: -42_000 };
  const p = options.idPrefix ?? "res";
  const own = p === "res" ? "" : ` [${p}]`;
  const mark = (base: keyof typeof RESIDENTIAL_SHOWCASE_MARKS) => `${base}${own}`;

  const wMm = 6096; // 20 ft
  const dMm = 4267; // 14 ft
  const hMm = 2743; // 9 ft
  const wallThickMm = 140;
  const eaveMm = 305; // 12 in. overhang
  const deckW = 3658; // 12 ft
  const deckD = 2438; // 8 ft
  const deckX0 = x + 1219;

  const wallS = `${p}-wall-s`;
  const wallE = `${p}-wall-e`;
  const wallN = `${p}-wall-n`;
  const wallW = `${p}-wall-w`;
  const door1 = `${p}-door-1`;
  const win1 = `${p}-win-1`;
  const win2 = `${p}-win-2`;
  const roomBed = `${p}-room-bed`;
  const deck1 = `${p}-deck-1`;
  const roof1 = `${p}-roof-1`;
  const viewId = `${p}-view-plan`;
  const sheetId = `${p}-sheet`;

  return [
    {
      type: "add_architecture",
      levelId,
      walls: [
        { wallId: wallS, start: { x, y }, end: { x: x + wMm, y }, thicknessMm: wallThickMm, heightMm: hMm, wallType: "Exterior 2x6 Lap" },
        { wallId: wallE, start: { x: x + wMm, y }, end: { x: x + wMm, y: y + dMm }, thicknessMm: wallThickMm, heightMm: hMm, wallType: "Exterior 2x6 Lap" },
        { wallId: wallN, start: { x: x + wMm, y: y + dMm }, end: { x, y: y + dMm }, thicknessMm: wallThickMm, heightMm: hMm, wallType: "Exterior 2x6 Lap" },
        { wallId: wallW, start: { x, y: y + dMm }, end: { x, y }, thicknessMm: wallThickMm, heightMm: hMm, wallType: "Exterior 2x6 Lap" },
      ],
      openings: [
        { openingId: door1, wallId: wallS, kind: "door", offsetMm: 1829, widthMm: 914, heightMm: 2032, mark: mark("RES-D1") },
        { openingId: win1, wallId: wallS, kind: "window", offsetMm: 4267, widthMm: 914, heightMm: 1219, mark: mark("RES-W1") },
        { openingId: win2, wallId: wallN, kind: "window", offsetMm: 3048, widthMm: 914, heightMm: 1524, mark: mark("RES-W2") },
      ],
      rooms: [
        {
          roomId: roomBed,
          number: p === "res" ? "R-101" : `R-101-${p}`,
          name: "Sleeping Room (Synthetic)",
          heightMm: hMm,
          outline: [
            { x, y },
            { x: x + wMm, y },
            { x: x + wMm, y: y + dMm },
            { x, y: y + dMm },
          ],
        },
      ],
    },
    {
      type: "set_element_values",
      elementIds: [wallS, wallE, wallN, wallW],
      values: {
        [ARCH_SHARED_PARAM.isExternal]: true,
        [ARCH_SHARED_PARAM.thermalTransmittance]: 0.24,
        [RESIDENTIAL_PARAM.claddingSystem]: "lap_siding",
        [RESIDENTIAL_PARAM.claddingExposureMm]: 178,
        [RESIDENTIAL_PARAM.claddingStockLengthMm]: 3658,
      },
    },
    {
      type: "set_element_values",
      elementIds: [door1],
      values: {
        [ARCH_SHARED_PARAM.thermalTransmittance]: 1.05,
        [RESIDENTIAL_PARAM.headFlashingSpecified]: true,
      },
    },
    {
      type: "set_element_values",
      elementIds: [win1],
      values: {
        [ARCH_SHARED_PARAM.thermalTransmittance]: 1.5,
        [ARCH_SHARED_PARAM.glazingAreaFraction]: 0.85,
        [RESIDENTIAL_PARAM.headFlashingSpecified]: false,
        [RESIDENTIAL_PARAM.roomId]: roomBed,
        [RESIDENTIAL_PARAM.operableVentFraction]: 0.5,
      },
    },
    {
      type: "set_element_values",
      elementIds: [win2],
      values: {
        [ARCH_SHARED_PARAM.thermalTransmittance]: 1.5,
        [ARCH_SHARED_PARAM.glazingAreaFraction]: 0.85,
        [RESIDENTIAL_PARAM.headFlashingSpecified]: true,
        [RESIDENTIAL_PARAM.roomId]: roomBed,
        [RESIDENTIAL_PARAM.isEgressOpening]: true,
        [RESIDENTIAL_PARAM.atGradeFloor]: true,
        [RESIDENTIAL_PARAM.netClearAreaFt2]: 5.62,
        [RESIDENTIAL_PARAM.netClearWidthMm]: 762,
        [RESIDENTIAL_PARAM.netClearHeightMm]: 686,
        [RESIDENTIAL_PARAM.operableVentFraction]: 0.5,
      },
    },
    {
      type: "set_element_values",
      elementIds: [roomBed],
      values: {
        [RESIDENTIAL_PARAM.isSleepingRoom]: true,
        [RESIDENTIAL_PARAM.isHabitable]: true,
        [INTERIOR_PARAM.flooringKind]: "lvp",
        [INTERIOR_PARAM.ceilingFinish]: "drywall_5_8",
      },
    },
    {
      type: "create_element",
      elementId: deck1,
      levelId,
      kind: "slab",
      placement: {
        kind: "area",
        outline: [
          { x: deckX0, y: y - deckD },
          { x: deckX0 + deckW, y: y - deckD },
          { x: deckX0 + deckW, y },
          { x: deckX0, y },
        ],
      },
      size: { thicknessMm: 286 },
      values: {
        [DECK_PARAM.isWoodDeck]: true,
        [DECK_PARAM.deckAttachment]: "ledger",
        [DECK_PARAM.deckingMaterial]: "composite",
        [DECK_PARAM.deckHeightAboveGradeMm]: 864,
        [DECK_PARAM.ledgerFlashingSpecified]: false,
      },
    },
    {
      type: "create_element",
      elementId: roof1,
      levelId,
      kind: ARCH_ROOF_KIND,
      placement: {
        kind: "area",
        outline: [
          { x: x - eaveMm, y: y - eaveMm },
          { x: x + wMm + eaveMm, y: y - eaveMm },
          { x: x + wMm + eaveMm, y: y + dMm + eaveMm },
          { x: x - eaveMm, y: y + dMm + eaveMm },
        ],
      },
      size: { thicknessMm: 200 },
      values: {
        "architecture.roof_form": "gable",
        "architecture.slope_rise": 5 / 12,
        "architecture.slope_direction_deg": 90,
        "architecture.base_offset_mm": hMm,
        [ARCH_SHARED_PARAM.thermalTransmittance]: 0.14,
        [ROOF_FOUNDATION_PARAM.roofingKind]: "architectural_shingle",
        [ROOF_FOUNDATION_PARAM.ridgeVentEnabled]: true,
      },
    },
    {
      type: "create_view",
      viewId,
      name: `Residential Cottage & Deck Plan${own}`,
      viewType: "floor_plan",
      crop: {
        min: { x: x - 1500, y: y - deckD - 1500 },
        max: { x: x + wMm + 1500, y: y + dMm + 1500 },
      },
      props: { level: levelName, scale: 48, discipline: "architecture" },
    },
    {
      type: "create_sheet",
      sheetId,
      number: `${RESIDENTIAL_SHOWCASE_SHEET.number}${own}`,
      name: `${RESIDENTIAL_SHOWCASE_SHEET.name}${own}`,
      discipline: "architecture",
      group: "Residential (add-on)",
      sortOrder: 905,
    },
    {
      type: "place_viewport",
      viewportId: `${p}-vp-plan`,
      sheetId,
      viewId,
      center: { x: 460, y: 300 },
    },
    {
      type: "add_field_block", itemId: `${p}-takeoff`, sheetId, at: { x: 24, y: 84 }, textSize: 1.7,
      block: {
        title: "RESIDENTIAL MATERIAL AND REMODEL TAKEOFF", template: "Residential takeoff",
        calc: { template: RESIDENTIAL_TAKEOFF_SHEET_ID }, graphics: { maxWidthMm: 320, cellPaddingMm: 0.6 },
      },
    },
    {
      type: "add_field_block", itemId: `${p}-screening`, sheetId, at: { x: 574, y: 24 }, textSize: 1.7,
      block: {
        title: "ENERGY AND IRC SCREENING", template: "Residential screening",
        calc: { template: RESIDENTIAL_SCREENING_SHEET_ID }, graphics: { maxWidthMm: 216, cellPaddingMm: 0.6 },
      },
    },
    {
      type: "create_text_note",
      itemId: `${p}-showcase-note`,
      ownerId: sheetId,
      at: { x: 24, y: 24 },
      width: 260,
      textSize: 4,
      paragraphs: [
        { runs: [{ text: "RESIDENTIAL SHOWCASE — SYNTHETIC EXAMPLE", bold: true }] },
        { runs: [{ text: "RES-W1 omits head flashing and the raised south ledger deck omits a guard and ledger flashing so screening rules surface both." }] },
        { runs: [{ text: "RES-W2 satisfies the at-grade sleeping-room egress threshold. Run residential.master_takeoff to inspect live envelope, roof, deck, and interior quantities." }] },
      ],
    },
  ];
}

const showcaseInputSchema = z.strictObject({
  levelId: z.string().trim().min(1, "a non-blank levelId"),
  idPrefix: z.string().trim().min(1).max(24).optional(),
  origin: z.strictObject({ x: z.number().finite(), y: z.number().finite() }).optional(),
});

const refuse = (refused: string): PackRefusal => ({ refused });

export const RESIDENTIAL_SHOWCASE_READ: PackReadDef = {
  id: RESIDENTIAL_SHOWCASE_READ_ID,
  label: "Residential live sheets for material takeoff and energy IRC screening on RES-101, with cottage and deck Showcase commands",
  run(model: ModelState, input: unknown) {
    const parsed = showcaseInputSchema.safeParse(input);
    if (!parsed.success) {
      const problems = parsed.error.issues.map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message));
      return refuse(`${RESIDENTIAL_SHOWCASE_READ_ID} input: ${problems.join("; ")}.`);
    }
    const { levelId, idPrefix, origin } = parsed.data;
    const lvl = model.elements[levelId];
    if (!lvl) {
      return refuse(`Level ${levelId} isn't in what this script reads (set reads.levels), or there's no level ${levelId} in the model.`);
    }
    if (lvl.kind !== "level") {
      return refuse(`${levelId} is a ${lvl.kind}, not a level.`);
    }
    return {
      commands: residentialShowcaseCommands({
        levelId,
        levelName: lvl.name,
        ...(idPrefix ? { idPrefix } : {}),
        ...(origin ? { origin } : {}),
      }),
    };
  },
};
