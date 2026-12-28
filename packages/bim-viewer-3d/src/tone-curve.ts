import * as THREE from "three";

/**
 * How light turns into the colors on the screen.
 *
 * A picture meant to look real goes through a curve made for picked colors: a
 * plain finish looks like the color someone chose, and only what is brighter
 * than white is pressed together. Every other view keeps the film curve it has
 * always had, which lightens the middle and fades strong colors.
 */
export function toneCurve(real: boolean): THREE.ToneMapping {
  return real ? THREE.CustomToneMapping : THREE.ACESFilmicToneMapping;
}

/**
 * The curve for picked colors: Khronos' neutral one, with its first step put
 * right for a room. A surface throws back 4% of the light on it as white, over
 * its own color, and the curve takes that away. Khronos takes 4% of full
 * daylight from every pixel. Indoors that is most of a color's weakest part:
 * oak turned orange, and dark steel black. This takes 4% of the pixel's own
 * light, so in daylight little changes, and in a room a color stays itself.
 */
const NEUTRAL_STEP = "float offset = x < 0.08 ? x - 6.25 * x * x : 0.04;";
const OWN_STEP = "float offset = min( x < 0.08 ? x - 6.25 * x * x : 0.04, 0.04 * min( 1.0, max( color.r, max( color.g, color.b ) ) ) );";

function realCurve(chunk: string): string {
  const [neutral] = /vec3 NeutralToneMapping\([^]*?\n\}/.exec(chunk) ?? [];
  const empty = "vec3 CustomToneMapping( vec3 color ) { return color; }";
  if (!neutral?.includes(NEUTRAL_STEP) || !chunk.includes(empty)) throw new Error("three.js writes its tone curves differently now. Bring tone-curve.ts up to date.");
  return chunk.replace(empty, neutral.replace("NeutralToneMapping", "CustomToneMapping").replace(NEUTRAL_STEP, OWN_STEP));
}

// Three.js leaves this curve for the app to write.
THREE.ShaderChunk.tonemapping_pars_fragment = realCurve(THREE.ShaderChunk.tonemapping_pars_fragment);
