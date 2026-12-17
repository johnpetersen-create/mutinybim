// SPDX-License-Identifier: Apache-2.0
import { KernelError, planCopyToLevels, type CopyDetached, type CopyOpenEnd, type CopyToLevels, type CopyToLevelsPlan } from "@permitzip/bim-kernel";
import { ScriptRunError, type ScriptContext } from "./context";
import { levelOf } from "./levels";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onWorking } from "./working";

/** One level to copy to: its id or name, and optionally its token in ids and marks and new ids by source id. */
export interface CopyTargetSpec {
  readonly level: string;
  /** This level's token (`2b`). Absent: `fromToken` with the source level's number swapped for this level's (`1b` on Level 1 → `2b` on Level 2). */
  readonly token?: string;
  /** New ids by source id; wins over the token. */
  readonly idMap?: Readonly<Record<string, string>>;
}

export interface CopyToLevelsSpec {
  /** Parts, run segments, run fittings and ceilings or soffits, all on one level. A tap goes with its host segment. */
  readonly ids?: readonly string[];
  /** Also copy every part, run segment, run fitting and ceiling the script reads or made whose id starts with one of these (`"sa-1b-"`). Read those kinds. */
  readonly prefixes?: readonly string[];
  /** Target levels: an id or name, or `{ level, token?, idMap? }`. */
  readonly levels: readonly (string | CopyTargetSpec)[];
  /** The source level's token in ids and marks (`1b` in `sa-1b-main`). */
  readonly fromToken?: string;
  /** `"clear"` (default): copies start without a mark. `"renumber"`: the token in each mark is replaced too (`1B-SD-1` → `2B-SD-1`). */
  readonly marks?: "clear" | "renumber";
}

export interface LevelCopyResult {
  readonly level: string;
  readonly levelName: string;
  /** New id by source id. */
  readonly ids: Readonly<Record<string, string>>;
  /** Links the originals have to elements outside the copied set; the copy's port is left open. */
  readonly openEnds: readonly CopyOpenEnd[];
  /** Hosts, mounting planes and spaces a copy can't keep (they are on the source level). */
  readonly detached: readonly CopyDetached[];
}

export interface CopyToLevelsResult {
  readonly sourceLevel: string;
  readonly sourceLevelName: string;
  readonly copies: readonly LevelCopyResult[];
  /** Elements written, over every target. */
  readonly copied: number;
  readonly openEnds: number;
}

const COPYABLE_KINDS: ReadonlySet<string> = new Set(["part", "run_segment", "run_fitting", "ceiling"]);
const COPY_OPTIONS = knownOptionKeys<CopyToLevelsSpec>({ ids: true, prefixes: true, levels: true, fromToken: true, marks: true });
const TARGET_OPTIONS = knownOptionKeys<CopyTargetSpec>({ level: true, token: true, idMap: true });

/** The last whole number in a level's name (`Level 2` → `2`, `L03` → `03`). */
function levelNumber(name: string): string | null {
  const all = name.match(/\d+/g);
  return all ? (all[all.length - 1] ?? null) : null;
}

/** `fromToken` with the source level's number swapped for the target's: `1b` on Level 1 → `3b` on Level 3. */
function derivedToken(fromToken: string, sourceName: string, targetName: string): string | null {
  const from = levelNumber(sourceName);
  const to = levelNumber(targetName);
  if (from === null || to === null) return null;
  const re = new RegExp(`(^|\\D)${from}(?=\\D|$)`);
  return re.test(fromToken) ? fromToken.replace(re, (_m, edge: string) => `${edge}${to}`) : null;
}

/**
 * Copies parts, run segments, fittings (taps hosted on copied trunks
 * included) and ceilings or soffits to one or more levels, as one edit:
 * typical floors. Heights stay level-relative, links inside the set are
 * rewired to the copies, and links leaving it come back as open ends. The
 * kernel's `copy_to_levels` refuses, in words, an id that already exists,
 * the source level as a target and a riser that crosses a floor.
 */
