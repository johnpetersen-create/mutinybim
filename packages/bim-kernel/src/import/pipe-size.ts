import { activePackSet } from "../packs/scope";
import { pipeProductTable } from "../registry/pipe-product-point";
import { PIPE_MATERIAL_POINT, pipeMaterialRow, type PipeMaterialRow } from "../routing/pipe/material-rows";
import { runSizeSchema, type RunSize } from "../routing/types";
import type { ImportProduct } from "./types";

type MaterialMatch = { readonly material: PipeMaterialRow; readonly spec?: string };
const nameKey = (name: string): string => name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** Match names the active material and product tables actually declare. An ambiguous name settles neither. */
function namedMaterial(name: string): MaterialMatch | null {
  const set = activePackSet();
  const names = set.memo("import.run-material-names", () => {
    const rows = new Map(set.items(PIPE_MATERIAL_POINT).map((material) => [material.id, material]));
    const byName = new Map<string, MaterialMatch | null>();
    const add = (name: string, match: MaterialMatch) => {
      const key = nameKey(name);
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
      add(product.name, { material, spec: product.spec });
      if (product.specLabel) add(`${material.label} ${product.specLabel}`, { material, spec: product.spec });
    }
    return byName;
  });
  return names.get(nameKey(name)) ?? null;
}

/** A stated nominal diameter wins. A bare shape gives an outside diameter, which has to identify one listed size. */
export function importedPipeSize(p: ImportProduct, outsideMm: number): RunSize | string {
  const stated = p.runSizing;
  const exactId = stated?.materialId?.trim() || stated?.material?.trim();
  const name = p.material?.trim();
  if (!exactId && !name) return "the file doesn't say what material it is made of";
  const match = name && !exactId ? namedMaterial(name) : null;
  const material = exactId ? pipeMaterialRow(exactId) : match?.material;
  if (!material) return `no material or product in this model matches its material "${exactId ?? name}"`;
  // An exported run can name the material's default product in its readable label without storing a spec.
  const spec = stated?.spec?.trim() || (exactId ? undefined : match?.spec);
  const materialId = material.id !== material.fallback ? material.id : undefined;
  const selection = { material: material.fallback, ...(materialId !== undefined ? { materialId } : {}), ...(spec !== undefined ? { spec } : {}) };
  let nominalMm = stated?.nominalMm;
  if (nominalMm === undefined) {
    const product = pipeProductTable().ofSize(selection);
    const [listed, another] = product?.sizes.filter((size) => Math.abs(size.odMm - outsideMm) < 1) ?? [];
    if (!listed || another) return "the file doesn't give a nominal diameter and its outside diameter doesn't identify a size in its material";
    nominalMm = Number((listed.nominalIn * 25.4).toPrecision(15));
  }
  const size = runSizeSchema.safeParse({ shape: "pipe", nominalMm, ...selection });
  return size.success ? size.data : "the file's nominal diameter, material or product spec isn't a size this model can store";
}
