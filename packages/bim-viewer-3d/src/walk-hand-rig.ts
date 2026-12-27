import * as THREE from "three";
import { fingerFrames, POSE_SIZE, thumbFrames, type HandPose } from "./walk-grip";
import { BONES, fingerBone, FINGERS, FOREARM, FOREARM_M, HAND_ZONES, handShapeWithin, PALM, THUMB, THUMB_BONE, UPPER_ARM, UPPER_ARM_M, type HandShape } from "./walk-hand-shape";

/** The colours of the hands a walker sees: their own avatar's. */
export interface HandColors {
  readonly hand: THREE.Color;
  readonly sleeve: THREE.Color;
}

/** Bones move only when a pose changes, so a frame with resting hands uploads nothing. */
class RestingSkeleton extends THREE.Skeleton {
  changed = true;
  override update(): void {
    if (!this.changed) return;
    this.changed = false;
    super.update();
  }
}

/** A wrist bends this far and no further. */
export const MAX_WRIST_BEND = THREE.MathUtils.degToRad(48);
const position = new THREE.Vector3();
const fingers = new THREE.Vector3();
const thumbward = new THREE.Vector3();
const back = new THREE.Vector3();
const along = new THREE.Vector3();
const elbow = new THREE.Vector3();
const pole = new THREE.Vector3();
const across = new THREE.Vector3();
const before = new THREE.Vector3();
const bend = new THREE.Quaternion();
const drawn = new THREE.Vector3();
const local = new THREE.Matrix4();
const triple = [new THREE.Matrix4(), new THREE.Matrix4(), new THREE.Matrix4()] as const;

/**
 * Which way a relaxed forearm points with the wrist at `at`: its elbow low and
 * out to the side, whatever the hand holds. Answers how long the forearm is.
 */
export function relaxedForearm(result: THREE.Vector3, at: THREE.Vector3, shoulder: THREE.Vector3, side: 1 | -1): number {
  result.subVectors(at, shoulder);
  const distance = Math.max(result.length(), 1e-4);
  result.divideScalar(distance);
  const forearm = Math.max(FOREARM_M, (distance * FOREARM_M) / (FOREARM_M + UPPER_ARM_M));
  const upper = Math.max(UPPER_ARM_M, distance - forearm);
  const toElbow = THREE.MathUtils.clamp((distance * distance + upper * upper - forearm * forearm) / (2 * distance), -upper, upper);
  pole.set(side * 0.85, -0.7, 0.1).addScaledVector(result, -pole.dot(result)).normalize();
  elbow.copy(shoulder).addScaledVector(result, toElbow).addScaledVector(pole, Math.sqrt(Math.max(0, upper * upper - toElbow * toElbow)));
  result.subVectors(at, elbow).normalize();
  return forearm;
}

/** The same turn and place on the other hand: mirrored across X. */
function mirror(m: THREE.Matrix4): THREE.Matrix4 {
  const e = m.elements;
  e[1] = -e[1];
  e[2] = -e[2];
  e[4] = -e[4];
  e[8] = -e[8];
  e[12] = -e[12];
  return m;
}

/** One arm's bones, posed in the camera's space. */
export class HandBones {
  readonly bones = Array.from({ length: BONES }, () => new THREE.Bone());

  /** `side` is 1 for the right hand and -1 for the left. */
  constructor(readonly side: 1 | -1) {
    for (const bone of this.bones) bone.matrixAutoUpdate = bone.matrixWorldAutoUpdate = false;
  }

  matrix(bone: number): THREE.Matrix4 {
    const found = this.bones[bone];
    if (!found) throw new Error(`A hand has no bone ${bone}`);
    return found.matrixWorld;
  }

  /**
   * Put the wrist at `at`, turned `turn`, with the fingers in `pose`. The arm
   * runs back to the shoulder: bent at the elbow when the hand is near, and
   * lengthened when it is further off than an arm reaches.
   */
  pose(at: THREE.Vector3, turn: THREE.Quaternion, pose: HandPose, shoulder: THREE.Vector3): void {
    const palm = this.matrix(PALM).makeRotationFromQuaternion(turn).setPosition(at);
    for (const [i, finger] of FINGERS.entries()) {
      fingerFrames(finger, pose, 4 * i, triple);
      this.attach(palm, fingerBone(i));
    }
    thumbFrames(pose, triple);
    this.attach(palm, THUMB_BONE);
    this.reachBack(palm, at, shoulder);
  }

