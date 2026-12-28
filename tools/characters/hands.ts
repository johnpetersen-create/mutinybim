/**
 * What somebody who walks as a figure sees of themselves: the colors of its
 * hand and its sleeve, read from its own pictures where they lie on its arm.
 */
import { createCanvas, loadImage } from "@napi-rs/canvas";
import type { SkinFile } from "@permitzip/bim-kernel";
import type { FigureHands } from "@permitzip/bim-library";

type Rgb = readonly [number, number, number];
/** Red, green and blue this close, of 255, are one thing: an arm as bare as its hand. */
const SAME = 40;
/** The part of the forearm nearest the elbow that says what the sleeve is: some are rolled up. */
const SLEEVE_TO = 0.4;

/** The middle one of each of the three, so a seam, a nail or a shadow doesn't count. */
function middle(colors: readonly Rgb[]): Rgb {
  const of = (i: 0 | 1 | 2) => colors.map((c) => c[i]).sort((a, b) => a - b)[colors.length >> 1] ?? 0;
  return [of(0), of(1), of(2)];
}
const hex = (color: Rgb) => `#${color.map((v) => v.toString(16).padStart(2, "0")).join("")}`;

async function pixelsOf(picture: Uint8Array): Promise<(u: number, v: number) => Rgb> {
  const image = await loadImage(Buffer.from(picture));
  const { width, height } = image;
  const page = createCanvas(width, height).getContext("2d");
  page.drawImage(image, 0, 0);
  const { data } = page.getImageData(0, 0, width, height);
  // Pictures run down and their coordinates up.
  const step = (share: number, count: number) => Math.min(count - 1, Math.max(0, Math.floor(share * count)));
  return (u, v) => {
    const at = 4 * (step(1 - v, height) * width + step(u, width));
    return [data[at] ?? 0, data[at + 1] ?? 0, data[at + 2] ?? 0];
  };
}

/** The hands of a figure, as a list of figures says them. `forearm` and `hand` name the bones of one arm. */
export async function handsOf(file: SkinFile, [forearm, hand]: readonly [string, string], gloves = false): Promise<FigureHands> {
  const { bones, materials } = file.info;
  const place = (name: string) => {
    const at = bones.findIndex((bone) => bone.name === name);
    if (at < 0) throw new Error(`The figure has no bone ${name}.`);
    return at;
  };
  const elbow = place(forearm), wrist = place(hand);
  // A finger's bones hang from the hand. Bones come after the one they hang from.
  const fingers = new Set<number>();
  bones.forEach((bone, i) => { if (bone.parent === wrist || fingers.has(bone.parent)) fingers.add(i); });
  const from = bones[elbow]?.at ?? [0, 0, 0], to = bones[wrist]?.at ?? [0, 0, 0];
  const along = to.map((v, a) => v - (from[a] ?? 0)), long = along.reduce((n, v) => n + v * v, 0);
  const onFingers: Rgb[] = [], onSleeve: Rgb[] = [];
  for (const { material, from: first, count } of file.pieces) {
    const picture = file.pictures[materials[material]?.picture ?? -1];
    if (!picture) continue;
    const color = await pixelsOf(picture);
    for (let t = first; t < first + count; t += 3) {
      const corners = [0, 1, 2].map((k) => file.indices[t + k] ?? 0);
      /** How much of the triangle goes with these bones. */
      const share = (among: (bone: number) => boolean) => corners.reduce((sum, i) => sum + [0, 1, 2, 3].reduce((n, b) => n + (among(file.boneIndex[4 * i + b] ?? -1) ? file.boneWeight[4 * i + b] ?? 0 : 0), 0) / 3, 0);
      const mean = (values: ArrayLike<number>, size: number, a: number) => corners.reduce((sum, i) => sum + (values[size * i + a] ?? 0) / 3, 0);
      const here = () => color(mean(file.uvs, 2, 0), mean(file.uvs, 2, 1));
      if (share((b) => fingers.has(b)) > 0.7) onFingers.push(here());
      else if (share((b) => b === elbow) > 0.7) {
        const down = along.reduce((sum, v, a) => sum + v * (mean(file.positions, 3, a) - (from[a] ?? 0)), 0) / long;
        if (down >= 0 && down < SLEEVE_TO) onSleeve.push(here());
      }
    }
  }
  if (onFingers.length === 0) throw new Error("No picture lies on the figure's fingers, so its hands have no color.");
  const skin = middle(onFingers), sleeve = middle(onSleeve);
  const bare = onSleeve.length === 0 || Math.hypot(...skin.map((v, a) => v - (sleeve[a] ?? 0))) < SAME;
  return { hand: hex(skin), ...(bare ? {} : { sleeve: hex(sleeve) }), finish: gloves ? "glove" : "skin" };
}
