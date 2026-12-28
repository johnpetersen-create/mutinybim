import { defineExtensionPoint } from "../packs/contract";

/**
 * Broad catalog role of a registered visual asset (`kernel.visual_asset` v1).
 * Kept domain-neutral so every add-on pack, vendor library, or hosted community
 * catalog can classify assets without kernel edits.
 */
export const VISUAL_ASSET_CATALOG_KINDS = [
  "item",
  "vegetation",
  "context",
  "assembly",
  "general",
] as const;

export type VisualAssetCatalogKind = (typeof VISUAL_ASSET_CATALOG_KINDS)[number];

export const VISUAL_ASSET_DIMENSION_BASES = ["illustrative", "verified_product"] as const;

export type VisualAssetDimensionBasis = (typeof VISUAL_ASSET_DIMENSION_BASES)[number];

/** Optional physical bounding box of a visual asset in model millimetres. */
export interface VisualAssetBoundsMm {
  readonly widthMm: number;
  readonly depthMm: number;
  readonly heightMm: number;
}

/**
 * Shared visual asset definition contributed by add-ons or host catalogs
 * (`kernel.visual_asset` v1).
 *
 * Keeps visual display geometry cleanly separated from kernel analytical/clash
 * solids: any part type, scatter group, or element can reference a registered
 * asset by `id` (or attach its `uri` directly) while preserving deterministic
 * solids for clashes, quantities, and 2D drawings.
 */
export interface VisualAssetDef {
  readonly id: string;
  readonly name: string;
  /** Open domain/pack identifier for catalog filtering (contributed by add-ons). */
  readonly domain?: string;
  /** Open category label for grouping in browsers (contributed by add-ons). */
  readonly category?: string;
  /** Broad catalog role (default "item"). */
  readonly catalogKind?: VisualAssetCatalogKind;
  readonly description?: string;
  readonly tags?: readonly string[];
  /** Asset URI (`https://`, `/...`, or `data:model/gltf-binary;base64,...`). */
  readonly uri: string;
  /** Binary glTF (`.glb`) or JSON glTF (`.gltf`). Default "glb". */
  readonly format?: "glb" | "gltf";
  /** Uniform scale multiplier when mounted (default 1). */
  readonly scale?: number;
  /** Optional local mounting offset `[x, y, z]` in model millimetres. */
  readonly offsetMm?: readonly [number, number, number];
  /** Optional yaw rotation around +Z in degrees (default 0). */
  readonly rotationDeg?: number;
  /** Approximate physical envelope in millimetres for UI preview cards & placement spacing. */
  readonly boundsMm?: VisualAssetBoundsMm;
  /** Optional representative `#rrggbb` swatch color for lightweight UI cards. */
  readonly previewColor?: string;
  /** Optional thumbnail image URI (`https://`, `/...`, or `data:image/...`). */
  readonly thumbnailUri?: string;
  /** Optional related material ids (`kernel.material`) used by or recommended with this asset. */
  readonly materialIds?: readonly string[];
  /** True when curated as a featured starter item in asset browsers. */
  readonly featured?: boolean;
  /** Optional SPDX license identifier (e.g. "Apache-2.0", "CC0-1.0"). */
  readonly license?: string;
  /** Optional creator or publisher display name (supports future community libraries). */
  readonly author?: string;
  /** Optional catalog source identifier (e.g. "builtin", "community", "firm"). */
  readonly source?: string;
  /** A mesh to picture in place of `uri` on a card: a short length of a long piece. */
  readonly previewUri?: string | undefined;
  /** What kind of piece it is, for a browser's filter ("Beam", "Hanger"). Narrower than `category`. */
  readonly componentType?: string;
  /** The built-in part type a browser places for this asset. That part has its own geometry; this is how it looks. */
  readonly partTypeId?: string;
  /** The `kernel.part_visual` row that draws this at a part's own size. Attaching such an asset names the row and never copies this mesh. */
  readonly partVisualId?: string;
  /** Where the asset's insertion point is and which way it runs, in plain words. */
  readonly origin?: string;
  /** What its sizes are: a generic picture, or a named product's own dimensions, used with permission. Left out: not said. */
  readonly dimensionBasis?: VisualAssetDimensionBasis;
  /** Optional download/use counter populated by hosted community catalogs. */
  readonly downloadCount?: number;
}

