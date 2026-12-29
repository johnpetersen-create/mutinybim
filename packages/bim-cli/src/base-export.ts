import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { IfcBaseRefusal, StepPatchError, exportIfcOntoBase, type BasePlacement } from "@permitzip/bim-ifc";
import type { ModelState } from "@permitzip/bim-kernel";
import type { MutinyIo, Out, Parsed } from "./cli";

/** `mutiny export ifc --base`: write a model back onto the IFC file it was imported from. */

export class BaseExportUsage extends Error {}
export class BaseExportRefusal extends Error {}

/** Objects a refusal names on screen; `--json` isn't read when a command fails, so the rest are counted. */
const SHOWN = 50;

function placementOf(text: string | undefined): BasePlacement | undefined {
  if (text === undefined) return undefined;
  const parts = text.split(",").map((v) => (v.trim() === "" ? NaN : Number(v)));
  const [x = NaN, y = NaN, z = NaN, rotationDeg = NaN] = parts;
  if (parts.length !== 4 || !parts.every(Number.isFinite)) throw new BaseExportUsage("--base-placement takes four numbers: x,y,z in metres, then degrees (12.5,-3,0,30).");
  // The app stores the link's place in metres and turns it into millimetres the same way.
  return { dx: x * 1000, dy: y * 1000, dz: z * 1000, rotationDeg };
}

/** Do something with the file at `path`; what the system says against it becomes one plain line. */
async function onFile<T>(path: string, act: () => Promise<T>): Promise<T> {
  try {
    return await act();
  } catch (error) {
    const code: unknown = typeof error === "object" && error !== null ? Reflect.get(error, "code") : undefined;
    if (typeof code !== "string") throw error;
    throw new BaseExportRefusal(`${path} can't be used (${code}).`);
  }
}

/** The bytes at `path`, or null when nothing is there. A folder is refused: it is there, and can't be read. */
async function bytesAt(io: MutinyIo, path: string): Promise<Uint8Array | null> {
  const bytes = await onFile(path, () => io.readFileIfExists(path));
  const there = bytes !== null || (await io.sameFile?.(path, path).catch(() => false));
  if (bytes === null && (there || /[\\/]$/.test(path))) throw new BaseExportRefusal(`${path} is a folder. Give the name of a file.`);
  return bytes;
}

export async function exportOntoBase(io: MutinyIo, p: Parsed, out: Out, readModel: () => ModelState | Promise<ModelState>): Promise<number> {
  const [, file] = p.positional;
  const basePath = p.named.get("base");
  const target = p.named.get("out");
  if (!basePath || !target) throw new BaseExportUsage("mutiny export ifc <file> --base <original.ifc> --out <new.ifc> [--base-placement x,y,z,degrees] [--keep-original]");
  const fixed = ["schema", "name", "time"].filter((flag) => p.named.has(flag));
  if (fixed.length > 0) throw new BaseExportUsage(`With --base the original file decides its ${fixed.join(" and ")}. Leave out ${fixed.map((flag) => `--${flag}`).join(" and ")}.`);
  const placement = placementOf(p.named.get("base-placement"));
  const base = await bytesAt(io, basePath);
  if (!base) throw new BaseExportRefusal(`There is no file at ${basePath}.`);
  if (file) await bytesAt(io, file);
  // Both are there now, so they can be told from the output.
  const model = await readModel();
  for (const source of [basePath, ...(file ? [file] : [])]) {
    if (resolve(source) === resolve(target) || (await onFile(target, async () => io.sameFile?.(source, target)))) throw new BaseExportRefusal(`The IFC output would replace ${source === basePath ? "the original IFC file" : "the input model"}. Choose another filename.`);
  }
  await bytesAt(io, target);
  let result: ReturnType<typeof exportIfcOntoBase>;
  try {
    result = exportIfcOntoBase({ model, base, ...(placement ? { placement } : {}), ...(p.on.has("keep-original") ? { keepOriginal: true } : {}) });
  } catch (error) {
    if (error instanceof StepPatchError) throw new BaseExportRefusal(error.message);
    if (!(error instanceof IfcBaseRefusal)) throw error;
    const named = error.objects.slice(0, SHOWN).map((o) => `  ${o.object}: ${o.why}`);
    const more = error.objects.length - named.length;
    throw new BaseExportRefusal([error.message, ...named, ...(more > 0 ? [`  and ${more} more`] : [])].join("\n"));
  }
  const { bytes, report } = result;
  await onFile(target, () => io.writeFile(target, bytes));
  const sha384 = `sha384:${createHash("sha384").update(base).digest("hex")}`;
  out(
    { status: "written", file: target, bytes: bytes.length, base: { file: basePath, digest: sha384 }, report },
    [
      report.moved.length === 0 ? `Wrote ${target}: nothing moved, so it is the original file, byte for byte.` : `Wrote ${target}: the original file with ${report.moved.length} moved (${report.changedRecords} of its records changed, ${report.addedRecords} added).`,
      `  ${report.unchanged} converted objects are as they were imported. ${report.linked} linked objects were taken from the original as they are, so ${report.sameFile ? "" : "a change made to them in that file, or "}an object that was converted then and deleted since${report.sameFile ? "" : ","} can't be seen.`,
      `  Original: ${sha384}${report.sameFile ? " (the file that was imported)" : ""}`,
      ...report.warnings.map((w) => `  ${w}`),
    ].join("\n"),
  );
  return 0;
}
