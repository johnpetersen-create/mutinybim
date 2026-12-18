/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { IfcReference } from "@permitzip/bim-script/model-files";
import { fragmentReader, hostedSurfaces } from "../src/ifc-surfaces";

const allow = async () => true;
function fixture(id: string): IfcReference {
  const version = (v: string) => ({
    id: v, number: 1, bytes: 1, fragBytes: 2, fileId: "private", originalFileName: "private",
    createdAt: "now", suppliedBy: { name: "private", organization: null },
  });
  return {
    id, label: id, currentVersionId: id + "-active", disciplines: ["architecture"], contributor: null,
    adjustment: { x: 0, y: 0, z: 0, rotationDeg: 0 }, adjustedAt: null,
    versions: [version(id + "-old"), version(id + "-active")],
  };
}

test("concurrent Main reads never use a shared project key, previous version or private metadata", async () => {
  const read = jest.fn(async (_version: string) => ({ elements: [], skipped: 0 }));
  const load = hostedSurfaces(async id => [fixture(id)], read);
  const [a, b] = await Promise.all([load("m-a", allow), load("m-b", allow)]);
  expect(a.sources[0]?.modelId).toBe("m-a");
  expect(b.sources[0]?.modelId).toBe("m-b");
  expect(read.mock.calls.map(c => c[0]).sort()).toEqual(["m-a-active", "m-b-active"]);
  expect(JSON.stringify([a, b])).not.toContain("private");
});

test("a copy cannot inherit Main and revocation, version changes or errors release no geometry", async () => {
  let allowed = true;
  let current = "m-a";
  const list = jest.fn(async () => [fixture(current)]);
  const load = hostedSurfaces(list, async () => {
    allowed = false;
    current = "m-b";
    return { elements: [], skipped: 0 };
  });
  expect((await load("m-a~copy", allow)).sources).toEqual([]);
  expect((await load("m-a", async () => false)).sources).toEqual([]);
  expect(list).not.toHaveBeenCalled();
  expect((await load("m-a", allow)).sources).toEqual([]);
  allowed = true;
  expect((await load("m-a", async () => allowed)).sources).toEqual([]);
  const unavailable = hostedSurfaces(list, async () => { throw new Error("private"); });
  expect(await unavailable("m-a", allow)).toMatchObject({ sources: [], note: expect.stringContaining("unverified") });
});

test("the viewer's synthetic studio wall is recentered, rotated, translated and measured in host mm", async () => {
  const folder = await mkdtemp(join(tmpdir(), "ifc-surface-test-"));
  try {
    const output = join(folder, "studio.frag");
    await promisify(execFile)(process.execPath, ["--import", "tsx", "packages/bim-devserver/src/linked-convert.ts", "scripts/bim/studio.ifc", output]);
    const bytes = await readFile(output);
    const read = fragmentReader({ open: async (key, sizeBytes) => ({
      info: { key, sizeBytes, modifiedAt: new Date(0).toISOString() }, body: new Response(Uint8Array.from(bytes)).body!,
    }) });
    const index = await read("active", bytes.length, { x: 10, y: 4, z: 1, rotationDeg: 90 });
    expect(index.elements).toHaveLength(1);
    expect(index.elements[0]).toMatchObject({ kind: "wall", globalId: "7YvctVUKr0kugbFTf53O9L" });
    expect(index.elements[0]?.box.map(Math.round)).toEqual([2685, 1866, 1000, 4818, 1993, 4658]);
  } finally { await rm(folder, { recursive: true, force: true }); }
}, 30000);
