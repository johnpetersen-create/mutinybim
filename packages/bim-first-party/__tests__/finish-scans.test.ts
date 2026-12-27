/** The scans the built-in materials wear in a Realistic view: every file is there, small, credited, and the color its material states. */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { allMaterials, parseHexColor, type MaterialDef } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "../src";

installFirstPartyAddOns();

const DIR = path.join(__dirname, "../../../public/mutinybim/finishes");
const PREFIX = "/mutinybim/finishes/";
const files = readdirSync(DIR).filter((name) => name.endsWith(".webp"));
const bytes = (name: string) => readFileSync(path.join(DIR, name));
const wearing = allMaterials().filter((m) => m.textures?.scan);
const pictures = (m: MaterialDef) => [m.textures?.albedo, m.textures?.normal, m.textures?.roughness].map((uri) => (uri ?? "").replace(PREFIX, ""));

it("puts scans on the finishes people see most", () => {
  expect(wearing.map((m) => m.id)).toEqual(expect.arrayContaining([
    "architecture.gypsum_partition", "architecture.wood_oak", "architecture.walnut_wood", "architecture.terrazzo",
    "architecture.concrete", "architecture.brick_red", "architecture.ceramic_tile", "civil.asphalt_paving",
  ]));
});

it("has a color, normal and roughness picture for each, with its hash in its name, and no picture nobody wears", () => {
  expect([...new Set(wearing.flatMap(pictures))].sort()).toEqual([...files].sort());
  for (const name of files) expect(name.split(".")[1]).toBe(createHash("sha256").update(bytes(name)).digest("hex").slice(0, 10));
});

it("stays under 4 MB, each at most 1024 px", async () => {
  expect(files.reduce((sum, name) => sum + bytes(name).length, 0)).toBeLessThanOrEqual(4 * 1024 * 1024);
  for (const name of files) expect((await loadImage(bytes(name))).width).toBeLessThanOrEqual(1024);
});

it("says who made each one", () => {
  const credits = readFileSync(path.join(DIR, "README.md"), "utf8");
  for (const finish of new Set(files.map((name) => name.replace(/-(?:color|normal|roughness)\..*/, "")))) {
    expect(credits).toMatch(new RegExp(`^\\| ${finish} \\| \\[.+\\]\\(https://polyhaven\\.com/a/`, "m"));
  }
});

/** The viewer moves a scan to the color its material states. Making it darker is safe, but making it much brighter washes out its light parts. */
it("has each scan near the color of a material that wears it, and nobody brightens one by more than a tenth", async () => {
  // Averaged as light, as the viewer does.
  const light = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const stored = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
  const nearest = new Map<string, number>(), brightened: string[] = [];
  for (const m of wearing) {
    const color = pictures(m)[0]!;
    const ctx = createCanvas(256, 256).getContext("2d");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(await loadImage(bytes(color)), 0, 0, 256, 256);
    const { data } = ctx.getImageData(0, 0, 256, 256);
    const sum = [0, 0, 0];
    for (let i = 0; i < data.length; i++) if (i % 4 < 3) sum[i % 4]! += light(data[i]! / 255);
    const hex = parseHexColor(m.color)!;
    const pairs = [hex >> 16, (hex >> 8) & 255, hex & 255].map((v, c) => ({ want: v / 255, mean: stored(sum[c]! / 256 ** 2) }));
    nearest.set(color, Math.min(nearest.get(color) ?? 1, Math.max(...pairs.map(({ want, mean }) => Math.abs(want - mean)))));
    if (pairs.some(({ want, mean }) => light(want) > light(mean) * 1.1)) brightened.push(m.id);
  }
  expect([...nearest].filter(([, off]) => off > 15 / 255)).toEqual([]);
  expect(brightened).toEqual([]);
});
