/**
 * @jest-environment node
 */
import * as THREE from "three";
import { ModelViewer3D } from "../src/viewer";
import { partVisualAssetSchema, type MaterialDef } from "@permitzip/bim-kernel";
import {
  buildPbrMaterial,
  clearPbrTextureCache,
  heightFieldToNormalCanvas,
  heightFieldToNormalRgba,
  proceduralPbrMaps,
} from "../src/pbr-textures";
import {
  buildProceduralGlb,
  glbToDataUri,
  VisualAssetManager,
  type ProceduralGlbMesh,
} from "../src/visual-assets";

function decodeNormalPixel(rgba: Uint8ClampedArray, size: number, x: number, y: number): {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
} {
  const idx = (y * size + x) * 4;
  const r = rgba[idx] ?? 0;
  const g = rgba[idx + 1] ?? 0;
  const b = rgba[idx + 2] ?? 0;
  const a = rgba[idx + 3] ?? 0;
  return {
    r,
    g,
    b,
    a,
    nx: (r / 255) * 2 - 1,
    ny: (g / 255) * 2 - 1,
    nz: (b / 255) * 2 - 1,
  };
}

function makeSampleMeshes(): readonly ProceduralGlbMesh[] {
  // Mesh 1: 1m x 1m horizontal quad at y = 0 with UVs
  const quadPositions = new Float32Array([
    -0.5, 0, -0.5,
    0.5, 0, -0.5,
    0.5, 0, 0.5,
    -0.5, 0, 0.5,
  ]);
  const quadNormals = new Float32Array([
    0, 1, 0,
    0, 1, 0,
    0, 1, 0,
    0, 1, 0,
  ]);
  const quadUvs = new Float32Array([
    0, 0,
    1, 0,
    1, 1,
    0, 1,
  ]);
  const quadIndices = new Uint32Array([0, 1, 2, 0, 2, 3]);

  // Mesh 2: vertical double-sided translucent glass pane without UVs
  const panePositions = new Float32Array([
    -0.25, 0.1, 0,
    0.25, 0.1, 0,
    0.25, 1.1, 0,
    -0.25, 1.1, 0,
  ]);
  const paneNormals = new Float32Array([
    0, 0, 1,
    0, 0, 1,
    0, 0, 1,
    0, 0, 1,
  ]);
  const paneIndices = new Uint32Array([0, 1, 2, 0, 2, 3]);

  return [
    {
      name: "OakBase",
      positions: quadPositions,
      normals: quadNormals,
      uvs: quadUvs,
      indices: quadIndices,
      material: {
        name: "OakWood",
        baseColorFactor: [0.72, 0.55, 0.35, 1.0],
        metallicFactor: 0.0,
        roughnessFactor: 0.56,
      },
    },
    {
      name: "GlassPane",
      positions: panePositions,
      normals: paneNormals,
      indices: paneIndices,
      material: {
        name: "ClearGlass",
        baseColorFactor: [0.78, 0.88, 0.94, 0.35],
        metallicFactor: 0.05,
        roughnessFactor: 0.06,
        doubleSided: true,
      },
    },
  ];
}

describe("heightFieldToNormalRgba", () => {
  it("encodes a flat heightfield as exact upright unit tangent-space normals (128, 128, 255)", () => {
    const size = 16;
    const flat = new Uint8Array(size * size).fill(128);
    const rgba = heightFieldToNormalRgba(flat, size, 2.0);

    expect(rgba.length).toBe(size * size * 4);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const px = decodeNormalPixel(rgba, size, x, y);
        expect(px.r).toBe(128);
        expect(px.g).toBe(128);
        expect(px.b).toBe(255);
        expect(px.a).toBe(255);
        expect(Math.hypot(px.nx, px.ny, px.nz)).toBeCloseTo(1, 2);
      }
    }
  });

  it("tilts normals cleanly along X and Y ramps while preserving unit length", () => {
    const size = 16;
    const rampX = new Uint8Array(size * size);
    const rampY = new Uint8Array(size * size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        rampX[y * size + x] = x * 12;
        rampY[y * size + x] = y * 12;
      }
    }

    const normalX = heightFieldToNormalRgba(rampX, size, 2.0);
    const normalY = heightFieldToNormalRgba(rampY, size, 2.0);

    // Inspect interior pixels away from the wrap seam.
    const pxX = decodeNormalPixel(normalX, size, 8, 8);
    expect(pxX.r).toBeLessThan(120);
    expect(pxX.g).toBe(128);
    expect(pxX.b).toBeGreaterThan(128);
    expect(pxX.a).toBe(255);
    expect(Math.abs(Math.hypot(pxX.nx, pxX.ny, pxX.nz) - 1)).toBeLessThan(0.02);
    expect(pxX.nx).toBeLessThan(-0.1);

    const pxY = decodeNormalPixel(normalY, size, 8, 8);
    expect(pxY.r).toBe(128);
    expect(pxY.g).toBeGreaterThan(136);
    expect(pxY.b).toBeGreaterThan(128);
    expect(pxY.a).toBe(255);
    expect(Math.abs(Math.hypot(pxY.nx, pxY.ny, pxY.nz) - 1)).toBeLessThan(0.02);
    expect(pxY.ny).toBeGreaterThan(0.1);
  });

  it("guards DOM-dependent helpers cleanly in headless Node", () => {
    const flat = new Uint8Array(16).fill(100);
    expect(heightFieldToNormalCanvas(flat, 4, 1)).toBeNull();
    expect(proceduralPbrMaps("brick", "#8f5446", "architecture.brick_red")).toBeNull();
    expect(() => clearPbrTextureCache()).not.toThrow();
  });
});