  private attach(palm: THREE.Matrix4, first: number): void {
    for (const [i, frame] of triple.entries()) {
      if (this.side < 0) mirror(frame);
      this.matrix(first + i).multiplyMatrices(palm, frame);
    }
  }

  private reachBack(palm: THREE.Matrix4, at: THREE.Vector3, shoulder: THREE.Vector3): void {
    palm.extractBasis(thumbward, fingers, back);
    const forearm = relaxedForearm(along, at, shoulder, this.side);
    // A wrist only bends so far. Past that the elbow comes round instead.
    const bent = along.angleTo(fingers);
    if (bent > MAX_WRIST_BEND) along.lerp(fingers, 1 - MAX_WRIST_BEND / bent).normalize();
    elbow.copy(at).addScaledVector(along, -forearm);
    across.crossVectors(along, back);
    if (across.lengthSq() < 1e-6) across.copy(thumbward);
    this.limb(FOREARM, at, along, forearm / FOREARM_M);
    before.copy(along);
    const length = along.subVectors(elbow, shoulder).length();
    along.divideScalar(Math.max(length, 1e-4));
    // The elbow only bends. Were the upper arm rolled on its own, the sleeve would wring there.
    across.applyQuaternion(bend.setFromUnitVectors(before, along));
    this.limb(UPPER_ARM, elbow, along, length / UPPER_ARM_M);
  }

  /** A bone from its far end `at` back along `direction`, its width lying along `across`. */
  private limb(bone: number, at: THREE.Vector3, direction: THREE.Vector3, stretch: number): void {
    position.copy(across).addScaledVector(direction, -across.dot(direction)).normalize();
    pole.crossVectors(position, direction);
    this.matrix(bone).makeBasis(position, drawn.copy(direction).multiplyScalar(stretch), pole).setPosition(at);
  }

  /** Shrink everything toward the eye. The picture stays the same, and it draws in front of whatever is behind. */
  scale(x: number, y: number, z: number): void {
    local.makeScale(x, y, z);
    for (const bone of this.bones) bone.matrixWorld.premultiply(local);
  }
}

/** Both hands as one mesh and one draw. It stands in the camera's space, casts no shadow and takes no pick. It is out of sight until the hands' shape is worked out (`fill`). */
export class HandMesh {
  readonly mesh: THREE.SkinnedMesh<THREE.BufferGeometry, GloveMaterial>;
  readonly hands = [new HandBones(-1), new HandBones(1)] as const;
  private readonly skeleton: RestingSkeleton;
  private shape: HandShape | null = null;
  private zones: readonly THREE.Color[] = [];

  constructor() {
    this.mesh = new THREE.SkinnedMesh(new THREE.BufferGeometry(), new GloveMaterial());
    this.mesh.visible = false;
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = true;
    this.mesh.onBeforeRender = (renderer) => this.mesh.material.exposed(renderer.toneMappingExposure);
    this.mesh.raycast = () => {};
    this.mesh.userData.nonPickable = true;
    this.mesh.bindMode = THREE.DetachedBindMode;
    this.skeleton = new RestingSkeleton(this.hands.flatMap((hand) => hand.bones), this.bind());
    this.mesh.bind(this.skeleton, new THREE.Matrix4());
    this.fill();
  }

