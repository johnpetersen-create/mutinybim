import { utf8Bytes } from "../authorship/canonical";
import { contentDigestOfSync } from "../authorship/content-digest";
import { activePackSet } from "../packs/scope";
import { PIPE_BODY_MATCH_MM, pipeProductTable } from "../routing/pipe/specs";
import { importedPipeBody } from "./pipe-designation";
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
  /** A diameter inside the match tolerance can still differ from the modeled catalog body. */
  readonly changesBody: boolean;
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

/** A material name as a person reads it: its spacing evened out, otherwise as the file writes it. Null when it is blank. */
export function pipeMaterialWording(word: string | null): string | null {
  return word?.normalize("NFC").replace(/\s+/gu, " ").trim() || null;
}

/**
 * The one key a pipe's material name is grouped, offered and chosen by. Only case and spacing are ignored
 * ("PLASTIC", "plastic " → "plastic"); punctuation stays, so "PVC 1/2" is never "PVC 12". No material is the empty key.
 * The planner puts it on the report (`ImportPipeMaterialGroup.key`); the hosts and the dialog compare that key.
 */
export function pipeMaterialWordKey(word: string | null): string {
  return pipeMaterialWording(word)?.toLowerCase() ?? "";
}

/** A JSON string for a short key, or a one-item array for a long one. Distinct
 * shapes keep a literal digest-looking name separate. Encode once per material,
 * before pairing it with each product. The retry sends up to 100 choices in a
 * 64 KiB JSON request, with the id itself encoded as a JSON string. */
export function pipeMaterialToken(key: string): string {
  const raw = JSON.stringify(key);
  return utf8Bytes(JSON.stringify(raw)).length <= 128 ? raw : JSON.stringify([contentDigestOfSync(utf8Bytes(raw))]);
}

export function pipeMaterialGroupId(token: string, productId: string): string {
  return `["pipe_material",${token},${JSON.stringify(productId)}]`;
}

/** Normalize older reports with full-length keys, without changing the saved report.
 * Hosts still require an exact id from the original actor's matching report. */
export function pipeMaterialSelection(id: string): { token: string; id: string } | null {
  try {
    const parsed: unknown = JSON.parse(id);
    if (!Array.isArray(parsed) || parsed.length !== 3 || parsed[0] !== "pipe_material" || typeof parsed[2] !== "string" || JSON.stringify(parsed) !== id) return null;
    const key: unknown = parsed[1];
    if (typeof key === "string") {
      const token = pipeMaterialToken(key);
      return { token, id: pipeMaterialGroupId(token, parsed[2]) };
    }
    if (Array.isArray(key) && key.length === 1 && typeof key[0] === "string") return { token: JSON.stringify(key), id };
    return null;
  } catch {
    return null;
  }
}

/** Every product this pipe could be, by its drawn outside diameter and any size it states; none on a guess. */
export function pipeMaterialOffers(p: ImportProduct, outsideMm: number): readonly PipeMaterialOffer[] {
  if (!Number.isFinite(outsideMm) || outsideMm <= 0) return [];
  const stated = p.runSizing?.nominalMm;
  const spec = p.runSizing?.spec?.trim();
  const offers: PipeMaterialOffer[] = [];
  for (const product of pipeProductTable(activePackSet()).rows) {
    // A choice supplies the missing material. It must never replace an explicit product spec.
    if (spec && product.spec !== spec) continue;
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
    // The product's listed size, drawn within `PIPE_BODY_MATCH_MM` of its real outside diameter.
    const body = importedPipeBody(parsed.data, outsideMm, stated !== undefined);
    if (body === "outside" || body?.status !== "matches") continue;
    const changesBody = Math.abs(body.outsideMm - outsideMm) > 1e-9;
    const size = { ...parsed.data, nominalMm: body.nominalMm };
    offers.push({ productId: product.id, product: product.name, size, changesBody });
  }
  return offers.sort((a, b) => a.product.localeCompare(b.product) || a.productId.localeCompare(b.productId));
}
