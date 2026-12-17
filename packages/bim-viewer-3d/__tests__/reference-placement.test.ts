/**
 * @jest-environment node
 */
import * as THREE from "three";
import { ifcFilePointToScene, type Mat4Rows } from "../src/coords";
import { placeReference } from "../src/reference-placement";

/** East `e`, north `n`, up `u` metres, turned `deg` about up: a link placement as Adjust position saves it. */
function moved(e: number, n: number, u: number, deg: number): Mat4Rows {
  const a = (deg * Math.PI) / 180;
  return [
    [Math.cos(a), -Math.sin(a), 0, e],
    [Math.sin(a), Math.cos(a), 0, n],
    [0, 0, 1, u],
    [0, 0, 0, 1],
  ];
}

const where = (o: THREE.Object3D, p: THREE.Vector3) => p.clone().applyMatrix4(o.matrixWorld).toArray().map((v) => Math.round(v * 1e6) / 1e6 + 0);

describe("placing a linked model", () => {
  // The importer recentred the file on its own base point; this undoes it.
  const toIfc = new THREE.Matrix4().makeTranslation(-4, -1, 2);
  const corner = new THREE.Vector3(14, 1.5, -8); // a point of the recentred model, scene axes

  it("puts the file's own point where the marker math puts it", () => {
    const o = new THREE.Object3D();
    const placement = moved(20, -30, 10, 45);
    placeReference(o, placement, toIfc);
    // The recentred point back in file coordinates is scene (10, 0.5, -6), which is IFC (10, 6, 0.5).
    expect(where(o, corner)).toEqual(ifcFilePointToScene(placement, [10, 6, 0.5]).map((v) => Math.round(v * 1e6) / 1e6 + 0));
  });

  it("moved again, it lands exactly where a fresh load at the new placement does, without adding to the old one", () => {
    const fresh = new THREE.Object3D();
    placeReference(fresh, moved(-5, 7, 0, 90), toIfc);
    const again = new THREE.Object3D();
    placeReference(again, moved(20, -30, 10, 45), toIfc);
    placeReference(again, moved(3, 3, 3, 10), toIfc);
    placeReference(again, moved(-5, 7, 0, 90), toIfc);
    expect(where(again, corner)).toEqual(where(fresh, corner));
    expect(again.matrix.toArray().map((v) => Math.round(v * 1e9) / 1e9 + 0)).toEqual(fresh.matrix.toArray().map((v) => Math.round(v * 1e9) / 1e9 + 0));
  });

  it("goes back to the file's origin when the placement is removed", () => {
    const o = new THREE.Object3D();
    placeReference(o, moved(20, -30, 10, 45), toIfc);
    placeReference(o, undefined, toIfc);
    expect(where(o, corner)).toEqual([10, 0.5, -6]);
  });
});