  /** Give the hands their shape, if it is worked out by now (`handShapeWithin`). True once they have it. */
  fill(): boolean {
    if (this.shape) return true;
    const shape = handShapeWithin(() => false);
    if (!shape) return false;
    this.shape = shape;
    const { geometry } = this.mesh;
    const count = shape.zone.length;
    const positions = new Float32Array(count * 6), normals = new Float32Array(count * 6);
    const skinIndex = new Uint16Array(count * 8), skinWeight = new Float32Array(count * 8);
    const finish = new Float32Array(count * 8), glove = new Float32Array(count * 4);
    const index = new Uint32Array(shape.index.length * 2);
    for (const [h, sign] of [-1, 1].entries()) {
      for (let i = 0; i < count * 3; i++) {
        const flip = i % 3 === 0 ? sign : 1;
        positions[h * count * 3 + i] = (shape.position[i] ?? 0) * flip;
        normals[h * count * 3 + i] = (shape.normal[i] ?? 0) * flip;
      }
      for (let i = 0; i < count * 4; i++) {
        skinIndex[h * count * 4 + i] = (shape.skinIndex[i] ?? 0) + h * BONES;
        skinWeight[h * count * 4 + i] = shape.skinWeight[i] ?? 0;
      }
      for (let i = 0; i < count; i++) {
        finish.set(FINISH[shape.zone[i] ?? 0] ?? FINISH[0], (h * count + i) * 4);
        finish[(h * count + i) * 4 + 3] = sign;
        glove.set([shape.grip[i] ?? -1, shape.joint[i] ?? -1], (h * count + i) * 2);
      }
      for (let i = 0; i < shape.index.length; i += 3) {
        const at = h * shape.index.length + i;
        index[at] = (shape.index[i] ?? 0) + h * count;
        index[at + 1] = (shape.index[i + (sign > 0 ? 1 : 2)] ?? 0) + h * count;
        index[at + 2] = (shape.index[i + (sign > 0 ? 2 : 1)] ?? 0) + h * count;
      }
    }
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
    geometry.setAttribute("skinIndex", new THREE.BufferAttribute(skinIndex, 4));
    geometry.setAttribute("skinWeight", new THREE.BufferAttribute(skinWeight, 4));
    geometry.setAttribute("color", new THREE.BufferAttribute(new Float32Array(count * 6), 3));
    geometry.setAttribute("finish", new THREE.BufferAttribute(finish, 4));
    geometry.setAttribute("glove", new THREE.BufferAttribute(glove, 2));
    geometry.setIndex(new THREE.BufferAttribute(index, 1));
    this.tint(this.zones);
    this.mesh.visible = true;
    return true;
  }

  /** The bones as the hand was drawn: fingers fanned, the arm straight back. */
  private bind(): THREE.Matrix4[] {
    const fanned = new Float32Array(POSE_SIZE);
    FINGERS.forEach((finger, i) => { fanned[4 * i] = finger.fan; });
    fanned[16] = THUMB.fan;
    fanned[17] = THUMB.forward;
    for (const hand of this.hands) hand.pose(new THREE.Vector3(), new THREE.Quaternion(), fanned, new THREE.Vector3(0, -FOREARM_M - UPPER_ARM_M, 0));
    return this.hands.flatMap((hand) => hand.bones.map((bone) => bone.matrixWorld.clone().invert()));
  }

  /** How far the left (x) and the right hand (y) are drawn in front of everything, from 0 to 1. */
  get inFront(): THREE.Vector2 {
    return this.mesh.material.inFront.value;
  }

  /** Build the shader for the lights `scene` has now, out of the way, and show the hands when it is done. */
  warm(renderer: THREE.WebGLRenderer, camera: THREE.Camera, scene: THREE.Scene, offscreen: boolean, done: () => void): void {
    const target = renderer.getRenderTarget(), buffer = offscreen ? new THREE.WebGLRenderTarget(1, 1) : null;
    this.mesh.visible = false;
    const show = () => {
      this.mesh.visible = true;
      done();
    };
    const failed = (error: unknown) => {
      // Warming is optional. Restore normal drawing even if it could not finish.
      console.warn("[Walk hands] shader warm-up failed; drawing normally", error);
      show();
    };
    try {
      if (buffer) renderer.setRenderTarget(buffer);
      void renderer.compileAsync(this.mesh, camera, scene).then(show, failed);
    } catch (error) {
      failed(error);
    } finally {
      if (buffer) renderer.setRenderTarget(target);
      buffer?.dispose();
    }
  }

  /** The bones moved: send them to the next draw. */
  moved(): void {
    this.skeleton.changed = true;
  }

