import { phasesWithWork } from "../cost/phase-work";
import { bidPackageProblems, bidPackageSplit, type BidPackageDef, type BidPackageLine, type BidPackageOptions, type BidPackageSplit } from "../cost/bid-packages";
import { unitSystemOf } from "../display-units";
import type { PackRefusal } from "../packs/points";
import { quantityAmountWords } from "../qto/delta";
import type { BimElement, ModelState } from "../types";
import type { CalcSheetBuildRequest, CalcSheetTemplateRow } from "./point";
import { quantityMeasureWord } from "./quantity-change";
import type { CalcSheetSpec, CalcSheetTableSection } from "./types";

/**
 * Bid package coverage as a live calculation block (#2284). The block stores
 * only the packages (each a name, a code system, code prefixes and the
 * elements taken out or put in) and the phase; each time the sheet draws or
 * prints it splits the model's takeoff again (`bidPackageSplit`, the read
 * `cost.bidPackages` gives a script). A new element, a changed code or a
 * deleted element moves the printed lines; nothing it measured is stored.
 * Quantities only: no amount prints, money stays in each party's own book.
 *
 * The kernel's own template, placed by scripts with its options
 * (`cost.bidPackagesBlock` with `documents.placeCalcBlock`), so not listed
 * in Insert › Calculation.
 */

export const BID_PACKAGES_SHEET_ID = "kernel.bid_packages";

/** One block option holds at most this many characters (block options are flat and short). */
const OPTION_MAX = 400;
/** The most packages one block holds. */
export const BID_PACKAGES_MAX = 40;
/** How many element marks a row prints before "and N more". */
const MARKS_SHOWN = 6;

const FIELDS = ["id", "label", "system", "codes", "exclude", "include", "splitRole", "allowSharedWith"] as const;
const OPTION_RE = /^package\.(\d+)\.(id|label|system|codes|exclude|include|splitRole|allowSharedWith)$/;

/** What a bid package block splits. */
export interface BidPackagesInput {
  readonly packages: readonly BidPackageDef[];
  readonly options: BidPackageOptions;
}

/**
 * A block's flat options for `input`: `package.<n>.id`, `.label`, `.system`, `.codes` (prefixes separated by
 * `;`), `.exclude` and `.include` (ids separated by `,`), then `system` and `phaseId`. Refused, in words,
 * when the packages are wrong or one value is too long for a block.
 */
export function bidPackagesSheetOptions(input: BidPackagesInput): Readonly<Record<string, string>> | PackRefusal {
  const problems = bidPackageProblems(input.packages, input.options);
  if (problems.length > 0) return { refused: `Bid packages: ${problems.join("; ")}.` };
  if (input.packages.length > BID_PACKAGES_MAX) return { refused: `A bid package block holds at most ${BID_PACKAGES_MAX} packages; this one has ${input.packages.length}. Split them over two blocks.` };
  const out: Record<string, string> = {};
  const put = (key: string, value: string) => {
    if (value.length > OPTION_MAX) throw new RangeError(`${key} is ${value.length} characters; a block option holds ${OPTION_MAX}. Use fewer codes or ids in one package, or a code prefix that covers them.`);
    out[key] = value;
  };
  try {
    if (!input.packages.length) put("packageCount", "0");
    input.packages.forEach((p, i) => {
      const n = `package.${i + 1}`;
      for (const c of p.codes ?? []) if (c.includes(";")) throw new RangeError(`package ${p.id}: a code prefix in a block can't contain ";"`);
      for (const id of [...(p.exclude ?? []), ...(p.include ?? [])]) if (id.includes(",")) throw new RangeError(`package ${p.id}: an element id in a block can't contain ","`);
      for (const peerId of p.allowSharedWith ?? []) if (peerId.includes(",")) throw new RangeError(`package ${p.id}: a shared package id in a block can't contain ","`);
      put(`${n}.id`, p.id);
      if (p.label !== undefined) put(`${n}.label`, p.label);
      if (p.system !== undefined) put(`${n}.system`, p.system);
      if (p.codes !== undefined) put(`${n}.codes`, p.codes.join(";"));
      if (p.exclude !== undefined) put(`${n}.exclude`, p.exclude.join(","));
      if (p.include !== undefined) put(`${n}.include`, p.include.join(","));
      if (p.splitRole !== undefined) put(`${n}.splitRole`, p.splitRole);
      if (p.allowSharedWith !== undefined) put(`${n}.allowSharedWith`, p.allowSharedWith.join(","));
    });
    if (input.options.system !== undefined) put("system", input.options.system);
    if (input.options.phaseId !== undefined) put("phaseId", input.options.phaseId);
  } catch (err) {
    if (err instanceof RangeError) return { refused: `Bid packages: ${err.message}.` };
    throw err;
  }
  return out;
}

