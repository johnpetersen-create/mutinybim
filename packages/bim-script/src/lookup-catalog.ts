import type { PackCommandDef } from "@permitzip/bim-kernel";
import { CONNECTOR_END_TYPE_POINT, SERVICE_LINE_CODE_POINT, SERVICE_POINT } from "@permitzip/bim-kernel/lookup";
import { PACK_READ_POINT, defineExtensionPoint, type ErasedContribution, type ExtensionPoint, type Pack, type PackManifest, type PackReadDef } from "@permitzip/bim-kernel/packs";
import type { z } from "zod";

/**
 * What the reference reads from the kernel, bim-calc and the add-ons, as plain
 * data. The script runner's build writes it with the program that runs
 * scripts. A lookup answers from it without loading any of them.
 */

export type Json = Record<string, unknown>;

/** The kernel, calc and library facts the reference prints. `reference-source.ts` reads them live. */
export interface ReferenceSource<Schema = z.ZodType, Command = PackCommandDef> {
  readonly markupKinds: readonly string[];
  readonly lockableCategories: readonly string[];
  readonly maxMergeResolutions: number;
  readonly maxMergeIntoChoices: number;
  readonly partGeometry: { readonly standard: number; readonly extended: number; readonly feature: string };
  /** The code editions calculations have tables for, in words. */
  readonly calcCodeEditions: string;
  readonly maxScriptSourceChars: number;
  /** The library's stored parameter shape, as JSON Schema. */
  readonly scriptParameterSchema: Json;
  readonly commandPoint: ExtensionPoint<Command>;
  /** Each kernel command a script may send, in the kernel's order. */
  kernelCommands(): readonly CatalogCommand<Schema>[];
  /** A command's fields as JSON Schema. */
  jsonSchemaOf(schema: Schema): Json;
}

export interface CatalogCommand<Schema> {
  readonly type: string;
  readonly schema: Schema;
}

/** A command's fields as JSON Schema, or why they can't be written as one. */
type StoredSchema = { readonly fields: Json } | { readonly unwritable: string };

interface StoredCommand extends CatalogCommand<StoredSchema> {
  readonly claims?: PackCommandDef["claims"];
}

/** An add-on's rows at one point: whole where the reference reads them, else ids, so that a pack set still refuses the same clashes. */
interface StoredContribution extends Omit<ErasedContribution, "idOf"> {
  readonly hasIds: boolean;
}

interface StoredPack {
  readonly manifest: PackManifest;
  readonly contributions: readonly StoredContribution[];
}

/** An opt-in add-on the script machine carries. A lookup uses it only when the model pins it. */
interface StoredOptIn {
  readonly package: string;
  readonly id: string;
  readonly version: string;
  /** Null when its module has no add-on. */
  readonly pack: StoredPack | null;
  /** Why it failed to load. */
  readonly loadError?: string;
}

export interface LookupCatalog extends Omit<ReferenceSource, "commandPoint" | "kernelCommands" | "jsonSchemaOf"> {
  readonly commandPoint: { readonly id: string; readonly version: number; readonly label: string };
  readonly kernelCommands: readonly StoredCommand[];
  readonly firstParty: readonly StoredPack[];
  readonly optIn: readonly StoredOptIn[];
}

type CarriedOptIn = Pick<StoredOptIn, "package" | "id" | "version"> & { readonly load: () => Promise<unknown> };

