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
  /** True when the case exercises a boundary or edge of the calc's operating range (zero/min/max limit, floor clamp, cap, or failing boundary). */
  readonly edge?: boolean;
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
  /** Count of cases explicitly tagged as edge-of-range (`edge: true`). Omitted when zero. */
  readonly edges?: number;
}

/** Reference-case coverage aggregated for one calc domain. */
export interface CalcReferenceDomainCoverage {
  readonly domain: string;
  readonly totalCalcs: number;
  readonly coveredCalcs: number;
  readonly totalCases: number;
  readonly edgeCases: number;
  readonly kinds: Readonly<Partial<Record<CalcReferenceKind, number>>>;
}

/** A reference case whose checked calc version differs from the calc's registered version. */
export interface StaleCalcReferenceCase {
  readonly calc: string;
  readonly domain: string;
  readonly label: string;
  readonly caseVersion: string;
  readonly calcVersion: string;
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
    edge: z.boolean().optional(),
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

/** The count, source kinds, and optional edge-of-range count of a calc's cases. */
export function referenceSummary(cases: readonly CalcReferenceCase[] | undefined): CalcReferenceSummary {
  const kinds: Partial<Record<CalcReferenceKind, number>> = {};
  let edges = 0;
  for (const c of cases ?? []) {
    kinds[c.source.kind] = (kinds[c.source.kind] ?? 0) + 1;
    if (c.edge) edges += 1;
  }
  return edges > 0 ? { count: cases?.length ?? 0, kinds, edges } : { count: cases?.length ?? 0, kinds };
}

const KIND_WORDS: Readonly<Record<CalcReferenceKind, string>> = { published: "published", hand: "hand", other_tool: "other tool" };

/** "2 (1 published, 1 hand)", "2 (2 hand; 1 edge)", or "none yet". */
export function referenceSummaryWords(summary: CalcReferenceSummary): string {
  if (summary.count === 0) return "none yet";
  const parts = CALC_REFERENCE_KINDS.filter((k) => (summary.kinds[k] ?? 0) > 0).map((k) => `${summary.kinds[k]} ${KIND_WORDS[k]}`);
  const edgePart = summary.edges && summary.edges > 0 ? `; ${summary.edges} edge` : "";
  return `${summary.count} (${parts.join(", ")}${edgePart})`;
}

/** Aggregates reference-case coverage by domain in deterministic alphabetical order. */
export function referenceCoverageByDomain(
  calcs: readonly { readonly domain: string; readonly references?: CalcReferenceSummary }[],
): readonly CalcReferenceDomainCoverage[] {
  const byDomain = new Map<string, { totalCalcs: number; coveredCalcs: number; totalCases: number; edgeCases: number; kinds: Partial<Record<CalcReferenceKind, number>> }>();
  for (const c of calcs) {
    const row = byDomain.get(c.domain) ?? { totalCalcs: 0, coveredCalcs: 0, totalCases: 0, edgeCases: 0, kinds: {} };
    row.totalCalcs += 1;
    const count = c.references?.count ?? 0;
    if (count > 0) {
      row.coveredCalcs += 1;
      row.totalCases += count;
      row.edgeCases += c.references?.edges ?? 0;
      for (const k of CALC_REFERENCE_KINDS) {
        const n = c.references?.kinds[k] ?? 0;
        if (n > 0) row.kinds[k] = (row.kinds[k] ?? 0) + n;
      }
    }
    byDomain.set(c.domain, row);
  }
  return [...byDomain]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([domain, row]) => ({ domain, ...row }));
}

/** Compact one-line summary of reference-case coverage across domains. */
export function referenceCoverageLine(coverage: readonly CalcReferenceDomainCoverage[]): string {
  const totalCalcs = coverage.reduce((sum, r) => sum + r.totalCalcs, 0);
  const coveredCalcs = coverage.reduce((sum, r) => sum + r.coveredCalcs, 0);
  const totalCases = coverage.reduce((sum, r) => sum + r.totalCases, 0);
  const edgeCases = coverage.reduce((sum, r) => sum + r.edgeCases, 0);
  const perDomain = coverage.map((r) => `\`${r.domain}\`: ${r.coveredCalcs}/${r.totalCalcs} (${r.totalCases} case${r.totalCases === 1 ? "" : "s"}${r.edgeCases > 0 ? `, ${r.edgeCases} edge` : ""})`).join(", ");
  const caseDetail = `${totalCases} case${totalCases === 1 ? "" : "s"}${edgeCases > 0 ? `, ${edgeCases} edge-of-range` : ""}`;
  return `Reference case coverage: **${coveredCalcs}/${totalCalcs} calcs** (${caseDetail})${perDomain ? ` — ${perDomain}` : ""}.`;
}

/**
 * Finds every reference case whose `version` differs from its calc's registered
 * `version`, in deterministic order (by calc id, then case order).
 */
export function findStaleReferenceCases(
  calcs: readonly { readonly info: { readonly id: string; readonly version: string; readonly domain: string }; readonly references?: readonly CalcReferenceCase[] }[],
): readonly StaleCalcReferenceCase[] {
  const sorted = [...calcs].sort((a, b) => a.info.id.localeCompare(b.info.id));
  const stale: StaleCalcReferenceCase[] = [];
  for (const calc of sorted) {
    for (const ref of calc.references ?? []) {
      if (ref.version !== calc.info.version) {
        stale.push({
          calc: calc.info.id,
          domain: calc.info.domain,
          label: ref.label,
          caseVersion: ref.version,
          calcVersion: calc.info.version,
        });
      }
    }
  }
  return stale;
}

/** Formats human-readable warning lines for stale reference cases. Empty when all cases match. */
export function staleReferenceCaseWarnings(stale: readonly StaleCalcReferenceCase[]): readonly string[] {
  return stale.map(
    (s) => `${s.calc} (${s.label}): reference case was checked against version ${s.caseVersion}, calc is now ${s.calcVersion}; check the case again and update its version`,
  );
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