const split = (v: string, sep: string) => (v === "" ? [] : v.split(sep));

/** The input back from a block's options, or the reason in words. */
export function bidPackagesInputFromOptions(options: Readonly<Record<string, unknown>> | undefined): BidPackagesInput | PackRefusal {
  const o = options ?? {};
  const rows = new Map<number, Partial<Record<(typeof FIELDS)[number], string>>>();
  const opts: { system?: string; phaseId?: string } = {};
  for (const [key, value] of Object.entries(o)) {
    if (typeof value !== "string") return { refused: `Bid package block option ${key} must be text.` };
    if (key === "packageCount" && value === "0") continue;
    if (key === "system" || key === "phaseId") {
      opts[key] = value;
      continue;
    }
    const m = OPTION_RE.exec(key);
    if (!m) return { refused: `Bid package block: unknown option ${key}.` };
    const n = Number(m[1]);
    const row = rows.get(n) ?? {};
    row[m[2] as (typeof FIELDS)[number]] = value;
    rows.set(n, row);
  }
  if (rows.size && o.packageCount === "0") return { refused: "A zero-package block cannot also list packages." };
  if (rows.size === 0 && o.packageCount !== "0") return { refused: "A bid package block names its packages (options package.1.id, package.1.system, package.1.codes, ...)." };
  const packages: BidPackageDef[] = [];
  for (let n = 1; n <= rows.size; n++) {
    const r = rows.get(n);
    if (!r) return { refused: `Bid package block: packages are numbered from 1 with no gaps; package.${n} is missing.` };
    if (r.id === undefined) return { refused: `Bid package block: package.${n} has no id.` };
    packages.push({
      id: r.id,
      ...(r.label !== undefined ? { label: r.label } : {}),
      ...(r.system !== undefined ? { system: r.system } : {}),
      ...(r.codes !== undefined ? { codes: split(r.codes, ";") } : {}),
      ...(r.exclude !== undefined ? { exclude: split(r.exclude, ",") } : {}),
      ...(r.include !== undefined ? { include: split(r.include, ",") } : {}),
      ...(r.splitRole !== undefined ? { splitRole: r.splitRole } : {}),
      ...(r.allowSharedWith !== undefined ? { allowSharedWith: split(r.allowSharedWith, ",") } : {}),
    });
  }
  const problems = bidPackageProblems(packages, opts);
  if (problems.length > 0) return { refused: `Bid packages: ${problems.join("; ")}.` };
  return { packages, options: opts };
}

type Elements = Readonly<Record<string, BimElement>>;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function markOf(elements: Elements, id: string): string {
  const el = elements[id] as (BimElement & { readonly mark?: unknown }) | undefined;
  return el && typeof el.mark === "string" && el.mark !== "" ? el.mark : id;
}

function marks(elements: Elements, ids: readonly string[]): string {
  const shown = ids.slice(0, MARKS_SHOWN).map((id) => markOf(elements, id)).join(", ");
  return ids.length > MARKS_SHOWN ? `${shown} and ${ids.length - MARKS_SHOWN} more` : shown;
}