export function copyToLevels(ctx: ScriptContext, spec: CopyToLevelsSpec): CopyToLevelsResult {
  assertKnownOptions(spec, COPY_OPTIONS, "copyToLevels");
  const prefixes = (spec.prefixes ?? []).filter((p) => p.length > 0);
  const picked = prefixes.length === 0 ? [] : onWorking(ctx, "building.copyToLevels", (model) =>
    Object.values(model.elements)
      .filter((el) => COPYABLE_KINDS.has(el.kind) && prefixes.some((p) => el.id.startsWith(p)))
      .map((el) => el.id as string),
  );
  const ids = [...new Set([...(spec.ids ?? []), ...picked])];
  if (ids.length === 0) {
    throw new ScriptRunError(prefixes.length > 0
      ? `building.copyToLevels found nothing to copy starting with ${prefixes.map((p) => `"${p}"`).join(", ")}. Read the kinds to copy (reads.kinds: ["part", "run_segment", "run_fitting", "ceiling"]) or give ids.`
      : "building.copyToLevels needs ids or prefixes: the parts, runs, fittings and ceilings to copy.");
  }
  if (!Array.isArray(spec.levels) || spec.levels.length === 0) throw new ScriptRunError("building.copyToLevels needs levels: the level ids or names to copy to.");
  const firstId = ids[0] as string;
  const source = onWorking(ctx, "building.copyToLevels", (model) => {
    const el = model.elements[firstId];
    const levelId = el && "levelId" in el && typeof el.levelId === "string" ? el.levelId : null;
    const level = levelId ? model.elements[levelId] : undefined;
    return level?.kind === "level" ? { id: level.id, name: level.name } : null;
  });
  const targets: CopyToLevels["targets"] = spec.levels.map((entry, i) => {
    const t: CopyTargetSpec = typeof entry === "string" ? { level: entry } : entry;
    if (typeof entry !== "string") assertKnownOptions(entry, TARGET_OPTIONS, `copyToLevels levels[${i}]`);
    const levelId = levelOf(ctx, t.level, "Target level");
    const name = onWorking(ctx, "building.copyToLevels", (model) => {
      const level = model.elements[levelId];
      return level?.kind === "level" ? level.name : levelId;
    });
    const token = t.token ?? (spec.fromToken && source ? derivedToken(spec.fromToken, source.name, name) : null);
    if (spec.fromToken && !token && !t.idMap) {
      throw new ScriptRunError(`Can't work out ${name}'s token from "${spec.fromToken}" on ${source?.name ?? "the source level"}: give levels[${i}] as { level: "${t.level}", token: "…" } or an idMap.`);
    }
    return { levelId, ...(token ? { token } : {}), ...(t.idMap ? { idMap: { ...t.idMap } } : {}) };
  });
  const command: CopyToLevels = {
    type: "copy_to_levels",
    ids,
    targets,
    ...(spec.fromToken ? { fromToken: spec.fromToken } : {}),
    ...(spec.marks ? { marks: spec.marks } : {}),
  };
  // Plan on the model as it is now (the same rules the edit applies); a refusal is left to the edit, which says it in the kernel's words.
  let plan: CopyToLevelsPlan | null = null;
  try {
    plan = onWorking(ctx, "building.copyToLevels", (model) => planCopyToLevels(model, command));
  } catch (err) {
    if (!(err instanceof KernelError)) throw err;
  }
  ctx.edit(command);
  if (!plan) throw new ScriptRunError("building.copyToLevels couldn't plan the copy it applied; run the script again.");
  const copies = plan.copies.map((c) => ({ level: c.levelId, levelName: c.levelName, ids: c.ids, openEnds: c.openEnds, detached: c.detached }));
  return {
    sourceLevel: plan.sourceLevelId,
    sourceLevelName: plan.sourceLevelName,
    copies,
    copied: plan.records.length,
    openEnds: copies.reduce((n, c) => n + c.openEnds.length, 0),
  };
}
