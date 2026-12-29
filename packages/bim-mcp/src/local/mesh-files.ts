// SPDX-License-Identifier: Apache-2.0
import { CONTENT_DIGEST_RE, loadMeshFiles, meshFileBodies, MESH_FILE_MAX_BYTES, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import type { ScriptExportRequest } from "@permitzip/bim-script";
import { devServerOrigin } from "./linked-surfaces";

export type LocalMeshFiles = NonNullable<ReturnType<typeof devServerMeshFiles>>;

type MeshModel = Pick<ModelState, "modelId" | "elements">;

/** A selection of parts only needs its own type definitions. Broader scopes
 * and compound objects may involve other elements, so use the model index. */
function shapesFor(model: MeshModel, requests: readonly ScriptExportRequest[]): MeshModel | null {
  const types = new Map<string, BimElement>();
  for (const request of requests) {
    if (!["glb", "obj", "stl", "usdz"].includes(request.target)) continue;
    if (request.scope.kind !== "elements") return model;
    for (const id of request.scope.ids) {
      const el = model.elements[id];
      if (!el) continue;
      const type = el.kind === "part" ? model.elements[el.typeId] : el;
      if (type?.kind !== "part_type") return model;
      types.set(type.id, type);
    }
  }
  return types.size ? { modelId: model.modelId, elements: Object.fromEntries(types) } : null;
}

/** A local dev server stores triangle bodies beside the model. Only that
 * server supplies them, never a URL taken from an element or a redirect. */
export function devServerMeshFiles(modelServer: string, fetchImpl: typeof fetch = fetch) {
  const origin = devServerOrigin(modelServer);
  if (!origin) return undefined;
  const lifetime = new AbortController();
  const opened = new Map<string, () => void>();

  async function get(digest: string, signal: AbortSignal): Promise<Uint8Array | null> {
    if (!CONTENT_DIGEST_RE.test(digest)) return null;
    signal.throwIfAborted();
    const response = await fetchImpl(`${origin}/api/local/mesh-files/${digest}`, {
      signal, redirect: "error", credentials: "omit", headers: { "Accept-Encoding": "identity" },
    });
    // The dev server sends exact, uncompressed lengths. Cap the stream as
    // well as its declaration before the kernel verifies the content digest.
    const size = Number(response.headers.get("content-length"));
    if (signal.aborted || !response.ok || !response.body || !Number.isSafeInteger(size) || size <= 0 || size > MESH_FILE_MAX_BYTES) {
      await response.body?.cancel();
      return null;
    }
    const bytes = new Uint8Array(size);
    const reader = response.body.getReader();
    let offset = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return offset === size ? bytes : null;
        if (value.length > size - offset) return null;
        bytes.set(value, offset);
        offset += value.length;
      }
    } finally {
      await reader.cancel();
    }
  }

  return {
    async load(model: MeshModel, requests: readonly ScriptExportRequest[], signal?: AbortSignal) {
      lifetime.signal.throwIfAborted();
      signal?.throwIfAborted();
      const shapes = shapesFor(model, requests);
      if (!shapes) return { loaded: 0, missing: [] };
      if (!opened.has(model.modelId)) opened.set(model.modelId, meshFileBodies.open(model.modelId));
      const timeout = AbortSignal.timeout(30_000);
      const limit = AbortSignal.any(signal ? [signal, lifetime.signal, timeout] : [lifetime.signal, timeout]);
      const result = await loadMeshFiles(shapes, { get: (digest) => get(digest, limit) }, meshFileBodies, { signal: limit });
      limit.throwIfAborted();
      return result;
    },
    dispose() {
      lifetime.abort();
      for (const close of opened.values()) close();
      opened.clear();
    },
  };
}
