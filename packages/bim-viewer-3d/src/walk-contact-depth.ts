import * as THREE from "three";
import type { PartTypeDefinition } from "@permitzip/bim-kernel";
import { isMesh } from "./scene-objects";

/** Numerical allowance in scene metres, not a permitted physical penetration. */
const EPS = 1e-6;
/** Active-depth comparison permits only floating-point noise, not a shallower incremental creep. */
const ROUND = 1e-10;
const AXES = ["x", "y", "z"] as const;
type Contact = "allowed" | "deeper" | "unknown";
export interface HeightBand { readonly min: number; readonly max: number }

function uniformFrame(matrix: THREE.Matrix4, scale: number): boolean {
  const e = matrix.elements;
  if (!e.every(Number.isFinite) || e[3] !== 0 || e[7] !== 0 || e[11] !== 0 || e[15] !== 1) return false;
  const columns = [0, 1, 2].map((i) => new THREE.Vector3().setFromMatrixColumn(matrix, i));
  return columns.every((one, i) => Math.abs(one.length() - scale) <= scale * 1e-12
    && columns.slice(i + 1).every((other) => Math.abs(one.dot(other)) <= scale * scale * 1e-12));
}

/** Height of a native rigid mesh over *every* angle of one horizontal
 * revolute joint. Fixed/prismatic ancestors may translate it horizontally
 * by any amount, but cannot change this height. No inference from wheel
 * names, endpoint angles, or the corners of a rotating local AABB. */
export function rollingHeightBand(definition: PartTypeDefinition, body: string, frame: THREE.Matrix4, mesh: THREE.Mesh, placed: THREE.Matrix4): HeightBand | null {
  const model = definition.model;
  if (!model || !("schema" in model) || model.schema !== 3 || model.closures.some((c) => c.solve !== undefined)
    || !uniformFrame(frame, 0.001) || !uniformFrame(placed, 1)
    || mesh.userData.carriedBy !== undefined
    || !(mesh.userData.placed instanceof THREE.Matrix4) || !mesh.userData.placed.equals(placed)
    || mesh instanceof THREE.SkinnedMesh || mesh instanceof THREE.InstancedMesh || mesh.geometry.morphAttributes.position?.length) return null;
  const joints = model.joints;
  const oneAt = (id: string) => {
    const matches = joints.filter((j) => j.child === id);
    return matches.length === 1 ? matches[0] : undefined;
  };
  const joint = oneAt(body);
  if (!joint || joint.kind !== "revolute") return null;
  const { axis } = joint;
  const { x, y, z } = axis.at;
  if (typeof x !== "number" || typeof y !== "number" || typeof z !== "number" || ![x, y, z].every(Number.isFinite)) return null;
  const direction = (along: "x" | "y" | "z") => new THREE.Vector3().setFromMatrixColumn(frame, AXES.indexOf(along));
  const along = direction(axis.along);
  // Exact horizontality, not a near-horizontal formula which may amplify
  // a very large translation. The native frame is upright or refusal.
  if (along.y !== 0 || !Number.isFinite(along.lengthSq()) || along.lengthSq() <= 0) return null;
  const seen = new Set([body]);
  let parent = joint.parent;
  while (parent !== "ground") {
    if (seen.has(parent)) return null;
    seen.add(parent);
    const matches = joints.filter((j) => j.child === parent);
    if (matches.length === 0 && model.bodies.some((b) => b.id === parent)) break;
    const above = oneAt(parent);
    if (!above || (above.kind !== "fixed" && (above.kind !== "prismatic" || direction(above.axis.along).y !== 0))) return null;
    parent = above.parent;
  }
  const pivot = new THREE.Vector3(x, y, z).applyMatrix4(frame);
  along.normalize();
  const across = new THREE.Vector3(-along.z, 0, along.x);
  const position = mesh.geometry.getAttribute("position");
  if (!position || position.count === 0) return null;
  let radius = 0;
  const at = new THREE.Vector3();
  for (let i = 0; i < position.count; i++) {
    at.fromBufferAttribute(position, i).applyMatrix4(placed).sub(pivot);
    if (![at.x, at.y, at.z].every(Number.isFinite)) return null;
    radius = Math.max(radius, Math.hypot(at.y, at.dot(across)));
  }
  return Number.isFinite(radius) && Number.isFinite(pivot.y) ? { min: pivot.y - radius, max: pivot.y + radius } : null;
}

interface Box {
  readonly center: THREE.Vector3;
  readonly axes: readonly THREE.Vector3[];
  readonly half: readonly number[];
}

/** Only a direct affine prismatic control has a proven straight path here. */
export function straightControl(definition: PartTypeDefinition, param: string): boolean {
  const model = definition.model;
  if (!model || !("schema" in model) || model.schema !== 3 || model.closures.some((c) => c.solve !== undefined)) return false;
  let slides = false;
  for (const joint of model.joints) {
    if (joint.kind === "fixed" || typeof joint.value !== "object") continue;
    if ("formula" in joint.value) return false;
    if (joint.value.param !== param) continue;
    if (joint.kind !== "prismatic") return false;
    slides = true;
  }
  return slides;
}