  /** Colour each zone, in the order of HAND_ZONES. */
  tint(zones: readonly THREE.Color[]): void {
    this.zones = zones;
    if (!this.shape) return;
    const { zone, shade } = this.shape;
    const color = this.mesh.geometry.getAttribute("color");
    for (let i = 0; i < color.count; i++) {
      const at = i % zone.length;
      const tint = zones[zone[at] ?? 0];
      const light = shade[at] ?? 1;
      if (tint) color.setXYZ(i, tint.r * light, tint.g * light, tint.b * light);
    }
    color.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.skeleton.dispose();
  }
}

/** Fabric, the line on the shield, ink, seam, rubber, plates, trim, sleeve, the stripe down it and the lamp: the order of HAND_ZONES. */
const GLOVE = [0x363a3f, 0x20b2ba, 0x24282d, 0x1b1e22, 0x3f464e, 0x3d444d, 0xd8f44a, 0x3a4048, 0x20b2ba, 0x9fe8ff] as const;
/** How light each zone is beside an avatar's colour, so the glove keeps its seams and its darker plates in any of them. */
const SHADE = [1, 1.25, 0.42, 0.5, 0.55, 0.56, 1.15, 1, 1.15, 1.6] as const;
/** The parts that take a walker's colour. */
const ACCENTS: ReadonlySet<number> = new Set([HAND_ZONES.panel, HAND_ZONES.trim, HAND_ZONES.stripe]);
/** What each zone is like to light: how rough, which weave (0 none, 1 knit, 2 ribs, 3 twill), and how much of its colour it gives off. The last place is for the side it is on. */
const FINISH = [
  [0.82, 1, 0, 1], [0.35, 0, 0.2, 1], [0.86, 2, 0, 1], [0.7, 0, 0, 1], [0.6, 0, 0, 1], [0.34, 0, 0, 1], [0.4, 0, 0.2, 1], [0.78, 3, 0, 1], [0.5, 0, 0.12, 1], [0.3, 0, 1.4, 1],
] as const;

/** A walker's own gloves: graphite, with the accent other walkers know them by in a line on the back, the cuff's trim and a stripe down the sleeve. Teal and neon without one. */
export function gloveColors(accent?: THREE.Color): readonly THREE.Color[] {
  return GLOVE.map((hex, zone) => (accent && ACCENTS.has(zone) ? accent.clone() : new THREE.Color(hex)));
}

/** An avatar's hands, all of one colour, and its sleeve. */
export function avatarColors({ hand, sleeve }: HandColors): readonly THREE.Color[] {
  return SHADE.map((shade, zone) => (zone === HAND_ZONES.sleeve || zone === HAND_ZONES.stripe ? sleeve : hand).clone().multiplyScalar(shade));
}

/**
 * What the gloves are made of. The place lights them as it does everything in
 * it: sun, sky, lamps and shadows. The weave, the seams, the creases and the
 * grip are worked out in the hand's own drawn metres, so they stay on it as
 * the fingers bend, and fade out where they are finer than a pixel.
 */
class GloveMaterial extends THREE.MeshStandardMaterial {
  /** 1 over the exposure, for what should look the same however dark the place is. */
  private readonly steady = { value: 1 };
  /** How far each hand, the left and the right, is drawn in front of everything: 1 at rest, 0 at its true depth. */
  readonly inFront = { value: new THREE.Vector2(1, 1) };

  constructor() {
    super({ vertexColors: true, metalness: 0, fog: false });
  }

  exposed(exposure: number): void {
    this.steady.value = 1 / Math.max(exposure, 1e-3);
  }