export const VISUAL_ASSET_POINT = defineExtensionPoint<VisualAssetDef>({
  id: "kernel.visual_asset",
  version: 1,
  label: "Visual assets",
  idOf: (row) => row.id,
});

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const SAFE_ASSET_URI_RE =
  /^(?:https:\/\/[^\s]+|\/(?!\/)[^\s]+|data:(?:model\/gltf-binary|model\/gltf\+json|application\/octet-stream);base64,[A-Za-z0-9+/=]+)$/;
const SAFE_THUMBNAIL_URI_RE =
  /^(?:https:\/\/[^\s]+|\/(?!\/)[^\s]+|data:image\/(?:png|jpeg|jpg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+)$/;

export function visualAssetRowProblems(items: readonly VisualAssetDef[]): string[] {
  const out: string[] = [];
  for (const item of items) {
    if (typeof item.name !== "string" || item.name.trim().length === 0) {
      out.push(`visual asset ${item.id} has no name`);
    }
    if (typeof item.uri !== "string" || !SAFE_ASSET_URI_RE.test(item.uri)) {
      out.push(`visual asset ${item.id} uri must be an https://, /-relative, or base64 glTF data URI`);
    }
    if (item.previewUri !== undefined && !SAFE_ASSET_URI_RE.test(item.previewUri)) {
      out.push(`visual asset ${item.id} previewUri must be an https://, /-relative, or base64 glTF data URI`);
    }
    if (item.format !== undefined && item.format !== "glb" && item.format !== "gltf") {
      out.push(`visual asset ${item.id} format "${String(item.format)}" must be "glb" or "gltf"`);
    }
    if (
      item.catalogKind !== undefined &&
      !(VISUAL_ASSET_CATALOG_KINDS as readonly string[]).includes(item.catalogKind)
    ) {
      out.push(`visual asset ${item.id} catalogKind "${String(item.catalogKind)}" is unknown`);
    }
    if (item.scale !== undefined && (!Number.isFinite(item.scale) || item.scale <= 0 || item.scale > 1000)) {
      out.push(`visual asset ${item.id} scale must be in (0, 1000]`);
    }
    if (item.rotationDeg !== undefined && !Number.isFinite(item.rotationDeg)) {
      out.push(`visual asset ${item.id} rotationDeg must be finite`);
    }
    if (item.offsetMm !== undefined) {
      if (
        !Array.isArray(item.offsetMm) ||
        item.offsetMm.length !== 3 ||
        !item.offsetMm.every((n) => typeof n === "number" && Number.isFinite(n))
      ) {
        out.push(`visual asset ${item.id} offsetMm must be three finite numbers`);
      }
    }
    if (item.boundsMm !== undefined) {
      const b = item.boundsMm;
      if (
        !Number.isFinite(b.widthMm) ||
        b.widthMm <= 0 ||
        !Number.isFinite(b.depthMm) ||
        b.depthMm <= 0 ||
        !Number.isFinite(b.heightMm) ||
        b.heightMm <= 0
      ) {
        out.push(`visual asset ${item.id} boundsMm width/depth/height must be positive finite numbers`);
      }
    }
    if (item.previewColor !== undefined && !HEX_COLOR_RE.test(item.previewColor)) {
      out.push(`visual asset ${item.id} previewColor "${String(item.previewColor)}" must be #rrggbb`);
    }
    if (item.thumbnailUri !== undefined && !SAFE_THUMBNAIL_URI_RE.test(item.thumbnailUri)) {
      out.push(`visual asset ${item.id} thumbnailUri must be an https://, /-relative, or base64 image data URI`);
    }
    if (item.dimensionBasis !== undefined && !(VISUAL_ASSET_DIMENSION_BASES as readonly string[]).includes(item.dimensionBasis)) {
      out.push(`visual asset ${item.id} dimensionBasis "${String(item.dimensionBasis)}" must be "illustrative" or "verified_product"`);
    }
    for (const field of ["componentType", "partTypeId", "partVisualId", "origin"] as const) {
      const said: unknown = item[field];
      if (said !== undefined && (typeof said !== "string" || !said.trim())) out.push(`visual asset ${item.id} ${field} must be text`);
    }
    if (item.downloadCount !== undefined && (!Number.isFinite(item.downloadCount) || item.downloadCount < 0)) {
      out.push(`visual asset ${item.id} downloadCount must be >= 0`);
    }
  }
  return out;
}
