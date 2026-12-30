// SPDX-License-Identifier: Apache-2.0
import * as THREE from "three";
import { kernelToScene, MM } from "./coords";
import { RoundScalarCells, type RoundScalarCell } from "./round-scalar-cells";

/** Cell centres in model mm. X advances first, then Y and Z. Band zero is
 * transparent. Bands 1 to 7 select colors[0] to colors[6]. Marker strength
 * is the filled fraction of its disk. An outer marker thickens its ring
 * instead, leaving another marker at the same XY visible from above. */
export interface ScalarFieldFrame {
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  readonly x0Mm: number;
  readonly y0Mm: number;
  readonly z0Mm: number;
  readonly dxMm: number;
  readonly dyMm: number;
  readonly dzMm: number;
  readonly bands: Uint8Array;
  readonly colors: readonly string[];
  /** Optional independently sampled cylinders. Same palette and transparent zero. */
  readonly roundCells?: readonly RoundScalarCell[];
  readonly markers: readonly (({ readonly cell: number } | { readonly pointMm: readonly [number, number, number] }) &
    { readonly color: string; readonly strength: number; readonly outer?: boolean })[];
}

const VERTEX = /* glsl */ `
varying vec3 vExit, vView, vRay;
void main() {
  vExit = position + 0.5;
  vec4 p = modelViewMatrix * vec4(position, 1.);
  vView = p.xyz;
  vRay = inverse(mat3(modelViewMatrix)) * (isOrthographic ? vec3(0.,0.,-1.) : vView);
  gl_Position = projectionMatrix * p;
}`;

const FRAGMENT = /* glsl */ `
uniform highp sampler3D voxels;
uniform vec4 palette[7];
uniform vec3 pitch;
varying vec3 vExit, vView, vRay;
#if NUM_CLIPPING_PLANES > 0
  uniform vec4 clippingPlanes[NUM_CLIPPING_PLANES];
#endif

void main() {
  // Work back from the box exit to the first visible cell. Times are signed
  // distances from the exit, measured in units of the smallest cell pitch.
  vec3 size = vec3(textureSize(voxels, 0));
  vec3 exitCell = clamp(vExit, 0., 1.) * size;
  vec3 ray = vRay * size;
  float unit = min(pitch.x, min(pitch.y, pitch.z));
  float cameraDistance = length(ray * pitch) / unit;
  vec3 stepDir = ray / cameraDistance;
  vec3 forward = step(vec3(0.), stepDir);
  vec3 delta = 1. / max(abs(stepDir), vec3(1e-9));
  vec3 span = mix(size - exitCell, exitCell, forward) * delta;
  float start = -min(min(span.x, span.y), span.z);
  if (!isOrthographic) start = max(start, -cameraDistance);
  float end = 0.;
  #if NUM_CLIPPING_PLANES > 0
    vec3 viewDir = isOrthographic ? vec3(0., 0., -unit) : normalize(vView) * unit;
    for (int i = 0; i < NUM_CLIPPING_PLANES; i++) {
      vec4 plane = clippingPlanes[i];
      float d = dot(plane.xyz, vView) + plane.w;
      float slope = dot(plane.xyz, viewDir);
      if (slope > 0.) start = max(start, -d / slope);
      else if (slope < 0.) end = min(end, -d / slope);
      else if (d < 0.) discard;
    }
  #endif
  if (start >= end) discard;

  // Exact grid crossings. A masked cell never contributes colour, even
  // next to a high band. The maximum walk is nx + ny + nz crossings.
  vec3 entry = clamp(exitCell + stepDir * start, vec3(0.), size);
  vec3 cell = min(floor(entry), size - 1.);
  vec3 nextFace = start + abs(cell + forward - entry) * delta;
  vec4 accum = vec4(0.);
  int limit = int(size.x + size.y + size.z);
  for (int i = 0; i < limit; i++) {
    float t = min(end, min(nextFace.x, min(nextFace.y, nextFace.z)));
    int band = int(texelFetch(voxels, ivec3(cell), 0).r * 255. + 0.5);
    if (band > 0 && band <= 7) {
      vec4 paint = palette[band - 1];
      float alpha = 1. - exp(-paint.a * (t - start));
      accum += (1. - accum.a) * alpha * vec4(paint.rgb, 1.);
    }
    if (t >= end || accum.a > .985) break;
    vec3 crossAxis = step(nextFace, vec3(t));
    cell += crossAxis * (2. * forward - 1.);
    if (any(lessThan(cell, vec3(0.))) || any(greaterThanEqual(cell, size))) break;
    nextFace += crossAxis * delta;
    start = t;
  }
  if (accum.a <= 0.) discard;
  gl_FragColor = vec4(accum.rgb / accum.a, accum.a);
  #include <colorspace_fragment>
}`;