  // On the class, as the sun's cascades put their own on the material and take it off again.
  override onBeforeCompile(shader: THREE.WebGLProgramParametersWithUniforms): void {
    shader.uniforms.steady = this.steady;
    shader.uniforms.inFront = this.inFront;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\n${GLOVE_PARS}\nattribute vec4 finish;\nattribute vec2 glove;\nuniform vec2 inFront;`)
      .replace("#include <project_vertex>", `#include <project_vertex>
	// Into the nearest twentieth of the depth there is, so a post beside a walker doesn't slice a resting hand.
	gl_Position.z = mix( gl_Position.z, 0.05 * gl_Position.z - 0.95 * gl_Position.w, finish.w < 0.0 ? inFront.x : inFront.y );
	// An arm that comes nearer than the view can see is still whole.
	gl_Position.z = max( gl_Position.z, - 0.999 * gl_Position.w );`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>
	vec3 drawnSide = vec3( finish.w, 1.0, 1.0 );
	vDrawn = position * drawnSide;
	vDrawnNormal = normal * drawnSide;
	vFinish = finish.xyz;
	vGlove = glove;`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${GLOVE_PARS}\n${GLOVE_SURFACE}`)
      // A walker's own flashlight starts among their hands and shines past them. Nothing so near burns them white.
      .replace("#include <lights_pars_begin>", THREE.ShaderChunk.lights_pars_begin.replaceAll("getDistanceAttenuation( lightDistance,", "smoothstep( 0.15, 1.2, lightDistance ) * getDistanceAttenuation( max( lightDistance, 1.2 ),"))
      // A view's crop box is for the model. The walker stands outside it sometimes, hands and all.
      .replace("#include <clipping_planes_fragment>", "")
      .replace("#include <color_fragment>", `#include <color_fragment>
	Glove glove = gloveAt( vDrawn, vDrawnNormal );
	diffuseColor.rgb *= glove.tint;`)
      .replace("#include <roughnessmap_fragment>", "float roughnessFactor = glove.roughness;")
      .replace("#include <normal_fragment_maps>", "normal = gloveNormal( normal, glove.slope );")
      .replace("#include <emissivemap_fragment>", "totalEmissiveRadiance += vColor.rgb * vFinish.z * steady;")
      .replace("#include <opaque_fragment>", `// Never a black shape: where the place hardly lights them, a soft light of their own takes over.
	float softly = 0.5 + 0.5 * dot( normal, vec3( -0.42, 0.74, 0.53 ) );
	vec3 least = ( diffuseColor.rgb + 0.004 ) * ( 0.2 + 0.6 * softly * softly ) * steady;
	outgoingLight += least * saturate( 1.0 - luminance( outgoingLight ) / max( luminance( least ), 1e-5 ) );
	#include <opaque_fragment>`);
  }

  override customProgramCacheKey(): string {
    return "walk-gloves";
  }
}

const GLOVE_PARS = /* glsl */ `
varying vec3 vDrawn;
varying vec3 vDrawnNormal;
varying vec3 vFinish;
varying vec2 vGlove;`;

