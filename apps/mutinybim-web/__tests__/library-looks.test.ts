/**
 * @jest-environment node
 *
 * The 3D file somebody gives a part from their own library: kept with the model in the same save, or not at all.
 * What a colleague and a guest then get is `guest-mesh-files.test.ts`.
 */
import { asRevision, DEFAULT_SETTINGS, MESH_FILE_MAX_BYTES, visualFileNamed, type Command, type ModelState } from "@permitzip/bim-kernel";
import { memoryObjectStore } from "@permitzip/bim-object-store/memory";
import { eachInTurn, InMemoryCommitStore, Sequencer } from "@permitzip/bim-sync";
import { lookPart, smallLook } from "../__fixtures__/small-look";
import { createInMemoryLibraryAssetRepository, createLibraryAssetStore } from "../src/library-asset-store";
import { lookBringer } from "../src/library-looks";
import { storedContent, type ModelContent } from "../src/model-content";
import { copyMeshFiles, meshFilesToCopy } from "../src/model-mesh-files";

const lamp = smallLook(), vase = smallLook(2);
let access: Record<string, "owner" | "edit" | "view">;
/** May they still write to this very model or branch. */
let writes: boolean;
let content: ModelContent;
let read: string[];
let whileKeeping: () => void;

async function started(modelId = "m1") {
  const owned = new Map<string, Set<string>>();
  const library = createLibraryAssetStore({
    store: memoryObjectStore(), repo: createInMemoryLibraryAssetRepository(),
    claims: {
      async claimBlob(user, blob, put) { owned.set(user, (owned.get(user) ?? new Set()).add(blob.sha256)); await put(); return true; },
      async ownsBlob(user, hash) { return owned.get(user)?.has(hash) ?? false; },
    },
  });
  const upload = (uploadedBy: string, { bytes }: { bytes: Uint8Array }) => library.uploadBlob({ bytes, contentType: "model/gltf-binary", uploadedBy });
  await upload("ann", lamp);
  await upload("ann", vase);
  const db = { accessTo: async (person: string) => (access[person] ? { access: access[person] } : null) } as never;
  const own = storedContent({ store: memoryObjectStore(), db });
  content = { ...own, keep: async (...args) => { const kept = await own.keep(...args); whileKeeping(); return kept; } };
  const level = { id: "level-1", kind: "level", version: 1, authoredRev: {}, name: "Level 1", elevationMm: 0 };
  const sequencer = await Sequencer.start(new InMemoryCommitStore({ modelId, revision: asRevision(0), settings: DEFAULT_SETTINGS, connections: [], elements: { "level-1": level } } as unknown as ModelState));
  sequencer.setUpgradePolicy(() => true);
  sequencer.setFileBringer(eachInTurn(async () => new Map(), lookBringer({
    library: { ownFile: (actor, address) => { read.push(address); return library.ownFile(actor, address); } }, content: { ...content, keep: (...args) => content.keep(...args) }, db, mayWrite: async () => writes,
  })));
  let sent = 0;
  const send = async (command: unknown, person = "ann") => sequencer.submit({ idempotencyKey: `key-${(sent += 1).toString().padStart(8, "0")}`, baseRevision: (await sequencer.head()).revision, actor: { id: person, name: person, kind: "human" }, command: command as Command }, { fileAccountId: person });
  const record = async (digest: string) => visualFileNamed((await sequencer.head()).elements, digest);
  return { sequencer, send, record, upload };
}
beforeEach(() => { access = { ann: "owner", ben: "edit", cat: "view" }; writes = true; read = []; whileKeeping = () => undefined; });

test("a file of theirs is kept with the model, and its record comes in the same save and goes with one undo", async () => {
  const { sequencer, send, record } = await started();
  expect(await send(lookPart("lamp", lamp))).toMatchObject({ status: "committed" });
  expect((await sequencer.head()).revision).toBe(1);
  expect(await record(lamp.digest)).toEqual({ digest: lamp.digest, format: "glb", bytes: lamp.bytes.length, triangles: 1 });
  expect(await content.read("m1", lamp.digest)).toEqual(lamp.bytes);
  // The model has it now. Somebody who can't open the library may use it again.
  expect(await send(lookPart("twin", lamp), "ben")).toMatchObject({ status: "committed" });
  expect(read).toEqual([lamp.address]);
  // The other type still shows it, so the record stays though the edit that brought it goes. Then it goes with that one.
  expect(await send({ type: "undo", revision: 1 })).toMatchObject({ status: "committed" });
  expect(await record(lamp.digest)).not.toBeNull();
  const alone = await started();
  await alone.send(lookPart("lamp", lamp));
  expect(await alone.send({ type: "undo", revision: 1 })).toMatchObject({ status: "committed" });
  expect(await alone.record(lamp.digest)).toBeNull();
});

test("a copy of the project gets the file too", async () => {
  const { sequencer, send } = await started();
  await send(lookPart("lamp", lamp));
  const files = meshFilesToCopy(await sequencer.head(), () => false);
  expect(files.map(({ digest }) => digest)).toEqual([lamp.digest]);
  expect(await copyMeshFiles(content, "ann", "m1", "m2", files)).toBe("kept");
  expect(await content.read("m2", lamp.digest)).toEqual(lamp.bytes);
});

test("two files in one edit come together", async () => {
  const { send, record } = await started();
  expect(await send({ type: "batch_edits", label: "Two", commands: [lookPart("lamp", lamp), lookPart("vase", vase)] })).toMatchObject({ status: "committed" });
  for (const { digest, bytes } of [lamp, vase]) {
    expect(await record(digest)).toMatchObject({ digest });
    expect(await content.read("m1", digest)).toEqual(bytes);
  }
});

