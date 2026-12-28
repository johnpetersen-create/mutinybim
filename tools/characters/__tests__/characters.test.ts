/**
 * @jest-environment node
 *
 * The converter, on a small figure and pictures made here: what it writes is
 * what MutinyBIM imports.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import * as THREE from "three";
import { readRiggedGltf } from "@permitzip/bim-geometry";
import { readSkinFile, SKIN_FILE_LIMITS, writeSkinFile } from "@permitzip/bim-kernel";
import { figureFileName, figureListSchema, PEOPLE } from "@permitzip/bim-library";
import { inflateSync } from "node:zlib";
import { readRecipe } from "../convert";
import { figureToGlb } from "../figure";
import { handsOf } from "../hands";
import { blank, covered, greenTurned, readTga, roughnessOf, shrunk, slopesAgree, writeJpeg, writePng } from "../pictures";

const gray = (side: number, at: (x: number, y: number) => readonly [number, number, number]) => {
  const picture = blank(side, side);
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) picture.data.set([...at(x, y), 255], (y * side + x) * 4);
  return picture;
};

describe("a character's pictures", () => {
  it("reads a TGA from its lowest row up, with its colors the right way round", () => {
    const file = Buffer.alloc(18 + 2 * 2 * 4);
    file[2] = 2; file.writeUInt16LE(2, 12); file.writeUInt16LE(2, 14); file[16] = 32;
    file.set([1, 2, 3, 4], 18);
    expect([...readTga(file).data.slice(8, 12)]).toEqual([3, 2, 1, 4]);
    expect(() => readTga(file.subarray(0, 30))).toThrow(/ends before/);
    file[2] = 10;
    expect(() => readTga(file)).toThrow(/uncompressed/);
  });

  it("makes what shines strongly smooth and what hardly shines rough, with cheeks at 0.55", () => {
    expect(roughnessOf(26)).toBeCloseTo(0.55);
    expect(roughnessOf(200)).toBeLessThan(0.34);
    expect(roughnessOf(200, 0.36)).toBe(0.36);
    expect(roughnessOf(0)).toBe(1);
  });

  it("covers a mark with cloth from beside it, or with the color round it, and nothing else", () => {
    const shirt = gray(100, (x, y) => (x >= 40 && x < 60 && y >= 40 && y < 60 ? [255, 0, 0] : [0, 0, 100 + (x % 2)]));
    for (const from of [[0.05, 0.05] as const, undefined]) {
      const { data } = covered(shirt, [{ at: [0.35, 0.35], size: [0.3, 0.3], from }]);
      expect(data.every((v, i) => i % 4 !== 0 || v === 0)).toBe(true);
      expect(data[(50 * 100 + 50) * 4 + 2]).toBeGreaterThanOrEqual(100);
      expect([...data.slice(0, 400)]).toEqual([...shirt.data.slice(0, 400)]);
    }
  });

  it("knows a picture of slopes that is upside down", () => {
    // The slopes of a field of round bumps.
    const slopes = gray(128, (x, y) => {
      const u = Math.sin((x + y) / 5) * 0.5, v = -Math.sin((x + y) / 5) * 0.5, l = Math.hypot(u, v, 1);
      return [Math.round((u / l + 1) * 127.5), Math.round((v / l + 1) * 127.5), Math.round((1 / l + 1) * 127.5)];
    });
    expect(slopesAgree(slopes)).toBeGreaterThan(0.9);
    expect(slopesAgree(greenTurned(slopes))).toBeLessThan(-0.9);
  });

  it("keeps the color under clear pixels, and halves a picture until it fits", () => {
    const hair = blank(8, 8);
    for (let i = 0; i < hair.data.length; i += 4) hair.data.set([90, 60, 30, 0], i);
    const png = Buffer.from(writePng(shrunk(hair, 4)));
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([4, 4]);
    const from = png.indexOf("IDAT");
    const [filter, ...pixel] = inflateSync(png.subarray(from + 4, from + 4 + png.readUInt32BE(from - 4))).subarray(0, 5);
    expect([1, 2]).toContain(filter);
    expect(pixel).toEqual([90, 60, 30, 0]);
  });
});

/** A leg of three bones, `long` units each, with a triangle that follows the knee. */
function legs(long: number) {
  const [hip, knee, foot] = ["Hip", "Knee", "Foot"].map((name) => Object.assign(new THREE.Bone(), { name }));
  if (!hip || !knee || !foot) throw new Error("three bones");
  hip.position.set(0, 2 * long, 0);
  knee.position.set(0, -long, 0);
  foot.position.set(0, -long, 0);
  hip.add(knee.add(foot));
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute([-5, long, 0, 5, long, 0, 0, 0, 0], 3));
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1], 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1], 2));
  geometry.setAttribute("skinIndex", new THREE.Uint16BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0], 4));
  geometry.setAttribute("skinWeight", new THREE.Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], 4));
  const root = new THREE.Group();
  const mesh = new THREE.SkinnedMesh(geometry, Object.assign(new THREE.MeshBasicMaterial(), { name: "x_body" }));
  root.add(hip, mesh);
  root.updateMatrixWorld(true);
  mesh.bind(new THREE.Skeleton([hip, knee, foot]));
  return root;
}

