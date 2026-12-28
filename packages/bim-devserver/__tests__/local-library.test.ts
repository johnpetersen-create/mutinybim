/** @jest-environment node */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { meshFileBodies } from "@permitzip/bim-kernel";
import { glb } from "../../bim-geometry/testing/glb";
import { createLocalLibraryHandler, localLookBringer } from "../src/local-library";
import { localMeshFiles } from "../src/mesh-files";

let dir: string;
let server: Server;
let base: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "local-library-"));
  const handle = createLocalLibraryHandler(dir);
  server = createServer((req, res) => void handle(req, res, new URL(req.url ?? "/", "http://localhost")));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/library`;
});

afterEach(async () => {
  await new Promise((done) => server.close(done));
  await rm(dir, { recursive: true, force: true });
});

const save = (kind: "assets" | "materials", id: string) =>
  fetch(`${base}/${kind}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, name: id }) });

it("starts empty and keeps what is saved", async () => {
  await expect((await fetch(`${base}/materials`)).json()).resolves.toEqual({ materials: [] });
  expect((await save("materials", "oak")).status).toBe(201);
  expect((await save("assets", "chair")).status).toBe(201);
  await expect((await fetch(`${base}/materials`)).json()).resolves.toEqual({ materials: [{ id: "oak", name: "oak" }] });
  await expect((await fetch(`${base}/assets`)).json()).resolves.toEqual({ assets: [{ id: "chair", name: "chair" }] });
});

it("reads a library saved before it held assets", async () => {
  await writeFile(path.join(dir, "index.json"), '{"materials":[{"id":"oak"}]}');
  await expect((await fetch(`${base}/assets`)).json()).resolves.toEqual({ assets: [] });
});

it("preserves old ID-only rows and newer metadata when adding a wrapped definition", async () => {
  const file = path.join(dir, "index.json");
  const saved = { materials: [{ id: "oak", texture: { future: true } }], metadata: 7 };
  await writeFile(file, JSON.stringify(saved));
  const asset = { id: "chair", name: "Chair", future: "still here" };
  const result = await fetch(`${base}/assets`, { method: "POST", body: JSON.stringify({ asset }) });
  expect(result.status).toBe(201);
  expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ ...saved, assets: [asset] });
});

it("rejects new entries that would corrupt the next read", async () => {
  expect((await save("assets", "  ")).status).toBe(400);
  const malformed = await fetch(`${base}/assets`, { method: "POST", body: "{" });
  expect(malformed.status).toBe(400);
  await expect(malformed.json()).resolves.toEqual({ error: "Send a visual asset as JSON with a nonblank ID and a name." });
  const result = await fetch(`${base}/materials`, { method: "POST", body: JSON.stringify({ material: { id: "oak" } }) });
  expect(result.status).toBe(400);
  await expect((await fetch(`${base}/materials`)).json()).resolves.toEqual({ materials: [] });
});

it.each([
  ["cut off mid-save", '{"assets":[],"materials":[{"id":"oak","na'],
  ["emptied", ""],
  ["not a library", "null"],
  ["an object without either list", '{"assetz":[{"id":"oak"}]}'],
  ["missing an entry ID", '{"assets":[{}]}'],
  ["holding a non-string ID", '{"materials":[{"id":7}]}'],
  ["holding a list of the wrong thing", '{"assets":[],"materials":["oak"]}'],
])("says so and saves nothing over a library that is %s", async (_, damaged) => {
  jest.spyOn(console, "error").mockImplementation(() => {});
  const file = path.join(dir, "index.json");
  await writeFile(file, damaged);
  for (const answer of [await fetch(`${base}/materials`), await fetch(`${base}/assets`), await save("materials", "steel"), await save("assets", "desk")]) {
    expect(answer.status).toBe(500);
    await expect(answer.json()).resolves.toEqual({ error: `The saved library at ${file} can't be read, so nothing was changed. Repair that file, or move it aside to start a new library.` });
  }
  await expect(readFile(file, "utf8")).resolves.toBe(damaged);
});

it("keeps what was painted on a material and no picture file, whoever sends it", async () => {
  const picture = { kind: "picture", picture: { fileId: "private-file", contentHash: `sha384:${"0".repeat(96)}` }, x: 0, y: 0, width: 9, height: 9 };
  const drawn = { kind: "rect", x: 0, y: 0, width: 9, height: 9, fill: "#ff0000" };
  const material = { id: "flag", name: "Flag", color: "#ffffff", textures: { paint: { color: { width: 64, height: 64, marks: [picture, drawn] } } } };
  expect((await fetch(`${base}/materials`, { method: "POST", body: JSON.stringify({ material }) })).status).toBe(201);
  const kept = await (await fetch(`${base}/materials`)).text();
  expect(kept).toContain("#ff0000");
  expect(kept).not.toContain("private-file");
});

it("keeps a part's 3D file with this computer's model files, by its digest, and only one this library has", async () => {
  const bytes = glb({ scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }], meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }] }, [["VEC3", 5126, [0, 0, 0, 1, 0, 0, 0, 1, 0]]]);
  const digest = `sha384:${createHash("sha384").update(bytes).digest("hex")}`;
  const { url } = await (await fetch(`${base}/blobs`, { method: "POST", headers: { "content-type": "model/gltf-binary" }, body: Uint8Array.from(bytes) })).json() as { url: string };
  const files = localMeshFiles(path.join(dir, "linked")), log = jest.spyOn(console, "error").mockImplementation(() => undefined);
  const bring = localLookBringer(dir, () => files);
  for (const address of ["https://example.com/a.glb", "/api/library/blobs/../index.json", `https://example.com${url}`]) expect(await bring("m", [digest], undefined, new Map([[digest, [address]]]))).toEqual(new Map());
  expect(await files.get(digest)).toBeNull();
  // Another part may give the digest too, with an address where that file isn't.
  expect(await bring("m", [digest], undefined, new Map([[digest, ["/api/library/blobs/a.glb", url, "https://example.com/a.glb"]]]))).toEqual(new Map([[digest, { digest, format: "glb", bytes: bytes.length, triangles: 1 }]]));
  expect(await files.get(digest)).toEqual(new Uint8Array(bytes));
  // It is no shape, so nothing tries to read it as one.
  expect(log).not.toHaveBeenCalled();
  expect(meshFileBodies.has("m", digest)).toBe(false);
  log.mockRestore();
});
