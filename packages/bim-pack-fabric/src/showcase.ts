/**
 * Opt-in Showcase calculation sheet (`FAB-001`) and `fabric.showcase_commands` pack read
 * for `@permitzip/bim-pack-fabric`.
 *
 * Places one structural calc sheet (`FAB-001`) with two live side-by-side cases —
 * Saddle (corners up and down, 3D curved) and Flat (all corners level, with flat warning) —
 * both computed live from `fabric.force_density`, with a clear scope note at the bottom.
 */
import { z } from "zod";
import type { PackReadDef, PackRefusal } from "@permitzip/bim-pack/runtime";
import { FABRIC_READ, FABRIC_SHEET } from "./ids";
import { FABRIC_COMPOSITION_READS } from "./composition";
import { sailShowcaseCommands } from "./sail-showcase";
import { cableNetSheetOptions } from "./sheet";
import type { CableNetInput } from "./solver";

export interface FabricShowcaseOptions {
  /** The host level for the modeled sail supports. */
  readonly levelId: string;
  /** Prefix for created sheet and block ids. Default `"fabric"`. */
  readonly idPrefix?: string;
  /** World plan origin for the modeled sail, in mm. Defaults to 24 m west and south of the model origin. */
  readonly origin?: { readonly x: number; readonly y: number };
}

export const FABRIC_SHOWCASE_SHEET_NUMBER = "FAB-001" as const;

/** Made-up Showcase Saddle case: alternating high/low corners (+1.2 m / -1.2 m) with distinct diagonal force densities. */
export const FABRIC_SHOWCASE_SADDLE_INPUT: CableNetInput = {
  anchors_m: {
    A1: [3, 3, 1.2],
    A2: [-3, 3, -1.2],
    A3: [-3, -3, 1.2],
    A4: [3, -3, -1.2],
  },
  branches: [
    { from: "A1", to: "C", q_kN_per_m: 2.5 },
    { from: "A2", to: "C", q_kN_per_m: 2.0 },
    { from: "A3", to: "C", q_kN_per_m: 2.5 },
    { from: "A4", to: "C", q_kN_per_m: 2.0 },
  ],
  loads_kN: {},
};

/** Made-up Showcase Flat case: same plan footprint and force densities, all four corners level at z = 0 (triggers flat warning). */
export const FABRIC_SHOWCASE_FLAT_INPUT: CableNetInput = {
  anchors_m: {
    A1: [3, 3, 0],
    A2: [-3, 3, 0],
    A3: [-3, -3, 0],
    A4: [3, -3, 0],
  },
  branches: FABRIC_SHOWCASE_SADDLE_INPUT.branches,
  loads_kN: {},
};

/** Key Showcase ids created under the default `"fabric"` prefix. */
export const FABRIC_SHOWCASE_IDS = {
  sheetId: "fabric-sheet-fab001",
  titleNoteId: "fabric-fab001-title",
  subtitleNoteId: "fabric-fab001-subtitle",
  saddleBlockId: "fabric-fab001-saddle",
  flatBlockId: "fabric-fab001-flat",
  scopeNoteId: "fabric-fab001-scope",
} as const;

/**
 * Builds the commands that add structural calc sheet `FAB-001` with the
 * Saddle and Flat cases side by side, and `FAB-002` with one sail down to the ground. Returns fresh plain objects each call.
 */
