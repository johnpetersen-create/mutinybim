// SPDX-License-Identifier: Apache-2.0
import * as THREE from "three";
import type { WalkWater } from "@permitzip/bim-kernel";

const LOCAL_UP = new THREE.Vector3(0, 0, 1);

/** Part-local mm. Solve launch velocity from the endpoints and elapsed time.
 * A short vertical stream falls. A longer flight can rise and fall at a bubbler. */
export function waterPoint(jet: WalkWater, fraction: number, out = new THREE.Vector3(), up = LOCAL_UP): THREE.Vector3 {
  const u = Math.min(1, Math.max(0, fraction));
  const [x, y, z] = jet.fromMm;
  const [a, b, c] = jet.toMm;
  return out.set(x + (a - x) * u, y + (b - y) * u, z + (c - z) * u)
    .addScaledVector(up, 4905 * jet.flightSeconds ** 2 * u * (1 - u));
}

const SIDES = 12;
const TAU = 2 * Math.PI;
const RIM = Array.from({ length: SIDES }, (_, i) => ({
  x: Math.cos(TAU * i / SIDES), y: Math.sin(TAU * i / SIDES),
}));

/** Cross-sections perpendicular to the ballistic path. The binormal stays
 * perpendicular to the plane of flight, including at the crest of a bubbler. */
function pathOf(jet: WalkWater, up: THREE.Vector3) {
  const delta = new THREE.Vector3(...jet.toMm).sub(new THREE.Vector3(...jet.fromMm));
  const gravity = 4905 * jet.flightSeconds ** 2;
  const steps = THREE.MathUtils.clamp(2 * Math.ceil((delta.length() + gravity / 2) / (2 * jet.diameterMm)), 24, 128);
  const across = new THREE.Vector3().crossVectors(up, delta);
  if (across.lengthSq() < 1e-10) {
    across.crossVectors(up, Math.abs(up.x) < 0.9 ? new THREE.Vector3(1, 0, 0) : LOCAL_UP);
  }
  across.normalize();
  const speed = delta.clone().addScaledVector(up, gravity).length();
  const rings = Array.from({ length: steps + 1 }, (_, i) => {
    const u = i / steps;
    const velocity = delta.clone().addScaledVector(up, gravity * (1 - 2 * u));
    // A faster stream narrows. Bound the visual approximation at a near-stationary crest.
    const scale = THREE.MathUtils.clamp(Math.sqrt(speed / Math.max(velocity.length(), 1e-6)), 0.6, 1.25);
    const along = velocity.lengthSq() < 1e-10 ? up : velocity.normalize();
    return {
      center: waterPoint(jet, u, new THREE.Vector3(), up),
      along, normal: new THREE.Vector3().crossVectors(along, across).normalize(),
      radius: jet.diameterMm / 2 * scale, age: u * jet.flightSeconds, u,
    };
  });
  return { rings, across, impact: (gravity - delta.dot(up)) / jet.flightSeconds };
}

