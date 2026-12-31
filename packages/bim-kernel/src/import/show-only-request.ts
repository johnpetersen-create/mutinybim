// SPDX-License-Identifier: Apache-2.0
/**
 * A view's Show only, for a cut of a linked file made in another process. That
 * process has the built-in disciplines and systems and not the model's own, so
 * the request brings those: the file is then read as the model would read it.
 */
import { z } from "zod";
import { linkedServicesOf, listDisciplines } from "../disciplines/registry";
import { DISCIPLINE_POINT, type DisciplineDef } from "../disciplines/types";
import type { ViewProps } from "../documents";
import { REGISTRY_ID_MAX_LENGTH, isRegistryIdShape } from "../ids";
import { contribute, definePack, isPackNamespace, type ErasedContribution } from "../packs/contract";
import { withPackSet } from "../packs/scope";
import { isFirstPartyPackId } from "../packs/first-party/manifests";
import { PackSet, isFirmRowId } from "../packs/set";
import { SERVICE_POINT, activeServiceRegistry } from "../services/registry";
import type { ServiceDef } from "../services/types";
import { hidesUnidentified, linkedLeftOutByShowOnly, showOnlyOf } from "./show-only";

/** Carry only the model's own rows. A valid pack row can itself contain dots or colons. */
const ownerOf = (id: string): string => (isFirmRowId(id) ? "firm:" : id.slice(0, Math.max(0, id.indexOf("."))));
function isOwn({ id }: { readonly id: string }): boolean {
  const owner = ownerOf(id);
  return isRegistryIdShape(id) && (owner === "firm:" || (isPackNamespace(owner) && !isFirstPartyPackId(owner)));
}
const registryId = z.string().min(1).max(REGISTRY_ID_MAX_LENGTH);
const ownId = registryId.refine((id) => isOwn({ id }), "Expected a firm or add-on registry id.");

/** The request goes to the other process as one argument, which has a length limit. */
const MAX_LENGTH = 60_000;
const text = z.string().min(1).max(240);
const names = z.array(z.string().max(120)).max(400);

export const showOnlyRequestSchema = z.object({
  disciplines: z.array(registryId).min(1).max(40),
  /** Whether what nothing says whose it is shows. Absent: it does. */
  unidentified: z.literal(false).optional(),
  /** The model's own disciplines and what each says of a file. */
  ownDisciplines: z.array(z.object({
    id: ownId, parent: registryId.optional(),
    importedClasses: z.array(z.object({ entity: z.string().max(120), only: names.optional(), except: names.optional(), unknownSystem: z.literal(true).optional() })).max(1000).optional(),
    linkedServices: z.array(registryId).max(500).optional(),
  }).strict()).max(200).optional(),
  /** The model's own systems, by which a file's systems are known. */
  ownSystems: z.array(z.object({ id: ownId, label: text, discipline: registryId, objectType: text.optional(), medium: z.string().max(64).optional() }).strict()).max(500).optional(),
}).strict().refine((request) => JSON.stringify(request).length <= MAX_LENGTH, "This model adds too many disciplines and systems for a view to show some only.");
export type ShowOnlyRequest = z.infer<typeof showOnlyRequestSchema>;

/** What a cut is asked to show only, in the scope of the view's model; null when it shows everything. */
export function showOnlyRequest(props: ViewProps | undefined): ShowOnlyRequest | null {
  const only = showOnlyOf(props);
  if (only === null) return null;
  const ownDisciplines = listDisciplines().filter(isOwn).map((row) => {
    const { id, parent, importedClasses } = row, linkedServices = [...linkedServicesOf(row)];
    return {
      id, ...(parent ? { parent } : {}), ...(linkedServices.length > 0 ? { linkedServices } : {}),
      ...(importedClasses ? { importedClasses: importedClasses.map(({ entity, only: some, except, unknownSystem }) => ({ entity, ...(some ? { only: [...some] } : {}), ...(except ? { except: [...except] } : {}), ...(unknownSystem ? { unknownSystem } : {}) })) } : {}),
    };
  });
  const ownSystems = activeServiceRegistry().rows.filter((row) => row.asSystem && isOwn(row))
    .map(({ id, label, discipline, ifc, medium }) => ({ id, label, discipline, medium, ...(ifc.objectType ? { objectType: ifc.objectType } : {}) }));
  // In one order, so views that show the same share a cut.
  return { disciplines: [...new Set(only)].sort(), ...(hidesUnidentified(props) ? { unidentified: false } : {}), ...(ownDisciplines.length > 0 ? { ownDisciplines } : {}), ...(ownSystems.length > 0 ? { ownSystems } : {}) };
}

/** The built-in rows with the request's own: a firm's as a firm's, the others as the add-on their id names. */
function packsOf({ ownDisciplines = [], ownSystems = [] }: ShowOnlyRequest): PackSet {
  const disciplines = ownDisciplines.filter(isOwn).map((row): DisciplineDef => ({ ...row, label: row.id, display: { colour: "#000000" } }));
  const systems = ownSystems.filter(isOwn).map(({ objectType, medium = "none", ...row }): ServiceDef => ({
    ...row, medium, regime: "none", connector: "none", quantities: [], asSystem: true, asLoad: false,
    ifc: { system: "IfcDistributionSystem", predefinedType: "USERDEFINED", ...(objectType ? { objectType } : {}) },
  }));
  const rowsOf = (name: string): ErasedContribution[] => [contribute(DISCIPLINE_POINT, disciplines.filter(({ id }) => ownerOf(id) === name)), contribute(SERVICE_POINT, systems.filter(({ id }) => ownerOf(id) === name))].filter(({ items }) => items.length > 0);
  const addOns = [...new Set([...disciplines, ...systems].map(({ id }) => ownerOf(id)))].filter((name) => name !== "firm:");
  return PackSet.create(addOns.map((id) => definePack({ id, name: id, version: "0.0.0", kernel: "*" }, rowsOf(id))), { firm: rowsOf("firm:") });
}

type LinkedObject = Parameters<typeof linkedLeftOutByShowOnly>[1];

/** The test a cut asks of each object of the file: whether the view leaves it out. */
export function showOnlyTest(request: ShowOnlyRequest): (el: LinkedObject) => boolean {
  const set = packsOf(request), props = { showOnlyDisciplines: request.disciplines, showOnlyUnidentified: request.unidentified !== false };
  return (el) => withPackSet(set, () => linkedLeftOutByShowOnly(props, el));
}
