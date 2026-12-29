/**
 * @jest-environment node
 */
import * as THREE from "three";
import {
  normalizePhotometricDistribution,
  samplePhotometricDistribution,
  type PhotometricDistribution,
  type SurfaceDecal,
} from "@permitzip/bim-kernel";
import { MM } from "../src/coords";
import { buildIesSpotTexture2d, sampleIesCookieAlpha2d } from "../src/ies-cookie";
import {
  MAX_ACTIVE_PLANAR_REFLECTIONS,
  PlanarReflectionController,
  computeMirroredCamera,
  extractReflectiveSurfacesFromScene,
} from "../src/planar-reflections";
import {
  SurfaceDecalRenderer,
  buildPresetDecalTexture,
  computeDecalTransform,
} from "../src/surface-decals";

function expectVec3Close(
  actual: THREE.Vector3,
  expected: readonly [number, number, number],
  digits = 5,
): void {
  expect(actual.x).toBeCloseTo(expected[0], digits);
  expect(actual.y).toBeCloseTo(expected[1], digits);
  expect(actual.z).toBeCloseTo(expected[2], digits);
}

describe("2D photometric distributions and IES projection cookies", () => {
  it("normalizes and evaluates axial, quadrant, bilateral, and asymmetric distributions including wrap-around and yawOffsetDeg", () => {
    const axial = normalizePhotometricDistribution({
      symmetry: "axial",
      verticalAnglesDeg: [0, 30, 60, 90],
      horizontalAnglesDeg: [0],
      candelaGrid: [[1000, 750, -50, Number.NaN]],
    });
    expect(axial.peakCandela).toBe(1000);
    expect(samplePhotometricDistribution(axial, 0, 0)).toBeCloseTo(1, 5);
    expect(samplePhotometricDistribution(axial, 0, 137)).toBeCloseTo(1, 5);
    expect(samplePhotometricDistribution(axial, 15, 245)).toBeCloseTo(0.875, 5);
    expect(samplePhotometricDistribution(axial, 60, 90)).toBe(0);
    expect(samplePhotometricDistribution(axial, 90, 0)).toBe(0);

    const quadrant = normalizePhotometricDistribution({
      symmetry: "quadrant",
      verticalAnglesDeg: [0, 45, 90],
      horizontalAnglesDeg: [0, 45, 90],
      candelaGrid: [
        [500, 1000, 0],
        [500, 600, 0],
        [500, 200, 0],
      ],
    });
    expect(samplePhotometricDistribution(quadrant, 45, 0)).toBeCloseTo(1.0, 5);
    expect(samplePhotometricDistribution(quadrant, 45, 180)).toBeCloseTo(1.0, 5);
    expect(samplePhotometricDistribution(quadrant, 45, 90)).toBeCloseTo(0.2, 5);
    expect(samplePhotometricDistribution(quadrant, 45, 270)).toBeCloseTo(0.2, 5);
    expect(samplePhotometricDistribution(quadrant, 45, 45)).toBeCloseTo(0.6, 5);
    expect(samplePhotometricDistribution(quadrant, 45, 135)).toBeCloseTo(0.6, 5);
    expect(samplePhotometricDistribution(quadrant, 45, 225)).toBeCloseTo(0.6, 5);
    expect(samplePhotometricDistribution(quadrant, 45, 315)).toBeCloseTo(0.6, 5);

    const bilateral = normalizePhotometricDistribution({
      symmetry: "bilateral",
      verticalAnglesDeg: [0, 45, 90],
      horizontalAnglesDeg: [0, 90, 180],
      candelaGrid: [
        [400, 1000, 0],
        [400, 500, 0],
        [400, 100, 0],
      ],
    });
    expect(samplePhotometricDistribution(bilateral, 45, 0)).toBeCloseTo(1.0, 5);
    expect(samplePhotometricDistribution(bilateral, 45, 180)).toBeCloseTo(0.1, 5);
    expect(samplePhotometricDistribution(bilateral, 45, 90)).toBeCloseTo(0.5, 5);
    expect(samplePhotometricDistribution(bilateral, 45, 270)).toBeCloseTo(0.5, 5);
    expect(samplePhotometricDistribution(bilateral, 45, 45)).toBeCloseTo(0.75, 5);
    expect(samplePhotometricDistribution(bilateral, 45, 315)).toBeCloseTo(0.75, 5);

    // Asymmetric grid ending at 270° tests periodic 270° -> 0° wrap-around
    const asymmetric = normalizePhotometricDistribution({
      symmetry: "asymmetric",
      verticalAnglesDeg: [0, 45, 90],
      horizontalAnglesDeg: [0, 90, 180, 270],
      candelaGrid: [
        [400, 1000, 0],
        [400, 600, 0],
        [400, 200, 0],
        [400, 400, 0],
      ],
    });
    expect(samplePhotometricDistribution(asymmetric, 45, 0)).toBeCloseTo(1.0, 5);
    expect(samplePhotometricDistribution(asymmetric, 45, 90)).toBeCloseTo(0.6, 5);
    expect(samplePhotometricDistribution(asymmetric, 45, 180)).toBeCloseTo(0.2, 5);
    expect(samplePhotometricDistribution(asymmetric, 45, 270)).toBeCloseTo(0.4, 5);
    expect(samplePhotometricDistribution(asymmetric, 45, 315)).toBeCloseTo(0.7, 5);
    expect(samplePhotometricDistribution(asymmetric, 45, -45)).toBeCloseTo(0.7, 5);

    const rotated = normalizePhotometricDistribution({
      ...asymmetric,
      yawOffsetDeg: 90,
    });
    expect(samplePhotometricDistribution(rotated, 45, 90)).toBeCloseTo(1.0, 5);
    expect(samplePhotometricDistribution(rotated, 45, 180)).toBeCloseTo(0.6, 5);
    expect(samplePhotometricDistribution(rotated, 45, 270)).toBeCloseTo(0.2, 5);
    expect(samplePhotometricDistribution(rotated, 45, 0)).toBeCloseTo(0.4, 5);
  });

  it("produces non-circular directional intensities in sampleIesCookieAlpha2d and buildIesSpotTexture2d for asymmetric Type-II/III throw", () => {
    const typeThreeThrow: PhotometricDistribution = normalizePhotometricDistribution({
      symmetry: "asymmetric",
      verticalAnglesDeg: [0, 30, 60, 90],
      horizontalAnglesDeg: [0, 90, 180, 270],
      candelaGrid: [
        [450, 1000, 650, 0], // 0° (+U right lateral peak)
        [450, 720, 420, 0], // 90° (+V forward throw)
        [450, 180, 70, 0], // 180° (-U left side)
        [450, 80, 20, 0], // 270° (-V rear cutoff)
      ],
    });

    const right = sampleIesCookieAlpha2d(0.75, 0.5, 120, 0.2, typeThreeThrow);
    const left = sampleIesCookieAlpha2d(0.25, 0.5, 120, 0.2, typeThreeThrow);
    const front = sampleIesCookieAlpha2d(0.5, 0.75, 120, 0.2, typeThreeThrow);
    const back = sampleIesCookieAlpha2d(0.5, 0.25, 120, 0.2, typeThreeThrow);

    expect(right).toBeCloseTo(1.0, 4);
    expect(front).toBeCloseTo(0.72, 4);
    expect(left).toBeCloseTo(0.18, 4);
    expect(back).toBeCloseTo(0.08, 4);
    expect(right - left).toBeGreaterThan(0.7);
    expect(front - back).toBeGreaterThan(0.5);
    // Outside unit aperture disk must be 0
    expect(sampleIesCookieAlpha2d(0, 0, 120, 0.2, typeThreeThrow)).toBe(0);

    const tex = buildIesSpotTexture2d(120, 0.2, typeThreeThrow);
    try {
      expect(tex).toBeInstanceOf(THREE.DataTexture);
      const img = tex.image as { readonly width: number; readonly height: number; readonly data: Uint8Array };
      expect(img.width).toBe(128);
      expect(img.height).toBe(128);
      const data = img.data;
      expect(data.length).toBe(128 * 128 * 4);

      const readLuma = (x: number, y: number): number => data[(y * 128 + x) * 4] ?? 0;
      const rightByte = readLuma(96, 64);
      const leftByte = readLuma(32, 64);
      const frontByte = readLuma(64, 96);
      const backByte = readLuma(64, 32);
      const cornerByte = readLuma(0, 0);

      expect(cornerByte).toBe(0);
      expect(rightByte).toBeGreaterThan(frontByte);
      expect(frontByte).toBeGreaterThan(leftByte);
      expect(leftByte).toBeGreaterThan(backByte);
      expect(rightByte - leftByte).toBeGreaterThan(180);
      expect(frontByte - backByte).toBeGreaterThan(130);
    } finally {
      tex.dispose();
    }
  });
});