function markerLayer() {
  const geometry = new THREE.BufferGeometry();
  const position = new THREE.BufferAttribute(new Float32Array(32 * 3), 3);
  const paint = new THREE.BufferAttribute(new Float32Array(32 * 4), 4);
  const outer = new THREE.BufferAttribute(new Float32Array(32), 1);
  geometry.setAttribute("outerRing", outer);
  geometry.setAttribute("position", position);
  geometry.setAttribute("paint", paint);
  const diameter = { value: 22 };
  const material = new THREE.ShaderMaterial({
    transparent: true, toneMapped: false, depthTest: false, depthWrite: false, clipping: true,
    uniforms: { diameter },
    vertexShader: /* glsl */ `
      #include <clipping_planes_pars_vertex>
      uniform float diameter;
      attribute vec4 paint;
      attribute float outerRing;
      varying vec4 vPaint;
      varying float vOuter;
      void main() {
        vPaint = paint;
        vOuter = outerRing;
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.);
        gl_Position = projectionMatrix * mvPosition;
        gl_PointSize = diameter * (1. + .7 * outerRing);
        #include <clipping_planes_vertex>
      }`,
    fragmentShader: /* glsl */ `
      #include <clipping_planes_pars_fragment>
      varying vec4 vPaint;
      varying float vOuter;
      void main() {
        #include <clipping_planes_fragment>
        float r = length(2. * gl_PointCoord - 1.);
        float edge = fwidth(r) * .5;
        float alpha = 1. - smoothstep(.94-edge, .94+edge, r);
        float inner = vOuter > 0. ? .79 - .12 * vPaint.w : .64;
        float ink = smoothstep(-edge, edge, r - inner) - smoothstep(.86-edge, .86+edge, r);
        if (vOuter > 0.) alpha *= smoothstep(.6-edge, .6+edge, r);
        else if (vPaint.w > 0.) ink += 1. - smoothstep(-edge, edge, r - .53 * sqrt(vPaint.w));
        gl_FragColor = vec4(mix(vec3(.012), vPaint.rgb, ink), alpha);
        #include <colorspace_fragment>
      }`,
  });
  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  points.renderOrder = 2;
  points.onBeforeRender = renderer => { diameter.value = 22 * renderer.getPixelRatio(); };
  return { points, position, paint, outer };
}

/** Independent analysis pass in the live camera. One volume, optional round
 * cells and one marker batch. No pick records, authored geometry, or reads from the building. */
export class ScalarField {
  readonly scene = new THREE.Scene();
  private readonly palette = [.009, .025, .065, .15, .32, .7, 1.3].map(a => new THREE.Vector4(0, 0, 0, a));
  private readonly pitch = new THREE.Vector3();
  private readonly texture: THREE.Data3DTexture;
  private readonly box: THREE.Mesh<THREE.BoxGeometry, THREE.ShaderMaterial>;
  private readonly markers = markerLayer();
  private readonly round = new RoundScalarCells(this.scene);

