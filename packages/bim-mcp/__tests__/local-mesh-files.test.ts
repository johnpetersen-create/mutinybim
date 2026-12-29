/** @jest-environment node */
import { checkMesh, freezeElements, meshFileBodies, meshFileOf, meshFileRecord, MESH_FILE_MAX_BYTES } from "@permitzip/bim-kernel";
import { devServerMeshFiles } from "../src/local/mesh-files";

const server = "ws://user:pass@127.0.0.1:3197/sync?token=private";
const request = { target: "glb", scope: { kind: "model" }, label: "3D" } as const;

function fixture() {
  const mesh = checkMesh([0, 0, 0, 100, 0, 0, 0, 100, 0, 0, 0, 100], [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3]);
  if (typeof mesh === "string") throw new Error(mesh);
  const { bytes, info } = meshFileOf(mesh);
  const row = meshFileRecord(info);
  return { bytes, digest: info.digest, model: { modelId: "mesh-local", elements: freezeElements({ [row.id]: row }) } };
}

test("only a loopback dev server supplies a model's verified shapes, once per host", async () => {
  const { bytes, digest, model } = fixture();
  const fetchFile = jest.fn(async () => new Response(bytes.slice(), { headers: { "content-length": String(bytes.length) } }));
  expect(devServerMeshFiles("wss://example.org/sync", fetchFile)).toBeUndefined();
  const files = devServerMeshFiles(server, fetchFile);
  if (!files) throw new Error("Missing local loader");
  try {
    await files.load(model, [{ ...request, target: "pdf" }]);
    await files.load(model, [{ ...request, scope: { kind: "elements", ids: ["absent"] } }]);
    expect(fetchFile).not.toHaveBeenCalled();
    expect(await files.load(model, [request])).toEqual({ loaded: 1, missing: [] });
    expect(meshFileBodies.has("other-model", digest)).toBe(false);
    expect(meshFileBodies.has(model.modelId, digest)).toBe(true);
    await files.load(model, [request]);
    expect(fetchFile).toHaveBeenCalledTimes(1);
    expect(fetchFile).toHaveBeenCalledWith(`http://127.0.0.1:3197/api/local/mesh-files/${digest}`,
      expect.objectContaining({ redirect: "error", credentials: "omit" }));
  } finally {
    files.dispose();
  }
  expect(meshFileBodies.has(model.modelId, digest)).toBe(false);
});

test("missing, oversized, inconsistent or wrong-digest files never enter the model", async () => {
  const { bytes, digest, model } = fixture();
  for (const size of [null, MESH_FILE_MAX_BYTES + 1, 1, bytes.length + 1, bytes.length]) {
    const files = devServerMeshFiles(server, async () => size === null ? new Response(null, { status: 404 })
      : new Response(new Uint8Array(bytes.length), { headers: { "content-length": String(size) } }));
    if (!files) throw new Error("Missing local loader");
    try {
      await expect(files.load(model, [request], AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
      const result = await files.load(model, [request]);
      expect(result.missing.map((entry) => entry.digest)).toEqual([digest]);
      expect(meshFileBodies.has(model.modelId, digest)).toBe(false);
    } finally {
      files.dispose();
    }
  }
});

test("closing a host cancels a delayed fetch even when it returns valid bytes after disposal", async () => {
  const { bytes, digest, model } = fixture();
  let release!: () => void;
  const delayed = new Promise<void>((resolve) => { release = resolve; });
  const fetchFile = jest.fn(async (..._args: Parameters<typeof fetch>) => {
    await delayed;
    return new Response(bytes.slice(), { headers: { "content-length": String(bytes.length) } });
  });
  const files = devServerMeshFiles(server, fetchFile);
  if (!files) throw new Error("Missing local loader");
  const pending = files.load(model, [request]);
  expect(fetchFile).toHaveBeenCalledTimes(1);
  files.dispose();
  release();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(fetchFile.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  expect(meshFileBodies.has(model.modelId, digest)).toBe(false);
  await expect(files.load(model, [request])).rejects.toMatchObject({ name: "AbortError" });
  expect(fetchFile).toHaveBeenCalledTimes(1);
});

test("a request deadline fails the export, while a missing shape remains a warning", async () => {
  const { digest, model } = fixture();
  const other = { ...model, modelId: "mesh-timeout" };
  const deadline = new AbortController();
  const timer = jest.spyOn(AbortSignal, "timeout").mockReturnValueOnce(deadline.signal);
  const files = devServerMeshFiles(server, async () => {
    deadline.abort(new DOMException("Shape read timed out", "TimeoutError"));
    return new Response(null, { status: 404 });
  });
  if (!files) throw new Error("Missing local loader");
  try {
    await expect(files.load(other, [request])).rejects.toMatchObject({ name: "TimeoutError" });
    expect(meshFileBodies.has(other.modelId, digest)).toBe(false);
    await expect(files.load(other, [request])).resolves.toMatchObject({ loaded: 0, missing: [{ digest }] });
  } finally {
    timer.mockRestore();
    files.dispose();
  }
});
