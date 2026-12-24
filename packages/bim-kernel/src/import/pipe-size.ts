import { activePackSet } from "../packs/scope";
import { PIPE_BODY_MATCH_MM, pipeDims, pipeProductTable, pipeRow, pipeSpec } from "../routing/pipe/specs";
import { importedPipeBody } from "./pipe-designation";
import { PIPE_MATERIAL_POINT, pipeMaterialRow, type PipeMaterialRow } from "../routing/pipe/material-rows";
import { runSizeSchema, type RunSize } from "../routing/types";
import { pipeMaterialOffers, pipeMaterialWordKey, type ChoosePipeMaterial } from "./pipe-material-choice";
import type { ImportRuleContext } from "./rule-point";
import type { ImportProduct } from "./types";

type MaterialMatch = { readonly material: PipeMaterialRow; readonly spec?: string };

/** Match names the active material and product tables actually declare. An ambiguous name settles neither. */
function namedMaterial(name: string): MaterialMatch | null {
  const set = activePackSet();
  const names = set.memo("import.run-material-names", () => {
    const rows = new Map(set.items(PIPE_MATERIAL_POINT).map((material) => [material.id, material]));
    const byName = new Map<string, MaterialMatch | null>();
    const add = (name: string, match: MaterialMatch) => {
      const key = pipeMaterialWordKey(name);
      if (!key) return;
      const was = byName.get(key);
      if (was === undefined) byName.set(key, match);
      else if (was && (was.material.id !== match.material.id || was.spec !== match.spec)) byName.set(key, null);
    };
    for (const material of rows.values()) {
      add(material.id, { material });
      add(material.label, { material });
    }
    for (const product of pipeProductTable(set).rows) {
      const material = rows.get(product.materialId);
      if (!material) continue;
      const match = { material, spec: product.spec };
      add(product.name, match);
      if (product.specLabel) {
        // IFC writers also separate the full material and spec with a spaced dash.
        // Register that exact spelling. Never strip punctuation from unknown labels.
        add(`${material.label} ${product.specLabel}`, match);
        add(`${material.label} - ${product.specLabel}`, match);
      }
    }
    return byName;
  });
  return names.get(pipeMaterialWordKey(name)) ?? null;
}

/** A stated nominal diameter wins. Otherwise preserve the drawn outside diameter of a listed size. */
export function importedPipeSize(p: ImportProduct, outsideMm: number, review?: ImportRuleContext["reviewPipeSize"], choose?: ChoosePipeMaterial): RunSize | string {
  const stated = p.runSizing;
  if (stated?.conflictingMaterialLabels) return "its material labels disagree";
  if (stated?.conflictingNominalDiameters) return "its stated nominal diameters disagree";
  if (stated?.conflictingNominalLabels) return "its size labels give different nominal diameters";
  const exactId = stated?.materialId?.trim() || stated?.material?.trim();
  const name = p.material?.trim();
  // A material the file names by a word this model doesn't know, or not at all: only the person's choice settles it.
  const chosen = (word: string | null, reason: string): RunSize | string => {
    const pick = choose?.(word, pipeMaterialOffers(p, outsideMm)) ?? null;
    return pick === null ? reason : typeof pick === "string" ? pick : pick.size;
  };
  if (!exactId && !name) return chosen(null, "the file doesn't say what material it is made of");
  const match = name ? namedMaterial(name) : null;
  const material = exactId ? pipeMaterialRow(exactId) : match?.material;
  if (!material) {
    const reason = `no material or product in this model matches its material "${exactId ?? name}"`;
    // An exact material id names a row an add-on here lacks: another product would be a different pipe.
    return exactId || !name ? reason : chosen(name, reason);
  }
  // A material id alone cannot distinguish products with the same OD but different walls.
  const storedSpec = stated?.spec?.trim();
  if (match && (match.material.id !== material.id || (storedSpec && match.spec && storedSpec !== match.spec))) {
    return "its material labels disagree";
  }
  // Native exports name even the default product in IFC. Keep that default implicit on round-trip.
  const implicitDefault = exactId && !storedSpec && match?.spec && pipeSpec(material.id)?.spec === match.spec;
  const spec = storedSpec || (implicitDefault ? undefined : match?.spec);
  const materialId = material.id !== material.fallback ? material.id : undefined;
  const selection = { material: material.fallback, ...(materialId !== undefined ? { materialId } : {}), ...(spec !== undefined ? { spec } : {}) };
  let nominalMm = stated?.nominalMm;
  const product = pipeSpec(material.id, spec);
  if (nominalMm !== undefined) {
    // A typed IFC nominal outranks the label, but neither authorizes widening the body.
    const claim = stated?.nominalFromLabel ? "the size its label gives" : "its stated nominal diameter";
    let size = { shape: "pipe" as const, nominalMm, ...selection };
    const nativeSize = (stated?.materialId || (stated?.material && !stated.materialWords)) && !stated?.nominalFromLabel;
    const result = importedPipeBody(size, outsideMm, Boolean(product && !nativeSize));
    if (result === "outside") return `${claim} is the outside diameter it is drawn with, so it doesn't say which nominal size it is`;
    if (result && nominalMm !== result.nominalMm) {
      nominalMm = result.nominalMm;
      size = { ...size, nominalMm };
    }
    if (!product || !result) {
      // Native sizes can exist without a catalog row. Restore one only if the same
      // stored identity draws the same envelope. Labels alone cannot establish this.
      if (!nativeSize || Math.abs(pipeDims(size).odMm - outsideMm) >= PIPE_BODY_MATCH_MM) {
        return `${claim} isn't one this model lists for ${product?.name ?? material.label}`;
      }
    } else if (result.status !== "matches") {
      const row = pipeRow(size);
      // Invalidate a prior selection if the product or its physical dimensions change.
      const key = JSON.stringify([product.id, product.spec, nominalMm, result.outsideMm, row?.wallMm, row?.idMm, product.nominalBodyReviewToleranceMm]);
      if (result.status !== "review_required" || !review?.(key, result.product, nominalMm, result.outsideMm, outsideMm)) {
        return `${claim} doesn't match how wide the file draws it`;
      }
    }
  }
  if (nominalMm === undefined) {
    const listed = product?.sizes.filter((size) => Math.abs(size.odMm - outsideMm) < PIPE_BODY_MATCH_MM);
    const only = listed?.length === 1 ? listed[0] : undefined;
    if (!only) return "the file doesn't give a nominal diameter and its outside diameter doesn't identify a size in its material";
    nominalMm = Number((only.nominalIn * 25.4).toPrecision(15));
  }
  const size = runSizeSchema.safeParse({ shape: "pipe", nominalMm, ...selection });
  return size.success ? size.data : "the file's nominal diameter, material or product spec isn't a size this model can store";
}
