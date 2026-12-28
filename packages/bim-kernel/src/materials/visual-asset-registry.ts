import { activePackSet } from "../packs/scope";
import type { PackSet } from "../packs/set";
import {
  VISUAL_ASSET_POINT,
  type VisualAssetCatalogKind,
  type VisualAssetDef,
} from "./visual-asset-contract";

interface VisualAssetLookupIndex {
  readonly all: readonly VisualAssetDef[];
  readonly byId: ReadonlyMap<string, VisualAssetDef>;
  readonly byLowerId: ReadonlyMap<string, VisualAssetDef>;
  readonly byLowerName: ReadonlyMap<string, VisualAssetDef>;
  readonly bySuffix: ReadonlyMap<string, VisualAssetDef>;
}

let firstPartyVisualAssetsByPack: Readonly<Record<string, readonly VisualAssetDef[]>> = {};
let firstPartyVisualAssetsEpoch = 0;

/**
 * Register curated visual assets scoped to specific first-party pack IDs
 * (keyed by pack manifest id).
 * Assets for a pack ID are surfaced in a `PackSet` ONLY when that pack ID is
 * active as a `firstParty: true` pack (never leaking into isolated/synthetic sets
 * or disabled packs), while preserving exact `Pack` reference equality.
 */
export function registerFirstPartyVisualAssets(
  byPackId: Readonly<Record<string, readonly VisualAssetDef[]>>,
): void {
  firstPartyVisualAssetsByPack = byPackId;
  firstPartyVisualAssetsEpoch += 1;
}

function getVisualAssetIndex(packSet: PackSet): VisualAssetLookupIndex {
  return packSet.memo(`kernel.visual_asset.index:${firstPartyVisualAssetsEpoch}`, () => {
    const packItems = packSet.items(VISUAL_ASSET_POINT);
    const byId = new Map<string, VisualAssetDef>();
    const byLowerId = new Map<string, VisualAssetDef>();
    const byLowerName = new Map<string, VisualAssetDef>();
    const bySuffix = new Map<string, VisualAssetDef>();
    const all: VisualAssetDef[] = [];
    const add = (item: VisualAssetDef) => {
      if (byId.has(item.id)) return;
      byId.set(item.id, item);
      all.push(item);
      const lowId = item.id.toLowerCase();
      if (!byLowerId.has(lowId)) byLowerId.set(lowId, item);
      const lowName = item.name.toLowerCase();
      if (!byLowerName.has(lowName)) byLowerName.set(lowName, item);
      const dot = lowId.lastIndexOf(".");
      if (dot >= 0) {
        const suffix = lowId.slice(dot + 1);
        if (suffix && !bySuffix.has(suffix)) bySuffix.set(suffix, item);
      }
    };
    for (const item of packItems) add(item);
    for (const [packId, assets] of Object.entries(firstPartyVisualAssetsByPack)) {
      if (packSet.pack(packId)?.manifest.firstParty === true) {
        for (const item of assets) add(item);
      }
    }
    return { all, byId, byLowerId, byLowerName, bySuffix };
  });
}

/** Every registered visual asset in the active pack set (`kernel.visual_asset` v1). */
export function allVisualAssets(packSet: PackSet = activePackSet()): readonly VisualAssetDef[] {
  return getVisualAssetIndex(packSet).all;
}

/** O(1) lookup of a registered visual asset by exact id, case-insensitive id, name, or dot-suffix. */
export function visualAssetOf(
  ref: string | undefined | null,
  packSet: PackSet = activePackSet(),
): VisualAssetDef | null {
  if (!ref || typeof ref !== "string") return null;
  const trimmed = ref.trim();
  if (!trimmed) return null;
  const idx = getVisualAssetIndex(packSet);
  const exact = idx.byId.get(trimmed);
  if (exact) return exact;
  const lower = trimmed.toLowerCase();
  return idx.byLowerId.get(lower) ?? idx.byLowerName.get(lower) ?? idx.bySuffix.get(lower) ?? null;
}

export interface VisualAssetFilter {
  readonly domain?: string;
  readonly category?: string;
  readonly catalogKind?: VisualAssetCatalogKind;
  readonly componentType?: string;
  /** A material id in the asset's `materialIds`. */
  readonly materialId?: string;
  readonly tag?: string;
  readonly featured?: boolean;
  readonly query?: string;
}

/** Filter registered visual assets cleanly across domains, categories, tags, and search queries. */
export function listVisualAssets(
  filter?: VisualAssetFilter,
  packSet: PackSet = activePackSet(),
): readonly VisualAssetDef[] {
  const all = allVisualAssets(packSet);
  if (!filter) return all;
  const dom = filter.domain?.trim().toLowerCase();
  const cat = filter.category?.trim().toLowerCase();
  const kind = filter.catalogKind;
  const component = filter.componentType?.trim().toLowerCase();
  const material = filter.materialId?.trim();
  const tag = filter.tag?.trim().toLowerCase();
  const q = filter.query?.trim().toLowerCase();
  const featured = filter.featured;
  return all.filter((item) => {
    if (dom && (item.domain ?? "").toLowerCase() !== dom) return false;
    if (cat && (item.category ?? "").toLowerCase() !== cat) return false;
    if (component && (item.componentType ?? "").toLowerCase() !== component) return false;
    if (material && !item.materialIds?.includes(material)) return false;
    if (kind && (item.catalogKind ?? "item") !== kind) return false;
    if (featured !== undefined && Boolean(item.featured) !== featured) return false;
    if (tag && !(item.tags ?? []).some((t) => t.toLowerCase() === tag)) return false;
    if (q) {
      const hay = [
        item.id,
        item.name,
        item.domain ?? "",
        item.category ?? "",
        item.componentType ?? "",
        item.description ?? "",
        ...(item.tags ?? []),
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}