test.each([[[lamp.address, vase.address]], [[vase.address, lamp.address]]])("two parts that name one digest, and only one of them the file it is of, keep that file, whichever comes first (%#)", async (addresses) => {
  const { send, record } = await started();
  expect(await send({ type: "batch_edits", label: "Two", commands: addresses.map((address, i) => lookPart(`part-${i}`, { digest: lamp.digest, address })) })).toMatchObject({ status: "committed" });
  expect(await record(lamp.digest)).not.toBeNull();
  expect(await record(vase.digest)).toBeNull();
  expect(await content.read("m1", lamp.digest)).toEqual(lamp.bytes);
});

describe("nothing is taken in, and the edit saves as it did before files were kept", () => {
  const hex = lamp.address.slice(-68, -4);
  test.each<[string, string, { digest?: string; address: string }]>([
    ["somebody else's file", "ben", lamp],
    ["the file of someone who may only look at the project", "cat", lamp],
    ["a digest that isn't the file's", "ann", { ...lamp, digest: `sha384:${"0".repeat(96)}` }],
    ["the digest of another file of theirs", "ann", { ...lamp, digest: vase.digest }],
    ["an address on another server", "ann", { ...lamp, address: `https://example.com/api/library/blobs/${hex}.glb` }],
    ["an address inside this one", "ann", { ...lamp, address: "/api/models/m2/mesh-files/x" }],
    ["an address that leads elsewhere from the library", "ann", { ...lamp, address: `/api/library/blobs/../../models/${hex}.glb` }],
    ["no digest, as an older page writes it", "ann", { address: lamp.address }],
  ])("%s", async (_what, person, look) => {
    const asked = jest.spyOn(globalThis, "fetch");
    const { sequencer, send, record, upload } = await started();
    await upload("cat", lamp);
    expect(await send(lookPart("lamp", look), person)).toMatchObject({ status: "committed" });
    expect((await sequencer.head()).elements.lamp).toMatchObject({ definition: { visualAsset: { uri: look.address } } });
    for (const { digest } of [lamp, vase]) {
      expect(await record(digest)).toBeNull();
      expect(await content.read("m1", digest)).toBeNull();
    }
    expect(asked).not.toHaveBeenCalled();
    asked.mockRestore();
  });

  test("a host that can't keep files for a model", async () => {
    const { send, record } = await started();
    content = { ...content, keep: async () => "off" };
    expect(await send(lookPart("lamp", lamp))).toMatchObject({ status: "committed" });
    expect(await record(lamp.digest)).toBeNull();
  });
});

describe("the edit is refused in words, and nothing changes", () => {
  const big = () => { const bytes = new Uint8Array(MESH_FILE_MAX_BYTES + 4); bytes.set(lamp.bytes); return bytes; };
  test.each<[string, () => Uint8Array, RegExp]>([
    ["drawn from a file elsewhere", () => smallLook(1, { images: [{ uri: "https://example.com/wood.png" }] }).bytes, /drawn from another file \(https:\/\/example\.com\/wood\.png\)/],
    ["as big as a library takes and a model doesn't", big, /15\.6 MB; at most 15\.6/],
  ])("a file %s", async (_what, make, why) => {
    const { sequencer, send, upload } = await started();
    const bytes = make(), { createHash } = await import("node:crypto");
    const address = `/api/library/blobs/${createHash("sha256").update(bytes).digest("hex")}.glb`, digest = `sha384:${createHash("sha384").update(bytes).digest("hex")}`;
    await upload("ann", { bytes });
    expect(await send(lookPart("lamp", { address, digest }))).toMatchObject({ status: "rejected", error: { code: "invalid_value", message: expect.stringMatching(why) } });
    expect((await sequencer.head()).revision).toBe(0);
    expect(await content.read("m1", digest)).toBeNull();
  });

  test("no room is left", async () => {
    const { sequencer, send } = await started();
    content = { ...content, keep: async () => "full" };
    expect(await send(lookPart("lamp", lamp))).toMatchObject({ status: "rejected", error: { message: expect.stringMatching(/isn't enough storage/) } });
    expect((await sequencer.head()).revision).toBe(0);
  });

  test("they lose the project while the file is being stored: it isn't kept either", async () => {
    const { sequencer, send } = await started();
    const own = content;
    content = { ...own, keep: (actor, model, files) => own.keep(actor, model, files.map((file) => ({ ...file, read: async () => { access = {}; return file.read(); } }))) };
    expect(await send(lookPart("lamp", lamp))).toMatchObject({ status: "rejected", error: { message: expect.stringMatching(/no longer available to you/) } });
    expect((await sequencer.head()).revision).toBe(0);
    expect(await own.read("m1", lamp.digest)).toBeNull();
  });

  test("they lose only the branch meanwhile", async () => {
    const { sequencer, send } = await started();
    whileKeeping = () => { writes = false; };
    expect(await send(lookPart("lamp", lamp))).toMatchObject({ status: "rejected", error: { message: expect.stringMatching(/no longer available to you/) } });
    expect((await sequencer.head()).revision).toBe(0);
  });
});

test("an edit that would be refused anyway reads no library", async () => {
  const { send } = await started();
  expect(await send({ ...lookPart("lamp", lamp), levelId: "nowhere" })).toMatchObject({ status: "rejected" });
  expect(read).toEqual([]);
});