describe("planar reflections: mirrored camera, extraction, and controller lifecycle", () => {
  it("computes exact mirrored camera poses across horizontal (y=0) and vertical (z=2) reflector planes", () => {
    const horizontal = computeMirroredCamera(
      new THREE.Vector3(2, 3, 5),
      new THREE.Vector3(0, 1, 0),
      new THREE.Vector3(0, 1, 0),
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 1, 0),
    );
    expectVec3Close(horizontal.position, [2, -3, 5]);
    expectVec3Close(horizontal.lookAt, [0, -1, 0]);
    expectVec3Close(horizontal.up, [0, -1, 0]);

    const squaredH = horizontal.reflectionMatrix.clone().multiply(horizontal.reflectionMatrix);
    const identity = new THREE.Matrix4().identity();
    for (let i = 0; i < 16; i++) {
      expect(squaredH.elements[i]).toBeCloseTo(identity.elements[i]!, 5);
    }

    const vertical = computeMirroredCamera(
      new THREE.Vector3(1, 2, 5),
      new THREE.Vector3(0, 2, 2),
      new THREE.Vector3(0, 1, 0),
      new THREE.Vector3(0, 0, 2),
      new THREE.Vector3(0, 0, 1),
    );
    expectVec3Close(vertical.position, [1, 2, -1]);
    expectVec3Close(vertical.lookAt, [0, 2, 2]);
    expectVec3Close(vertical.up, [0, 1, 0]);
  });

  it("merges coplanar duplicates within 0.05 m, prioritizes largest area, and enforces MAX_ACTIVE_PLANAR_REFLECTIONS", () => {
    const root = new THREE.Group();

    // Two coplanar horizontal surfaces within 0.03 m -> merge into a single 8 m x 4 m plane
    const matFlagged = new THREE.MeshStandardMaterial({ roughness: 0.1 });
    matFlagged.userData.planarReflection = true;

    const tileA = new THREE.Mesh(new THREE.PlaneGeometry(4, 4), matFlagged);
    tileA.name = "tile-a";
    tileA.rotation.x = -Math.PI / 2;
    tileA.position.set(-2, 0, 0);

    const tileB = new THREE.Mesh(new THREE.PlaneGeometry(4, 4), new THREE.MeshStandardMaterial({ roughness: 0.1 }));
    tileB.name = "tile-b";
    tileB.userData.planarReflection = true;
    tileB.rotation.x = -Math.PI / 2;
    tileB.position.set(2, 0.03, 0);

    // Non-reflective mesh must be ignored
    const matteMesh = new THREE.Mesh(new THREE.PlaneGeometry(50, 50), new THREE.MeshStandardMaterial({ roughness: 0.9 }));
    matteMesh.name = "matte-ignored";

    // Five additional distinct non-coplanar reflective planes with known areas
    const extraPlanes: Array<{ name: string; w: number; h: number; y: number }> = [
      { name: "plane-huge", w: 10, h: 5, y: 1.0 }, // 50 m²
      { name: "plane-medium", w: 5, h: 4, y: 2.0 }, // 20 m²
      { name: "plane-small", w: 3, h: 3, y: 3.0 }, // 9 m²
      { name: "plane-tiny-1", w: 2, h: 2, y: 4.0 }, // 4 m² (should be dropped by cap=4)
      { name: "plane-tiny-2", w: 1, h: 1, y: 5.0 }, // 1 m² (should be dropped by cap=4)
    ];

    root.add(tileA, tileB, matteMesh);
    for (const p of extraPlanes) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(p.w, p.h), matFlagged);
      m.name = p.name;
      m.rotation.x = -Math.PI / 2;
      m.position.set(0, p.y, 0);
      root.add(m);
    }

    const specs = extractReflectiveSurfacesFromScene(root);
    expect(MAX_ACTIVE_PLANAR_REFLECTIONS).toBe(4);
    expect(specs).toHaveLength(MAX_ACTIVE_PLANAR_REFLECTIONS);

    // Areas should be ordered descending: 50, 32 (merged tileA+tileB), 20, 9
    expect(specs[0]?.id).toBe("plane-huge");
    expect(specs[0]!.widthM * specs[0]!.heightM).toBeCloseTo(50, 4);

    expect(specs[1]!.widthM).toBeCloseTo(8, 4);
    expect(specs[1]!.heightM).toBeCloseTo(4, 4);
    expect(specs[1]!.widthM * specs[1]!.heightM).toBeCloseTo(32, 4);

    expect(specs[2]?.id).toBe("plane-medium");
    expect(specs[3]?.id).toBe("plane-small");

    // Cleanup test geometries/materials
    root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        if (Array.isArray(obj.material)) obj.material.forEach((mm) => mm.dispose());
        else obj.material.dispose();
      }
    });
  });

  it("mirrors a painted slab on its own shape, only where it is painted smooth, and sees only what stands on it", () => {
    const geometry = new THREE.BoxGeometry(10, 0.2, 10);
    const roughnessMap = new THREE.Texture();
    const slab = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ roughness: 1 }));
    slab.position.set(3, -0.1, 0);
    slab.userData = { planarReflection: true, planarReflectionPainted: true, planarReflectionNormal: { x: 0, y: 1, z: 0 } };
    const beside = new THREE.Mesh(new THREE.PlaneGeometry(4, 4).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial());
    beside.userData.planarReflection = true;
    const scene = new THREE.Scene().add(slab, beside);
    const controller = new PlanarReflectionController();
    controller.syncFromRoot(scene);
    // The plain one lies in the same plane and keeps a mirror of its own.
    expect(controller.activePlaneCount()).toBe(2);
    const mirror = controller.group.children.find((o): o is THREE.Mesh => o instanceof THREE.Mesh && o.geometry === geometry)!;
    expect(mirror.position.y).toBeCloseTo(-0.1, 2);

    const seen: THREE.Vector3[][] = [];
    const renderer = { getRenderTarget: () => null, setRenderTarget: () => {}, render: (_: THREE.Scene, from: THREE.PerspectiveCamera) => seen.push([new THREE.Vector3(1, 1, -4), new THREE.Vector3(1, -0.1, -4)].map((p) => p.project(from))) } as unknown as THREE.WebGLRenderer;
    const camera = new THREE.PerspectiveCamera(60, 1.5, 0.1, 100);
    camera.position.set(1, 1.7, 5);
    camera.lookAt(1, 1, -4);
    beside.visible = false;
    controller.syncFromRoot(scene);
    const shown = controller.group.children[0]!;
    controller.render(renderer, scene, camera);
    // Its painting isn't drawn yet.
    expect([shown.visible, seen.length]).toEqual([false, 0]);
    slab.material.roughnessMap = roughnessMap;
    controller.render(renderer, scene, camera);
    expect(shown.visible).toBe(true);
    const [over, under] = seen[0]!;
    expect(over!.z).toBeGreaterThan(-1);
    expect(under!.z).toBeLessThan(-1);
    // The slab's own shape outlives the mirror on it.
    const freed = jest.fn();
    geometry.addEventListener("dispose", freed);
    controller.dispose();
    expect(freed).not.toHaveBeenCalled();
  });

  it("manages render passes, backface culling, render-target restoration on error, and full disposal", () => {
    const scene = new THREE.Scene();

    const frontPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(4, 4),
      new THREE.MeshStandardMaterial({ roughness: 0.05 }),
    );
    frontPlane.name = "front-reflector";
    frontPlane.userData.planarReflection = true;
    frontPlane.position.set(0, 2, 0); // faces +Z

    const backPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(4, 4),
      new THREE.MeshStandardMaterial({ roughness: 0.05 }),
    );
    backPlane.name = "back-reflector";
    backPlane.userData.planarReflection = true;
    backPlane.rotation.y = Math.PI; // faces -Z (away from camera at +Z)
    backPlane.position.set(0, 2, -3);

    scene.add(frontPlane, backPlane);

    const controller = new PlanarReflectionController();
    expect(controller.group.name).toBe("planar-reflections");
    controller.setResolution(64);
    expect(controller.getResolution()).toBe(128);
    controller.setResolution(4096);
    expect(controller.getResolution()).toBe(1024);
    controller.setResolution(256);
    expect(controller.getResolution()).toBe(256);

    controller.syncFromRoot(scene);
    expect(controller.activePlaneCount()).toBe(2);
    scene.add(controller.group);

    controller.setEnabled(false);
    expect(controller.activePlaneCount()).toBe(0);
    expect(controller.group.visible).toBe(false);
    controller.setEnabled(true);
    expect(controller.activePlaneCount()).toBe(2);
    expect(controller.group.visible).toBe(true);

    const camera = new THREE.PerspectiveCamera(50, 1.5, 0.1, 100);
    camera.position.set(0, 2, 6);
    camera.lookAt(0, 2, 0);
    camera.updateMatrixWorld(true);

    const previousTarget = new THREE.WebGLRenderTarget(16, 16);
    let currentTarget: THREE.WebGLRenderTarget | null = previousTarget;
    let renderCalls = 0;
    let groupHiddenDuringRender = false;

    const mockRenderer = {
      xr: { enabled: true },
      shadowMap: { autoUpdate: true },
      getRenderTarget: () => currentTarget,
      setRenderTarget: (rt: THREE.WebGLRenderTarget | null) => {
        currentTarget = rt;
      },
      clear: () => undefined,
      render: () => {
        renderCalls++;
        groupHiddenDuringRender = controller.group.visible === false;
      },
    } as unknown as THREE.WebGLRenderer;

    controller.render(mockRenderer, scene, camera);
    // Only the front-facing plane should have rendered; the back-facing plane is skipped
    expect(renderCalls).toBe(1);
    expect(groupHiddenDuringRender).toBe(true);
    expect(controller.group.visible).toBe(true);
    expect(currentTarget).toBe(previousTarget);
    expect(mockRenderer.xr.enabled).toBe(true);
    expect(mockRenderer.shadowMap.autoUpdate).toBe(true);

    // Even if renderer.render throws, previous render target and group visibility must be restored
    const throwingRenderer = {
      ...mockRenderer,
      render: () => {
        throw new Error("simulated WebGL failure");
      },
    } as unknown as THREE.WebGLRenderer;
    expect(() => controller.render(throwingRenderer, scene, camera)).toThrow("simulated WebGL failure");
    expect(currentTarget).toBe(previousTarget);
    expect(controller.group.visible).toBe(true);

    const meshesBeforeDispose = controller.group.children.filter((c): c is THREE.Mesh => c instanceof THREE.Mesh);
    expect(meshesBeforeDispose).toHaveLength(2);
    const geomSpies = meshesBeforeDispose.map((m) => jest.spyOn(m.geometry, "dispose"));
    const matSpies = meshesBeforeDispose.map((m) => jest.spyOn(m.material as THREE.ShaderMaterial, "dispose"));

    controller.dispose();
    expect(controller.activePlaneCount()).toBe(0);
    expect(controller.group.children).toHaveLength(0);
    for (const spy of geomSpies) expect(spy).toHaveBeenCalledTimes(1);
    for (const spy of matSpies) expect(spy).toHaveBeenCalledTimes(1);

    previousTarget.dispose();
    frontPlane.geometry.dispose();
    (frontPlane.material as THREE.Material).dispose();
    backPlane.geometry.dispose();
    (backPlane.material as THREE.Material).dispose();
  });
});

