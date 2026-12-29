// SPDX-License-Identifier: Apache-2.0
import { catalogLayerMaterials, isReadonlyArray, layerTakeoff, matchCatalogs, type CatalogMatch, type CatalogPick, type ProductCatalog } from "@permitzip/bim-kernel";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onCompleteWorking } from "./working";

/** What `cost.catalogMatch` looks up, and where. */
export interface CatalogMatchSpec {
  readonly catalogs: readonly ProductCatalog[];
  /** What a person chose, one for each component. */
  readonly picks?: readonly CatalogPick[];
  /** Read the materials of only these elements' layers. Left out: every wall, slab and roof. Give [] to read none. */
  readonly elementIds?: readonly string[];
  /** Other things to match by id, such as the products of a paint recipe. */
  readonly components?: readonly string[];
}

/** `areaM2` sums solid layers only. It is null for framing alone or a component without a layer. */
export interface CatalogComponentMatch extends CatalogMatch {
  readonly name: string | null;
  readonly areaM2: number | null;
}

export interface CatalogComponentReport {
  readonly matches: readonly CatalogComponentMatch[];
  /** Picks for components nothing here uses. */
  readonly unusedPicks: readonly CatalogPick[];
  /** Elements named whose layers couldn't be read. */
  readonly notMeasured: readonly { readonly elementId: string; readonly reason: string }[];
  /** Every component is chosen, and every element was read. */
  readonly complete: boolean;
}

const HELPER = "cost.catalogMatch";
const SPEC = knownOptionKeys<CatalogMatchSpec>({ catalogs: true, picks: true, elementIds: true, components: true });
const CATALOG = knownOptionKeys<ProductCatalog>({ id: true, revision: true, source: true, records: true });
const RECORD = knownOptionKeys<ProductCatalog["records"][number]>({ id: true, name: true, fits: true });
const PICK = knownOptionKeys<CatalogPick>({ component: true, catalog: true, record: true, revision: true });

const isText = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const need = (ok: boolean, message: string): void => {
  if (!ok) throw new ScriptRunError(`${HELPER}: ${message}`);
};
function isTextList(value: unknown): boolean {
  if (!isReadonlyArray(value)) return false;
  for (const entry of value) if (!isText(entry)) return false;
  return true;
}

export function readCatalogMatch(ctx: ScriptContext, spec: CatalogMatchSpec): CatalogComponentReport {
  if (spec) assertKnownOptions(spec, SPEC, HELPER);
  need(isReadonlyArray(spec?.catalogs) && spec.catalogs.length > 0, "give catalogs, a list like [{ id, revision, source, records: [{ id, name, fits }] }].");
  for (const c of spec.catalogs) {
    need(c !== null && typeof c === "object", "give each catalog as an object.");
    assertKnownOptions(c, CATALOG, `${HELPER}.catalogs`);
    need(isText(c.id) && isText(c.revision) && isText(c.source) && isReadonlyArray(c.records), "each catalog needs an id, a revision, its source and its records.");
    for (const r of c.records) {
      need(r !== null && typeof r === "object", "give each record as an object.");
      assertKnownOptions(r, RECORD, `${HELPER}.records`);
      need(r.name === undefined || typeof r.name === "string", "the name of each product must be text.");
      need(isText(r.id) && isTextList(r.fits), `each record of ${c.id} needs an id and fits, the ids of the components it can be.`);
    }
  }
  need(spec.picks === undefined || isReadonlyArray(spec.picks), "picks must be a list like [{ component, catalog, record, revision }].");
  for (const p of spec.picks ?? []) {
    need(p !== null && typeof p === "object", "give each pick as an object.");
    assertKnownOptions(p, PICK, `${HELPER}.picks`);
    need(isText(p.component) && isText(p.catalog) && isText(p.record) && isText(p.revision), "each pick needs a component, a catalog, a record and the revision it was picked from.");
  }
  need((spec.elementIds === undefined || isTextList(spec.elementIds)) && (spec.components === undefined || isTextList(spec.components)), "elementIds and components must be lists of ids.");
  return onCompleteWorking(ctx, HELPER, (model) => {
    const { lines, notMeasured } = spec.elementIds?.length === 0 ? { lines: [], notMeasured: [] } : layerTakeoff(model.elements, spec.elementIds ? { elementIds: spec.elementIds } : {});
    const areas = catalogLayerMaterials(lines);
    try {
      const report = matchCatalogs([...areas.keys(), ...(spec.components ?? [])], spec.catalogs, spec.picks ?? []);
      return {
        matches: report.matches.map((m) => ({ ...m, name: areas.get(m.component)?.name ?? null, areaM2: areas.get(m.component)?.areaM2 ?? null })),
        unusedPicks: report.unusedPicks, notMeasured, complete: report.complete && notMeasured.length === 0,
      };
    } catch (error) {
      throw new ScriptRunError(`${HELPER}: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
}
