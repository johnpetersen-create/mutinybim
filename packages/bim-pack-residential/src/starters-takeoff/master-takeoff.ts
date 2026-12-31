// SPDX-License-Identifier: Apache-2.0
import { unitSystemOf } from "@permitzip/bim-kernel";
import type { ModelState, PackReadDef } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { computeDeckTakeoff, type DeckTakeoffDefaults } from "../decks";
import { TakeoffDimensionError } from "../shared";
import { deckTakeoffInput } from "../decks/takeoff";
import { computeRemodelScope } from "../energy-remodel";
import { computeModelEnvelopeTakeoff, type EnvelopeDefaults } from "../envelope";
import { computeModelInteriorTakeoff, type InteriorTakeoffDefaults } from "../interiors";
import { interiorReadInput } from "../interiors/takeoff";
import { envelopeReadInput } from "../reads";
import {
  computeRoofingAndFoundationTakeoff,
  roofingFoundationInputSchema,
  type RoofingFoundationDefaults,
} from "../roofing-foundation";
import {
  appendDeckRows,
  appendEnvelopeRows,
  appendInteriorRows,
  appendRemodelRows,
  appendRoofingFoundationRows,
  makeRowPusher,
  type MasterTakeoffRow,
  type MasterTakeoffScopeKind,
} from "./master-takeoff-rows";

export type { MasterTakeoffRow, MasterTakeoffScopeKind };

export const MASTER_TAKEOFF_READ_ID = "residential.master_takeoff" as const;

export interface MasterTakeoffResult {
  readonly format: "residential.master-takeoff/v1";
  readonly rows: readonly MasterTakeoffRow[];
  readonly hazmatNotices: readonly string[];
  readonly notes: readonly string[];
}

export interface MasterTakeoffDefaults {
  readonly envelope?: EnvelopeDefaults;
  readonly decks?: DeckTakeoffDefaults;
  readonly interiors?: InteriorTakeoffDefaults;
  readonly roofingFoundation?: RoofingFoundationDefaults;
  readonly remodel?: { readonly existingYearBuilt?: number };
}

const SCOPE_ORDER: Readonly<Record<MasterTakeoffScopeKind, number>> = {
  demo: 0,
  tie_in: 1,
  new: 2,
};

function compareRows(a: MasterTakeoffRow, b: MasterTakeoffRow): number {
  return (
    SCOPE_ORDER[a.scopeKind] - SCOPE_ORDER[b.scopeKind] ||
    a.trade.localeCompare(b.trade) ||
    a.assemblyKey.localeCompare(b.assemblyKey)
  );
}

/**
 * Aggregates live residential envelope, roofing/foundation/flatwork, wood/composite
 * deck, interior finish/casework/drywall/paint, and phased remodel demo/tie-in
 * quantities into one unified takeoff manifest with zero overlap.
 */
export function computeMasterTakeoff(
  model: Pick<ModelState, "elements" | "connections" | "settings">,
  defaults: MasterTakeoffDefaults = {},
): MasterTakeoffResult {
  const units = unitSystemOf(model);
  const rows: MasterTakeoffRow[] = [];
  const push = makeRowPusher(rows);

  const envelope = computeModelEnvelopeTakeoff(model.elements, defaults.envelope ?? {}, units);
  appendEnvelopeRows(envelope, push);

  const rf = computeRoofingAndFoundationTakeoff(model.elements, defaults.roofingFoundation ?? {});
  appendRoofingFoundationRows(rf, units, push);

  const decks = computeDeckTakeoff(model.elements, defaults.decks ?? {});
  appendDeckRows(decks, push);

  const interiors = computeModelInteriorTakeoff(model.elements, defaults.interiors ?? {}, units);
  appendInteriorRows(model, interiors, push);

  const remodel = computeRemodelScope(model, defaults.remodel ?? {});
  appendRemodelRows(model, remodel, push);

  rows.sort(compareRows);

  return {
    format: "residential.master-takeoff/v1",
    rows,
    hazmatNotices: remodel.hazmat.notices,
    notes: [
      ...envelope.notes,
      ...rf.notes,
      ...decks.notes,
      "Non-duplication boundary: rough framing lumber, structural OSB/plywood sheathing, and truss counts belong to @permitzip/bim-pack-structural and are excluded from this manifest.",
    ],
  };
}

const masterTakeoffInputSchema = z
  .strictObject({
    existing_year_built: z.number().int().min(1600).max(2100).optional(),
    envelope: envelopeReadInput,
    decks: deckTakeoffInput,
    interiors: interiorReadInput,
    roofingFoundation: roofingFoundationInputSchema,
  })
  .optional();

export const MASTER_TAKEOFF_READ: PackReadDef = {
  id: MASTER_TAKEOFF_READ_ID,
  label: "Master residential takeoff for envelope, roofing, foundations, decks, interiors, demolition and tie-ins",
  run(model: ModelState, raw: unknown, scope) {
    const parsed = masterTakeoffInputSchema.safeParse(raw);
    if (!parsed.success) {
      return { refused: parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ") };
    }
    if (scope && !scope.complete) {
      return { refused: "This takeoff needs the whole model. Set reads: { all: true }." };
    }
    const data = parsed.data;
    const defaults: MasterTakeoffDefaults = {
      ...(data?.envelope ? { envelope: data.envelope } : {}),
      ...(data?.decks ? { decks: data.decks } : {}),
      ...(data?.interiors ? { interiors: data.interiors } : {}),
      ...(data?.roofingFoundation ? { roofingFoundation: data.roofingFoundation } : {}),
      ...(data?.existing_year_built !== undefined ? { remodel: { existingYearBuilt: data.existing_year_built } } : {}),
    };
    try {
      return computeMasterTakeoff(model, defaults);
    } catch (error) {
      if (error instanceof TakeoffDimensionError) return { refused: error.message };
      throw error;
    }
  },
};