describe("surface decals: transforms, preset textures, and cached renderer", () => {
  it("computes exact transforms for upward horizontal, vertical surface, and 90-degree rotated decals", () => {
    const upwardDecal: SurfaceDecal = {
      id: "decal-horizontal",
      imageUri: "preset:crosswalk",
      positionMm: { x: 2000, y: 1000, z: 0 },
      normal: { x: 0, y: 0, z: 1 },
      widthMm: 1200,
      heightMm: 600,
    };
    const tUp = computeDecalTransform(upwardDecal);
    // kernelToScene(2000, 1000, 0) = (2, 0, -1) + 0.003 * (0, 1, 0)
    expectVec3Close(tUp.position, [2, 0.003, -1]);
    expectVec3Close(tUp.scale, [1200 * MM, 600 * MM, 1]);
    const upLocalZ = new THREE.Vector3(0, 0, 1).applyQuaternion(tUp.quaternion);
    expectVec3Close(upLocalZ, [0, 1, 0]);

    const verticalDecal: SurfaceDecal = {
      id: "decal-vertical",
      imageUri: "preset:signage",
      positionMm: { x: 500, y: -1000, z: 1500 },
      normal: { x: 0, y: -1, z: 0 },
      widthMm: 1000,
      heightMm: 500,
    };
    const tVert = computeDecalTransform(verticalDecal);
    // kernelToScene(500, -1000, 1500) = (0.5, 1.5, 1.0); normal (0, -1, 0) -> scene (0, 0, 1)
    expectVec3Close(tVert.position, [0.5, 1.5, 1.003]);
    expectVec3Close(tVert.scale, [1.0, 0.5, 1]);
    expectVec3Close(new THREE.Vector3(0, 0, 1).applyQuaternion(tVert.quaternion), [0, 0, 1]);
    expectVec3Close(new THREE.Vector3(0, 1, 0).applyQuaternion(tVert.quaternion), [0, 1, 0]);
    expectVec3Close(new THREE.Vector3(1, 0, 0).applyQuaternion(tVert.quaternion), [1, 0, 0]);

    const rotatedDecal: SurfaceDecal = {
      ...verticalDecal,
      id: "decal-rotated-90",
      rotationDeg: 90,
    };
    const tRot = computeDecalTransform(rotatedDecal);
    expectVec3Close(tRot.position, [0.5, 1.5, 1.003]);
    // +Z remains aligned to scene normal (0, 0, 1); +X rolls 90° onto +Y and +Y rolls onto -X
    expectVec3Close(new THREE.Vector3(0, 0, 1).applyQuaternion(tRot.quaternion), [0, 0, 1]);
    expectVec3Close(new THREE.Vector3(1, 0, 0).applyQuaternion(tRot.quaternion), [0, 1, 0]);
    expectVec3Close(new THREE.Vector3(0, 1, 0).applyQuaternion(tRot.quaternion), [-1, 0, 0]);
  });

  it("synthesizes deterministic 64x64 RGBA preset textures in Node without DOM/canvas", () => {
    const slugs = ["signage", "wayfinding", "crosswalk", "accessible", "logo", "custom-badge-a"] as const;
    const buffers = new Map<string, Uint8Array>();

    for (const slug of slugs) {
      const texA = buildPresetDecalTexture(slug, "Sample");
      const texB = buildPresetDecalTexture(slug, "Sample");
      try {
        expect(texA).toBeInstanceOf(THREE.DataTexture);
        const imgA = texA.image as { readonly width: number; readonly height: number; readonly data: Uint8Array };
        const imgB = texB.image as { readonly width: number; readonly height: number; readonly data: Uint8Array };
        expect(imgA.width).toBe(64);
        expect(imgA.height).toBe(64);
        const bytesA = imgA.data;
        const bytesB = imgB.data;
        expect(bytesA.length).toBe(64 * 64 * 4);
        expect(bytesA).toEqual(bytesB);
        buffers.set(slug, new Uint8Array(bytesA));
      } finally {
        texA.dispose();
        texB.dispose();
      }
    }

    // Distinct slugs must yield distinct pixel patterns
    for (let i = 0; i < slugs.length; i++) {
      for (let j = i + 1; j < slugs.length; j++) {
        const bufI = buffers.get(slugs[i]!)!;
        const bufJ = buffers.get(slugs[j]!)!;
        let diffs = 0;
        for (let k = 0; k < bufI.length; k++) {
          if (bufI[k] !== bufJ[k]) diffs++;
        }
        expect(diffs).toBeGreaterThan(200);
      }
    }
  });

  it("loads legacy image formats but never requests an invalid address from an older model", () => {
    const loads: string[] = [];
    const renderer = new SurfaceDecalRenderer({ textureLoader: (uri) => { loads.push(uri); } });
    const images = ["//example.org/image", "/\\example.org/image", "https://?no-host", "https:///image",
      "data:image/gif;base64,R0lGODlh", "data:image/avif;base64,AAAA", "/files/image.png"];
    renderer.sync(images.map((imageUri, i) => ({
      id: String(i), imageUri, positionMm: { x: 10 * i, y: 0, z: 0 }, normal: { x: 0, y: 0, z: 1 },
      widthMm: 50, heightMm: 50,
    })));
    expect(loads).toEqual(images.slice(4));
    renderer.dispose();
  });

  it("syncs decals, reuses cached textures, upgrades external URIs via loader, and disposes cleanly", () => {
    let needsRenderCount = 0;
    let loadedCallback: ((tex: THREE.Texture) => void) | null = null;
    const renderer = new SurfaceDecalRenderer({
      onNeedsRender: () => {
        needsRenderCount++;
      },
      textureLoader: (_uri, onLoad) => {
        loadedCallback = onLoad;
      },
    });
    expect(renderer.group.name).toBe("surface-decals");
    expect(renderer.count()).toBe(0);

    const decals: readonly SurfaceDecal[] = [
      {
        id: "d1",
        label: "Entry Panel",
        imageUri: "preset:signage",
        positionMm: { x: 1000, y: 0, z: 1200 },
        normal: { x: 0, y: -1, z: 0 },
        widthMm: 900,
        heightMm: 450,
        opacity: 0.9,
        roughness: 0.4,
      },
      {
        id: "d2",
        label: "Brand Panel",
        imageUri: "https://assets.example.com/decal-brand.png",
        positionMm: { x: 2500, y: 0, z: 1200 },
        normal: { x: 0, y: -1, z: 0 },
        widthMm: 1000,
        heightMm: 600,
        kind: "signage",
      },
    ];

    renderer.sync(decals);
    expect(renderer.count()).toBe(2);

    const firstMesh = renderer.group.children[0] as THREE.Mesh;
    const secondMesh = renderer.group.children[1] as THREE.Mesh;
    const firstMat = firstMesh.material as THREE.MeshStandardMaterial;
    const secondMat = secondMesh.material as THREE.MeshStandardMaterial;

    expect(firstMesh.userData.nonPickable).toBe(true);
    expect(firstMat.transparent).toBe(true);
    expect(firstMat.depthWrite).toBe(false);
    expect(firstMat.polygonOffset).toBe(true);
    expect(firstMat.polygonOffsetFactor).toBe(-2);
    expect(firstMat.polygonOffsetUnits).toBe(-2);
    expect(firstMat.opacity).toBeCloseTo(0.9, 5);
    expect(firstMat.roughness).toBeCloseTo(0.4, 5);
    expect(firstMat.map).toBeInstanceOf(THREE.DataTexture);

    // Trigger async texture load for the https:// decal
    expect(loadedCallback).not.toBeNull();
    const externalTex = new THREE.DataTexture(new Uint8Array(16), 2, 2, THREE.RGBAFormat);
    loadedCallback!(externalTex);
    expect(secondMat.map).toBe(externalTex);
    expect(needsRenderCount).toBe(1);

    // Re-syncing reuses both cached preset and cached external textures
    const cachedPresetTex = firstMat.map;
    renderer.sync(decals);
    expect(renderer.count()).toBe(2);
    const resyncFirstMat = (renderer.group.children[0] as THREE.Mesh).material as THREE.MeshStandardMaterial;
    const resyncSecondMat = (renderer.group.children[1] as THREE.Mesh).material as THREE.MeshStandardMaterial;
    expect(resyncFirstMat.map).toBe(cachedPresetTex);
    expect(resyncSecondMat.map).toBe(externalTex);

    // Clearing via undefined removes active meshes
    renderer.sync(undefined);
    expect(renderer.count()).toBe(0);

    // Dispose releases cached textures and shared geometry cleanly
    const presetDisposeSpy = jest.spyOn(cachedPresetTex!, "dispose");
    const externalDisposeSpy = jest.spyOn(externalTex, "dispose");
    renderer.dispose();
    expect(presetDisposeSpy).toHaveBeenCalledTimes(1);
    expect(externalDisposeSpy).toHaveBeenCalledTimes(1);
    expect(renderer.count()).toBe(0);
  });
});
