/**
 * @jest-environment node
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { IMPORT_LIMITS, MeshCache, readGltf, readObj } from "@permitzip/bim-geometry";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { setPartMeshProvider } from "@permitzip/bim-kernel";
import { defineScript, documents, runScript, sliceModel } from "@permitzip/bim-script";
import { exportScriptRequests } from "../src/scripts/export-files";
import { localScriptFileExporter } from "../src/local/export-files";

/**
 * Decode the writer's flat default scene and check its binary geometry.
 * A mesh left in the file but absent from the scene is invisible to the viewer.
 */
function glbTriangles(file: Uint8Array): { objects: number; vertices: number; triangles: number; badIndices: number; badPositions: number } {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  if (view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2) throw new Error("not a glTF 2 binary file");
  if (view.getUint32(8, true) !== file.byteLength) throw new Error("the .glb length field doesn't match the file");
  const jsonLength = view.getUint32(12, true);
  if (view.getUint32(16, true) !== 0x4e4f534a) throw new Error("the first .glb chunk isn't JSON");
  const doc = JSON.parse(new TextDecoder().decode(file.subarray(20, 20 + jsonLength))) as {
    scene?: number;
    scenes: { nodes: number[] }[];
    nodes: { mesh: number }[];
    meshes: { primitives: { mode?: number; indices: number; attributes: { POSITION: number } }[] }[];
    accessors: { bufferView: number; byteOffset?: number; componentType: number; count: number; min?: number[] }[];
    bufferViews: { byteOffset?: number }[];
  };
  const binStart = 20 + jsonLength + 8;
  if (view.getUint32(20 + jsonLength + 4, true) !== 0x004e4942) throw new Error("the second .glb chunk isn't binary");
  const at = (accessor: number) => {
    const a = doc.accessors[accessor]!;
    return { ...a, offset: binStart + (doc.bufferViews[a.bufferView]!.byteOffset ?? 0) + (a.byteOffset ?? 0) };
  };
  const scene = doc.scenes[doc.scene ?? 0];
  if (!scene) throw new Error("No active scene");
  const roots = scene.nodes;
  expect(roots.map((id) => doc.nodes[id]?.mesh)).toEqual(doc.meshes.map((_, i) => i));
  let vertices = 0;
  let triangles = 0;
  let badIndices = 0;
  let badPositions = 0;
  for (const root of roots) {
    const mesh = doc.meshes[doc.nodes[root]!.mesh]!;
    for (const primitive of mesh.primitives) {
      const index = at(primitive.indices);
      const position = at(primitive.attributes.POSITION);
      if ((primitive.mode ?? 4) !== 4 || index.count % 3 !== 0) throw new Error("expected a triangle list");
      vertices += position.count;
      triangles += index.count / 3;
      for (let i = 0; i < index.count; i++) {
        const v = index.componentType === 5125 ? view.getUint32(index.offset + i * 4, true) : index.componentType === 5123 ? view.getUint16(index.offset + i * 2, true) : view.getUint8(index.offset + i);
        if (v >= position.count) badIndices += 1;
      }
      for (let i = 0; i < position.count * 3; i++) if (!Number.isFinite(view.getFloat32(position.offset + i * 4, true))) badPositions += 1;
    }
  }

  // For an oversized scene, verify the part limit and decode every root
  // in disjoint groups. The binary data and accessors stay unchanged.
  const counts = { objects: roots.length, vertices, triangles, badIndices, badPositions };
  const options = { mmPerUnit: 1000, upAxis: "y" } as const;
  if (triangles <= IMPORT_LIMITS.triangles) {
    expect(readGltf(file, options).indices.length).toBe(triangles * 3);
    return counts;
  }
  expect(() => readGltf(file, options)).toThrow("more than " + IMPORT_LIMITS.triangles + " triangles");
  const batch = file.slice();
  let decoded = 0;
  // The separate demonstration areas can also be more than one part's
  // maximum extent apart. Group nearby meshes using their metre coordinates.
  const groups = new Map<string, number[]>();
  for (const id of roots) {
    const prim = doc.meshes[id]?.primitives[0];
    const min = prim && doc.accessors[prim.attributes.POSITION]?.min;
    if (!min) throw new Error("Missing position bounds");
    const cell = min.map((v) => Math.floor(v / 100)).join(",");
    const group = groups.get(cell) ?? [];
    group.push(id);
    groups.set(cell, group);
  }
  for (const group of groups.values()) {
    scene.nodes = group;
    const json = new TextEncoder().encode(JSON.stringify(doc));
    expect(json.length).toBeLessThanOrEqual(jsonLength);
    batch.fill(0x20, 20, 20 + jsonLength);
    batch.set(json, 20);
    decoded += readGltf(batch, options).indices.length;
  }
  expect(decoded).toBe(triangles * 3);
  return counts;
}

