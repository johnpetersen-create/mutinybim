import { Color } from "three";

/** Match the local gloves and other walkers' view of the same participant. */
export function walkerAccent(id: string) {
  let hue = 0;
  for (const c of id) hue = (hue * 31 + c.charCodeAt(0)) % 360;
  return new Color().setHSL(hue / 360, 0.82, 0.49);
}
