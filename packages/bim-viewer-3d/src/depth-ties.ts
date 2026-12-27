/**
 * Which of two surfaces shows when they lie in the same plane. A depth offset here
 * only breaks that tie. It must stay smaller than the thinnest real gap, or a roof
 * loses to the insulation just under it.
 */
import * as THREE from "three";
import type { RenderGroup } from "./native-geometry";

/**
 * A wall's face shows over a flush column, and both show over a flush floor edge, roof or
 * ceiling. The first step counts double, for two flush faces that each round the wrong way.
 * Everything shows over flush ground. A slab built to a grade is stored to a tenth of a
 * millimetre, so ground stands a few steps farther back than two faces drawn from one number need.
 */
const TIE_STEPS: Partial<Readonly<Record<RenderGroup, number>>> = { structure: 2, slab: 3, ground: 8 };

/**
 * One step, in pixels of the surface's own slope. A corner is rounded to a fraction of a
 * pixel: 1/256 on graphics cards, 1/16 in Chrome's software renderer. WebGL can report 1/16
 * for both, so the renderer's name has to tell them apart. A whole pixel of a roof seen at a
 * low angle is inches deep.
 */
export function tieStepPx(rendererName: string | null): number {
  return /swiftshader/i.test(rendererName ?? "") ? 1 / 32 : 1 / 128;
}

/** The offset that sets a group's faces behind the faces flush with them. Absent: it wins every tie. */
export function tieOffset(group: RenderGroup, stepPx: number): { readonly factor: number; readonly units: number } | undefined {
  const steps = TIE_STEPS[group];
  return steps === undefined ? undefined : { factor: steps * stepPx, units: steps };
}

/** A line covers pixels up to half a pixel off its true place, and antialiasing samples a little farther out. */
const LINE_REACH_PX = 0.75;
/** Three steps of a 24-bit depth buffer, for rounding. */
const LINE_ROUNDING = 3 / 2 ** 23;
/** Close to edge-on a plane's slope has no limit. */
const LINE_PULL_MAX = 1e-3;

const viewProjection = new THREE.Matrix4();
const clipPlane = new THREE.Vector4();

/**
 * How much nearer (normalized depth) the lines drawn on `plane` must be so the face under
 * them doesn't hide them. WebGL offsets the depth of faces, never of lines. A plane's slope
 * on screen is the same everywhere, so one number serves the whole drawing.
 */
export function linePull(plane: THREE.Plane, camera: THREE.Camera, widthPx: number, heightPx: number): number {
  viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).invert().transpose();
  clipPlane.set(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant).applyMatrix4(viewProjection);
  const slope = ((Math.abs(clipPlane.x) * 2) / widthPx + (Math.abs(clipPlane.y) * 2) / heightPx) / Math.abs(clipPlane.z);
  return Math.min(LINE_PULL_MAX, (Number.isFinite(slope) ? slope : LINE_PULL_MAX) * LINE_REACH_PX + LINE_ROUNDING);
}

const drawnSize = new THREE.Vector2();

/** Draws `lines` just in front of the face they lie on, in every view. */
export function drawOnFace(lines: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>, plane: THREE.Plane): void {
  const pull = { value: 0 };
  const { material } = lines;
  const compile = material.onBeforeCompile;
  const key = material.customProgramCacheKey();
  material.onBeforeCompile = (shader, renderer) => {
    compile.call(material, shader, renderer);
    shader.uniforms.linePull = pull;
    shader.vertexShader = shader.vertexShader
      .replace("void main() {", "uniform float linePull;\nvoid main() {")
      .replace("#include <project_vertex>", "#include <project_vertex>\n\tgl_Position.z -= linePull * gl_Position.w;");
  };
  material.customProgramCacheKey = () => `${key}:on-face`;
  lines.onBeforeRender = (renderer, _scene, camera) => {
    const target = renderer.getRenderTarget();
    if (target) drawnSize.set(target.width, target.height);
    else renderer.getDrawingBufferSize(drawnSize);
    pull.value = linePull(plane, camera, Math.max(1, drawnSize.x), Math.max(1, drawnSize.y));
  };
}