export function fabricShowcaseCommands(options: FabricShowcaseOptions): readonly Record<string, unknown>[] {
  const prefix = options.idPrefix ?? "fabric";
  const isDefault = prefix === "fabric";
  const sheetId = isDefault ? FABRIC_SHOWCASE_IDS.sheetId : `${prefix}-sheet-fab001`;
  const sheetNumber = isDefault ? FABRIC_SHOWCASE_SHEET_NUMBER : `${FABRIC_SHOWCASE_SHEET_NUMBER}-${prefix.toUpperCase()}`;
  const itemId = (suffix: string) => `${prefix}-fab001-${suffix}`;

  return [
    {
      type: "create_sheet",
      sheetId,
      number: sheetNumber,
      name: "CABLE-NET FORCE DENSITY CALCULATIONS",
      discipline: "structure",
      group: "Structural",
      sortOrder: 890,
    },
    {
      type: "create_text_note",
      itemId: itemId("title"),
      ownerId: sheetId,
      at: { x: 32, y: 30 },
      width: 732,
      textSize: 5.5,
      paragraphs: [
        { runs: [{ text: "CABLE-NET FORM-FINDING   /   SADDLE VS. FLAT COMPARISON", bold: true }] },
      ],
    },
    {
      type: "create_text_note",
      itemId: itemId("subtitle"),
      ownerId: sheetId,
      at: { x: 32, y: 48 },
      width: 732,
      textSize: 3.1,
      paragraphs: [
        {
          runs: [
            {
              text: "Made-up Showcase data. Every branch length, tension, anchor pull, nodal residual, and planarity figure below is computed live by fabric.force_density — nothing typed in.",
              bold: false,
            },
          ],
        },
      ],
    },
    {
      type: "add_field_block",
      itemId: itemId("saddle"),
      sheetId,
      at: { x: 32, y: 76 },
      textSize: 2.3,
      block: {
        template: "Cable-net force density: Saddle case",
        title: "CASE 1 — SADDLE (3D CURVED, CORNERS UP & DOWN)",
        calc: {
          template: FABRIC_SHEET.cableNet,
          options: cableNetSheetOptions("Saddle (3D curved)", FABRIC_SHOWCASE_SADDLE_INPUT, "model"),
        },
        graphics: {
          maxWidthMm: 358,
          textSizeMm: 2.3,
          cellPaddingMm: 1.8,
        },
      },
    },
    {
      type: "add_field_block",
      itemId: itemId("flat"),
      sheetId,
      at: { x: 406, y: 76 },
      textSize: 2.3,
      block: {
        template: "Cable-net force density: Flat case",
        title: "CASE 2 — FLAT (ALL CORNERS LEVEL, FLAT WARNING)",
        calc: {
          template: FABRIC_SHEET.cableNet,
          options: cableNetSheetOptions("Flat (level corners)", FABRIC_SHOWCASE_FLAT_INPUT, "model"),
        },
        graphics: {
          maxWidthMm: 358,
          textSizeMm: 2.3,
          cellPaddingMm: 1.8,
        },
      },
    },
    {
      type: "create_text_note",
      itemId: itemId("scope"),
      ownerId: sheetId,
      at: { x: 32, y: 530 },
      width: 732,
      textSize: 3.1,
      paragraphs: [
        {
          runs: [
            { text: "SCOPE & LIMITATIONS: ", bold: true },
            {
              text: "Pin-jointed cable net, force density method (Schek 1974). It doesn't cover membrane stress, stretch, wind or cutting patterns. Anchor pulls report the force the cable net applies to each anchor; reverse signs for support reactions.",
              bold: false,
            },
          ],
        },
      ],
    },
    ...sailShowcaseCommands(prefix, options.levelId, options.origin),
  ];
}

const FABRIC_SHOWCASE_INPUT = z.strictObject({
  levelId: z.string().trim().min(1, "a non-blank id"),
  idPrefix: z.string().trim().min(1).optional(),
  origin: z.strictObject({ x: z.number().finite(), y: z.number().finite() }).optional(),
});

const refuseRead = (refused: string): PackRefusal => ({ refused });

export const FABRIC_PACK_READS: readonly PackReadDef[] = [
  ...FABRIC_COMPOSITION_READS,
  {
    id: FABRIC_READ.showcaseCommands,
    label: "Fabric: the commands that add structural calc sheets FAB-001 (Saddle vs. Flat cable nets) and FAB-002 (one sail with two modeled masts and four stays)",
    run(model, input) {
      const parsed = FABRIC_SHOWCASE_INPUT.safeParse(input);
      if (!parsed.success) {
        return refuseRead(
          `${FABRIC_READ.showcaseCommands} input: ${parsed.error.issues.map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message)).join("; ")}.`,
        );
      }
      const lvl = model.elements[parsed.data.levelId];
      if (!lvl) {
        return refuseRead(
          `No level ${parsed.data.levelId} in what this read can see (missing, or outside the script's reads: set reads.levels).`,
        );
      }
      if (lvl.kind !== "level") {
        return refuseRead(`${parsed.data.levelId} is a ${lvl.kind}, not a level.`);
      }
      return { commands: fabricShowcaseCommands(parsed.data) };
    },
  },
];