describe("buildProceduralGlb, glbToDataUri, and VisualAssetManager", () => {
  it("configures one shared asset manager with the viewer's decoder paths", () => {
    const config = { dracoDecoderPath: "/draco/", ktx2TranscoderPath: "/basis/" };
    const renderer = {};
    const configureDecoders = jest.fn();
    const setAssetManager = jest.fn();
    const viewer = Object.assign(Object.create(ModelViewer3D.prototype), {
      options: { visualAssetDecoderConfig: config },
      renderer,
      siteContextRenderer: { setAssetManager },
    });
    const mod = { VisualAssetManager: jest.fn(() => ({ configureDecoders })) };
    const manager = viewer.ensureVisualAssetManager(mod);
    expect(viewer.ensureVisualAssetManager(mod)).toBe(manager);
    expect(configureDecoders).toHaveBeenCalledTimes(1);
    expect(configureDecoders).toHaveBeenCalledWith(renderer, config);
    expect(setAssetManager).toHaveBeenCalledWith(manager);
  });

  it("writes a spec-compliant multi-mesh glTF 2.0 GLB binary that round-trips through glbToDataUri and partVisualAssetSchema", () => {
    const bytes = buildProceduralGlb(makeSampleMeshes());
    expect(bytes.byteLength).toBeGreaterThan(28);
    expect(bytes.byteLength % 4).toBe(0);

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    // 12-byte GLB header
    expect(view.getUint32(0, true)).toBe(0x46546c67); // "glTF"
    expect(view.getUint32(4, true)).toBe(2); // version 2
    expect(view.getUint32(8, true)).toBe(bytes.byteLength);

    // Chunk 0: JSON
    const jsonChunkLen = view.getUint32(12, true);
    const jsonChunkType = view.getUint32(16, true);
    expect(jsonChunkType).toBe(0x4e4f534a); // "JSON"
    expect(jsonChunkLen % 4).toBe(0);

    const jsonText = new TextDecoder().decode(bytes.subarray(20, 20 + jsonChunkLen)).trimEnd();
    const doc = JSON.parse(jsonText) as {
      asset: { version: string };
      scene: number;
      scenes: Array<{ nodes: number[] }>;
      nodes: Array<{ name: string; mesh: number }>;
      meshes: Array<{ name: string; primitives: Array<{ attributes: Record<string, number>; indices: number; material: number; mode: number }> }>;
      materials: Array<{
        name: string;
        pbrMetallicRoughness: { baseColorFactor: number[]; metallicFactor: number; roughnessFactor: number };
        doubleSided?: boolean;
        alphaMode?: string;
      }>;
      accessors: Array<{ type: string; componentType: number; count: number; min?: number[]; max?: number[] }>;
      bufferViews: Array<{ buffer: number; byteOffset: number; byteLength: number; target: number }>;
      buffers: Array<{ byteLength: number }>;
    };

    expect(doc.asset.version).toBe("2.0");
    expect(doc.scene).toBe(0);
    expect(doc.scenes[0]?.nodes).toEqual([0, 1]);
    expect(doc.nodes).toHaveLength(2);
    expect(doc.meshes).toHaveLength(2);
    expect(doc.materials).toHaveLength(2);

    // Mesh 0 includes TEXCOORD_0; Mesh 1 omits TEXCOORD_0 and has doubleSided + BLEND alphaMode
    expect(doc.meshes[0]?.primitives[0]?.attributes.TEXCOORD_0).toBeDefined();
    expect(doc.meshes[1]?.primitives[0]?.attributes.TEXCOORD_0).toBeUndefined();
    expect(doc.materials[0]?.pbrMetallicRoughness.roughnessFactor).toBeCloseTo(0.56, 5);
    expect(doc.materials[1]?.doubleSided).toBe(true);
    expect(doc.materials[1]?.alphaMode).toBe("BLEND");

    // Verify POSITION accessor bounds on mesh 0
    const posAcc0 = doc.accessors[doc.meshes[0]!.primitives[0]!.attributes.POSITION!];
    expect(posAcc0?.min).toEqual([-0.5, 0, -0.5]);
    expect(posAcc0?.max).toEqual([0.5, 0, 0.5]);

    // Chunk 1: BIN
    const binHeaderOffset = 20 + jsonChunkLen;
    const binChunkLen = view.getUint32(binHeaderOffset, true);
    const binChunkType = view.getUint32(binHeaderOffset + 4, true);
    expect(binChunkType).toBe(0x004e4942); // "BIN\0"
    expect(binChunkLen % 4).toBe(0);
    expect(binChunkLen).toBe(doc.buffers[0]?.byteLength);
    expect(binHeaderOffset + 8 + binChunkLen).toBe(bytes.byteLength);

    // Data URI round-trip + kernel Zod schema validation
    const uri = glbToDataUri(bytes);
    expect(uri.startsWith("data:model/gltf-binary;base64,")).toBe(true);

    const decoded = new Uint8Array(Buffer.from(uri.slice("data:model/gltf-binary;base64,".length), "base64"));
    expect(decoded.byteLength).toBe(bytes.byteLength);
    expect(Array.from(decoded)).toEqual(Array.from(bytes));

    const parsed = partVisualAssetSchema.safeParse({
      format: "glb",
      uri,
      scale: 1,
      offsetMm: [100, -50, 25],
      rotationDeg: [0, 90, 0],
    });
    expect(parsed.success).toBe(true);
  });

  it("keeps every file that is drawn, and drops the oldest that isn't", async () => {
    const manager = new VisualAssetManager(2);
    const root = new THREE.Group();
    const uris = [1, 2, 3, 4].map((n) => glbToDataUri(buildProceduralGlb(makeSampleMeshes().map((m) => ({ ...m, name: `${m.name}-${n}` })))));
    const mount = (uri: string) => new Promise<THREE.Group>((resolve) => { const holder: THREE.Group = manager.mount(root, uri.slice(-9), { format: "glb", uri }, { position: [0, 0, 0], yawRad: 0 }, () => queueMicrotask(() => resolve(holder))); });
    const disposed: number[] = [];
    const watch = (holder: THREE.Group, n: number) => holder.traverse((o) => { if (o instanceof THREE.Mesh) (o.geometry as THREE.BufferGeometry).addEventListener("dispose", () => disposed.push(n)); });
    for (const [i, uri] of uris.slice(0, 3).entries()) watch(await mount(uri), i + 1);
    // Three are drawn and two fit: none goes while it is drawn.
    expect(disposed).toEqual([]);
    root.clear();
    await mount(uris[3] ?? "");
    expect([...new Set(disposed)].sort()).toEqual([1, 2]);
    manager.dispose();
  });

  it("trims unused files after a redraw made entirely of cache hits and keeps reattached meshes", async () => {
    const manager = new VisualAssetManager(2);
    const root = new THREE.Group();
    const uris = [1, 2, 3, 4].map((n) => glbToDataUri(buildProceduralGlb(makeSampleMeshes().map((m) => ({ ...m, name: String(n) })))));
    const mount = (uri: string) => new Promise<THREE.Group>((resolve) => {
      const holder = manager.mount(root, "part", { format: "glb", uri }, { position: [0, 0, 0], yawRad: 0 }, () => queueMicrotask(() => resolve(holder)));
    });
    const disposed = new Set<number>();
    const holders: THREE.Group[] = [];
    for (const [i, uri] of uris.entries()) {
      const holder = await mount(uri);
      holder.traverse((o) => {
        if (o instanceof THREE.Mesh) (o.geometry as THREE.BufferGeometry).addEventListener("dispose", () => disposed.add(i));
      });
      holders.push(holder);
    }
    root.clear();
    root.add(holders[0]!);
    await mount(uris[1]!);
    expect(disposed).toEqual(new Set([2, 3]));

    // A later reattachment needs a fresh prototype when the old one was already disposed.
    const removed = holders[2]!;
    const oldFrame = removed.children[0];
    root.add(removed);
    await manager.file({ format: "glb", uri: uris[2]! });
    expect(removed.children).toHaveLength(1);
    expect(removed.children[0]).not.toBe(oldFrame);
    manager.dispose();
  });

  it("forgets a holder when it is taken off, so redrawing the same file doesn't pile up, and remembers it when put back", async () => {
    const manager = new VisualAssetManager(8);
    const root = new THREE.Group();
    const uri = glbToDataUri(buildProceduralGlb(makeSampleMeshes()));
    const mount = () => new Promise<THREE.Group>((resolve) => { const holder: THREE.Group = manager.mount(root, "same", { format: "glb", uri }, { position: [0, 0, 0], yawRad: 0 }, () => queueMicrotask(() => resolve(holder))); });
    const standing = () => (manager as unknown as { holders: Map<string, Set<THREE.Group>> }).holders.get(uri)?.size ?? 0;
    await mount();
    // Cached now: each redraw mounts synchronously, well under capacity, and the old group is cleared away.
    for (let i = 0; i < 50; i++) {
      root.clear();
      manager.mount(root, "same", { format: "glb", uri }, { position: [0, 0, 0], yawRad: 0 });
    }
    expect(standing()).toBe(1);
    root.clear();
    expect(standing()).toBe(0);

    // A group put back is drawn again, so its file is kept again.
    const holder = manager.mount(root, "same", { format: "glb", uri }, { position: [0, 0, 0], yawRad: 0 });
    root.remove(holder);
    expect(standing()).toBe(0);
    root.add(holder);
    expect(standing()).toBe(1);
    manager.dispose();
  });

  it("mounts a procedural GLB via VisualAssetManager, stamps picking metadata and shadows, and disposes cleanly", async () => {
    const bytes = buildProceduralGlb(makeSampleMeshes());
    const uri = glbToDataUri(bytes);
    const manager = new VisualAssetManager();
    const root = new THREE.Group();

    let loadCount = 0;
    const loadedPromise = new Promise<void>((resolve) => {
      manager.mount(
        root,
        "elem-chair-1",
        {
          format: "glb",
          uri,
          scale: 2,
          offsetMm: [1000, 500, 250],
          rotationDeg: [0, 90, 0],
        },
        { position: [3, 0, -4], yawRad: Math.PI / 4 },
        () => {
          loadCount += 1;
          resolve();
        },
      );
    });

    expect(root.children).toHaveLength(1);
    const holder = root.children[0] as THREE.Group;
    expect(holder.position.x).toBeCloseTo(3, 5);
    expect(holder.position.z).toBeCloseTo(-4, 5);
    expect(holder.rotation.y).toBeCloseTo(Math.PI / 4, 5);
    expect(holder.userData.elementId).toBe("elem-chair-1");

    await loadedPromise;
    expect(loadCount).toBe(1);

    const inner = holder.children[0] as THREE.Group;
    expect(inner).toBeInstanceOf(THREE.Group);
    expect(inner.scale.x).toBeCloseTo(2, 5);
    // Kernel mm [1000, 500, 250] -> scene metres [1.0, 0.25, -0.5]
    expect(inner.position.x).toBeCloseTo(1.0, 5);
    expect(inner.position.y).toBeCloseTo(0.25, 5);
    expect(inner.position.z).toBeCloseTo(-0.5, 5);
    expect(inner.rotation.y).toBeCloseTo(Math.PI / 2, 5);

    const meshes: THREE.Mesh[] = [];
    holder.traverse((obj) => {
      if (obj instanceof THREE.Mesh) meshes.push(obj);
    });
    expect(meshes).toHaveLength(2);
    for (const mesh of meshes) {
      expect(mesh.castShadow).toBe(true);
      expect(mesh.receiveShadow).toBe(true);
      expect(mesh.userData.elementId).toBe("elem-chair-1");
    }

    // Second mount hits LRU cache synchronously
    let cachedLoadCount = 0;
    manager.mount(
      root,
      "elem-chair-2",
      { format: "glb", uri },
      { position: [5, 0, -2], yawRad: 0 },
      () => {
        cachedLoadCount += 1;
      },
    );
    expect(cachedLoadCount).toBe(1);
    expect(root.children).toHaveLength(2);

    expect(() => manager.dispose()).not.toThrow();
  });
});

