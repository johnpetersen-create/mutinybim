// SPDX-License-Identifier: Apache-2.0
import { assetCommissioningStatusText } from "../../commissioning/results";
import { ASSET_FIELD_WORDS, assetValuesOf, missingAssetFields, type AssetValues } from "../../qto/asset-values";
import type { FieldProvider, FieldReader } from "../../registry/types";
import { PART_CLASSES } from "./placement";
import { locked } from "./support";

/**
 * Asset register fields every placed part has (#2263): the values the
 * register read gives (`assetRegister`), so a live schedule prints the same
 * rows. Each reads the type, the part and the model; none is typed in here.
 * Empty when the part isn't placed or its type isn't in the model.
 */

const EDIT_TYPE = "Set it on the part type (warranty, life, maintenance, product) or, for a per-unit warranty start, on the part.";
const asset = {
  classes: PART_CLASSES,
  group: "Asset",
  deps: { elementKinds: ["part_type", "room", "space", "level", "run_segment", "run_fitting", "mep_system"] },
  writer: locked(EDIT_TYPE),
} as const;
/** Fields that read the system: also the served-from links and the parts up the supply chain (their marks name it). */
const withLinks = { deps: { ...asset.deps, trackedKinds: ["service_link", "part"] } } as const;

const read = (f: (v: AssetValues) => string | number | null): FieldReader => (el, ctx) => {
  if (el.kind !== "part" || el.planned !== undefined) return null;
  const v = assetValuesOf(ctx.elements, el, ctx.trackRead);
  return v ? f(v) : null;
};

export const ASSET_FIELD_PROVIDER: FieldProvider = {
  id: "asset",
  fields: [
    { ...asset, path: "asset_space_id", label: "Asset space ID", valueType: "text", description: "The space whose outline holds the part's plan point (inferred).", read: read((v) => v.space.value?.id ?? null) },
    { ...asset, ...withLinks, path: "asset_system", label: "Asset systems", valueType: "text", description: "The systems of the runs joined to its connectors, and the upstream links serving the asset, inferred.", read: read((v) => v.system.value?.map((s) => s.name).join(", ") ?? null) },
    { ...asset, path: "asset_manufacturer", label: "Asset manufacturer", valueType: "text", description: "Its own value if the type declares one per unit, else the type's.", read: read((v) => v.manufacturer.value) },
    { ...asset, path: "asset_model", label: "Asset model", valueType: "text", description: "model_number, else a model that isn't \"generic\": its own, else the type's.", read: read((v) => v.model.value) },
    { ...asset, path: "asset_warranty_end", label: "Warranty end", valueType: "text", description: "Warranty start plus its years, in calendar months (YYYY-MM-DD).", read: read((v) => v.warrantyEnd.value) },
    { ...asset, path: "asset_expected_life", label: "Expected life (years)", valueType: "text", description: "The type's expected life in years, as stored.", read: read((v) => (v.expectedLifeYears.value === null ? null : String(v.expectedLifeYears.value))) },
    { ...asset, path: "asset_maintenance", label: "Maintenance", valueType: "text", description: "Each task and how often, in months: \"Replace filters every 3 mo\".", read: read((v) => v.maintenance.value?.map((t) => `${t.task} every ${t.intervalMonths} mo`).join("; ") ?? null) },
    { ...asset, path: "asset_commissioning_status", label: "Commissioning status", valueType: "text", description: "Recorded commissioning status and passed/total step count on this unit.", read: read((v) => assetCommissioningStatusText(v.commissioning)) },
    { ...asset, path: "asset_commissioning_date", label: "Commissioning last recorded", valueType: "text", description: "Most recent recorded commissioning test date (YYYY-MM-DD).", read: read((v) => v.commissioning.lastRecordedOn) },
    { ...asset, path: "asset_commissioning_counts", label: "Commissioning counts", valueType: "text", description: "Recorded passed, failed and total commissioning step counts.", read: read((v) => (v.commissioning.total > 0 ? `${v.commissioning.passed} pass, ${v.commissioning.failed} fail / ${v.commissioning.total}` : null)) },
    { ...asset, ...withLinks, path: "asset_missing", label: "Not recorded", valueType: "text", description: "The register fields this asset has no value for.", read: read((v) => missingAssetFields(v).map((f) => ASSET_FIELD_WORDS[f]).join(", ") || null) },
    { ...asset, ...withLinks, path: "asset_missing_count", label: "Values not recorded", valueType: "quantity", kind: "count", unit: "ea", aggregation: "sum", read: read((v) => missingAssetFields(v).length) },
  ],
};
