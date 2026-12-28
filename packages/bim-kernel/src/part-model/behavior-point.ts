import { z } from "zod";
import { isRegistryIdShape } from "../ids";
import { defineExtensionPoint } from "../packs/contract";
import { activePackSet } from "../packs/scope";
import type { PackSet } from "../packs/set";
import type { PartIssue } from "../parts";
import { AVATAR_BEHAVIOR } from "./avatar";
import type { BehavingDefinition, PartBehaviorRow, PartBehaviorSubject } from "./behaviors";
import { DRIVE_BEHAVIOR, STATIONARY_DRIVE_BEHAVIOR } from "./drive";
import { LEAN_BEHAVIOR } from "./lean";
import { LOAD_BEHAVIOR } from "./load";
import { RIDES_BEHAVIOR } from "../use/ride-schema";

export const MAX_PART_BEHAVIORS = 16;

const BUILT_IN: readonly PartBehaviorRow[] = [DRIVE_BEHAVIOR, STATIONARY_DRIVE_BEHAVIOR, AVATAR_BEHAVIOR, RIDES_BEHAVIOR, LOAD_BEHAVIOR, LEAN_BEHAVIOR];

/** What part types can do (`kernel.part_behavior` v1). An add-on contributes a kind, and reads it back with `behaviorReader`. */
export const PART_BEHAVIOR_POINT = defineExtensionPoint<PartBehaviorRow>({
  id: "kernel.part_behavior",
  version: 1,
  label: "Part behaviours",
  idOf: (row) => row.kind,
  builtins: () => BUILT_IN,
});

/** Problems with part behaviour rows (pack conformance), in words. */
export function partBehaviorRowProblems(rows: readonly PartBehaviorRow[]): string[] {
  return rows.flatMap((row) => [
    ...(row.label.trim().length === 0 ? [`part behaviour ${row.kind} has no label`] : []),
    ...(typeof row.schema?.safeParse !== "function" ? [`part behaviour ${row.kind}: schema must be a Zod schema`] : []),
    ...(row.issues !== undefined && typeof row.issues !== "function" ? [`part behaviour ${row.kind}: issues must be a function`] : []),
  ]);
}

/** The kernel's own kinds are read in full here. An add-on's is read by its row (`partBehaviorIssues`), since a model can hold one whose add-on isn't on. */
export const partBehaviorsSchema = z.array(
  z.looseObject({ kind: z.string().refine(isRegistryIdShape, "a kind such as drive or avatar, or an add-on's (<pack>.<name>)") }).superRefine((stored, ctx) => {
    const parsed = BUILT_IN.find((row) => row.kind === stored.kind)?.schema.safeParse(stored);
    for (const { path, message } of parsed?.error?.issues ?? []) ctx.addIssue({ code: "custom", path: [...path], message });
  }),
).max(MAX_PART_BEHAVIORS);

const tableOf = (set: PackSet): ReadonlyMap<string, PartBehaviorRow> => new Map(set.items(PART_BEHAVIOR_POINT).map((row) => [row.kind, row]));

/** What a type's behaviours say that the part can't do, by the rows in force. */
export function partBehaviorIssues({ behaviors }: BehavingDefinition, part: PartBehaviorSubject): PartIssue[] {
  if (!behaviors?.length) return [];
  const rows = activePackSet().memo("kernel.part_behavior#table", tableOf);
  const seen = new Set<string>();
  return behaviors.flatMap((stored): readonly PartIssue[] => {
    const { kind } = stored;
    const at = (field: string) => ["behaviors", kind, field].filter(Boolean).join(".");
    if (seen.has(kind)) return [{ field: at(""), message: `The part says how it does "${kind}" twice; keep one` }];
    seen.add(kind);
    const row = rows.get(kind);
    if (!row) return [];
    const parsed = row.schema.safeParse(stored);
    if (!parsed.success) return parsed.error.issues.map(({ path, message }) => ({ field: at(path.join(".")), message: `${row.label}: ${message}` }));
    return (row.issues?.(parsed.data, part) ?? []).map(({ field, message }) => ({ field: at(field), message }));
  });
}
