/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { IfcReference } from "@permitzip/bim-script/model-files";
import { Elevations } from "../src/ifc-elevations";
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

test("a rotated and translated pitched roof returns local mesh elevations, including the eave", async () => {
  const folder = await mkdtemp(join(tmpdir(), "ifc-slope-"));
  try {
    // Synthetic 4 m roof at z = 3 + 0.75 y, 0.2 m thick along its normal.
    const source = (await readFile("scripts/bim/studio.ifc", "utf8"))
      .replace("0.127,2.133", "4.,4.")
      .replace("-2.0705,6.2485,0.", "0.,0.,3.")
      .replace("#45=IFCAXIS2PLACEMENT3D(#44,#11", "#110=IFCDIRECTION((0.,-0.6,0.8));\n#45=IFCAXIS2PLACEMENT3D(#44,#110")
      .replace("#11,3.658", "#11,0.2")
      .replace("IFCWALL(", "IFCROOF(").replace(".STANDARD.", ".SHED_ROOF.");
    const input = join(folder, "roof.ifc"), output = join(folder, "roof.frag");
    await writeFile(input, source);
    await promisify(execFile)(process.execPath, ["--import", "tsx", "packages/bim-devserver/src/linked-convert.ts", input, output]);
    const bytes = await readFile(output);
    const read = fragmentReader({ open: async (key, sizeBytes) => ({
      info: { key, sizeBytes, modifiedAt: new Date(0).toISOString() }, body: new Response(Uint8Array.from(bytes)).body!,
    }) });
    const ref = fixture("roof");
    const load = hostedSurfaces(async () => [{ ...ref,
      versions: ref.versions.map(v => ({ ...v, fragBytes: bytes.length })),
      adjustment: { x: 10, y: 4, z: 1, rotationDeg: 90 },
    }], read);
    const result = await load("m-1", allow, [10000, 9200, 8490, 8390].map(xMm => ({ xMm, yMm: 4000 })));
    if (!result.samples) throw new Error("Missing hosted samples");
    expect(result.samples.map(s => s.status)).toEqual(["hit", "hit", "hit", "no_hit"]);
    expect(result.samples[0]?.hits[0]).toMatchObject({
      modelId: "roof", ifcClass: "IFCROOF", globalId: "7YvctVUKr0kugbFTf53O9L", revision: result.sources[0]?.revision,
    });
    expect(result.samples.map(s => s.hits.flatMap(h => h.zMm))).toEqual([
      [4000, 4250], [4600, 4850], [5132.5, 5320], [],
    ].map(values => values.map(z => expect.closeTo(z, 1))));
  } finally { await rm(folder, { recursive: true, force: true }); }
}, 60000);

test("a vertical line through an opening misses, and a shared triangle edge gives one hit", () => {
  const mesh = new Elevations([{ xMm: 150, yMm: 150 }, { xMm: 50, yMm: 150 }]);
  // Four strips around the missing centre. The second probe lies on the first strip's diagonal.
  for (const [x, y, w, h] of [[0, 0, 100, 300], [200, 0, 100, 300], [100, 0, 100, 100], [100, 200, 100, 100]] as const) {
    const xyz = new Float64Array([x,y,50, x+w,y,50, x+w,y+h,50, x,y+h,50]);
    mesh.add(42, "ceiling", "IFCCOVERING", xyz, [0,1,2, 0,2,3]);
  }
  expect(mesh.columns.map(c => c.hits)).toEqual([[], [{ globalId: "ceiling", ifcClass: "IFCCOVERING", zMm: [50] }]]);
});

test("a repeated GlobalId cannot collapse separate occurrences or duplicate one occurrence's face", () => {
  const mesh = new Elevations([{ xMm: 1, yMm: 1 }]);
  const triangle = new Float64Array([0, 0, 50, 10, 0, 50, 0, 10, 50]);
  for (const id of [1, 1, 2]) mesh.add(id, "same", "IFCSLAB", triangle);
  const hit = { globalId: "same", ifcClass: "IFCSLAB", zMm: [50] };
  expect(mesh.columns).toEqual([{ partial: false, hits: [hit, hit] }]);
});

test("a roof without a mesh cannot establish a clear vertical line", async () => {
  const folder = await mkdtemp(join(tmpdir(), "ifc-no-mesh-"));
  try {
    const input = join(folder, "empty.ifc"), output = join(folder, "empty.frag");
    const source = (await readFile("scripts/bim/studio.ifc", "utf8"))
      .replace("IFCWALL(", "IFCROOF(").replace(".STANDARD.", ".SHED_ROOF.").replace("#49,#48", "#49,$");
    await writeFile(input, source);
    await promisify(execFile)(process.execPath, ["--import", "tsx", "packages/bim-devserver/src/linked-convert.ts", input, output]);
    const bytes = await readFile(output);
    const read = fragmentReader({ open: async (key, sizeBytes) => ({
      info: { key, sizeBytes, modifiedAt: new Date(0).toISOString() }, body: new Response(Uint8Array.from(bytes)).body!,
    }) });
    const index = await read("active", bytes.length, fixture("roof").adjustment, [{ xMm: 0, yMm: 0 }]);
    expect(index.columns).toEqual([{ partial: true, hits: [] }]);
  } finally { await rm(folder, { recursive: true, force: true }); }
}, 30000);

test("multiple references stay distinct, incomplete reads stay partial and revoked reads release no samples", async () => {
  const points = [{ xMm: 10, yMm: 20 }];
  const load = hostedSurfaces(async () => [fixture("one"), fixture("two")], async () => ({
    elements: [], skipped: 0, columns: [{ partial: false, hits: [{ globalId: "same", ifcClass: "IFCROOF", zMm: [4000] }] }],
  }));
  expect(await load("m-1", allow, points)).toMatchObject({ samples: [{
    status: "ambiguous", hits: [{ modelId: "one" }, { modelId: "two" }],
  }] });
  const partial = hostedSurfaces(async () => [fixture("one")], async () => ({ elements: [], skipped: 1, columns: [] }));
  expect(await partial("m-1", allow, points)).toMatchObject({ samples: [{ status: "partial", hits: [] }] });
  let stillAllowed = true;
  const revoked = hostedSurfaces(async () => [fixture("one")], async () => {
    stillAllowed = false;
    return { elements: [], skipped: 0, columns: [{ partial: false, hits: [{ globalId: "hidden", ifcClass: "IFCROOF", zMm: [4000] }] }] };
  });
  expect(await revoked("m-1", async () => stillAllowed, points)).not.toHaveProperty("samples");
  expect(await load("m-1~copy", allow, points)).not.toHaveProperty("samples");
  expect(await load("m-1", allow, Array(33).fill(points[0]))).not.toHaveProperty("samples");
});
