/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { createServer, type Server } from "node:http";
import { DEFAULT_SETTINGS, asRevision, executeCommand, meshFileId, skinFileInfoOf, type ModelState } from "@permitzip/bim-kernel";
import { arm } from "../../bim-geometry/testing/glb";
import { handleSkinFiles, SKIN_FILES_ROUTE, type SkinFileDeps } from "../src/skin-files";

let server: Server | undefined;
let model: ModelState;
const kept = new Map<string, Uint8Array>();
let saves = 0;

const deps: SkinFileDeps = {
  files: { put: async (digest, bytes) => void kept.set(digest, bytes) },
  openModel: async (id) => id !== null && id !== "m-1" ? null : {
    head: async () => model,
    submit: async (request, context) => {
      const result = executeCommand(model, request.command, context);
      if (!result.ok) return { status: "rejected", error: result.error } as never;
      saves++;
      model = { ...result.model, revision: asRevision(model.revision + 1) };
      return { status: "committed", revision: model.revision } as never;
    },
  },
};

async function send(query: string, body: Uint8Array | string = arm(), init: RequestInit = {}): Promise<{ status: number; body: Record<string, unknown> }> {
  const address = server?.address();
  if (!address || typeof address === "string") throw new Error("no server");
  const res = await fetch(`http://127.0.0.1:${address.port}${SKIN_FILES_ROUTE}?${query}`, { method: "POST", body: typeof body === "string" ? body : new Blob([new Uint8Array(body)]), ...init });
  return { status: res.status, body: await res.json() };
}

beforeEach(async () => {
  model = { modelId: "m-1", revision: asRevision(1), settings: DEFAULT_SETTINGS, elements: {}, connections: [] };
  kept.clear();
  saves = 0;
  await new Promise<void>((done) => {
    server = createServer((req, res) => void handleSkinFiles(req, res, new URL(req.url ?? "/", `http://${req.headers.host}`), deps).then((mine) => { if (!mine) res.writeHead(404).end(); })).listen(0, "127.0.0.1", done);
  });
});
afterEach(async () => { await new Promise((done) => server?.close(done)); });

const MADE_BY = "title=Arm&author=The%20tests&license=CC0-1.0";

it("keeps a rigged file beside the model, saves its record once, and says what its bones are", async () => {
  const { status, body } = await send(MADE_BY);
  expect({ status, body }).toMatchObject({ status: 200, body: { bones: [{ name: "Root", parent: null, at: [0, 0, 0] }, { name: "Upper", parent: "Root", at: [0, 0, 1000] }], materials: ["Cloth"], moves: [], notes: ["1 material tints its picture; the picture is shown as it is"] } });
  const digest = String(body.digest);
  expect(kept.has(digest)).toBe(true);
  expect(skinFileInfoOf(model.elements[meshFileId(digest)])).toMatchObject({ digest, source: { title: "Arm", author: "The tests", license: "CC0-1.0" } });
  expect((await send(MADE_BY)).status).toBe(200);
  expect(saves).toBe(1);
});

it.each([
  ["nobody named as its maker", "title=Arm&license=CC0-1.0", undefined, 400, /who made it/],
  ["a link that isn't https", `${MADE_BY}&url=http://example.com`, undefined, 400, /https/],
  ["a movement it doesn't have", `${MADE_BY}&moves=Walk`, undefined, 422, /no movement "Walk"/],
  ["a movement to stand in that it doesn't have", `${MADE_BY}&stand=Idle`, undefined, 422, /no movement "Idle" to stand as/],
  ["a scale that isn't one", `${MADE_BY}&mmPerUnit=-1`, undefined, 400, /mmPerUnit/],
  ["a model this server doesn't have", `${MADE_BY}&model=m-2`, undefined, 409, /no model/],
  ["something else", MADE_BY, "not a glTF", 422, /JSON|glTF/],
  ["a picture outside it", MADE_BY, arm({ doc: { images: [{ uri: "https://example.com/a.png" }, { bufferView: 8 }] } }), 422, /outside the file/],
])("refuses %s in words, and keeps nothing", async (_, query, body, status, why) => {
  const answer = await send(query, body);
  expect(answer.status).toBe(status);
  expect(answer.body.error).toMatch(why);
  expect(model.elements).toEqual({});
  expect(kept.size).toBe(0);
});

it("takes nothing from another page", async () => {
  expect((await send(MADE_BY, arm(), { headers: { origin: "https://example.com" } })).status).toBe(403);
  expect(model.elements).toEqual({});
});