/** Bodies that might move although their endpoint matrices are equal (a full
 * turn, a nonlinear formula or a closure). A mounted ground body stays put. */
export function movingBodies(definition: PartTypeDefinition, param: string): ReadonlySet<string> {
  const model = definition.model;
  if (!model || !("schema" in model) || model.schema !== 3) return new Set();
  const moved = new Set(model.joints.flatMap((joint) => joint.kind !== "fixed" && typeof joint.value === "object"
    && ("formula" in joint.value || joint.value.param === param) ? [joint.child] : []));
  for (const closure of model.closures) for (const id of closure.solve?.joints ?? []) {
    const joint = model.joints.find((j) => j.id === id);
    if (joint) moved.add(joint.child);
  }
  for (let i = 0; i < model.joints.length; i++) for (const joint of model.joints) if (moved.has(joint.parent)) moved.add(joint.child);
  return moved;
}

/**
 * A box must really have all six rectangular faces, not just the bounds of a
 * hole, hollow body, grouped fragment or curved mesh. Each face consists of
 * two distinct triangles sharing its diagonal. Only this small exact shape is
 * supported; larger meshes are not treated as filled bounding boxes.
 */
function closedBox(geometry: THREE.BufferGeometry): THREE.Box3 | null {
  const position = geometry.getAttribute("position"), index = geometry.getIndex();
  if (!position || (index?.count ?? position.count) !== 36 || geometry.drawRange.start !== 0 || geometry.drawRange.count < 36 || geometry.morphAttributes.position?.length) return null;
  const points: THREE.Vector3[] = [];
  const box = new THREE.Box3();
  for (let i = 0; i < 36; i++) {
    const at = index?.getX(i) ?? i;
    if (at < 0 || at >= position.count) return null;
    const p = new THREE.Vector3().fromBufferAttribute(position, at);
    if (![p.x, p.y, p.z].every(Number.isFinite)) return null;
    points.push(p);
    box.expandByPoint(p);
  }
  if (AXES.some((axis) => box.max[axis] - box.min[axis] <= EPS)) return null;
  const corners = points.map((p) => {
    let bits = 0;
    for (const [k, axis] of AXES.entries()) {
      if (Math.abs(p[axis] - box.min[axis]) <= EPS) continue;
      if (Math.abs(p[axis] - box.max[axis]) > EPS) return -1;
      bits |= 1 << k;
    }
    return bits;
  });
  if (corners.includes(-1)) return null;
  const faces = new Map<number, number[][]>();
  for (let i = 0; i < corners.length; i += 3) {
    const [a, b, c] = corners.slice(i, i + 3);
    if (a === undefined || b === undefined || c === undefined || new Set([a, b, c]).size !== 3) return null;
    const fixed = (~((a ^ b) | (a ^ c))) & 7;
    if (fixed !== 1 && fixed !== 2 && fixed !== 4) return null;
    const key = fixed * 2 + Number((a & fixed) !== 0);
    const face = faces.get(key) ?? [];
    face.push([a, b, c]);
    faces.set(key, face);
  }
  return faces.size === 6 && [...faces.values()].every((triangles) => {
    const [a, b] = triangles;
    if (triangles.length !== 2 || !a || !b || new Set([...a, ...b]).size !== 4) return false;
    const [x, y] = a.filter((one) => b.includes(one));
    if (x === undefined || y === undefined) return false;
    const diagonal = x ^ y;
    return diagonal === 3 || diagonal === 5 || diagonal === 6;
  }) ? box : null;
}

function placedBox(mesh: THREE.Mesh, matrix: THREE.Matrix4): Box | null {
  if (Array.isArray(mesh.material) || mesh instanceof THREE.SkinnedMesh || mesh instanceof THREE.InstancedMesh) return null;
  const box = closedBox(mesh.geometry);
  if (!box || !matrix.elements.every(Number.isFinite) || [3, 7, 11].some((i) => Math.abs(matrix.elements[i] ?? Infinity) > EPS) || Math.abs((matrix.elements[15] ?? 0) - 1) > EPS) return null;
  const columns = [0, 1, 2].map((i) => new THREE.Vector3().setFromMatrixColumn(matrix, i));
  const scales = columns.map((column) => column.length());
  if (scales.some((scale) => scale <= EPS)) return null;
  const axes = columns.map((column) => column.normalize());
  if (axes.some((axis, i) => axes.slice(i + 1).some((other) => Math.abs(axis.dot(other)) > EPS))) return null;
  const size = box.getSize(new THREE.Vector3());
  return { center: box.getCenter(new THREE.Vector3()).applyMatrix4(matrix), axes, half: AXES.map((axis, i) => size[axis] * (scales[i] ?? 0) / 2) };
}