  constructor(frame: ScalarFieldFrame) {
    const { nx, ny, nz } = frame;
    this.texture = new THREE.Data3DTexture(frame.bands, nx, ny, nz);
    this.texture.format = THREE.RedFormat;
    const material = new THREE.ShaderMaterial({
      side: THREE.BackSide, transparent: true, toneMapped: false, depthTest: false, depthWrite: false, clipping: true,
      uniforms: { voxels: { value: this.texture }, palette: { value: this.palette }, pitch: { value: this.pitch } },
      vertexShader: VERTEX, fragmentShader: FRAGMENT,
    });
    this.box = new THREE.Mesh(new THREE.BoxGeometry(), material);
    this.box.rotation.x = -Math.PI / 2;
    this.scene.add(this.box, this.markers.points);
    this.update(frame);
  }

  fits(frame: ScalarFieldFrame) {
    const { width, height, depth } = this.texture.image;
    return width === frame.nx && height === frame.ny && depth === frame.nz;
  }

  update(frame: ScalarFieldFrame) {
    const { x0Mm, y0Mm, z0Mm, nx, ny, nz, dxMm, dyMm, dzMm, colors, markers, bands } = frame;
    if (![nx, ny, nz].every(n => Number.isInteger(n) && n >= 1 && n <= 256) ||
        ![x0Mm, y0Mm, z0Mm].every(Number.isFinite) ||
        ![dxMm, dyMm, dzMm].every(d => Number.isFinite(d) && d > 0) ||
        !this.fits(frame) || bands.length !== nx * ny * nz || colors.length !== this.palette.length ||
        markers.length > this.markers.position.count || markers.some(m => !(m.strength >= 0 && m.strength <= 1) ||
          ("cell" in m ? !Number.isInteger(m.cell) || m.cell < 0 || m.cell >= bands.length
            : m.pointMm.length !== 3 || !m.pointMm.every(Number.isFinite)))) throw Error("Invalid scalar field frame.");
    this.round.update(frame.roundCells ?? [], colors);
    this.pitch.set(dxMm * MM, dyMm * MM, dzMm * MM);
    this.box.scale.set(nx, ny, nz).multiply(this.pitch);
    this.box.position.set(...kernelToScene(x0Mm + (nx - 1) * dxMm / 2, y0Mm + (ny - 1) * dyMm / 2, z0Mm + (nz - 1) * dzMm / 2));
    this.texture.image.data = bands;
    this.texture.needsUpdate = true;
    const rgb = new THREE.Color();
    this.palette.forEach((band, i) => {
      rgb.set(colors[i] ?? 0);
      band.set(rgb.r, rgb.g, rgb.b, band.w);
    });
    const { points, position, paint, outer } = this.markers;
    points.visible = markers.length > 0;
    points.geometry.setDrawRange(0, markers.length);
    markers.forEach((marker, i) => {
      const { color, strength, outer: ring } = marker;
      const cell = "cell" in marker ? marker.cell : 0;
      position.setXYZ(i, ...("pointMm" in marker ? kernelToScene(...marker.pointMm) : kernelToScene(
        x0Mm + (cell % nx) * dxMm,
        y0Mm + (Math.floor(cell / nx) % ny) * dyMm,
        z0Mm + Math.floor(cell / (nx * ny)) * dzMm,
      )));
      outer.setX(i, ring ? 1 : 0);
      rgb.set(color);
      paint.setXYZW(i, rgb.r, rgb.g, rgb.b, strength);
    });
    position.needsUpdate = paint.needsUpdate = outer.needsUpdate = true;
  }

  bounds() {
    const bounds = new THREE.Box3().setFromObject(this.box);
    const { position, points } = this.markers;
    for (let i = 0; i < points.geometry.drawRange.count; i++) bounds.expandByPoint(new THREE.Vector3().fromBufferAttribute(position, i));
    return bounds.union(this.round.bounds);
  }

  dispose() {
    this.round.dispose();
    this.texture.dispose();
    for (const mesh of [this.box, this.markers.points]) {
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
    this.scene.clear();
  }
}
