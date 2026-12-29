import { z } from "zod";

/**
 * Reference cases: a calc checked against a value worked out some other way.
 *
 * A case is a small data record kept beside the calc it checks (the calc's
 * `references`): the calc id and version, the inputs, each expected output
 * with its unit and tolerance, and where the expected numbers come from. A
 * case with no source is refused when the calc is defined.
 *
 * A case shows agreement on one input, not that a calc is right everywhere.
 * Numbers from a published worked example are typed in by a person beside a
 * citation; no text is copied.
 */

/** Where a case's expected numbers come from. */
export type CalcReferenceSource =
  /** A published worked example: the document, its edition, and the page, table or example number. */
  | { readonly kind: "published"; readonly document: string; readonly edition: string; readonly locator: string }
  /** A hand calculation, shown step by step in the record. */
  | { readonly kind: "hand"; readonly steps: readonly string[] }
  /** A value from another program, named with its version. */
  | { readonly kind: "other_tool"; readonly program: string; readonly version: string; readonly note?: string };

export type CalcReferenceKind = CalcReferenceSource["kind"];

export const CALC_REFERENCE_KINDS: readonly CalcReferenceKind[] = ["published", "hand", "other_tool"];

/** One expected output: a number within `tol` (absolute, in `unit`), or a text or yes/no value matched exactly. */
export type CalcReferenceExpectation =
  | { readonly value: number; readonly unit: string | null; readonly tol: number }
  | { readonly value: string | boolean; readonly unit?: null };

export interface CalcReferenceCase {
  /** The calc it checks. */
  readonly calc: string;
  /** The calc version the case was last checked against. A new version needs the case looked at again. */
  readonly version: string;
  /** What the case is, in a few words ("12 in concrete pipe at 0.5 %"). */
  readonly label: string;
  /** The raw inputs, as a script would give them to `ctx.calc`. */
  readonly inputs: unknown;
  /** Code editions to run under, by family (`{ nec: "2023" }`), for a calc that needs one. */
  readonly editions?: Readonly<Record<string, string>>;
  /** Expected outputs by the run's value key. */
  readonly expect: Readonly<Record<string, CalcReferenceExpectation>>;
  readonly source: CalcReferenceSource;
}

/** How many reference cases a calc has, by kind of source (kinds with none are left out). */
export interface CalcReferenceSummary {
  readonly count: number;
  readonly kinds: Readonly<Partial<Record<CalcReferenceKind, number>>>;
}

const text = (max: number) => z.string().trim().min(1).max(max);

const sourceSchema: z.ZodType<CalcReferenceSource> = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("published"), document: text(300), edition: text(80), locator: text(200) }).strict(),
  z.object({ kind: z.literal("hand"), steps: z.array(text(400)).min(1).max(40) }).strict(),
  z.object({ kind: z.literal("other_tool"), program: text(120), version: text(60), note: text(300).optional() }).strict(),
]);

const expectationSchema: z.ZodType<CalcReferenceExpectation> = z.union([
  z.object({ value: z.number().finite(), unit: z.string().min(1).max(40).nullable(), tol: z.number().finite().nonnegative() }).strict(),
  z.object({ value: z.union([z.string(), z.boolean()]), unit: z.null().optional() }).strict(),
]);

/** The shape every case must have: a source of a known kind, at least one expected output, a tolerance on every number. */
export const calcReferenceCaseSchema: z.ZodType<CalcReferenceCase> = z
  .object({
    calc: text(120),
    version: text(40),
    label: text(200),
    inputs: z.unknown(),
    editions: z.record(z.string(), z.string()).optional(),
    expect: z.record(z.string().min(1), expectationSchema).refine((e) => Object.keys(e).length > 0, "expect at least one output"),
    source: sourceSchema,
  })
  .strict();

/**
 * Checks a calc's cases when it is defined: each has the shape above and
 * names this calc. A case with no source, or one for another calc, is an
 * error, so a calc never ships with a case nobody can trace.
 */