function bounds(mesh: THREE.Mesh, matrix: THREE.Matrix4): THREE.Box3 | null {
  if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
  const box = mesh.geometry.boundingBox?.clone().applyMatrix4(matrix);
  return box && !box.isEmpty() && [box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z].every(Number.isFinite) ? box : null;
}

function potentiallyTouches(a: THREE.Box3, b: THREE.Box3): boolean {
  return AXES.every((axis) => Math.min(a.max[axis], b.max[axis]) - Math.max(a.min[axis], b.min[axis]) > EPS
    // A thin surface (including a collider chunk) may cross the interior
    // without a positive overlap volume. Its depth is not a supported box.
    || (b.max[axis] - b.min[axis] <= EPS && b.min[axis] > a.min[axis] + EPS && b.max[axis] < a.max[axis] - EPS));
}

/** Each signed SAT overlap is affine over a straight translation. The depth
 * (minimum separating translation) is the minimum of these affine terms.
 * An active, non-increasing term proves it can never become deeper within
 * this step, not just at its endpoint. Starting outside is checked by the
 * common time interval where all terms become positive. */
function translationContact(a: Box, b: Box, delta: THREE.Vector3): Contact {
  const axes = [...a.axes, ...b.axes, ...a.axes.flatMap((one) => b.axes.map((other) => new THREE.Vector3().crossVectors(one, other)))].filter((axis) => axis.lengthSq() > 1e-24).map((axis) => axis.clone().normalize());
  const radius = (box: Box, axis: THREE.Vector3) => box.axes.reduce((sum, direction, i) => sum + Math.abs(direction.dot(axis)) * (box.half[i] ?? 0), 0);
  const relative = a.center.clone().sub(b.center);
  const terms = axes.flatMap((axis) => {
    const span = radius(a, axis) + radius(b, axis);
    const offset = relative.dot(axis), change = delta.dot(axis);
    return [[span + offset, change], [span - offset, -change]] as const;
  });
  const initial = Math.min(...terms.map(([depth]) => depth));
  if (initial > EPS) return terms.some(([depth, change]) => depth <= initial + ROUND && change <= ROUND) ? "allowed" : "deeper";
  let first = 0, last = 1;
  for (const [depth, change] of terms) {
    if (Math.abs(change) < ROUND) {
      if (depth <= EPS) return "allowed";
      continue;
    }
    const cross = (EPS - depth) / change;
    if (change > 0) first = Math.max(first, cross);
    else last = Math.min(last, cross);
  }
  return first < last ? "deeper" : "allowed";
}

/** Extra stationary-control guard. Untouched meshes are left alone, and a
 * non-box overlap is not a measurement. For other kinds of motion only an
 * endpoint overlap is checked here: the ordinary Walk probe remains in use
 * outside existing/endpoint contact. This is never a clearance certificate. */
export function stationaryContact(meshes: readonly THREE.Mesh[], before: readonly THREE.Matrix4[], around: readonly THREE.Object3D[], straight: boolean, mayMove: ReadonlySet<string> = new Set(), rollHeight?: (mesh: THREE.Mesh) => HeightBand | null): Contact {
  for (const [i, mesh] of meshes.entries()) {
    const old = before[i], now = mesh.matrixWorld;
    if (!old) return "unknown";
    const body: unknown = mesh.userData.bodyId;
    if (old.equals(now) && (straight || (typeof body === "string" && !mayMove.has(body)))) continue;
    const from = bounds(mesh, old), to = bounds(mesh, now);
    if (!from || !to) return "unknown";
    const travelled = from.clone().union(to);
    for (const target of around) {
      if (!isMesh(target) || meshes.includes(target)) continue;
      const obstacle = bounds(target, target.matrixWorld);
      if (!obstacle) return "unknown";
      const linear = straight && old.elements.slice(0, 12).every((n, k) => Math.abs(n - (now.elements[k] ?? NaN)) <= EPS);
      if (!linear) {
        // Even exact grazing contact may deepen during a turn whose endpoints
        // are both outside. No supported depth/trajectory for this case.
        if (from.intersectsBox(obstacle) || to.intersectsBox(obstacle)) {
          const height = rollHeight?.(mesh);
          // The whole turn is on one side of this obstacle (possibly
          // tangent). Keep the ordinary per-body no-new-collider guard.
          if (height && (height.min >= obstacle.max.y - EPS || height.max <= obstacle.min.y + EPS)) continue;
          return "unknown";
        }
        continue;
      }
      if (!potentiallyTouches(travelled, obstacle)) continue;
      const a = placedBox(mesh, old), b = placedBox(target, target.matrixWorld);
      if (!a || !b) return "unknown";
      const delta = new THREE.Vector3().setFromMatrixPosition(now).sub(new THREE.Vector3().setFromMatrixPosition(old));
      const contact = translationContact(a, b, delta);
      if (contact !== "allowed") return contact;
    }
  }
  return "allowed";
}
