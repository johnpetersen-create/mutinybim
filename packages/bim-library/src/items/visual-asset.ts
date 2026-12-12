import { z } from "zod";
import {
  REGISTRY_ID_MAX_LENGTH,
  REGISTRY_ID_PATTERN,
  VISUAL_ASSET_CATALOG_KINDS,
  type VisualAssetDef,
} from "@permitzip/bim-kernel";
import { itemBase, text } from "../item-base";

/**
 * The `visual_asset` library item: a reusable 3D visual glTF/GLB asset
 * definition (`kernel.visual_asset` v1) stored in a firm, project, community,
 * or add-on library bundle. Its `key` is the asset's registry id, so a firm or
 * project entry with the same key overrides a lower layer's visual asset while
 * leaving kernel analytical/clash solids untouched.
 */

export const VISUAL_ASSET_KEY_PATTERN = REGISTRY_ID_PATTERN;

export const VISUAL_ASSET_SOURCES = ["builtin", "firm", "community", "custom"] as const;
export type VisualAssetSource = (typeof VISUAL_ASSET_SOURCES)[number];

const HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;
const SAFE_VISUAL_ASSET_URI_PATTERN =
  /^(?:https:\/\/[^\s]+|\/(?!\/)[^\s]+|data:model\/(?:gltf-binary|gltf\+json);base64,[A-Za-z0-9+/=]+)$/;
const SAFE_THUMBNAIL_URI_PATTERN =
  /^(?:https:\/\/[^\s]+|\/(?!\/)[^\s]+|data:image\/(?:png|jpeg|jpg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+)$/;

export const visualAssetBoundsMmSchema = z
  .object({
    widthMm: z.number().finite().positive(),
    depthMm: z.number().finite().positive(),
    heightMm: z.number().finite().positive(),
  })
  .strict();

export const visualAssetItemSchema = z
  .object({
    ...itemBase,
    /** Registry id of the visual asset (e.g. `firm:custom_switchgear` or `electrical.switchgear_cabinet`). */
    key: z
      .string()
      .max(REGISTRY_ID_MAX_LENGTH)
      .regex(
        VISUAL_ASSET_KEY_PATTERN,
        "a visual asset id such as firm:custom_switchgear or electrical.switchgear_cabinet",
      ),
    name: text(200),
    /** Asset URI (`https://`, `/...`, or base64 `data:model/gltf-binary` / `data:model/gltf+json`). */
    uri: z
      .string()
      .regex(
        SAFE_VISUAL_ASSET_URI_PATTERN,
        "a safe visual asset URI (https://, /..., or base64 data:model/gltf-binary or data:model/gltf+json)",
      ),
    format: z.enum(["glb", "gltf"]).optional(),
    catalogKind: z.enum(VISUAL_ASSET_CATALOG_KINDS).optional(),
    domain: text(80).optional(),
    category: text(120).optional(),
    tags: z.array(text(60)).max(30).optional(),
    boundsMm: visualAssetBoundsMmSchema.optional(),
    scale: z.number().finite().gt(0).max(1000).optional(),
    rotationDeg: z.number().finite().optional(),
    offsetMm: z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]).optional(),
    previewColor: z.string().regex(HEX_COLOR_PATTERN, "a color as #rrggbb").optional(),
    thumbnailUri: z
      .string()
      .regex(
        SAFE_THUMBNAIL_URI_PATTERN,
        "a safe thumbnail URI (https://, /..., or base64 data:image/...)",
      )
      .optional(),
    materialIds: z
      .array(
        z
          .string()
          .max(REGISTRY_ID_MAX_LENGTH)
          .regex(REGISTRY_ID_PATTERN, "a material registry id"),
      )
      .max(50)
      .optional(),
    license: text(200).optional(),
    author: text(160).optional(),
    source: z.enum(VISUAL_ASSET_SOURCES).optional(),
    featured: z.boolean().optional(),
    downloadCount: z.number().int().min(0).optional(),
  })
  .strict();

export type VisualAssetItem = z.infer<typeof visualAssetItemSchema>;
export type VisualAssetItemInput = z.input<typeof visualAssetItemSchema>;

/** Projects a stored `VisualAssetItem` into the kernel `VisualAssetDef` contract (`id: item.key`). */
export function visualAssetDefFromItem(item: VisualAssetItem): VisualAssetDef {
  return {
    id: item.key,
    name: item.name,
    uri: item.uri,
    ...(item.format !== undefined ? { format: item.format } : {}),
    ...(item.catalogKind !== undefined ? { catalogKind: item.catalogKind } : {}),
    ...(item.domain !== undefined ? { domain: item.domain } : {}),
    ...(item.category !== undefined ? { category: item.category } : {}),
    ...(item.description !== undefined ? { description: item.description } : {}),
    ...(item.tags !== undefined ? { tags: [...item.tags] } : {}),
    ...(item.boundsMm !== undefined
      ? {
          boundsMm: {
            widthMm: item.boundsMm.widthMm,
            depthMm: item.boundsMm.depthMm,
            heightMm: item.boundsMm.heightMm,
          },
        }
      : {}),
    ...(item.scale !== undefined ? { scale: item.scale } : {}),
    ...(item.rotationDeg !== undefined ? { rotationDeg: item.rotationDeg } : {}),
    ...(item.offsetMm !== undefined
      ? { offsetMm: [item.offsetMm[0], item.offsetMm[1], item.offsetMm[2]] as const }
      : {}),
    ...(item.previewColor !== undefined ? { previewColor: item.previewColor } : {}),
    ...(item.thumbnailUri !== undefined ? { thumbnailUri: item.thumbnailUri } : {}),
    ...(item.materialIds !== undefined ? { materialIds: [...item.materialIds] } : {}),
    ...(item.license !== undefined ? { license: item.license } : {}),
    ...(item.author !== undefined ? { author: item.author } : {}),
    ...(item.source !== undefined ? { source: item.source } : {}),
    ...(item.featured !== undefined ? { featured: item.featured } : {}),
    ...(item.downloadCount !== undefined ? { downloadCount: item.downloadCount } : {}),
  };
}