it("joins a figure, its pictures and a movement made for longer legs into a file the app imports", () => {
  const color = writeJpeg(gray(32, () => [200, 100, 50]), 90);
  const walk = legs(100);
  const bent = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.5);
  walk.animations = [new THREE.AnimationClip("take", 1, [
    new THREE.QuaternionKeyframeTrack("Knee.quaternion", [0, 1], [0, 0, 0, 1, ...bent.toArray()]),
    new THREE.VectorKeyframeTrack("Hip.position", [0, 1], [0, 200, 0, 0, 200, 80]),
  ])];
  const glb = figureToGlb(legs(50), { leg: ["Hip", "Knee", "Foot"], copyright: "The tests", clips: [{ name: "Walk", from: walk }], material: (name) => ({ name, color, roughness: color }) });
  const rig = readRiggedGltf(glb);
  expect(rig.bones.map((b) => b.name)).toEqual(expect.arrayContaining(["Hip", "Knee", "Foot"]));
  expect(rig.materials[0]).toMatchObject({ name: "x_body", metalness: 0, picture: 0 });
  // A meter tall in centimeters, so its hip is at 1000 mm, and half the ground of legs twice as long.
  expect(rig.bones.find((b) => b.name === "Hip")?.at[2]).toBeCloseTo(1000, 0);
  expect(rig.moves[0]).toMatchObject({ name: "Walk", seconds: 1 });
  expect(rig.moves[0]?.travelMm).toBeCloseTo(400, -1);
  expect(typeof writeSkinFile(rig, { title: "Legs", author: "The tests", license: "CC0-1.0" })).toBe("object");
  expect(() => figureToGlb(new THREE.Group(), { leg: [], copyright: "", clips: [], material: (name) => ({ name, color }) })).toThrow(/needs one surface/);
});

it("lists the people its recipe makes", () => {
  const recipe = readRecipe(readFileSync(path.join(__dirname, "../rocketbox.json"), "utf8"));
  expect(figureListSchema.safeParse(PEOPLE).error).toBeUndefined();
  expect(recipe.figures.map(({ id, name }) => [id, name])).toEqual(PEOPLE.figures.map(({ id, name }) => [id, name]));
  for (const { bytes, source, head } of PEOPLE.figures) {
    expect(bytes).toBeLessThan(SKIN_FILE_LIMITS.bytes / 3);
    expect([source.author, source.license, source.url, head]).toEqual([recipe.source.author, recipe.source.license, recipe.source.url, recipe.head]);
  }
  expect(() => readRecipe("{}")).toThrow(/can't be read/);
});

it("reads each person's hands and sleeves from their own pictures, as the list says them", async () => {
  const recipe = readRecipe(readFileSync(path.join(__dirname, "../rocketbox.json"), "utf8"));
  for (const { id, digest, hands } of PEOPLE.figures) {
    const file = readSkinFile(digest, new Uint8Array(readFileSync(path.join(__dirname, "../../../packages/bim-library/figures", figureFileName(digest)))));
    if (typeof file === "string") throw new Error(file);
    const gloves = recipe.figures.find((figure) => figure.id === id)?.gloves;
    expect(await handsOf(file, recipe.arm, gloves)).toEqual(hands);
    await expect(handsOf(file, ["Wing", "Claw"])).rejects.toThrow(/no bone Wing/);
  }
});
