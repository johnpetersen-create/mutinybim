// SPDX-License-Identifier: Apache-2.0
import type * as THREE from "three";
import { isMesh } from "./scene-objects";

const shell = new Set(["wall","slab","structure","ground","furnishing","filler","closure","translucent","glazing","mounting_plane"]);
type Entry = { group: string; material: THREE.Material };

/** Scope the change to the live camera pass only. Keep the MEP geometry,
 * selections, existing focus isolation and export materials intact. */
export function drawTemperatureContext(
  native: Iterable<Entry>, tones: Iterable<Entry>, linked: THREE.Group, edge: THREE.Material, draw: () => void,
) {
  const before = new Map<THREE.Material, [boolean,number,boolean]>();
  const edges = edge.visible;
  function dim(m: THREE.Material) {
    if (before.has(m)) return;
    before.set(m,[m.transparent,m.opacity,m.depthWrite]);
    m.opacity = Math.min(.085,m.opacity);
    m.transparent = true;
    m.depthWrite = false;
    m.needsUpdate = true;
  }
  try {
    for (const entries of [native,tones]) for (const item of entries) if (shell.has(item.group)) dim(item.material);
    linked.traverseVisible(o => {
      if (isMesh(o)) for (const mat of Array.isArray(o.material) ? o.material : [o.material]) dim(mat);
    });
    edge.visible = true;
    draw();
  } finally {
    edge.visible = edges;
    for (const [m,values] of before) {
      [m.transparent,m.opacity,m.depthWrite] = values;
      m.needsUpdate = true;
    }
  }
}
