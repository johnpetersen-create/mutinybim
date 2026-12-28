/**
 * A part type that comes with a stored file: the server puts the file beside the model and writes its record in the
 * same save. A client that names a file, or sends its description, still brings in nothing by itself.
 */
import { DEFAULT_SETTINGS, asRevision, asElementId, filesNamedIn, meshFileId, meshFileNamed, meshFileOf, meshFilePartModel, type Command, type MeshFileInfo, type ModelState, type PartTypeDefinition, type StoredFileInfo } from "@permitzip/bim-kernel";
import { InMemoryBranchHost, InMemoryCommitStore, Sequencer, type FileBringer } from "../src/index";

const solid = (size: number) => meshFileOf({ positions: Float64Array.from([0, 0, 0, size, 0, 0, 0, size, 0, 0, 0, size]), indices: Uint32Array.from([0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2]) });
const rock = solid(900).info, pot = solid(700).info;
const typeOf = (file: MeshFileInfo): PartTypeDefinition => ({
  familyName: "Rock", typeName: "900", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], geometry: [], symbol: [], tagFields: ["mark"],
  source: { kind: "script" }, model: meshFilePartModel(file),
} as unknown as PartTypeDefinition);
const place = (partId: string, file: MeshFileInfo): Command => ({ type: "place_part", partId, typeId: `lib.${file.digest.slice(7, 12)}`, partType: typeOf(file), levelId: "L1", position: { x: 0, y: 0 } });
const batch = (...commands: Command[]) => ({ type: "batch_edits", label: "Place", commands }) as unknown as Command;
const model = (): ModelState => ({ modelId: "m-1", revision: asRevision(0), settings: DEFAULT_SETTINGS, connections: [], elements: { L1: { id: asElementId("L1"), kind: "level", version: 1, authoredRev: {}, name: "Level 1", elevationMm: 0 } } });
const actor = { id: "u1", name: "Ann", kind: "human" as const };
let n = 0;
const send = (command: Command, baseRevision = 0) => ({ idempotencyKey: `key-${(n += 1).toString().padStart(8, "0")}`, baseRevision, actor, command });

const started = async () => {
  const sequencer = await Sequencer.start(new InMemoryCommitStore(model()));
  sequencer.setUpgradePolicy(() => true);
  return sequencer;
};

const asked: (readonly string[])[] = [];
const offers = (...infos: StoredFileInfo[]): FileBringer => async (_model, digests) => {
  asked.push(digests);
  return new Map(infos.filter((i) => digests.includes(i.digest)).map((i) => [i.digest, i]));
};
beforeEach(() => { asked.length = 0; });

test("finds the files of the part types an edit carries, in a batch too, and nothing in one that carries none", () => {
  expect(filesNamedIn(place("a", rock))).toEqual([rock.digest]);
  expect(filesNamedIn(batch(place("a", rock), { type: "save_part_types", label: "Keep", types: [{ typeId: "t", definition: typeOf(pot) }] } as Command, place("b", rock)))).toEqual([rock.digest, pot.digest]);
  expect(filesNamedIn({ type: "create_level", levelId: "L2", name: rock.digest, elevationMm: 3000 })).toEqual([]);
});

test("the file's record comes with the part in one save, and one undo takes both away", async () => {
  const sequencer = await started();
  sequencer.setFileBringer(offers(rock));
  const saved = await sequencer.submit(send(batch(place("a", rock), place("b", rock))));
  expect(saved).toMatchObject({ status: "committed" });
  const head = await sequencer.head();
  expect(head.revision).toBe(1);
  expect(meshFileNamed(head.elements, rock.digest)).toEqual(rock);
  expect((await sequencer.changesSince(0))[0]?.elements.map((el) => el.id)).toContain(meshFileId(rock.digest));
  // The model has it now, so nothing is asked for again.
  expect((await sequencer.submit(send(place("c", rock), 1))).status).toBe("committed");
  expect(asked).toEqual([[rock.digest]]);
  expect((await sequencer.submit(send({ type: "delete_elements", ids: ["c"], policy: "refuse" } as unknown as Command, 2))).status).toBe("committed");
  expect((await sequencer.submit(send({ type: "undo", revision: 1 } as Command, 3))).status).toBe("committed");
  expect(meshFileNamed((await sequencer.head()).elements, rock.digest)).toBeNull();
});

test("a file nobody offers gets no record, and one that can't be kept stops the edit with the reason", async () => {
  const sequencer = await started();
  sequencer.setFileBringer(offers(rock));
  expect(await sequencer.submit(send(place("a", pot)))).toMatchObject({ status: "committed" });
  expect(meshFileNamed((await sequencer.head()).elements, pot.digest)).toBeNull();
  sequencer.setFileBringer(async () => ({ refused: "There is no room for it." }));
  expect(await sequencer.submit(send(place("b", rock), 1))).toMatchObject({ status: "rejected", error: { code: "invalid_value", message: "There is no room for it." } });
  const log = jest.spyOn(console, "error").mockImplementation(() => undefined);
  sequencer.setFileBringer(async () => { throw new Error("offline"); });
  expect(await sequencer.submit(send(place("b", rock), 1))).toMatchObject({ status: "rejected", error: { code: "invalid_value", message: expect.stringMatching(/Try again/) } });
  log.mockRestore();
  expect((await sequencer.head()).revision).toBe(1);
});

test("an edit that is refused anyway asks for no file, and says why it is refused", async () => {
  const sequencer = await started();
  sequencer.setFileBringer(offers(rock));
  expect(await sequencer.submit(send(place("L1", rock)))).toMatchObject({ status: "rejected", error: { message: expect.stringMatching(/L1/) } });
  expect(await sequencer.submit(send(batch(place("a", rock), { type: "delete_elements", ids: ["nobody"], policy: "refuse" } as unknown as Command)))).toMatchObject({ status: "rejected", error: { message: expect.stringMatching(/nobody/) } });
  expect(await sequencer.submit(send(place("a", rock)), { recheck: async () => "You can't edit this any more." })).toMatchObject({ status: "rejected", error: { message: "You can't edit this any more." } });
  // Refused when it was tried, and all right a moment later. The code is one whose words the app shows.
  const recheck = jest.fn(async (): Promise<string | null> => null).mockResolvedValueOnce("Not now.");
  expect(await sequencer.submit(send(place("a", rock)), { recheck })).toMatchObject({ status: "rejected", error: { code: "invalid_value", message: expect.stringMatching(/changed while this was being saved/) } });
  expect(asked).toEqual([]);
  expect((await sequencer.head()).revision).toBe(0);
  expect((await sequencer.submit(send(place("a", rock)))).status).toBe("committed");
  expect(asked).toEqual([[rock.digest]]);
});

test("a model server hands it to Main and to its copies", async () => {
  const host = await InMemoryBranchHost.start(model(), {}, null, { bringFiles: offers(rock) });
  const branch = await host.registry.create({ baseModelId: "m-1", name: "Try", baseRevision: 0, createdBy: actor.id });
  const copy = await host.open(branch.modelId);
  expect((await copy!.sequencer.submit(send(place("a", rock)))).status).toBe("committed");
  expect(meshFileNamed((await copy!.sequencer.head()).elements, rock.digest)).toEqual(rock);
  expect(meshFileNamed((await host.main.sequencer.head()).elements, rock.digest)).toBeNull();
});