describe("bim_run_script 3D model & object export (GLB, OBJ, STL)", () => {
  afterEach(() => setPartMeshProvider(null));

  it("exports a single showcase equipment object (by mark) and the full showcase model to fine-detail GLB, OBJ, and STL", async () => {
    const engine = await nodeManifoldEngine();
    setPartMeshProvider(new MeshCache(engine));

    const model = createShowcaseDemoModel("showcase-export-3d-test");
    const firstPart = Object.values(model.elements).find((e) => e.kind === "part" && e.mark.trim().length > 0);
    expect(firstPart).toBeDefined();
    if (!firstPart || firstPart.kind !== "part") return;

    const script = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["part", "part_type"] },
      parameters: {},
      run(ctx) {
        documents.exportModel(ctx, {
          format: "glb",
          scope: { elements: [firstPart.mark] },
          detail: "fine",
          centerAtOrigin: true,
          fileName: `${firstPart.mark}.glb`,
          label: `${firstPart.mark} (GLB)`,
        });
        documents.exportModel(ctx, {
          format: "obj",
          scope: { elements: [firstPart.mark] },
          detail: "fine",
          unit: "in",
          fileName: `${firstPart.mark}.obj`,
        });
        documents.exportModel(ctx, {
          format: "stl",
          scope: { elements: [firstPart.mark] },
          detail: "fine",
          unit: "mm",
        });
        documents.exportModel(ctx, {
          format: "glb",
          scope: "model",
          detail: "fine",
          fileName: "showcase-full.glb",
        });
      },
    });

    const output = await runScript(script, {
      slice: sliceModel(model, script.manifest.reads),
      values: {},
      scriptHash: "export-3d-test",
    });
    expect(output.kind).toBe("edits");
    if (output.kind !== "edits") return;
    expect(output.steps).toBe(0);
    expect(output.exports).toHaveLength(4);
    expect(output.exports![0]!.scope).toEqual({ kind: "elements", ids: [firstPart.id] });

    const outDir = await mkdtemp(path.join(tmpdir(), "mutinybim-export-test-"));
    try {
      const exporter = localScriptFileExporter(outDir);
      const exported = await exporter(null, { project_id: "local", model_id: model.modelId }, model, output.exports!);
      expect(exported).toHaveLength(4);

      const glbSingle = exported[0]!;
      const objSingle = exported[1]!;
      const stlSingle = exported[2]!;
      const glbFull = exported[3]!;

      expect(glbSingle.mime).toBe("model/gltf-binary");
      expect(glbSingle.metadata?.mesh_manifest).toMatchObject({ unit: "m", upAxis: "y", centered: true, included: { count: 1, ids: [firstPart.id] } });
      expect(glbSingle.filePath).toBeTruthy();
      expect(glbSingle.sizeBytes).toBeGreaterThan(200);
      const glbBytes = new Uint8Array(await readFile(glbSingle.filePath!));
      const parsedGlb = readGltf(glbBytes, { mmPerUnit: 1000, upAxis: "y" });
      expect(parsedGlb.indices.length / 3).toBeGreaterThan(10);

      expect(objSingle.mime).toBe("model/obj");
      expect(objSingle.metadata?.mesh_manifest).toMatchObject({ unit: "in", upAxis: "y", included: { count: 1, ids: [firstPart.id] } });
      expect(objSingle.filePath).toBeTruthy();
      const objText = await readFile(objSingle.filePath!, "utf8");
      const parsedObj = readObj(objText, { mmPerUnit: 25.4, upAxis: "y" });
      expect(parsedObj.indices.length / 3).toBeGreaterThan(10);

      expect(stlSingle.mime).toBe("model/stl");
      expect(stlSingle.metadata?.mesh_manifest).toMatchObject({ unit: "mm", upAxis: "z", included: { count: 1, ids: [firstPart.id] } });
      expect(stlSingle.filePath).toBeTruthy();
      const stlBytes = new Uint8Array(await readFile(stlSingle.filePath!));
      const triCount = new DataView(stlBytes.buffer, stlBytes.byteOffset, stlBytes.byteLength).getUint32(80, true);
      expect(triCount).toBeGreaterThan(10);
      expect(stlBytes.byteLength).toBe(84 + triCount * 50);

      expect(glbFull.mime).toBe("model/gltf-binary");
      expect(glbFull.sizeBytes).toBeGreaterThan(glbSingle.sizeBytes);
      const fullGlbBytes = new Uint8Array(await readFile(glbFull.filePath!));
      // The whole building is read as the file it is. `readGltf` reads one part's body and refuses more than
      // IMPORT_LIMITS.triangles, which the Showcase model reached (299,998 of 300,000 before #1116 added a sheet).
      const full = glbTriangles(fullGlbBytes);
      expect(glbFull.metadata?.counts).toMatchObject({ objects: full.objects, vertices: full.vertices, triangles: full.triangles });
      expect(full.triangles).toBeGreaterThan(parsedGlb.indices.length / 3);
      expect(full.triangles).toBeGreaterThan(IMPORT_LIMITS.triangles / 2);
      expect(full.badIndices).toBe(0);
      expect(full.badPositions).toBe(0);
      expect(() => readGltf(fullGlbBytes.subarray(0, -1), { mmPerUnit: 1000, upAxis: "y" })).toThrow("cut short");
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  });

  it("supports host persistence callbacks returning download URLs", async () => {
    const model = createShowcaseDemoModel("showcase-export-url-test");
    const saved: string[] = [];
    let receipt: unknown;
    const results = await exportScriptRequests(
      model,
      [{ target: "glb", scope: { kind: "model" }, label: "Full Showcase GLB", detail: "medium", fileName: "showcase.glb" }],
      {
        async persist(artifact) {
          saved.push(`${artifact.fileName}:${artifact.bytes.byteLength}`);
          expect(artifact.artifact.row.revision).toBe(model.revision);
          receipt = artifact.artifact.row.meshManifest;
          return { downloadUrl: `https://app.mutinybim.com/files/f-${artifact.sha256.slice(0, 32)}` };
        },
      },
    );
    expect(saved).toHaveLength(1);
    expect(results).toHaveLength(1);
    expect(results[0]!.downloadUrl).toMatch(/^https:\/\/app\.mutinybim\.com\/files\/f-[0-9a-f]{32}$/);
    expect(results[0]!.sizeBytes).toBeGreaterThan(500);
    expect(receipt).toMatchObject({ sourceFrame: "model", centered: false, originMm: [0, 0, 0] });
    expect(results[0]!.metadata?.mesh_manifest).toEqual(receipt);
  });
});
