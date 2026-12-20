import { activePackSet } from "../packs/scope";
import { PIPE_BODY_MATCH_MM, pipeProductTable, reviewPipeBody } from "../routing/pipe/specs";
import { pipeMaterialRow } from "../routing/pipe/material-rows";
import { runSizeSchema, type RunSize } from "../routing/types";
import type { ImportProduct } from "./types";

/**
 * A pipe the file names no material for that this model knows ("Plastic", or none at all) is never given one by
 * guess. The import offers the person every catalog product that has a listed size this pipe is drawn at, and the
 * pipe converts only as the product the person chose for its material word. A product that doesn't fit it keeps it
 * linked, with that reason.
 */

/** One product a pipe of an unknown material could be: the exact size it would come in as. */
export interface PipeMaterialOffer {
  /** The product's id (`PIPE_PRODUCT_POINT`). */
  readonly productId: string;
  /** What a person calls it ("PVC DWV, schedule 40"). */
  readonly product: string;
  readonly size: Extract<RunSize, { shape: "pipe" }>;
}

/**
 * Asked for a pipe whose material is unknown, with the products that fit it. Null: no choice was made for its
 * material, so it stays linked. A string: a product was chosen for its material that doesn't fit this pipe, so it
 * stays linked for that reason.
 */
export type ChoosePipeMaterial = (fileMaterial: string | null, offers: readonly PipeMaterialOffer[]) => PipeMaterialOffer | string | null;

/**
 * A material word as one group: letters and digits, case ignored ("PLASTIC", "plastic " → "plastic"). No material
 * at all is the empty key; a word of no letters or digits ("--") keys as itself, never with no material.
 */
export function pipeMaterialWordKey(word: string | null): string {
  if (word === null) return "";
  return word.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "") || `#${word.trim().toLowerCase()}`;
}

/** Every product this pipe could be, by its drawn outside diameter and any size it states; none on a guess. */
export function pipeMaterialOffers(p: ImportProduct, outsideMm: number): readonly PipeMaterialOffer[] {
  if (!Number.isFinite(outsideMm) || outsideMm <= 0) return [];
  const stated = p.runSizing?.nominalMm;
  const offers: PipeMaterialOffer[] = [];
  for (const product of pipeProductTable(activePackSet()).rows) {
    const row = pipeMaterialRow(product.materialId);
    if (!row) continue;
    let nominalMm = stated;
    if (nominalMm === undefined) {
      const listed = product.sizes.filter((size) => Math.abs(size.odMm - outsideMm) < PIPE_BODY_MATCH_MM);
      // Two listed sizes the same width apart: the width doesn't say which.
      if (listed.length !== 1) continue;
      nominalMm = Number(((listed[0] as (typeof listed)[number]).nominalIn * 25.4).toPrecision(15));
    }
    const parsed = runSizeSchema.safeParse({
      shape: "pipe", nominalMm, material: row.fallback, ...(row.id !== row.fallback ? { materialId: row.id } : {}), spec: product.spec,
    });
    if (!parsed.success || parsed.data.shape !== "pipe") continue;
    // Exactly the product's listed size, drawn at its real outside diameter: never a body the choice would widen.
    if (reviewPipeBody(parsed.data, outsideMm)?.status !== "matches") continue;
    offers.push({ productId: product.id, product: product.name, size: parsed.data });
  }
  return offers.sort((a, b) => a.product.localeCompare(b.product) || a.productId.localeCompare(b.productId));
}
