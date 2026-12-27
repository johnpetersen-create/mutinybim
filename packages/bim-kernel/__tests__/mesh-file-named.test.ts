/**
 * @jest-environment node
 *
 * A host gives out a stored mesh file because the model has a `mesh_file` record for it. So the record counts only
 * when it is the file's own, a part type naming the digest doesn't count, and nobody can write one with an edit.
 */
import {
  DEFAULT_SETTINGS, asRevision, commandSchema, executeCommand, landImport, meshFileId, meshFileNamed, meshFileOf, meshFilePartModel, meshFileRecord, withUpgradePolicy,
  type BimElement, type Command, type ModelState,
} from "../src";
import { COMMAND_POINT, PACK_CONTRACT_VERSION, PackSet, contribute, definePack, withPackSet } from "@permitzip/bim-pack";
import { z } from "zod";

/** A closed four-sided solid, `size` mm on its edges. */
const file = (size: number) => meshFileOf({ positions: Float64Array.from([0, 0, 0, size, 0, 0, 0, size, 0, 0, 0, size]), indices: Uint32Array.from([0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2]) }).info;
const here = file(900), elsewhere = file(700);

function level(): ModelState {
  const made = executeCommand({ modelId: "m", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  if (!made.ok) throw new Error(made.error.message);
  return made.model;
}
/** An add-on whose command writes whatever records it likes. */
const pack = definePack({ id: "zzwrite", name: "Writer", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [contribute(COMMAND_POINT, [{
  type: "zzwrite.put", schema: z.object({ type: z.literal("zzwrite.put") }), doc: { summary: "Writes a record", fields: {} },
  execute: (model: ModelState) => {
    const raw = meshFileRecord(elsewhere);
    return { ok: true, model: { ...model, elements: { ...model.elements, [raw.id]: raw } }, changedIds: [raw.id], removedIds: [], addedConnections: [], removedConnections: [], readSet: {}, authored: [], intents: [] };
  },
}] as never)]);
const withRecord = () => landImport(level(), [meshFileRecord(here)]).model;

it("a model names a file by its own record for it, and by nothing else", () => {
  const model = withRecord();
  expect(meshFileNamed(model.elements, here.digest)).toEqual(here);
  expect(meshFileNamed(model.elements, elsewhere.digest)).toBeNull();
  for (const wrong of ["", "sha384:", "../../secret", here.digest.toUpperCase(), `${here.digest}0`, "__proto__", "constructor"]) expect(meshFileNamed(model.elements, wrong)).toBeNull();
  // A record for one file under another file's id names neither.
  const swapped = { ...model.elements, [meshFileId(elsewhere.digest)]: { ...meshFileRecord(here), id: meshFileId(elsewhere.digest) } };
  expect(meshFileNamed(swapped, elsewhere.digest)).toBeNull();
});

it("a script can put a file's digest in a part type, and the model still doesn't name the file", () => {
  const placed = withUpgradePolicy(() => true, () => executeCommand(level(), {
    type: "place_part", partId: "p1", typeId: "t1", levelId: "L1", position: { x: 0, y: 0 },
    partType: { familyName: "Borrowed", typeName: "Borrowed", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], geometry: [], symbol: [], tagFields: [], source: { kind: "builtin", libraryVersion: "1" }, model: meshFilePartModel(elsewhere) },
  } as unknown as Command));
  expect(placed).toMatchObject({ ok: true });
  if (!placed.ok) return;
  expect(JSON.stringify(placed.model.elements.t1)).toContain(elsewhere.digest);
  expect(meshFileNamed(placed.model.elements, elsewhere.digest)).toBeNull();
});

it("no edit writes the record: the import command needs the server's own records, and a copy of one is refused", () => {
  const model = withRecord();
  const command: Command = { type: "import_elements", sourceId: "s", label: "Import", chunk: 1, of: 1 };
  expect(executeCommand(model, command)).toMatchObject({ ok: false, error: { code: "forbidden" } });
  // Records can't be sent with it.
  expect(commandSchema.safeParse(command).success).toBe(true);
  expect(commandSchema.safeParse({ ...command, records: [meshFileRecord(elsewhere)] }).success).toBe(false);
  const copied = executeCommand(model, { type: "copy_elements", ids: [meshFileId(here.digest)], newIds: [meshFileId(elsewhere.digest)], delta: { x: 0, y: 0 } } as Command);
  expect(copied.ok).toBe(false);
  const raw: BimElement = meshFileRecord(elsewhere);
  expect(commandSchema.safeParse({ type: "restore_document_elements", items: [{ elementId: raw.id, before: raw, expectedVersion: 0 }] }).success).toBe(false);
});

it("an add-on's command can't write the record either", () => {
  const model = level();
  const answer = withPackSet(PackSet.create([pack]), () => executeCommand(model, { type: "zzwrite.put" } as unknown as Command));
  expect(answer).toMatchObject({ ok: false, error: { code: "forbidden", message: expect.stringContaining("written by the server that stores the file") } });
});
