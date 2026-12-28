import { createHash } from "node:crypto";
import { resolve } from "node:path";
import {
  IFC_ASPECTS, IFC_ASPECT_WORDS, IFC_ID_KINDS, compareIfcRoundTripScores, isIfcRoundTripScore, scoreIfcRoundTrip,
  type IfcRoundTripComparison, type IfcRoundTripObjectChange, type IfcRoundTripScore,
} from "@permitzip/bim-ifc";
import type { MutinyIo, Out, Parsed } from "./cli";
import { BadInput, SCORE_USAGE, readJson } from "./import-score";
import { UsageError } from "./options";

/**
 * `mutiny score round-trip <file.ifc>`: import an IFC file into a new model, export it again, and say what is left of
 * it, object by object, by GlobalId (`scoreIfcRoundTrip` in @permitzip/bim-ifc). `--against` and `mutiny score compare`
 * fail when something gets worse. Mesh files the import keeps are loaded for the export, in this process only.
 */

const NAMED = new Set(["out", "against", "export"]);
const FLAGS = new Set(["json", "no-mesh-files"]);
/** Rows a list shows before "… n more". */
const SHOWN = 15;

const ROW_WORDS: Readonly<Record<string, string>> = { ...IFC_ASPECT_WORDS, ports: "ports", grids: "grids", documents: "document links", mapConversions: "map conversions" };

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function more<T>(all: readonly T[], line: (t: T) => string, what: string): string[] {
  return [...all.slice(0, SHOWN).map(line), ...(all.length > SHOWN ? [`    … ${all.length - SHOWN} more ${what} (see --json)`] : [])];
}

/** The score as a person reads it. */
export function roundTripText(s: IfcRoundTripScore): string {
  const c = s.counts, m = c.missingBecause;
  const lines = [
    `${s.file.name}${s.file.digest ? `  ${s.file.digest.slice(0, 19)}…` : ""}`,
    `  file version            ${s.file.schema || "none stated"} -> ${s.exported.schema} (not judged)`,
    `  objects                 ${c.objects}: ${c.present} in the export, ${c.folded} folded into another object, ${c.missing} missing`,
    `    missing because       ${m.linked} stayed linked, ${m.refused} refused on landing, ${m.not_written} converted but not written, ${m.new_id} there under a new GlobalId, ${m.not_mentioned} never mentioned by the import`,
    `    class in the export   ${c.classes.same} the same, ${c.classes.more_specific} more specific, ${c.classes.different} different`,
    `    3D body               ${c.bodyLost} in the export had one and have none there`,
    `    not in the original   ${s.exported.added} objects in the export`,
    `  ids kept                ${IFC_ID_KINDS.map((k) => `${k} ${c.ids[k].kept}/${c.ids[k].inFile}`).join(", ")}`,
    `  mesh files              ${s.meshFiles.mode === "off" ? "off: nowhere to keep them, as in the hosted app" : `${s.meshFiles.loaded} loaded, ${s.meshFiles.notLoaded.length} not loaded`}`,
    `  ${"".padEnd(22)}  ${"entities in the file".padEnd(24)}  ${"objects that had any, still have all".padEnd(36)}  kept, counted on each object`,
  ];
  const row = (label: string, key: string, objects: string, items: string) => {
    const e = s.entities[key];
    lines.push(`  ${label.padEnd(22)}  ${(e ? `${e.before} -> ${e.after}` : "").padEnd(24)}  ${objects.padEnd(36)}  ${items}`.trimEnd());
  };
  for (const a of IFC_ASPECTS) {
    const t = c.aspects[a];
    row(IFC_ASPECT_WORDS[a], a, `${t.objects} -> ${t.objectsKept}`, `${t.itemsKept} of ${t.items}`);
  }
  for (const key of Object.keys(s.entities)) if (!(IFC_ASPECTS as readonly string[]).includes(key)) row(ROW_WORDS[key] ?? key, key, "", "");
  if (s.reasons.length > 0) lines.push("  missing, by reason:", ...more(s.reasons, (r) => `    ${String(r.count).padStart(5)}  ${clip(r.reason, 140)}`, "reasons"));
  const folded = new Map<string, number>();
  const changed = new Map<string, number>();
  for (const o of s.objects) {
    if (o.into) folded.set(`${o.entity} into ${o.into.entity}`, (folded.get(`${o.entity} into ${o.into.entity}`) ?? 0) + 1);
    if (o.classIs === "different") changed.set(`${o.entity} -> ${o.exportedAs}`, (changed.get(`${o.entity} -> ${o.exportedAs}`) ?? 0) + 1);
  }
  const byCount = (of: ReadonlyMap<string, number>) => more([...of].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])), ([k, n]) => `    ${String(n).padStart(5)}  ${k}`, "kinds");
  if (folded.size > 0) lines.push("  folded:", ...byCount(folded));
  if (changed.size > 0) lines.push("  class different:", ...byCount(changed));
  if (s.exported.warningCount > 0) lines.push(`  the export warns of ${s.exported.warningCount} ${s.exported.warningCount === 1 ? "thing" : "things"}:`, ...s.exported.warnings.slice(0, 5).map((w) => `    ${clip(w, 180)}`));
  for (const n of s.notes) lines.push(`  note: ${n}`);
  lines.push(`  not compared: ${s.notCompared}`);
  return lines.join("\n");
}

