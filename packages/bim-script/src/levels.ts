import type { Level } from "@permitzip/bim-kernel";
import { ScriptRunError, type ScriptContext } from "./context";
import { ScriptReadError } from "./slice";
import { onWorkingIfAny } from "./working";

/**
 * A kit helper's level argument as the level's id. Kernel commands take a
 * level's id; the kit also takes the name of exactly one level the script
 * read (`reads.levels`), so "Level 2" works as well as its id. Anything else
 * is refused in words with the levels there are, and so is a level left out
 * (plain JavaScript or a cast can miss it). A name or id in a script that
 * didn't read the levels, and anything in a context with no run behind it (a
 * test's recorder), is passed on unchanged: the kernel decides it.
 */
export function levelOf(ctx: ScriptContext, given: string, what = "The level"): string {
  if (!onWorkingIfAny(ctx, () => true)) return given;
  if (typeof given !== "string") throw new ScriptRunError(notALevelArgument(ctx, given, what));
  const direct = ctx.model.find(given);
  if (direct) {
    if (direct.kind === "level") return given;
    throw new ScriptRunError(`${what} "${given}" is a ${direct.kind}, not a level. A level argument is the level's id, or the name of exactly one level.`);
  }
  let levels: Level[];
  try {
    levels = ctx.model.levels().filter((l): l is Level => l.kind === "level");
  } catch (err) {
    if (err instanceof ScriptReadError) return given;
    throw err;
  }
  const want = given.trim().toLowerCase();
  const named = levels.filter((l) => l.name.trim().toLowerCase() === want);
  const [only] = named;
  if (named.length === 1 && only) return only.id;
  if (named.length > 1) throw new ScriptRunError(`${named.length} levels are named "${given}" (${named.map((l) => l.id).join(", ")}). Give the level's id.`);
  throw new ScriptRunError(`${what} "${given}" isn't a level here. A level argument is the level's id, or the name of exactly one level. The levels: ${levelList(levels)}.`);
}

/** Why a level that isn't text can't be used, with the levels there are when the script read them. */
function notALevelArgument(ctx: ScriptContext, given: unknown, what: string): string {
  const problem = given === undefined || given === null ? "is missing" : `is ${typeof given === "object" ? "an object" : `a ${typeof given}`}, not text`;
  const rule = `${what} ${problem}. A level argument is the level's id, or the name of exactly one level.`;
  try {
    return `${rule} The levels: ${levelList(ctx.model.levels().filter((l): l is Level => l.kind === "level"))}.`;
  } catch (err) {
    if (err instanceof ScriptReadError) return rule;
    throw err;
  }
}

/**
 * The level `building.level` would make, if the model already has it: the one
 * level with this name (case and spaces aside, as `levelOf` matches names) at
 * this elevation (within 1 mm), and this id when one is given. A new model
 * starts with "Level 1", so a script that makes "Level 1" at 0 uses it rather
 * than being refused for a second one. Null when the script didn't read the
 * levels, or no level matches: `building.level` then makes it, and the kernel
 * refuses a name that's taken at another elevation, as before.
 */
export function existingLevel(ctx: ScriptContext, name: string, elevationMm: number, id?: string): string | null {
  if (!onWorkingIfAny(ctx, () => true)) return null;
  let levels: Level[];
  try {
    levels = ctx.model.levels().filter((l): l is Level => l.kind === "level");
  } catch (err) {
    if (err instanceof ScriptReadError) return null;
    throw err;
  }
  const want = name.trim().toLowerCase();
  const same = levels.filter((l) => l.name.trim().toLowerCase() === want && Math.abs(l.elevationMm - elevationMm) < 1 && (id === undefined || l.id === id));
  const [only] = same;
  return same.length === 1 && only ? only.id : null;
}

function levelList(levels: readonly Level[]): string {
  if (levels.length === 0) return "none yet (make one with building.level)";
  const shown = levels.slice(0, 12).map((l) => `${l.id} ("${l.name}")`);
  return levels.length > shown.length ? `${shown.join(", ")} and ${levels.length - shown.length} more` : shown.join(", ");
}
