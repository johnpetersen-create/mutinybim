/**
 * Which of two surfaces shows when they lie in the same plane. A depth offset here
 * only breaks that tie. It must stay smaller than the thinnest real gap, or a roof
 * loses to the insulation just under it.
 */
import * as THREE from "three";
import type { RenderGroup } from "./native-geometry";
import { CLOSEST_NEAR_M } from "./near-limit";

/**
 * A wall's face shows over a flush column, and both show over a flush floor edge, roof or
 * ceiling. The first step counts double in depth units, for two flush faces that each round the wrong way.
 * Everything shows over flush ground. A slab built to a grade is stored to a tenth of a
 * millimetre, so ground stands a few steps farther back than two faces drawn from one number need.
 */
const TIE_STEPS: Partial<Readonly<Record<RenderGroup, number>>> = { structure: 2, slab: 3, ground: 8 };

/** One step, in pixels of the surface's own slope: a graphics card rounds corners to 1/256 of a pixel. A whole pixel of a roof seen at a low angle is inches deep. */
const TIE_STEP_PX = 1 / 256;

/**
 * The steps with `drawAtTrueDepth`, which leaves only floating point's error in a corner. The
 * renderer still rounds the corners it makes itself, where the window's edge cuts a face, so a
 * step is also `STEP_BACK_M` deep. A slab's two steps, with the offset, stay under 1/16 in.
 */
const TRUE_DEPTH_STEPS: Partial<Readonly<Record<RenderGroup, number>>> = { structure: 1, slab: 2, ground: 5 };
const TRUE_DEPTH_STEP_PX = 1 / 1024, STEP_BACK_M = 0.00045;

/**
 * Chrome's software renderer rounds corners to 1/16 of a pixel. On a low roof that moves a face
 * farther than the real gap under it, so no offset can tell a flush face from a separate layer.
 * Its materials need `drawAtTrueDepth`. WebGL can report 1/16 for graphics cards too, so go by the name.
 */
export function roundsCoarsely(rendererName: string | null): boolean {
  return /swiftshader/i.test(rendererName ?? "");
}

/**
 * How far a corner is kept from the plane through the eye, for each metre it is to the side.
 * On a window 1200 pixels wide a quarter of this does, and this moves the face by about half a pixel.
 */
const OFF_EYE_PLANE = 1 / 1000;

/** The offset that sets a group's faces behind the faces flush with them. Absent: it wins every tie. */
export function tieOffset(group: RenderGroup, coarse: boolean): { readonly factor: number; readonly units: number } | undefined {
  const steps = (coarse ? TRUE_DEPTH_STEPS : TIE_STEPS)[group];
  return steps === undefined ? undefined : { factor: steps * (coarse ? TRUE_DEPTH_STEP_PX : TIE_STEP_PX), units: steps };
}

const drawnSize = new THREE.Vector2();

function readDrawnSize(renderer: THREE.WebGLRenderer): THREE.Vector2 {
  const target = renderer.getRenderTarget();
  return target ? drawnSize.set(target.width, target.height) : renderer.getDrawingBufferSize(drawnSize);
}

/**
 * Keeps a lit material's faces in their true planes on a renderer that rounds coarsely. Rounding
 * slides a corner sideways on screen and leaves its depth alone, which tilts the face. This rounds
 * the corner first, in the same way, and moves its depth along the face to match. A corner seen
 * almost edge-on isn't moved: there the smallest slide is yards deep. It also sets the group's
 * faces back a little, so flush faces keep their order.
 *
 * It keeps every corner off the plane through the eye, too. With one on it or a hair from it, that
 * renderer gives the whole face the position of a single point. Bumps are read from how the position
 * changes across the face, so a floor was black for whoever stood level with its edge.
 */