interface Row {
  readonly label: string;
  readonly line: BidPackageLine;
  value: number;
  readonly ids: Set<string>;
}

/** Lines that differ only in size, type, stage or system print as one row per group, measure and kind of work. */
function collapse(lines: readonly BidPackageLine[]): Row[] {
  const rows = new Map<string, Row>();
  for (const l of lines) {
    const k = `${l.groupKey}\u0000${l.measure}\u0000${l.work}`;
    let row = rows.get(k);
    if (!row) {
      const what = `${l.groupLabel} — ${quantityMeasureWord(l.measure)}${l.work === "demolition" ? " (demolition)" : ""}`;
      rows.set(k, (row = { label: what, line: l, value: 0, ids: new Set() }));
    }
    row.value += l.value;
    for (const id of l.elementIds) row.ids.add(id);
  }
  return [...rows.values()];
}

function scopeWords(p: BidPackageSplit["packages"][number]): string {
  const parts: string[] = [];
  if (p.codes.length > 0) parts.push(`${p.system ?? ""} ${p.codes.map((c) => `${c}…`).join(", ")}`);
  if (p.exclude.length > 0) parts.push(`less ${p.exclude.join(", ")}`);
  if (p.include.length > 0) parts.push(`plus ${p.include.join(", ")}`);
  if (p.splitRole !== null) parts.push(`role: ${p.splitRole}`);
  if (p.allowSharedWith.length > 0) parts.push(`shared with ${p.allowSharedWith.join(", ")}`);
  if (p.unmatchedCodes.length > 0) parts.push(`no element coded ${p.unmatchedCodes.join(", ")}`);
  return parts.length > 0 ? parts.join("; ") : "nothing named";
}

