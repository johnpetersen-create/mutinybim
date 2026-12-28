/**
 * Makes MutinyBIM character files from a folder of FBX characters, TGA
 * pictures and FBX movements, such as Microsoft Rocketbox.
 *
 *   node --import tsx tools/characters/convert.ts <recipe.json> --from <folder> --to <folder>
 *
 * The recipe says which characters, how each is named, how it stands and
 * walks, and which marks in its pictures are covered. It writes a file for
 * each, named by its digest, and `figures.json`, the list a host offers them
 * from. The files are never put in this repository. See README.md.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { readRiggedGltf } from "@permitzip/bim-geometry";
import { writeSkinFile } from "@permitzip/bim-kernel";
import { FIGURE_LIST_FORMAT, figureFileName, figureListSchema, type FigureList, type OfferedFigure } from "@permitzip/bim-library";
import { FBXLoader } from "three/examples/jsm/loaders/FBXLoader.js";
import { z } from "zod";
import { figureToGlb, type FigureMaterial } from "./figure";
import { handsOf } from "./hands";
import { covered, greenTurned, readTga, roughnessPicture, shrunk, slopesAgree, writeJpeg, writePng, type Cover } from "./pictures";

const share = z.number().min(0).max(1);
const corner = z.tuple([share, share]);
const recipeSchema = z.strictObject({
  source: z.strictObject({ author: z.string(), license: z.string(), url: z.string(), copyright: z.string(), revision: z.string() }),
  /** Joints of one leg from the hip down, the head, and the bones that keep still. */
  leg: z.array(z.string()).min(2),
  head: z.string(),
  still: z.string(),
  /** The forearm and the hand on one side, whose colors whoever walks as them sees. */
  arm: z.tuple([z.string(), z.string()]),
  figures: z.array(z.strictObject({
    id: z.string(), name: z.string(),
    /** The character's folder: an FBX in Export, pictures in Textures. */
    folder: z.string(),
    motions: z.record(z.enum(["still", "walk"]), z.string()),
    /** They wear gloves. Without it their hands are bare. */
    gloves: z.boolean().optional(),
    /** Prints, labels and makers' marks to cover, by the surface they are on. */
    cover: z.record(z.string(), z.array(z.strictObject({ at: corner, size: corner, from: corner.optional() }))).optional(),
    /** Longest sides of its pictures that differ from `SIDE`, for a smaller file. */
    sides: z.partialRecord(z.enum(["color", "body", "normal", "shine", "clear"]), z.number().int().min(64).max(4096)).optional(),
  })).min(1),
});
type Recipe = z.infer<typeof recipeSchema>;

/** Sides of the pictures, by what they say. */
const SIDE = { color: 2048, body: 2048, normal: 1024, shine: 512, clear: 1024 };
const QUALITY = { color: 86, normal: 90, shine: 88 } as const;
/** Skin and the wet edge of an eye never shine like glass: less rough than this shows as white spots. */
const LEAST_ROUGHNESS = 0.36;
/** Shades of each color kept in hair: enough for strands, and a third of the file. */
const HAIR_SHADES = 64;

/** The pictures of one surface, from the files whose names have it in them. */
function pictured(name: string, files: ReadonlyMap<string, Uint8Array>, covers: readonly Cover[], side: typeof SIDE): FigureMaterial {
  const read = (kind: string) => {
    const bytes = files.get(`${name}_${kind}`);
    return bytes && readTga(bytes);
  };
  const color = read("color"), normal = read("normal"), shine = read("specular");
  if (!color) throw new Error(`There is no picture ${name}_color.`);
  const title = `${name.charAt(0).toUpperCase()}${name.slice(1)}`;
  if (name === "opacity") return { name: "Hair", clear: true, color: writePng(shrunk(color, side.clear), HAIR_SHADES) };
  const small = Math.max(color.width, color.height) === Math.min(color.width, color.height) ? 1 : 0.5;
  const upright = normal && (slopesAgree(normal) < 0 ? greenTurned(normal) : normal);
  // A color filled in leaves the bumps under it: they are the cloth's.
  const moved = covers.filter((c) => c.from);
  return {
    name: title,
    color: writeJpeg(shrunk(covered(color, covers), side.color * small), QUALITY.color),
    ...(upright ? { normal: writeJpeg(shrunk(covered(upright, moved), (name === "body" ? side.body : side.normal) * small), QUALITY.normal) } : {}),
    ...(shine ? { roughness: writeJpeg(shrunk(roughnessPicture(shine, LEAST_ROUGHNESS), side.shine), QUALITY.shine) } : {}),
  };
}