export function checkReferenceCases(calcId: string, cases: readonly unknown[]): readonly CalcReferenceCase[] {
  return cases.map((raw, at) => {
    const parsed = calcReferenceCaseSchema.safeParse(raw);
    if (!parsed.success) {
      const why = parsed.error.issues.map((i) => `${i.path.length > 0 ? i.path.join(".") : "case"}: ${i.message}`).join("; ");
      throw new Error(`[bim-calc] ${calcId}: reference case ${at + 1} is refused: ${why}`);
    }
    if (parsed.data.calc !== calcId) throw new Error(`[bim-calc] ${calcId}: reference case ${at + 1} ("${parsed.data.label}") names ${parsed.data.calc}, not this calc`);
    return parsed.data;
  });
}

/** The count and kinds of a calc's cases. */
export function referenceSummary(cases: readonly CalcReferenceCase[] | undefined): CalcReferenceSummary {
  const kinds: Partial<Record<CalcReferenceKind, number>> = {};
  for (const c of cases ?? []) kinds[c.source.kind] = (kinds[c.source.kind] ?? 0) + 1;
  return { count: cases?.length ?? 0, kinds };
}

const KIND_WORDS: Readonly<Record<CalcReferenceKind, string>> = { published: "published", hand: "hand", other_tool: "other tool" };

/** "2 (1 published, 1 hand)", or "none yet". */
export function referenceSummaryWords(summary: CalcReferenceSummary): string {
  if (summary.count === 0) return "none yet";
  const parts = CALC_REFERENCE_KINDS.filter((k) => (summary.kinds[k] ?? 0) > 0).map((k) => `${summary.kinds[k]} ${KIND_WORDS[k]}`);
  return `${summary.count} (${parts.join(", ")})`;
}

/** One output that did not match its case. */
export interface CalcReferenceMismatch {
  readonly key: string;
  readonly expected: number | string | boolean;
  readonly got: number | string | boolean | null | undefined;
  readonly unit: string | null;
  readonly why: string;
}

/** The values a run returned, as a case compares them. */
export interface ReferenceRunValue {
  readonly key: string;
  readonly value: number | string | boolean | null;
  readonly unit: string | null;
}

/** Compares a run's values with a case's expected outputs. Empty when every output agrees. */
export function compareReferenceCase(reference: CalcReferenceCase, values: readonly ReferenceRunValue[]): readonly CalcReferenceMismatch[] {
  const out: CalcReferenceMismatch[] = [];
  for (const [key, want] of Object.entries(reference.expect)) {
    const matches = values.filter((v) => v.key === key);
    const got = matches[0];
    const unit = want.unit ?? null;
    if (!got) {
      out.push({ key, expected: want.value, got: undefined, unit, why: "the run has no such value" });
      continue;
    }
    if (matches.length !== 1) {
      out.push({ key, expected: want.value, got: got.value, unit, why: "the run has multiple values for this key" });
      continue;
    }
    if ((got.unit ?? null) !== unit) {
      out.push({ key, expected: want.value, got: got.value, unit, why: `the run gives it in ${got.unit ?? "no unit"}, the case in ${unit ?? "no unit"}` });
      continue;
    }
    if (typeof want.value === "number") {
      const tol = "tol" in want ? want.tol : 0;
      if (typeof got.value !== "number" || !(Math.abs(got.value - want.value) <= tol)) out.push({ key, expected: want.value, got: got.value, unit, why: `differs by more than ${tol}` });
    } else if (got.value !== want.value) {
      out.push({ key, expected: want.value, got: got.value, unit, why: "differs" });
    }
  }
  return out;
}

/** One line per mismatch: "civil.manning_full_capacity (12 in pipe): full_capacity expected 2.519 cfs, got 2.61 (differs by more than 0.005)". */
export function referenceMismatchWords(reference: CalcReferenceCase, mismatches: readonly CalcReferenceMismatch[]): string {
  return mismatches
    .map((m) => `${reference.calc} (${reference.label}): ${m.key} expected ${String(m.expected)}${m.unit ? ` ${m.unit}` : ""}, got ${m.got === undefined ? "nothing" : String(m.got)} (${m.why})`)
    .join("\n");
}