describe("buildPbrMaterial", () => {
  it("creates MeshStandardMaterial when physical is false and matDef has no physical-only fields", () => {
    const matDef: MaterialDef = {
      id: "architecture.gypsum_partition",
      name: "Gypsum Board",
      color: "#ebe8e1",
      roughness: 0.88,
      metalness: 0,
      pattern: "gypsum",
    };

    const mat = buildPbrMaterial({
      group: "wall",
      color: 0xebe8e1,
      roughness: 0.88,
      metalness: 0,
      matDef,
      materialId: matDef.id,
      physical: false,
      doubleSide: true,
      polygonOffset: { factor: 2, units: 2 },
    });

    expect(mat).toBeInstanceOf(THREE.MeshStandardMaterial);
    expect(mat).not.toBeInstanceOf(THREE.MeshPhysicalMaterial);
    expect(mat.roughness).toBeCloseTo(0.88, 5);
    expect(mat.metalness).toBe(0);
    expect(mat.side).toBe(THREE.DoubleSide);
    expect(mat.polygonOffset).toBe(true);
    expect(mat.polygonOffsetFactor).toBe(2);
    expect(mat.polygonOffsetUnits).toBe(2);
    mat.dispose();
  });

  it("creates MeshPhysicalMaterial when physical is true", () => {
    const mat = buildPbrMaterial({
      group: "slab",
      color: 0xc5c3bc,
      roughness: 0.82,
      metalness: 0.02,
      physical: true,
    });

    expect(mat).toBeInstanceOf(THREE.MeshPhysicalMaterial);
    expect(mat.roughness).toBeCloseTo(0.82, 5);
    expect(mat.metalness).toBeCloseTo(0.02, 5);
    mat.dispose();
  });

  it("upgrades to MeshPhysicalMaterial when matDef specifies clearcoat, transmission, ior, or sheen", () => {
    const glazingDef: MaterialDef = {
      id: "architecture.clear_glazing",
      name: "Clear Glazing",
      color: "#c8e0ee",
      roughness: 0.05,
      metalness: 0.05,
      opacity: 0.32,
      ior: 1.52,
      transmission: 0.78,
      pattern: "glass",
    };
    const glassMat = buildPbrMaterial({
      group: "glazing",
      color: 0xc8e0ee,
      roughness: 0.05,
      metalness: 0.05,
      opacity: 0.32,
      matDef: glazingDef,
      materialId: glazingDef.id,
      physical: false,
    });
    expect(glassMat).toBeInstanceOf(THREE.MeshPhysicalMaterial);
    const physGlass = glassMat as THREE.MeshPhysicalMaterial;
    expect(physGlass.transmission).toBeCloseTo(0.78, 5);
    expect(physGlass.ior).toBeCloseTo(1.52, 5);
    expect(physGlass.thickness).toBeCloseTo(0.02, 5);
    expect(physGlass.transparent).toBe(true);
    expect(physGlass.opacity).toBeCloseTo(0.32, 5);
    expect(physGlass.depthWrite).toBe(false);
    glassMat.dispose();

    const fabricDef: MaterialDef = {
      id: "architecture.leather_cognac",
      name: "Cognac Leather",
      color: "#8b522e",
      roughness: 0.54,
      metalness: 0.02,
      clearcoat: 0.18,
      clearcoatRoughness: 0.42,
      sheen: 0.25,
      sheenColor: "#b87a4e",
      emissive: "#110800",
      emissiveIntensity: 0.2,
      pattern: "fabric",
    };
    const fabricMat = buildPbrMaterial({
      group: "furniture",
      color: 0x8b522e,
      roughness: 0.54,
      metalness: 0.02,
      matDef: fabricDef,
      materialId: fabricDef.id,
      physical: false,
    });
    expect(fabricMat).toBeInstanceOf(THREE.MeshPhysicalMaterial);
    const physFabric = fabricMat as THREE.MeshPhysicalMaterial;
    expect(physFabric.clearcoat).toBeCloseTo(0.18, 5);
    expect(physFabric.clearcoatRoughness).toBeCloseTo(0.42, 5);
    expect(physFabric.sheen).toBeCloseTo(0.25, 5);
    expect(physFabric.sheenColor.getHex()).toBe(0xb87a4e);
    expect(physFabric.emissive.getHex()).toBe(0x110800);
    expect(physFabric.emissiveIntensity).toBeCloseTo(0.2, 5);
    fabricMat.dispose();
  });
});