const fbx = (bytes: Uint8Array) => {
  // The loader looks for the page it is on. Pictures are read here, not by it.
  const page = globalThis as { window?: unknown; document?: unknown };
  page.window ??= globalThis;
  page.document ??= { createElementNS: () => ({ addEventListener() {}, removeEventListener() {} }) };
  return new FBXLoader().parse(Uint8Array.from(bytes).buffer, "");
};

/** One figure of the recipe as a character file, with what a list says of it. */
export async function convertFigure(recipe: Recipe, figure: Recipe["figures"][number], from: string) {
  const at = (...path: string[]) => join(from, ...path);
  const model = readdirSync(at(figure.folder, "Export")).filter((f) => f === `${basename(figure.folder)}.fbx`)[0];
  if (!model) throw new Error(`There is no ${basename(figure.folder)}.fbx in ${figure.folder}/Export.`);
  // f008_body_color.tga: whose, which surface, and what it says of it.
  const pictures = new Map(readdirSync(at(figure.folder, "Textures")).filter((f) => f.endsWith(".tga")).map((f) => [f.slice(f.indexOf("_") + 1, -4), new Uint8Array(readFileSync(at(figure.folder, "Textures", f)))]));
  const names = { still: "Idle", walk: "Walk" } as const;
  const clips = (["still", "walk"] as const).flatMap((when) => { const file = figure.motions[when]; return file ? [{ name: names[when], from: fbx(readFileSync(at(file))) }] : []; });
  const glb = figureToGlb(fbx(readFileSync(at(figure.folder, "Export", model))), {
    clips, leg: recipe.leg, still: new RegExp(recipe.still), copyright: recipe.source.copyright,
    material: (own) => { const name = own.slice(own.indexOf("_") + 1); return pictured(name, pictures, figure.cover?.[name] ?? [], { ...SIDE, ...figure.sides }); },
  });
  const { author, license, url } = recipe.source;
  const source = { title: figure.name, author, license, url };
  const file = writeSkinFile(readRiggedGltf(glb, { stand: names.still }), source);
  if (typeof file === "string") throw new Error(`${figure.name}: ${file}`);
  return { file, glb, listed: { id: figure.id, name: figure.name, digest: file.info.digest, bytes: file.bytes.length, source, motions: Object.fromEntries(clips.map(({ name }) => [name === names.still ? "still" : "walk", name])), head: recipe.head, hands: await handsOf(file, recipe.arm, figure.gloves) } };
}

export function readRecipe(text: string): Recipe {
  const read = recipeSchema.safeParse(JSON.parse(text));
  if (!read.success) throw new Error(`The recipe can't be read: ${z.prettifyError(read.error)}`);
  return read.data;
}

async function main(args: readonly string[]): Promise<void> {
  const after = (name: string) => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
  const [recipeFile] = args, from = after("--from"), to = after("--to");
  if (!recipeFile || recipeFile.startsWith("--") || !from || !to) throw new Error("Usage: node --import tsx tools/characters/convert.ts <recipe.json> --from <folder> --to <folder>");
  const recipe = readRecipe(readFileSync(recipeFile, "utf8"));
  mkdirSync(to, { recursive: true });
  const figures: OfferedFigure[] = [];
  for (const figure of recipe.figures) {
    const { file, listed } = await convertFigure(recipe, figure, from);
    writeFileSync(join(to, figureFileName(listed.digest)), file.bytes);
    console.log(`${listed.id}: ${(listed.bytes / 1e6).toFixed(2)} MB, ${file.info.triangles} triangles, ${listed.digest}`);
    figures.push(listed);
  }
  const list: FigureList = figureListSchema.parse({ format: FIGURE_LIST_FORMAT, version: 1, figures });
  writeFileSync(join(to, "figures.json"), `${JSON.stringify(list, null, 2)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  });
}