const changeLine = (o: IfcRoundTripObjectChange) => `  ${o.entity} ${o.globalId}${o.name ? ` "${clip(o.name, 40)}"` : ""}: ${o.change}`;

/** A comparison as a person reads it. Objects now folded are listed apart: a better import can do that. */
export function roundTripComparisonText(c: IfcRoundTripComparison): string {
  if (c.mismatch.length > 0) return c.mismatch.map((m) => `can't compare: ${m}`).join("\n");
  const lines: string[] = [];
  if (!gotWorse(c)) lines.push("nothing got worse: no number, no object and no id.");
  for (const w of c.worse) lines.push(`worse: ${w.count} ${w.before} -> ${w.after}`);
  for (const b of c.better) lines.push(`better: ${b.count} ${b.before} -> ${b.after}`);
  const folded = c.objectsWorse.filter((o) => o.nowFolded), lost = c.objectsWorse.filter((o) => !o.nowFolded);
  if (lost.length > 0) lines.push(`worse, by object (${lost.length}):`, ...more(lost, changeLine, "objects"));
  if (folded.length > 0) lines.push(`now part of another object that is in the export (${folded.length}); no loss if the import now makes them one on purpose, but their own ids and properties are gone:`, ...more(folded, changeLine, "objects"));
  if (c.idsWorse.length > 0) lines.push(`ids no longer kept (${c.idsWorse.length}):`, ...more(c.idsWorse, changeLine, "ids"));
  return lines.join("\n");
}

const gotWorse = (c: IfcRoundTripComparison): boolean => c.worse.length > 0 || c.objectsWorse.length > 0 || c.idsWorse.length > 0;

/** Compare, print, and give the exit code: 1 when anything got worse or the runs can't be compared. */
export function reportRoundTripComparison(before: IfcRoundTripScore, after: IfcRoundTripScore, text: string, body: object, out: Out): number {
  const comparison = compareIfcRoundTripScores(before, after);
  out({ ...body, comparison }, `${text}\n${roundTripComparisonText(comparison)}`);
  return gotWorse(comparison) || comparison.mismatch.length > 0 ? 1 : 0;
}

export async function runRoundTrip(io: MutinyIo, p: Parsed, out: Out): Promise<number> {
  const [, file, ...extra] = p.positional;
  if (!file || extra.length > 0 || [...p.named].some(([flag, value]) => !value || !NAMED.has(flag)) || [...p.on].some((flag) => !FLAGS.has(flag))) throw new UsageError(`Use ${SCORE_USAGE}`);
  const bytes = await io.readFileIfExists(file);
  if (!bytes) throw new BadInput(`There is no file ${file}.`);
  const against = p.named.get("against"), target = p.named.get("out"), exportTo = p.named.get("export");
  let before: IfcRoundTripScore | null = null;
  if (against) {
    const saved = await readJson(io, against);
    if (!isIfcRoundTripScore(saved)) throw new BadInput(`${against} is not a round-trip score. Give a score written by \`mutiny score round-trip --out\`.`);
    before = saved;
  }
  if (target !== undefined && exportTo !== undefined && resolve(target) === resolve(exportTo)) throw new BadInput("Give --out and --export different filenames.");
  // Refused before the work, not after it: a large file takes minutes.
  for (const path of [target, exportTo]) {
    if (path === undefined) continue;
    if (!io.writeNewFile) throw new BadInput("This host cannot write a file without replacing an existing one.");
    if (await io.readFileIfExists(path)) throw new BadInput(`${path} is already there. Choose a new filename.`);
  }
  const text = new TextDecoder().decode(bytes);
  if (!/^\s*ISO-10303-21\s*;/.test(text)) throw new BadInput(`${file} is not an IFC (STEP) file: it doesn't start with ISO-10303-21;`);
  const digest = `sha384:${createHash("sha384").update(bytes).digest("hex")}`;
  let result: ReturnType<typeof scoreIfcRoundTrip>;
  try {
    result = scoreIfcRoundTrip(text, { fileName: file.split(/[\\/]/).pop() ?? file, digest, meshFiles: !p.on.has("no-mesh-files") });
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("STEP")) throw new BadInput(`${file} can't be read: ${err.message}`);
    // The import or the export failed on this file: that is the answer, not a crash of the command.
    io.stderr(`The round trip failed on ${file}, so nothing of it would come out: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
  const { score } = result;
  const encode = (t: string) => new TextEncoder().encode(t);
  const wrote: string[] = [];
  for (const [path, body] of [[exportTo, () => result.exportedText], [target, () => `${JSON.stringify(score, null, 2)}\n`]] as const) {
    if (path === undefined) continue;
    if (!(await io.writeNewFile?.(path, encode(body())))) throw new BadInput(`${path} is already there. Choose a new filename.`);
    wrote.push(`\n  wrote ${path}`);
  }
  const shown = roundTripText(score) + wrote.join("");
  if (before) return reportRoundTripComparison(before, score, shown, score, out);
  out(score, shown);
  return 0;
}