export function drawAtTrueDepth(material: THREE.MeshStandardMaterial, group: RenderGroup): void {
  const size = { value: new THREE.Vector2(1, 1) }, unproject = { value: new THREE.Matrix4() }, setBack = { value: (TRUE_DEPTH_STEPS[group] ?? 0) * STEP_BACK_M };
  const { onBeforeCompile, onBeforeRender } = material;
  const key = material.customProgramCacheKey();
  // The sun's cascades set their own hook on the material, run its class's hook first, and delete theirs when they go.
  // So this one belongs to a class of the material's own.
  const itsClass = Object.create(Object.getPrototypeOf(material) as object) as THREE.MeshStandardMaterial;
  Object.setPrototypeOf(material, itsClass);
  itsClass.onBeforeCompile = (shader, renderer) => {
    onBeforeCompile.call(material, shader, renderer);
    Object.assign(shader.uniforms, { trueSize: size, trueUnproject: unproject, trueSetBack: setBack });
    shader.vertexShader = shader.vertexShader
      .replace("void main() {", "uniform vec2 trueSize;\nuniform mat4 trueUnproject;\nuniform float trueSetBack;\nvoid main() {")
      .replace("#include <project_vertex>", `#include <project_vertex>
	vec3 faceNormal = normalize(transformedNormal);
	float least = length(mvPosition.xy) * ${OFF_EYE_PLANE}, steep = 1.0 - faceNormal.z * faceNormal.z;
	if (!isOrthographic && abs(mvPosition.z) < least && steep > 0.01) {
		// Along the face, so what lies flush with it still does.
		mvPosition.xyz += (vec3(0.0, 0.0, 1.0) - faceNormal * faceNormal.z) * (-least - mvPosition.z) / steep;
		gl_Position = projectionMatrix * mvPosition;
	}
	vec3 toEye = isOrthographic ? vec3(0.0, 0.0, 1.0) : normalize(-mvPosition.xyz);
	float facing = dot(faceNormal, toEye);
	vec4 facePlane = vec4(faceNormal, -dot(faceNormal, mvPosition.xyz)) * trueUnproject;
	float back = facing < 0.0 ? -trueSetBack : trueSetBack;
	vec2 corner = gl_Position.xy / gl_Position.w;
	// Far outside the window or behind the eye a corner is never drawn: the face is cut before it.
	if (gl_Position.w > 0.0 && max(abs(corner.x), abs(corner.y)) < 4.0) {
		vec2 rounded = floor((corner * 0.5 + 0.5) * trueSize * 16.0 + 0.5) / 16.0 / trueSize * 2.0 - 1.0;
		if (abs(facing) > 0.01) back += dot(facePlane.xy, rounded - corner) * gl_Position.w;
		gl_Position.xy = rounded * gl_Position.w;
	}
	if (abs(facePlane.z) > 1e-6) gl_Position.z -= back / facePlane.z;`);
  };
  material.customProgramCacheKey = () => `${key}:true-depth`;
  material.onBeforeRender = (renderer, scene, camera, geometry, object, drawn) => {
    onBeforeRender.call(material, renderer, scene, camera, geometry, object, drawn);
    size.value.copy(readDrawnSize(renderer));
    unproject.value.copy(camera.projectionMatrixInverse);
  };
}

/** A line covers pixels up to half a pixel off its true place, and antialiasing samples a little farther out. */
const LINE_REACH_PX = 0.75;
/** Three steps of a 24-bit depth buffer, for rounding. */
const LINE_ROUNDING = 3 / 2 ** 23;
/** Close to edge-on a plane's slope has no limit. In perspective the same pull grows with the near limit. */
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
  const max = camera instanceof THREE.PerspectiveCamera ? LINE_PULL_MAX * (camera.near / CLOSEST_NEAR_M) : LINE_PULL_MAX;
  return Math.min(max, (Number.isFinite(slope) ? slope : max) * LINE_REACH_PX + LINE_ROUNDING);
}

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
      .replace(
        "#include <project_vertex>",
        "#include <project_vertex>\n#ifdef USE_REVERSED_DEPTH_BUFFER\n\tgl_Position.z += linePull * gl_Position.w;\n#else\n\tgl_Position.z -= linePull * gl_Position.w;\n#endif",
      );
  };
  material.customProgramCacheKey = () => `${key}:on-face`;
  lines.onBeforeRender = (renderer, _scene, camera) => {
    const { x, y } = readDrawnSize(renderer);
    pull.value = linePull(plane, camera, Math.max(1, x), Math.max(1, y));
  };
}
