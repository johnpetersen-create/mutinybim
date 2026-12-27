import * as THREE from "three";
import { EYES_OPEN } from "./walk-light";

/**
 * How light turns into the colors on the screen.
 *
 * A picture meant to look real goes through a curve made for picked colors: a
 * plain finish in daylight looks like the color someone chose, and only what
 * is brighter than white is pressed together. Every other view keeps the film
 * curve it has always had, which lightens the middle and fades strong colors.
 */
export function toneCurve(real: boolean): THREE.ToneMapping {
  return real ? THREE.NeutralToneMapping : THREE.ACESFilmicToneMapping;
}

/** Measured in a dark room: this much more light makes it as bright as under the film curve. */
const DEEP_DARK = 0.7;

/**
 * How far eyes open under a curve. The curve for picked colors takes more out
 * of the darkest tones, so eyes open further under it, but only deep in the
 * dark: any sooner and a slightly darker room would look brighter.
 */
export function openUnder(curve: THREE.ToneMapping, open: number): number {
  if (curve !== THREE.NeutralToneMapping || open <= 1) return open;
  return open * (1 + DEEP_DARK * ((open - 1) / EYES_OPEN) ** 3);
}