/** The sheet the block draws for `input` on `model` (exported for tests and the Showcase). */
export function bidPackagesSheetSpec(model: Pick<ModelState, "elements" | "settings">, input: BidPackagesInput): CalcSheetSpec {
  const s = bidPackageSplit(model, input.packages, input.options);
  const elements = model.elements;
  const display = unitSystemOf(model) === "metric" ? "metric" : "us";
  const amount = (r: Row) => quantityAmountWords({ key: r.line.measure, kind: r.line.measureKind, unit: r.line.unit, from: "" }, r.value, display);

  const packageRows = s.packages.map((p) => [`${p.id} ${p.label === p.id ? "" : p.label}`.trim(), scopeWords(p), String(collapse(p.lines).length), String(p.elementIds.length)]);
  const lineRows = s.packages.flatMap((p) => collapse(p.lines).map((r) => [p.id, r.label, amount(r), String(r.ids.size)]));
  const gapRows = collapse(s.unassigned).map((r) => [r.label, amount(r), marks(elements, [...r.ids].sort())]);
  const uncodedGroups = collapse(s.uncoded);
  const uncodedIds = new Set(s.uncoded.flatMap((l) => l.elementIds));
  const largest = [...new Map(uncodedGroups.map((r) => [r.line.groupLabel, r.ids.size])).entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 4);
  const systems = [...new Set(s.packages.filter((p) => p.codes.length > 0 && p.system !== null).map((p) => p.system as string))];
  const named = s.namedProblems.map((n) => `${n.elementId} (${n.packageId} ${n.list}: ${n.reason === "not_in_model" ? "not in the model" : n.reason === "not_measured" ? "no work measured" : "no code of the package takes it"})`);
  const splitGroups = new Map<string, { readonly label: string; readonly ids: string[]; readonly lines: BidPackageLine[] }>();
  for (const d of s.deliberateSplits) {
    const label = d.packages.map((p) => (p.splitRole !== null ? `${p.packageId} (${p.splitRole})` : p.packageId)).join(" + ");
    let group = splitGroups.get(label);
    if (!group) splitGroups.set(label, (group = { label, ids: [], lines: [] }));
    group.ids.push(d.elementId);
    group.lines.push(...d.lines);
  }
  const splitRows = [...splitGroups.values()].map((g) => [
    g.label,
    marks(elements, g.ids),
    collapse(g.lines).map((r) => `${r.label} (${amount(r)})`).join("; "),
  ]);
  const checks: string[][] = [
    ["Lines in no package", gapRows.length === 0 ? "None" : `${gapRows.length} (listed below)`],
    ["Elements in more than one package", s.doubleAssigned.length === 0 ? "None" : s.doubleAssigned.map((d) => `${markOf(elements, d.elementId)}: ${d.packageIds.join(" + ")}`).join("; ")],
    ["Deliberate scope splits", s.deliberateSplits.length === 0 ? "None" : `${plural(s.deliberateSplits.length, "element")} (listed below)`],
    ["Packages with no lines", s.empty.length === 0 ? "None" : s.empty.join(", ")],
    [
      `Not coded in ${systems.length > 0 ? systems.join(", ") : "any package's system"}`,
      uncodedIds.size === 0 ? "None" : `${plural(uncodedIds.size, "element")} in ${plural(new Set(uncodedGroups.map((r) => r.line.groupKey)).size, "group")} (most: ${largest.map(([g, n]) => `${g} ${n}`).join(", ")})`,
    ],
    ["Elements named but not used", named.length === 0 ? "None" : named.join("; ")],
    ["Rooms and spaces left out (areas, not work)", String(s.spacesLeftOut)],
  ];
  const sections: CalcSheetTableSection[] = [
    { title: "Packages", headers: ["Package", "Scope", "Lines", "Elements"], rows: packageRows.length > 0 ? packageRows : [["No packages", "—", "0", "0"]] },
    { title: "Lines in each package", headers: ["Package", "Line", "Quantity", "Elements"], rows: lineRows.length > 0 ? lineRows : [["—", "No lines in any package", "—", "0"]] },
    { title: "Coverage check", headers: ["Check", "Result"], rows: checks },
    ...(splitRows.length > 0 ? [{ title: "Deliberate scope splits", headers: ["Packages (roles)", "Elements", "Lines"], rows: splitRows }] : []),
    { title: "Lines in no package (coded, so a gap in the split)", headers: ["Line", "Quantity", "Elements"], rows: gapRows.length > 0 ? gapRows : [["None", "—", "—"]] },
  ];
  const phaseId = input.options.phaseId;
  const phase = phaseId === undefined ? "every phase after Existing" : `${phasesWithWork(model).find((p) => p.id === phaseId)?.name ?? phaseId} alone`;
  return {
    template: BID_PACKAGES_SHEET_ID,
    title: "Bid package coverage",
    inputs: [{
      key: "gaps",
      label: "Lines in no package",
      unit: "1",
      bind: { from: "typed", value: gapRows.length },
      basis: `${s.measuredElements} elements with work (${phase}), split over ${s.packages.length} package${s.packages.length === 1 ? "" : "s"} by their codes${s.groupedBy ? ` in ${s.groupedBy}` : ""}; worked again from the model each time the sheet draws; quantities only, no amounts`,
    }],
    lookups: [],
    steps: [],
    checks: [],
    citations: [],
    sections,
    result: { key: "gaps", label: "Lines in no package" },
  };
}

export const BID_PACKAGES_SHEET: CalcSheetTemplateRow = {
  id: BID_PACKAGES_SHEET_ID,
  label: "Bid package coverage",
  discipline: "general",
  // Any element can enter or leave a package: a new one, a code changed, one deleted.
  readsWholeModel: true,
  build(model: ModelState, request: CalcSheetBuildRequest) {
    const input = bidPackagesInputFromOptions(request.options);
    if ("refused" in input) return input;
    try {
      return bidPackagesSheetSpec(model, input);
    } catch (err) {
      return { refused: err instanceof Error ? err.message : String(err) };
    }
  },
};
