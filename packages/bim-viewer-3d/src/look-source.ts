import { visualFileIn, type PartVisualAsset } from "@permitzip/bim-kernel";
import type { VisualFiles } from "./visual-assets";

/** The digest a look is read by, when its model has a copy of the file. A type may name any digest, so on its own that says nothing. */
export function keptDigest(asset: PartVisualAsset, files: Pick<VisualFiles, "has"> | undefined): string | null {
  const digest = visualFileIn({ visualAsset: asset });
  return digest !== null && files?.has(digest) ? digest : null;
}

/**
 * Where a look is read from now: the model's copy, or its address. Whatever is loaded is kept under this. A file from an
 * address never goes under the digest its type names: nobody checked it, and another type may name the same one.
 */
export const lookSource = (asset: PartVisualAsset, files: Pick<VisualFiles, "has"> | undefined): string => keptDigest(asset, files) ?? asset.uri;
