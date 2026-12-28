// Display parts carry their GLBs inline so the saved model can travel without an asset server.
import { BoxGeometry, Color, CylinderGeometry, Quaternion, Vector3, type BufferGeometry } from "three";
import { writeGlb, type ExportMaterial, type ExportMeshNode } from "@permitzip/bim-kernel/formats";

export type Point = readonly [number, number, number];
type Bucket = { positions: number[]; normals: number[]; indices: number[] };

/** Coordinates are local Z-up metres. Group by finish to keep the draw count low. */
export class Scenery {
  private readonly buckets = new Map<string, Bucket>();

  private bucket(color: string): Bucket {
    let bucket = this.buckets.get(color);
    if (!bucket) {
      bucket = { positions: [], normals: [], indices: [] };
      this.buckets.set(color, bucket);
    }
    return bucket;
  }

  private add(color: string, geometry: BufferGeometry) {
    const bucket = this.bucket(color);
    const offset = bucket.positions.length / 3;
    const positions = geometry.getAttribute("position");
    const normals = geometry.getAttribute("normal");
    for (let i = 0; i < positions.count; i++) {
      bucket.positions.push(positions.getX(i), positions.getY(i), positions.getZ(i));
      bucket.normals.push(normals.getX(i), normals.getY(i), normals.getZ(i));
    }
    for (const index of geometry.getIndex()!.array) bucket.indices.push(offset + index);
    geometry.dispose();
  }

  box(color: string, center: Point, size: Point, roll = 0) {
    this.add(color, new BoxGeometry(...size).rotateX(roll).translate(...center));
  }

  rod(color: string, a: Point, b: Point, radius: number, sides = 12) {
    const axis = new Vector3(...b).sub(new Vector3(...a));
    const middle = new Vector3(...a).addScaledVector(axis, 0.5);
    const cylinder = new CylinderGeometry(radius, radius, axis.length(), sides);
    cylinder.applyQuaternion(new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), axis.normalize()));
    this.add(color, cylinder.translate(middle.x, middle.y, middle.z));
  }

  triangle(color: string, a: Point, b: Point, c: Point) {
    const bucket = this.bucket(color);
    const i = bucket.positions.length / 3;
    const origin = new Vector3(...a);
    const n = new Vector3(...b).sub(origin).cross(new Vector3(...c).sub(origin)).normalize();
    bucket.positions.push(...a, ...b, ...c);
    for (let j = 0; j < 3; j++) bucket.normals.push(n.x, n.y, n.z);
    bucket.indices.push(i, i + 1, i + 2);
  }

  uri(name: string): string {
    const nodes: ExportMeshNode[] = [];
    const materials: ExportMaterial[] = [];
    let vertexCount = 0, triangleCount = 0;
    for (const [hexColor, bucket] of this.buckets) {
      const { r, g, b } = new Color(hexColor);
      const id = name + "-" + nodes.length;
      nodes.push({
        id, name: id, kind: "part", materialIndex: materials.length,
        positions: Float32Array.from(bucket.positions, x => x * 1000),
        normals: new Float32Array(bucket.normals), indices: new Uint32Array(bucket.indices),
      });
      materials.push({
        id, name: hexColor, hexColor, baseColorFactor: [r, g, b, 1], metallicFactor: 0,
        roughnessFactor: 0.8, doubleSided: true, alphaMode: "OPAQUE",
      });
      vertexCount += bucket.positions.length / 3;
      triangleCount += bucket.indices.length / 3;
    }
    const bytes = writeGlb({
      nodes, materials, vertexCount, triangleCount, warnings: [], centered: false, boundsMm: null,
      skipped: { planned: 0, noGeometry: 0, noProvider: 0, noProviderKinds: [] },
    });
    return "data:model/gltf-binary;base64," + Buffer.from(bytes).toString("base64");
  }
}