/** Every value the reference reads outside its own text, taken from `source` and these add-ons. */
export async function buildLookupCatalog(source: ReferenceSource, firstParty: readonly Pack[], optIn: readonly CarriedOptIn[]): Promise<LookupCatalog> {
  const schemaOf = (schema: z.ZodType): StoredSchema => {
    try {
      return { fields: source.jsonSchemaOf(schema) };
    } catch (err: unknown) {
      // Kept for the lookup to raise: only a lookup that reads this command should fail.
      return { unwritable: errorWords(err) };
    }
  };
  /** What the reference reads of a row, or null at a point it doesn't read. */
  const rowOf = (pointId: string, item: unknown): unknown => {
    if (pointId === source.commandPoint.id) {
      const { type, claims, schema } = item as PackCommandDef;
      return { type, ...(claims ? { claims } : {}), schema: schemaOf(schema) } satisfies StoredCommand;
    }
    if (pointId === PACK_READ_POINT.id) {
      const { id, label } = item as PackReadDef;
      return { id, label };
    }
    return WHOLE_ROW_POINTS.some((p) => p.id === pointId) ? item : null;
  };
  const stored = (pack: Pack): StoredPack => ({
    manifest: pack.manifest,
    contributions: pack.contributions.map(({ idOf, items, ...point }) => ({
      ...point,
      hasIds: idOf !== null,
      items: items.flatMap((item) => rowOf(point.pointId, item) ?? (idOf ? { id: idOf(item) } : [])),
    })),
  });
  const catalog = {
    markupKinds: source.markupKinds,
    lockableCategories: source.lockableCategories,
    maxMergeResolutions: source.maxMergeResolutions,
    maxMergeIntoChoices: source.maxMergeIntoChoices,
    partGeometry: source.partGeometry,
    calcCodeEditions: source.calcCodeEditions,
    maxScriptSourceChars: source.maxScriptSourceChars,
    scriptParameterSchema: source.scriptParameterSchema,
    commandPoint: { id: source.commandPoint.id, version: source.commandPoint.version, label: source.commandPoint.label },
    kernelCommands: source.kernelCommands().map(({ type, schema }) => ({ type, schema: schemaOf(schema) })),
    firstParty: firstParty.map(stored),
  };
  // Last: an opt-in add-on's code can't affect the rows above.
  const carried: StoredOptIn[] = [];
  for (const { package: name, id, version, load } of optIn) {
    try {
      const pack = await load();
      carried.push({ package: name, id, version, pack: isPack(pack) ? stored(pack) : null });
    } catch (err: unknown) {
      carried.push({ package: name, id, version, pack: null, loadError: errorWords(err) });
    }
  }
  return { ...catalog, optIn: carried };
}

/** The points whose rows are plain data the reference reads whole. */
const WHOLE_ROW_POINTS: readonly { readonly id: string }[] = [SERVICE_POINT, SERVICE_LINE_CODE_POINT, CONNECTOR_END_TYPE_POINT];

function errorWords(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isPack(value: unknown): value is Pack {
  return typeof value === "object" && value !== null && "manifest" in value && "contributions" in value && Array.isArray(value.contributions);
}

export type StoredReferenceSource = ReferenceSource<StoredSchema, StoredCommand>;

/** The reference's facts, read back from a catalog. */
export function catalogSource(catalog: LookupCatalog): StoredReferenceSource {
  return {
    ...catalog,
    commandPoint: defineExtensionPoint<StoredCommand>({ ...catalog.commandPoint, idOf: (c) => c.type, namespaced: false }),
    kernelCommands: () => catalog.kernelCommands,
    jsonSchemaOf(stored) {
      if ("unwritable" in stored) throw new Error(stored.unwritable);
      return stored.fields;
    },
  };
}

/** The add-ons a catalog holds, for `installPinnedAddOns`: their rows only, none of their code. */
export function catalogAddOns(catalog: LookupCatalog): { readonly firstParty: readonly Pack[]; readonly optIn: readonly CarriedOptIn[] } {
  const packOf = ({ manifest, contributions }: StoredPack): Pack => ({
    manifest,
    contributions: contributions.map(({ hasIds, ...c }) => ({ ...c, idOf: hasIds ? (c.pointId === catalog.commandPoint.id ? (row) => (row as StoredCommand).type : (row) => (row as { readonly id: string }).id) : null })),
  });
  return {
    firstParty: catalog.firstParty.map(packOf),
    optIn: catalog.optIn.map(({ pack, loadError, ...addOn }) => {
      // One object however often it loads, as a module is: naming an add-on twice isn't a clash.
      const loaded = pack ? packOf(pack) : undefined;
      return { ...addOn, load: () => (loadError === undefined ? Promise.resolve(loaded) : Promise.reject(new Error(loadError))) };
    }),
  };
}
