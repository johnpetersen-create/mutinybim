// SPDX-License-Identifier: Apache-2.0
import * as THREE from "three";
import type { Solid } from "./native-geometry";
import type { FieldBoundary } from "./temperature-boundaries";
import { openingPieces } from "./walk-door";
import { leafMotion } from "./walk-doors";

const world = new THREE.Matrix4();
const along = new THREE.Vector3(1,0,0);

interface Context {
  scene: THREE.Scene;
  solids(id: string): readonly Solid[] | undefined;
  hide(id: string): Array<() => void>;
  material(solid: Solid): THREE.Material;
  edge: THREE.Material;
}

/** Separate the same prisms as Walk, leaving the authored frame stationary.
 * The cloud uses world-space bounds and has no handle or collision controls. */
function build(solids: readonly Solid[], context: Context) {
  const group = new THREE.Group();
  const steps: Array<(travel: number) => void> = [];
  const resources: Array<{ dispose(): void }> = [];
  for (const solid of solids) {
    const finish = context.material(solid);
    for (const {mesh,motion,bounds} of openingPieces(solid,finish,world)) {
      const outline = new THREE.EdgesGeometry(mesh.geometry);
      resources.push(mesh.geometry,outline);
      mesh.add(new THREE.LineSegments(outline,context.edge));
      if (!motion) {
        group.add(mesh);
        continue;
      }
      // Keep active panels legible against the transparent architecture.
      const panel = finish.clone();
      panel.transparent = true;
      panel.depthWrite = false;
      panel.opacity = solid.group === "glazing" ? .34 : .65;
      resources.push(panel);
      mesh.material = panel;
      const {origin,step} = leafMotion(motion,along,world,bounds);
      const pivot = new THREE.Group();
      pivot.position.copy(origin);
      mesh.position.sub(origin);
      pivot.add(mesh);
      group.add(pivot);
      steps.push(travel => step(pivot,travel));
    }
  }
  return {
    solids,group,steps,
    dispose() { for (const resource of resources) resource.dispose(); },
  };
}

/** Viewer-local and reversible. No pose is written to the model, the normal
 * drawing, or its pick buffers, and no geometry comes from the field file. */
export class OpeningPlayback {
  private readonly cache = new Map<string,ReturnType<typeof build>>();
  private readonly positions = new Map<string,number>();

  seek(a: readonly FieldBoundary[], b: readonly FieldBoundary[], blend: number) {
    this.positions.clear();
    for (const start of a) {
      const {openingId,travel} = start;
      if (!openingId || start.band !== "low" || travel === undefined) continue;
      const end = b.find(p => p.openingId === openingId && p.band === "low")?.travel;
      if (end !== undefined && travel >= 0 && travel <= 1 && end >= 0 && end <= 1) {
        this.positions.set(openingId,THREE.MathUtils.lerp(travel,end,blend));
      }
    }
  }

  draw(context: Context, render: () => void) {
    const restore: Array<() => void> = [];
    try {
      for (const [id,travel] of this.positions) {
        const solids = context.solids(id);
        if (!solids?.some(s => s.mesh?.travel?.length) || !solids.every(s => s.mesh?.prismEnds)) continue;
        let body = this.cache.get(id);
        if (!body || body.solids !== solids) {
          body?.dispose();
          body = build(solids,context);
          this.cache.set(id,body);
        }
        if (!body.steps.length) continue;
        const show = context.hide(id);
        if (!show.length) continue;
        restore.push(...show);
        for (const step of body.steps) step(travel);
        const {group} = body;
        context.scene.add(group);
        restore.push(() => context.scene.remove(group));
      }
      render();
    } finally {
      for (const show of restore.reverse()) show();
    }
  }

  dispose() {
    for (const body of this.cache.values()) body.dispose();
    this.cache.clear();
    this.positions.clear();
  }
}