const GLOVE_SURFACE = /* glsl */ `
uniform float steady;

struct Glove {
	vec3 tint;
	float roughness;
	/** How the relief rises from this pixel to the next, across and down (m). */
	vec2 slope;
};

/** 1 on a line where 'at' is 0, 'width' wide in metres, whatever 'at' counts. */
float gloveLine( float at, float width, float pixel ) {
	float across = max( length( vec2( dFdx( at ), dFdy( at ) ) ), 1e-6 );
	float away = abs( at ) / across * pixel;
	return ( 1.0 - smoothstep( width * 0.5, width * 0.5 + pixel, away ) ) * min( 1.0, width / pixel );
}

/** The height of the weave at a point of the drawn hand, from 0 to 1. */
float gloveWeave( vec3 p, vec3 n, float kind, float grip ) {
	vec3 a = abs( n );
	if ( kind > 1.5 ) {
		// Whole numbers of ribs and of twill lines go round the arm, so neither has a join.
		float round = atan( p.z * 1.3, p.x );
		return 0.5 + 0.5 * sin( kind < 2.5 ? round * 78.0 : round * 120.0 + p.y * 3600.0 );
	}
	vec2 on = a.z > a.x ? p.xy : p.zy;
	// The grip is a field of small raised cells.
	if ( grip > 0.0 ) {
		vec2 q = on / 0.0021;
		q.x += 0.5 * mod( floor( q.y ), 2.0 );
		q = fract( q ) - 0.5;
		return 1.0 - smoothstep( 0.22, 0.42, length( q ) );
	}
	// Knit: columns of small Vs.
	vec2 q = on / vec2( 0.0017, 0.0013 );
	float side = abs( fract( q.x ) - 0.5 );
	float stitch = abs( fract( q.y + side * 1.7 ) - 0.5 ) * 2.0;
	return smoothstep( 0.1, 0.75, stitch ) * smoothstep( 0.0, 0.14, side ) * ( 1.0 - smoothstep( 0.4, 0.5, side ) );
}

/** The folds of the sleeve (m): it bunches behind the cuff and in the crook of the elbow. */
float sleeveFolds( vec3 p ) {
	float round = atan( p.z, p.x ), back = - p.y;
	float cuff = ( back - 0.062 ) / 0.03, elbow = ( back - ${FOREARM_M} ) / 0.07;
	return 0.0011 * exp( - cuff * cuff ) * sin( back * 390.0 + 1.7 * sin( round + 0.6 ) + 0.8 * sin( 2.0 * round ) )
		+ 0.0015 * exp( - elbow * elbow ) * sin( back * 190.0 + 2.2 * sin( round - 0.8 ) )
		+ 0.0004 * sin( back * 47.0 + 2.0 * sin( round + 1.0 ) + round );
}

Glove gloveAt( vec3 p, vec3 n ) {
	vec3 px = dFdx( p ), py = dFdy( p );
	float pixel = max( length( px ), length( py ) );
	float kind = vFinish.y, grip = vGlove.x, joint = vGlove.y;
	Glove g = Glove( vec3( 1.0 ), vFinish.x, vec2( 0.0 ) );
	if ( kind < 0.5 ) return g;
	float near = 1.0 - ( kind > 2.5 ? smoothstep( 0.0003, 0.0006, pixel ) : smoothstep( 0.00035, 0.0009, pixel ) );
	float depth = near * ( kind > 2.5 ? 0.00008 : grip > 0.0 && kind < 1.5 ? 0.0003 : 0.00022 );
	float h = gloveWeave( p, n, kind, grip );
	g.slope = vec2( gloveWeave( p + px, n, kind, grip ), gloveWeave( p + py, n, kind, grip ) ) - h;
	g.slope *= depth;
	g.tint *= mix( 1.0, kind > 2.5 ? 0.94 + 0.12 * h : 0.78 + 0.34 * h, near );
	if ( kind > 2.5 ) {
		float fold = sleeveFolds( p );
		g.slope += vec2( sleeveFolds( p + px ), sleeveFolds( p + py ) ) - fold;
		g.tint *= 1.0 + 70.0 * fold;
	}
	if ( kind > 1.5 ) return g;

	float held = smoothstep( -0.02, 0.02, grip );
	g.tint *= mix( 1.0, 0.55, held );
	g.roughness = mix( g.roughness, 0.95, held );

	// Every line is worked out everywhere, as its width needs the pixels beside it, and then kept to its own part.
	float digit = step( 0.12, joint );
	float seams = gloveLine( grip, 0.0006, pixel );
	// Creases over each digit's two joints.
	float creases = 0.0;
	for ( int i = -1; i <= 1; i ++ ) creases = max( creases, max( gloveLine( joint - 1.0 - float( i ) * 0.085, 0.0008, pixel ), gloveLine( joint - 2.0 - float( i ) * 0.11, 0.0006, pixel ) ) );
	seams = max( seams, digit * creases * mix( 0.75, 0.4, held ) );
	// A panel line either side of the shield, from the cuff up to the knuckles.
	seams = max( seams, step( 0.0, n.z ) * step( p.y, 0.082 ) * ( 1.0 - held ) * gloveLine( abs( p.x - 0.001 ) - 0.0195 - 0.09 * p.y, 0.0006, pixel ) );
	// The palm's own folds.
	float folds = max( gloveLine( length( p.xy - vec2( -0.034, 0.03 ) ) - 0.034, 0.0008, pixel ), gloveLine( p.y - 0.07 - 0.25 * p.x, 0.0008, pixel ) );
	seams = max( seams, 0.7 * ( 1.0 - digit ) * held * folds );
	g.tint *= 1.0 - 0.62 * seams;
	return g;
}

/** Bump the surface by its relief (Mikkelsen's unparametrized surfaces). */
vec3 gloveNormal( vec3 n, vec2 slope ) {
	vec3 sx = dFdx( - vViewPosition ), sy = dFdy( - vViewPosition );
	vec3 r1 = cross( sy, n ), r2 = cross( n, sx );
	float det = dot( sx, r1 );
	return normalize( abs( det ) * n - sign( det ) * ( slope.x * r1 + slope.y * r2 ) );
}`;
