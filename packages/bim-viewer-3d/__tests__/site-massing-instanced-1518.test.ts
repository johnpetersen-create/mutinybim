/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * 3D site-context massing LOD: near-site buildings stay extruded meshes with edges,
 * while distant and campus-scale overflow buildings batch into GPU InstancedMesh boxes (#1518).
 */
import * as THREE from "three";
import {
  asElementId,
  DEFAULT_SETTINGS,
  DEFAULT_SITE,
  SITE_ID,
  type ModelState,
  type Revision,
  type SiteContextMassing,
} from "@permitzip/bim-kernel";
import { SiteContextRenderer } from "../src/site-context";

function makeModel(surroundingMassing: readonly SiteContextMassing[]): ModelState {
  return {
    modelId: "massing-instanced-1518",
    revision: 1 as Revision,
    elements: {
      [SITE_ID]: {
        ...DEFAULT_SITE,
        id: asElementId(SITE_ID),
        version: 1,
        authoredRev: {},
        visualContext: { surroundingMassing },
      },
    },
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

function square(cx: number, cy: number, half = 6000) {
  return [
    { x: cx - half, y: cy - half },
    { x: cx + half, y: cy - half },
    { x: cx + half, y: cy + half },
    { x: cx - half, y: cy + half },
  ];
}

describe("SiteContextRenderer instanced distant massing LOD (#1518)", () => {
  it("batches 500 campus buildings into InstancedMesh for distant blocks while keeping near-site detail", () => {
    const blocks: SiteContextMassing[] = [];
    // 10 near buildings (within 150 m)
    for (let i = 0; i < 10; i += 1) {
      blocks.push({ id: `near-${i}`, outline: square(20_000 + i * 10_000, 15_000), baseElevationMm: 0, heightMm: 12_000 });
    }
    // 490 distant buildings (beyond 150 m)
    for (let i = 0; i < 490; i += 1) {
      const row = Math.floor(i / 25);
      const col = i % 25;
      blocks.push({
        id: `far-${i}`,
        outline: square(200_000 + col * 25_000, row * 25_000),
        baseElevationMm: 0,
        heightMm: 9_000 + (i % 4) * 3_000,
      });
    }

    const renderer = new SiteContextRenderer();
    expect(renderer.sync(makeModel(blocks))).toBe(true);

    const detailedMeshes = renderer.massingGroup.children.filter(
      (c): c is THREE.Mesh => c instanceof THREE.Mesh && !(c instanceof THREE.InstancedMesh),
    );
    const instancedMeshes = renderer.massingGroup.children.filter(
      (c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh,
    );

    expect(detailedMeshes).toHaveLength(10);
    expect(instancedMeshes).toHaveLength(1);
    expect(instancedMeshes[0]!.count).toBe(490);
    expect(instancedMeshes[0]!.userData.instancedMassingLod).toBe(true);
    expect((instancedMeshes[0]!.userData.siteMassingIds as string[])).toHaveLength(490);

    // Near meshes share the exact same MeshStandardMaterial instance.
    const uniqueMats = new Set(detailedMeshes.map((m) => m.material));
    expect(uniqueMats.size).toBe(1);

    renderer.dispose();
  });
});
