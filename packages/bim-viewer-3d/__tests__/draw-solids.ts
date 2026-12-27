import type * as THREE from "three";
import { DrawMeshes } from "../src/draw-meshes";
import type { Draw } from "../src/kept-draws";
import { groupMeshSolids } from "../src/mesh-batches";
import type { Solid } from "../src/native-geometry";
import type { ModelViewer3D } from "../src/viewer";

type One = Draw<ModelViewer3D["nativeEntries"][number]>;

/** Draws chosen solids the way a redraw does, one call after another, without a model. */
export function drawSolids(view: ModelViewer3D) {
  let draws: One[] = [];
  const add = (...more: One[]) => {
    draws.push(...more);
    view["redrawNative"](draws);
  };
  return {
    solid: (s: Solid, material: THREE.Material, outline: boolean, modeled = s.visualAsset !== undefined) => { add(view["soloDraw"](s, material, outline, false, new DrawMeshes(), modeled)); },
    joined: (solids: readonly Solid[]) => { add(...[...groupMeshSolids(solids, () => "one").groups].map(([key, list]) => view["joinedDraw"](key, list, true))); },
    grouped: (solids: readonly Solid[], material: THREE.Material) => { add(...view["groupedDraws"](solids.map((s) => ({ s, material })), new DrawMeshes())); },
    /** Take everything away again. */
    clear: () => { draws = []; add(); },
  };
}
