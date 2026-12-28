/** The scans the built-in materials wear in a Realistic view: every file is there, small, credited, and the color its material states. */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { allMaterials, parseHexColor, type MaterialDef } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "../src";
import { CURATED_VISUAL_ASSETS } from "../src/curated-visual-assets";
import { SHOWCASE_OLIVE_TREE_VISUAL } from "../src/seed/showcase-visual-assets";

installFirstPartyAddOns();

const DIR = path.join(__dirname, "../../../public/mutinybim/finishes");
const PREFIX = "/mutinybim/finishes/";
const files = readdirSync(DIR).filter((name) => name.endsWith(".webp"));
const bytes = (name: string) => readFileSync(path.join(DIR, name));
const wearing = allMaterials().filter((m) => m.textures?.scan);
const pictures = (m: MaterialDef) => [m.textures?.albedo, m.textures?.normal, m.textures?.roughness].flatMap((uri) => (uri ? [uri.replace(PREFIX, "")] : []));

it("puts scans on the finishes people see most", () => {
  expect(wearing.map((m) => m.id)).toEqual(expect.arrayContaining([
    "architecture.gypsum_partition", "architecture.wood_oak", "architecture.wood_oak_planks", "architecture.walnut_wood", "architecture.terrazzo",
    "architecture.concrete", "architecture.brick_red", "architecture.ceramic_tile", "civil.asphalt_paving",
  ]));
});

it("puts cut-outs on leaves, with a material for the trunk and for the blades on a lawn", () => {
  const by = new Map(wearing.map((m) => [m.id, m.textures]));
  for (const id of ["civil.foliage_deciduous", "civil.foliage_evergreen", "civil.foliage_shrub", "civil.foliage_palm", "civil.foliage_olive"]) expect(by.get(id)?.tufts).toBeDefined();
  for (const textures of by.values()) for (const id of [textures?.tufts?.stem, textures?.topped]) if (id !== undefined) expect(by.has(id)).toBe(true);
  expect(by.get(by.get("civil.turf_lawn")?.topped ?? "")?.tufts).toBeDefined();
});

it("puts leaves and bark on the built-in trees made as 3D files", () => {
  /** The material each of a file's own materials wears. */
  const worn = (uri: string): Record<string, string | undefined> => {
    const glb = Buffer.from(uri.slice(uri.indexOf(",") + 1), "base64");
    const { materials } = JSON.parse(glb.toString("utf8", 20, 20 + glb.readUInt32LE(12))) as { materials: { name: string; extras?: { finish?: string } }[] };
    return Object.fromEntries(materials.map((m) => [m.name, m.extras?.finish]));
  };
  const trees = CURATED_VISUAL_ASSETS.filter((a) => a.category === "vegetation").map(({ id, uri, materialIds }) => {
    const finishes = worn(uri);
    expect([id, new Set(Object.values(finishes))]).toEqual([id, new Set(materialIds)]);
    return finishes;
  });
  trees.push(worn(SHOWCASE_OLIVE_TREE_VISUAL().uri));
  expect(trees).toHaveLength(5);
  const by = new Map(wearing.map((m) => [m.id, m.textures]));
  for (const tree of trees) expect(Object.values(tree).some((id) => id !== undefined && by.get(id)?.tufts)).toBe(true);
  for (const id of trees.flatMap((tree) => Object.values(tree))) if (id !== undefined) expect([id, by.has(id)]).toEqual([id, true]);
});

it("has a color picture for each, and a normal picture unless it is cut out, with its hash in its name, and no picture nobody wears", () => {
  for (const m of wearing) expect([m.id, pictures(m).length]).toEqual([m.id, m.textures?.tufts ? 1 : m.textures?.roughness ? 3 : 2]);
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
    expect(credits).toMatch(new RegExp(`^\\| ${finish} \\| \\[.+\\]\\(https://(?:polyhaven|ambientcg)\\.com/a/`, "m"));
  }
});

/** The viewer moves a scan to the color its material states. Making it darker is safe, but making it much brighter washes out its light parts. */
it("has each scan near the color of a material that wears it, and nobody brightens one by more than a tenth", async () => {
  // Averaged as light, as the viewer does.
  const light = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const stored = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
  const nearest = new Map<string, number>(), brightened: string[] = [];
  // Leaves keep the color they grew in, which is dark enough for each plant to have its own.
  for (const m of wearing.filter(({ textures }) => !textures?.tufts)) {
    const color = pictures(m)[0]!;
    const ctx = createCanvas(256, 256).getContext("2d");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(await loadImage(bytes(color)), 0, 0, 256, 256);
    const { data } = ctx.getImageData(0, 0, 256, 256);
    const sum = [0, 0, 0];
    for (let i = 0; i < data.length; i++) if (i % 4 < 3) sum[i % 4]! += light(data[i]! / 255);
    const hex = parseHexColor(m.textures?.scanColor ?? m.color)!;
    const pairs = [hex >> 16, (hex >> 8) & 255, hex & 255].map((v, c) => ({ want: v / 255, mean: stored(sum[c]! / 256 ** 2) }));
    nearest.set(color, Math.min(nearest.get(color) ?? 1, Math.max(...pairs.map(({ want, mean }) => Math.abs(want - mean)))));
    if (pairs.some(({ want, mean }) => light(want) > light(mean) * 1.1)) brightened.push(m.id);
  }
  expect([...nearest].filter(([, off]) => off > 15 / 255)).toEqual([]);
  expect(brightened).toEqual([]);
});