/** Each spray drop is an octahedron in the same indexed draw as the stream. */
const DROP = [[1, 0, 0], [0, 1, 0], [-1, 0, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const;
const DROPS = 16;

function streamGeometry(rings: number, drops: number): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  const count = SIDES * rings + drops * DROP.length;
  for (const name of ["position", "normal", "color"]) {
    geometry.setAttribute(name, new THREE.BufferAttribute(new Float32Array(count * 3), 3).setUsage(THREE.DynamicDrawUsage));
  }
  const indices: number[] = [];
  for (let i = 0; i + 1 < rings; i++) {
    for (let j = 0; j < SIDES; j++) {
      const a = SIDES * i + j, b = SIDES * i + (j + 1) % SIDES;
      indices.push(a, b, a + SIDES, b, b + SIDES, a + SIDES);
    }
  }
  for (let i = 0; i < drops; i++) {
    const start = SIDES * rings + i * DROP.length;
    for (let j = 0; j < 4; j++) {
      const a = start + j, b = start + (j + 1) % 4;
      indices.push(a, b, start + 4, b, a, start + 5);
    }
  }
  geometry.setIndex(indices);
  return geometry;
}

/** One bounded draw call per open outlet. Never added to collision or picking. */
export class RunningWater {
  private readonly water: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  private readonly up: THREE.Vector3;
  private readonly path: ReturnType<typeof pathOf>;
  private readonly spray: readonly { direction: THREE.Vector3; period: number; offset: number; speed: number }[];
  private elapsed = 0;

  constructor(private readonly jet: WalkWater, mount: THREE.Matrix4, root: THREE.Object3D) {
    this.up = new THREE.Vector3(0, 1, 0).transformDirection(mount.clone().invert());
    this.path = pathOf(jet, this.up);
    const { across, rings, impact } = this.path;
    // Only a downward arrival splashes at the authored contact point. Limit
    // rebound energy so the droplets stay close to a small basin.
    const kick = Math.min(480, impact * 0.28);
    this.spray = Array.from({ length: kick > 35 ? DROPS : 0 }, (_, i) => ({
      direction: across.clone().applyAxisAngle(this.up, i * 2.39996),
      period: 2 * kick * (0.78 + 0.22 * Math.cos(i * 4.15)) / 9810,
      offset: (i * 0.618) % 1,
      speed: kick * (0.42 + 0.18 * Math.sin(i * 1.7)),
    }));
    this.water = new THREE.Mesh(streamGeometry(rings.length, this.spray.length),
      new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: 0.12, ior: 1.333, transparent: true, opacity: 0.8,
        emissive: 0x0b1926, depthWrite: false }));
    this.water.name = "walk-running-water";
    this.water.matrixAutoUpdate = false;
    this.water.matrix.copy(mount);
    this.water.matrixWorldNeedsUpdate = true;
    this.water.raycast = () => {};
    this.water.frustumCulled = false;
    root.add(this.water);
    this.step(0);
  }

  step(seconds: number): void {
    this.elapsed += seconds;
    const { geometry } = this.water;
    const positions = geometry.getAttribute("position"), colors = geometry.getAttribute("color");
    const normals = geometry.getAttribute("normal");
    const { across, rings } = this.path;
    let k = 0;
    for (const { center, normal, along, age, radius, u } of rings) {
      // Material travels with the jet's time of flight. Two uneven waves break
      // up highlights without moving the centreline or opening seams.
      const t = TAU * (age - this.elapsed);
      const wave = Math.sin(t * 8) * 0.05 + Math.sin(t * 19) * 0.027;
      const bend = Math.cos(t * 13) * 0.055;
      const aeration = Math.cos(t * 17) * 0.14;
      const ripple = Math.cos(t * 8) * 0.17 + Math.cos(t * 19) * 0.11;
      for (const { x, y } of RIM) {
        const r = radius * (1 + u * (wave + bend * (x * x - y * y)));
        const nx = x * across.x + y * normal.x;
        const ny = x * across.y + y * normal.y;
        const nz = x * across.z + y * normal.z;
        positions.setXYZ(k, center.x + nx * r, center.y + ny * r, center.z + nz * r);
        // Perturb the radial normal directly for fine ripples without
        // rebuilding triangle normals for the whole mesh on every frame.
        const tilt = u * (ripple + bend * x);
        normals.setXYZ(k, nx - tilt * along.x, ny - tilt * along.y, nz - tilt * along.z);
        const air = Math.max(0, 0.065 * u + aeration * x + wave * y);
        colors.setXYZ(k++, 0.03 + air, 0.128 + air, 0.19 + air);
      }
    }
    const [x, y, z] = this.jet.toMm;
    for (const { direction, period, offset, speed } of this.spray) {
      const u = (this.elapsed / period + offset) % 1;
      const reach = speed * u * period;
      const rise = 4905 * period * period * u * (1 - u);
      const radius = Math.min(rise, Math.min(1.32, this.jet.diameterMm * 0.16) * Math.sin(Math.PI * u));
      for (const [a, b, c] of DROP) {
        positions.setXYZ(k,
          x + direction.x * reach + this.up.x * rise + a * radius,
          y + direction.y * reach + this.up.y * rise + b * radius,
          z + direction.z * reach + this.up.z * rise + c * radius);
        normals.setXYZ(k, a, b, c);
        colors.setXYZ(k++, 0.12, 0.31, 0.39);
      }
    }
    positions.needsUpdate = true;
    colors.needsUpdate = true;
    normals.needsUpdate = true;
  }

  dispose(): void {
    this.water.removeFromParent();
    this.water.geometry.dispose();
    this.water.material.dispose();
  }
}
