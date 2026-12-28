import type * as THREE from "three";
import { CELL_M, cellKey } from "./collider-index";
import type { Solid } from "./native-geometry";

/** A solid over more cells than this is looked at on every query instead of being listed in each cell. */
const MAX_CELLS = 256;
interface Held { readonly drawn: Drawn; readonly id: Solid["elementId"]; readonly x: number; readonly z: number; readonly half: number }
/** Where to look up the object that draws them: it can be made after this is filled. */
interface Drawn { readonly object: THREE.Object3D }
const cellOf = (metres: number) => Math.floor(metres / CELL_M);

/** Whose solids stand near a point in plan, among those drawn many to a mesh. Filled once for a drawing. */
export class SolidGrid {
  private readonly cells = new Map<number, Held[]>();
  private readonly broad: Held[] = [];

  add(drawn: Drawn, solids: readonly Solid[]): void {
    for (const { elementId: id, center: [x, , z], size } of solids) {
      // Half the diagonal holds it whichever way it is turned.
      const half = Math.hypot(size[0], size[2]) / 2, held = { drawn, id, x, z, half };
      const [x0, x1, z0, z1] = [cellOf(x - half), cellOf(x + half), cellOf(z - half), cellOf(z + half)];
      if (!((x1 - x0 + 1) * (z1 - z0 + 1) <= MAX_CELLS)) { this.broad.push(held); continue; }
      for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) {
        const key = cellKey(cx, cz), cell = this.cells.get(key);
        if (cell) cell.push(held);
        else this.cells.set(key, [held]);
      }
    }
  }

  near(x: number, z: number, reach: number): Set<string> {
    const ids = new Set<string>();
    const look = (held: readonly Held[]) => {
      for (const { drawn, id, x: hx, z: hz, half } of held) if (drawn.object.visible && Math.abs(hx - x) <= reach + half && Math.abs(hz - z) <= reach + half) ids.add(id);
    };
    look(this.broad);
    for (let cx = cellOf(x - reach); cx <= cellOf(x + reach); cx++) for (let cz = cellOf(z - reach); cz <= cellOf(z + reach); cz++) look(this.cells.get(cellKey(cx, cz)) ?? []);
    return ids;
  }
}
