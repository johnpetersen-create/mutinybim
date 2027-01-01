// SPDX-License-Identifier: Apache-2.0
import * as THREE from "three";

/** The solver's actual patch extents in local model metres, with the fixed
 * dimension removed. Free area is not a sash angle or a door swing. */
export interface FieldBoundary {
  readonly patch: "xMin" | "xMax" | "yMin" | "yMax" | "zMin" | "zMax";
  readonly fromM: readonly [number,number];
  readonly toM: readonly [number,number];
  /** Jamb coordinates in the room plane, ordered along the actual wall. */
  readonly wallM?: readonly [readonly [number,number],readonly [number,number]];
  readonly openingId?: string;
  readonly band?: "low" | "high";
  readonly travel?: number;
  readonly flowM3s: number;
}

export function boundaryLines() {
  const geometry = new THREE.BufferGeometry();
  const xyz = new THREE.BufferAttribute(new Float32Array(64*10*6),3);
  geometry.setAttribute("position",xyz);
  const material = new THREE.LineBasicMaterial({color:0x389bd4,transparent:true,opacity:.94,depthWrite:false,depthTest:false,toneMapped:false});
  const lines = new THREE.LineSegments(geometry,material);
  lines.renderOrder = 1;
  lines.frustumCulled = false;
  const update = (ports: readonly FieldBoundary[], span: THREE.Vector3) => {
    let n = 0;
    for (const p of ports) {
      if (n + 20 > xyz.count) break;
      const [a,b] = p.fromM, [c,d] = p.toM;
      const face = p.patch[0];
      const side = p.patch.endsWith("Max") ? 1 : 0;
      const point = (u: number, v: number) => {
        if (p.wallM) {
          const [x,y] = p.wallM[u === a ? 0 : 1];
          xyz.setXYZ(n++,x,y,v);
        } else if (face === "x") xyz.setXYZ(n++,side*span.x,u,v);
        else if (face === "y") xyz.setXYZ(n++,u,side*span.y,v);
        else xyz.setXYZ(n++,u,v,side*span.z);
      };
      if (p.openingId && !p.flowM3s) continue;
      point(a,b); point(c,b); point(c,b); point(c,d);
      point(c,d); point(a,d); point(a,d); point(a,b);
      if (!p.openingId) for (let i=1; i<7; i++) {
        const v = b+(d-b)*i/7;
        point(a,v); point(c,v);
      }
    }
    geometry.setDrawRange(0,n);
    xyz.needsUpdate = true;
  };
  return { lines, update, dispose: () => { geometry.dispose(); material.dispose(); } };
}
