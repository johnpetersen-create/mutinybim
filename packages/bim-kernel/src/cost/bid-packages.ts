import { resolveClassification } from "../classification/resolve";
import { activePackSet } from "../packs/scope";
import { takeoffElementLines } from "../qto/takeoff";
import { elementValues, isLiveElement } from "../store";
import type { MeasureKind } from "../qto/types";
import type { BimElement, ModelState } from "../types";
import { phaseWorkScope } from "./phase-work";
import { isSpaceLine } from "./price";

/**
 * Bid packages by trade (#2284, first slice). A package is a named scope over
 * classification codes: code prefixes in one code system, with elements taken
 * out or put in by id. The split reads the model's takeoff, the same measured
 * lines a price book multiplies, and tells which package each line lands in,
 * which lines land in none, which elements land in more than one, and which
 * packages have nothing in them. Packages are inputs: nothing is stored in the
 * model, and no money is read or printed.
 *
 * Work is what pricing calls work: every phase after Existing, or one phase
 * (`phaseId`), new work and demolition apart. Rooms and spaces are areas to
 * read, not work to bid, so they are counted and left out of the split. A
 * line in no package is either a gap (its elements have a code the packages
 * read, and no package takes it) or uncoded (no code in any package's system).
 */

type Elements = Readonly<Record<string, BimElement>>;

/** One bid package. */
export interface BidPackageDef {
  /** Short id, unique among the packages ("BP-03"). */
  readonly id: string;
  /** As a person reads it ("Concrete"). Absent: the id. */
  readonly label?: string;
  /** The code system `codes` are in ("firm:csi_2018"). Needed when there are codes. */
  readonly system?: string;
  /**
   * Code prefixes in `system`. A prefix takes every code that starts with it, exactly as written: "03" takes
   * "03 30 00" and "03" itself, "26 2" takes "26 24 00" and "26 25 00". Absent or empty: no codes.
   */
  readonly codes?: readonly string[];
  /** Elements taken out of the package although a code matches. */
  readonly exclude?: readonly string[];
  /** Elements put in the package whatever their codes. */
  readonly include?: readonly string[];
  /**
   * Role this package carries when an element's scope is split across packages on purpose
   * (for example, `"furnish"` and `"install"`). Elements landing in packages with distinct
   * `splitRole` values (case-insensitive) are reported in `deliberateSplits` instead of
   * `doubleAssigned`. Two packages sharing the same `splitRole`, or an unmarked overlap,
   * still report in `doubleAssigned`.
   */
  readonly splitRole?: string;
  /**
   * Optional list of other package ids this package intentionally shares scope with.
   * When present on a package, it can only deliberately share with packages it names;
   * without distinct `splitRole` values, both packages must mutually name each other.
   */
  readonly allowSharedWith?: readonly string[];
}

export interface BidPackageOptions {
  /** Group the lines by this code system. Absent: the one system every package with codes uses, else each element's first code. */
  readonly system?: string;
  /** Split this phase's work alone, as pricing does. Absent: every phase after Existing. */
  readonly phaseId?: string;
}

export type BidPackageWork = "new" | "demolition";

/** One measured takeoff line, or the part of it some elements make. */
export interface BidPackageLine {
  /** The takeoff line's key (the same key a price book's line carries). */
  readonly key: string;
  readonly work: BidPackageWork;
  /** The line's group: its code, type, class or kind, as the takeoff groups it. */
  readonly groupKey: string;
  readonly groupLabel: string;
  /** `qto.<name>`. */
  readonly measure: string;
  /** The measure's kind ("count", "length", "area", "volume", "mass", or an add-on's). */
  readonly measureKind: MeasureKind;
  /** SI, in `unit`. */
  readonly value: number;
  readonly unit: string;
  /** The elements behind this part of the line, sorted. */
  readonly elementIds: readonly string[];
}

export interface BidPackageResult {
  readonly id: string;
  readonly label: string;
  readonly system: string | null;
  readonly codes: readonly string[];
  readonly exclude: readonly string[];
  readonly include: readonly string[];
  /** Role this package carries in a deliberate scope split (e.g. `"furnish"`, `"install"`), or null when unset. */
  readonly splitRole: string | null;
  /** Other package ids this package explicitly allows sharing scope with, sorted. */
  readonly allowSharedWith: readonly string[];
  readonly lines: readonly BidPackageLine[];
  /** Every element in the package, sorted. */
  readonly elementIds: readonly string[];
  /** Prefixes no measured element's code starts with (a typo shows up here). */
  readonly unmatchedCodes: readonly string[];
}

export interface BidPackageDoubleAssignment {
  readonly elementId: string;
  /** The packages it lands in, in package order. */
  readonly packageIds: readonly string[];
  readonly lines: readonly BidPackageLine[];
}

export interface BidPackageSplitAssignment {
  readonly packageId: string;
  readonly splitRole: string | null;
}

/** An element intentionally split across two or more packages (distinct `splitRole`s or mutual `allowSharedWith`). */
export interface BidPackageDeliberateSplit {
  readonly elementId: string;
  /** The packages sharing this element, in package order, with each package's split role. */
  readonly packages: readonly BidPackageSplitAssignment[];
  /** The package ids sharing this element, in package order. */
  readonly packageIds: readonly string[];
  readonly lines: readonly BidPackageLine[];
}

/** An element a package names by id that the split could not use as named. */
export interface BidPackageNamedProblem {
  readonly packageId: string;
  readonly elementId: string;
  readonly list: "include" | "exclude";
  /** `not_in_model`: no such element (or deleted). `not_measured`: no work line in the split. `not_in_codes`: excluded, but no code of the package takes it. */
  readonly reason: "not_in_model" | "not_measured" | "not_in_codes";
}

export interface BidPackageSplit {
  readonly packages: readonly BidPackageResult[];
  /** Lines (or parts of lines) in no package whose elements carry a code in a system the packages read: a gap in the split. */
  readonly unassigned: readonly BidPackageLine[];
  /** Lines in no package whose elements carry no code in any system the packages read: code them, or name them in a package. */
  readonly uncoded: readonly BidPackageLine[];
  /** Elements that land in more than one package without a valid deliberate split: their lines would be bid twice. */
  readonly doubleAssigned: readonly BidPackageDoubleAssignment[];
  /** Elements intentionally split across packages with distinct `splitRole`s or mutual `allowSharedWith`. */
  readonly deliberateSplits: readonly BidPackageDeliberateSplit[];
  /** Packages with no lines, in package order. */
  readonly empty: readonly string[];
  readonly namedProblems: readonly BidPackageNamedProblem[];
  /** The code system the lines are grouped by, or null for each element's first code. */
  readonly groupedBy: string | null;
  /** Elements with work lines in the split. */
  readonly measuredElements: number;
  /** Rooms and spaces measured but left out: areas to read, not work to bid. */
  readonly spacesLeftOut: number;
}

const PACKAGE_KEYS = new Set(["id", "label", "system", "codes", "exclude", "include", "splitRole", "allowSharedWith"]);
const OPTION_KEYS = new Set(["system", "phaseId"]);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

// Array.isArray narrows to any[]. Retain unknown until every slot is checked,
// including holes in an array passed from a script.
function isList(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function stringList(value: unknown): value is readonly string[] {
  if (!isList(value)) return false;
  for (const entry of value) if (typeof entry !== "string") return false;
  return true;
}

function idList(v: unknown, where: string, out: string[], itemWord = "element ids"): string[] {
  if (v === undefined) return [];
  if (!stringList(v) || v.some((x) => x.trim() === "")) {
    out.push(`${where} must be a list of ${itemWord}`);
    return [];
  }
  return [...new Set(v)];
}

function validatePackageEntry(
  p: unknown,
  where: string,
  seen: Set<string>,
  out: string[],
  sharedRefs: { readonly name: string; readonly ids: readonly string[] }[],
): void {
  if (!isRecord(p)) {
    out.push(`${where} must be an object`);
    return;
  }
  for (const k of Object.keys(p)) if (!PACKAGE_KEYS.has(k)) out.push(`${where}: unknown key ${k} (known: ${[...PACKAGE_KEYS].join(", ")})`);
  const id = p.id;
  if (typeof id !== "string" || id.trim() === "" || id.trim() !== id) out.push(`${where}: id must be a non-empty string without spaces around it`);
  else if (seen.has(id)) out.push(`${where}: id ${id} is used twice`);
  else seen.add(id);
  const name = typeof id === "string" && id.trim() !== "" ? `package ${id}` : where;
  if (p.label !== undefined && typeof p.label !== "string") out.push(`${name}: label must be a string`);
  if (p.system !== undefined && (typeof p.system !== "string" || p.system.trim() === "")) out.push(`${name}: system must be a non-empty string`);
  let codes: readonly string[] = [];
  if (p.codes !== undefined) {
    if (!stringList(p.codes)) out.push(`${name}: codes must be a list of code prefixes`);
    else if (p.codes.some((c: string) => c.trim() === "")) out.push(`${name}: a code prefix can't be empty (it would take every code)`);
    else codes = p.codes;
  }
  if (codes.length > 0 && p.system === undefined) out.push(`${name}: codes need the code system they are in (system, such as "firm:csi_2018")`);
  const exclude = idList(p.exclude, `${name}: exclude`, out);
  const include = new Set(idList(p.include, `${name}: include`, out));
  const both = exclude.filter((e) => include.has(e));
  if (both.length > 0) out.push(`${name}: ${both.join(", ")} is both excluded and included`);
  if (p.splitRole !== undefined && (typeof p.splitRole !== "string" || p.splitRole.trim() === "" || p.splitRole.trim() !== p.splitRole)) {
    out.push(`${name}: splitRole must be a non-empty string without spaces around it`);
  }
  const allowSharedWith = idList(p.allowSharedWith, `${name}: allowSharedWith`, out, "package ids");
  if (typeof id === "string" && allowSharedWith.includes(id)) {
    out.push(`${name}: allowSharedWith cannot name itself`);
  }
  if (allowSharedWith.length > 0) sharedRefs.push({ name, ids: allowSharedWith });
}

/** Extract a package's own definition fields from a `BidPackageDef` or `BidPackageResult`. */
export function extractBidPackageDef(p: BidPackageDef | BidPackageResult, includeSharedWith = true): BidPackageDef {
  const { id, label, system, codes, exclude, include, splitRole, allowSharedWith } = p;
  return {
    id,
    ...(label !== undefined ? { label } : {}),
    ...(system !== undefined && system !== null ? { system } : {}),
    ...(codes !== undefined ? { codes } : {}),
    ...(exclude !== undefined ? { exclude } : {}),
    ...(include !== undefined ? { include } : {}),
    ...(splitRole !== undefined && splitRole !== null ? { splitRole } : {}),
    ...(includeSharedWith && allowSharedWith !== undefined && allowSharedWith.length > 0 ? { allowSharedWith } : {}),
  };
}

/** Validate one bid package in isolation (does not require `allowSharedWith` peers to be present). */
export function singleBidPackageProblems(pkg: unknown, options: unknown = {}): string[] {
  const out: string[] = [];
  if (!isRecord(options)) out.push("options must be an object");
  else {
    for (const k of Object.keys(options)) if (!OPTION_KEYS.has(k)) out.push(`unknown option ${k} (known: ${[...OPTION_KEYS].join(", ")})`);
    for (const k of ["system", "phaseId"] as const) {
      const v = options[k];
      if (v !== undefined && (typeof v !== "string" || v.trim() === "")) out.push(`option ${k} must be a non-empty string`);
    }
  }
  if (!isRecord(pkg)) {
    out.push("package must be an object { id, label?, system?, codes?, exclude?, include?, splitRole?, allowSharedWith? }");
    return out;
  }
  const target = "lines" in pkg && "elementIds" in pkg
    ? Object.fromEntries(Object.entries(pkg).filter(([k, v]) => PACKAGE_KEYS.has(k) && v !== null))
    : pkg;
  validatePackageEntry(target, "package", new Set<string>(), out, []);
  return out;
}

/** Problems with a package list and options, in words. Empty when they can be split. */
export function bidPackageProblems(packages: unknown, options: unknown = {}): string[] {
  const out: string[] = [];
  if (!isRecord(options)) out.push("options must be an object");
  else {
    for (const k of Object.keys(options)) if (!OPTION_KEYS.has(k)) out.push(`unknown option ${k} (known: ${[...OPTION_KEYS].join(", ")})`);
    for (const k of ["system", "phaseId"] as const) {
      const v = options[k];
      if (v !== undefined && (typeof v !== "string" || v.trim() === "")) out.push(`option ${k} must be a non-empty string`);
    }
  }
  if (!isList(packages)) {
    out.push("packages must be a list of { id, label?, system?, codes?, exclude?, include?, splitRole?, allowSharedWith? }");
    return out;
  }
  const seen = new Set<string>();
  const sharedRefs: { readonly name: string; readonly ids: readonly string[] }[] = [];
  [...packages].forEach((p: unknown, i) => {
    validatePackageEntry(p, `package ${i + 1}`, seen, out, sharedRefs);
  });
  for (const { name, ids } of sharedRefs) {
    for (const peerId of ids) {
      if (!seen.has(peerId)) out.push(`${name}: allowSharedWith names unknown package ${peerId}`);
    }
  }
  return out;
}

interface Normalized {
  readonly id: string;
  readonly label: string;
  readonly system: string | null;
  readonly codes: readonly string[];
  readonly exclude: readonly string[];
  readonly include: readonly string[];
  readonly splitRole: string | null;
  readonly allowSharedWith: readonly string[];
}

function normalize(packages: readonly BidPackageDef[]): Normalized[] {
  return packages.map((p) => ({
    id: p.id,
    label: p.label !== undefined && p.label.trim() !== "" ? p.label : p.id,
    system: p.system ?? null,
    codes: [...new Set(p.codes ?? [])],
    exclude: [...new Set(p.exclude ?? [])].sort(),
    include: [...new Set(p.include ?? [])].sort(),
    splitRole: p.splitRole ?? null,
    allowSharedWith: [...new Set(p.allowSharedWith ?? [])].sort(),
  }));
}

/**
 * Whether every pair in `inside` represents an intentionally acknowledged split:
 * - No two packages share the same `splitRole` (case-insensitive).
 * - Neither package excludes the other via a non-empty `allowSharedWith`.
 * - Each pair either declares distinct `splitRole`s or mutually names each other in `allowSharedWith`.
 */
function isDeliberateSplit(defs: readonly Normalized[], inside: readonly number[]): boolean {
  for (let aIdx = 0; aIdx < inside.length; aIdx++) {
    const a = defs[inside[aIdx] as number];
    if (!a) return false;
    for (let bIdx = aIdx + 1; bIdx < inside.length; bIdx++) {
      const b = defs[inside[bIdx] as number];
      if (!b) return false;
      if (a.splitRole !== null && b.splitRole !== null && a.splitRole.toLowerCase() === b.splitRole.toLowerCase()) {
        return false;
      }
      if (a.allowSharedWith.length > 0 && !a.allowSharedWith.includes(b.id)) return false;
      if (b.allowSharedWith.length > 0 && !b.allowSharedWith.includes(a.id)) return false;
      const distinctRoles = a.splitRole !== null && b.splitRole !== null;
      const mutuallyAllowed = a.allowSharedWith.includes(b.id) && b.allowSharedWith.includes(a.id);
      if (!distinctRoles && !mutuallyAllowed) return false;
    }
  }
  return true;
}

/** The system the lines are grouped by when the options don't name one. */
function groupingSystem(packages: readonly Normalized[], options: BidPackageOptions): string | null {
  if (options.system !== undefined) return options.system;
  const systems = new Set(packages.filter((p) => p.codes.length > 0 && p.system !== null).map((p) => p.system as string));
  return systems.size === 1 ? ([...systems][0] ?? null) : null;
}

interface Measured {
  readonly work: BidPackageWork;
  readonly lines: ReturnType<typeof takeoffElementLines>;
}

class LineSum {
  private readonly rows = new Map<string, { line: Omit<BidPackageLine, "value" | "elementIds">; value: number; ids: Set<string> }>();
  add(work: BidPackageWork, elementId: string, lines: Measured["lines"]): void {
    for (const l of lines) {
      const k = `${work}\u0000${l.key}`;
      let row = this.rows.get(k);
      if (!row) {
        row = { line: { key: l.key, work, groupKey: l.group.key, groupLabel: l.group.label, measure: l.measure.key, measureKind: l.measure.kind, unit: l.measure.unit }, value: 0, ids: new Set() };
        this.rows.set(k, row);
      }
      row.value += l.value;
      row.ids.add(elementId);
    }
  }
  lines(): BidPackageLine[] {
    return [...this.rows.values()]
      .map((r) => ({ ...r.line, value: r.value, elementIds: [...r.ids].sort() }))
      .sort((a, b) => a.groupLabel.localeCompare(b.groupLabel) || a.measure.localeCompare(b.measure) || (a.work === b.work ? 0 : a.work === "new" ? -1 : 1) || a.key.localeCompare(b.key));
  }
}

function answersForPackSet() {
  return new WeakMap<Elements, Map<string, BidPackageSplit>>();
}

/**
 * Split the model's work into bid packages. Throws, in words, for a package list or options
 * `bidPackageProblems` refuses, or a phase the model doesn't have. Reads the whole model.
 */
export function bidPackageSplit(model: Pick<ModelState, "elements">, packages: readonly BidPackageDef[], options: BidPackageOptions = {}): BidPackageSplit {
  const problems = bidPackageProblems(packages, options);
  if (problems.length > 0) throw new Error(`Bid packages: ${problems.join("; ")}.`);
  const elements = model.elements;
  const defs = normalize(packages);
  const groupedBy = groupingSystem(defs, options);
  const key = JSON.stringify([defs, groupedBy, options.phaseId ?? null]);
  const answers = activePackSet().memo("kernel.bid_packages#answers", answersForPackSet);
  const cached = answers.get(elements)?.get(key);
  if (cached) return cached;

  const scope = phaseWorkScope(model, options.phaseId);
  const lineOptions = groupedBy === null ? {} : { system: groupedBy };
  const measured = new Map<string, Measured[]>();
  let spacesLeftOut = 0;
  for (const el of elementValues(elements)) {
    if (!isLiveElement(el)) continue;
    const works: Measured[] = [];
    let spaceOnly = false;
    for (const work of ["new", "demolition"] as const) {
      const inWork = work === "new" ? (scope === null || scope.built.has(el.id)) : scope !== null && scope.demolished.has(el.id);
      if (!inWork) continue;
      const all = takeoffElementLines(elements, el.id, lineOptions);
      const lines = all.filter((l) => !isSpaceLine({ ...l, elementCount: 1 }, el.kind));
      if (lines.length > 0) works.push({ work, lines });
      else if (all.length > 0) spaceOnly = true;
    }
    if (works.length > 0) measured.set(el.id, works);
    else if (spaceOnly) spacesLeftOut++;
  }

  // Which packages each measured element lands in.
  // Build each lookup once. Scanning a named work list for every measured
  // element makes an explicit package of N elements take N² comparisons.
  const matchers = defs.map(({ system, codes, include, exclude }) => ({
    system, codes, included: new Set(include), excluded: new Set(exclude), matched: new Set<string>(),
  }));
  const membership = new Map<string, number[]>();
  for (const id of measured.keys()) {
    const el = elements[id] as BimElement;
    const codes = resolveClassification(elements, el);
    matchers.forEach((p, i) => {
      let byCode = false;
      if (p.system !== null && p.codes.length > 0) {
        for (const c of codes) {
          if (c.system !== p.system) continue;
          for (const prefix of p.codes) {
            if (c.code.startsWith(prefix)) {
              byCode = true;
              p.matched.add(prefix);
            }
          }
        }
      }
      const inside = (byCode && !p.excluded.has(id)) || p.included.has(id);
      if (inside) {
        const indices = membership.get(id);
        if (indices) indices.push(i);
        else membership.set(id, [i]);
      }
    });
  }

  const namedProblems: BidPackageNamedProblem[] = [];
  defs.forEach((p) => {
    for (const [list, ids] of [["include", p.include], ["exclude", p.exclude]] as const) {
      for (const elementId of ids) {
        const el = Object.hasOwn(elements, elementId) ? elements[elementId] : undefined;
        if (!isLiveElement(el)) namedProblems.push({ packageId: p.id, elementId, list, reason: "not_in_model" });
        else if (!measured.has(elementId)) namedProblems.push({ packageId: p.id, elementId, list, reason: "not_measured" });
        else if (list === "exclude") {
          const codes = resolveClassification(elements, el);
          const taken = p.system !== null && codes.some((c) => c.system === p.system && p.codes.some((prefix) => c.code.startsWith(prefix)));
          if (!taken) namedProblems.push({ packageId: p.id, elementId, list, reason: "not_in_codes" });
        }
      }
    }
  });

  const sums = defs.map(() => new LineSum());
  const members = defs.map(() => [] as string[]);
  const unassigned = new LineSum();
  const uncoded = new LineSum();
  const packageSystems = new Set(defs.filter((p) => p.system !== null && p.codes.length > 0).map((p) => p.system as string));
  const doubleAssigned: BidPackageDoubleAssignment[] = [];
  const deliberateSplits: BidPackageDeliberateSplit[] = [];
  for (const [id, works] of measured) {
    const inside = membership.get(id) ?? [];
    if (inside.length === 0) {
      const coded = resolveClassification(elements, elements[id] as BimElement).some((c) => packageSystems.has(c.system));
      for (const w of works) (coded ? unassigned : uncoded).add(w.work, id, w.lines);
      continue;
    }
    for (const i of inside) {
      members[i]?.push(id);
      for (const w of works) sums[i]?.add(w.work, id, w.lines);
    }
    if (inside.length > 1) {
      const own = new LineSum();
      for (const w of works) own.add(w.work, id, w.lines);
      const packageIds = inside.map((i) => defs[i]?.id ?? "");
      if (isDeliberateSplit(defs, inside)) {
        deliberateSplits.push({
          elementId: id,
          packages: inside.map((i) => ({ packageId: defs[i]?.id ?? "", splitRole: defs[i]?.splitRole ?? null })),
          packageIds,
          lines: own.lines(),
        });
      } else {
        doubleAssigned.push({ elementId: id, packageIds, lines: own.lines() });
      }
    }
  }
  doubleAssigned.sort((a, b) => a.elementId.localeCompare(b.elementId));
  deliberateSplits.sort((a, b) => a.elementId.localeCompare(b.elementId));

  const results: BidPackageResult[] = defs.map((p, i) => ({
    ...p,
    lines: sums[i]?.lines() ?? [],
    elementIds: [...(members[i] ?? [])].sort(),
    unmatchedCodes: p.codes.filter((c) => !matchers[i]?.matched.has(c)),
  }));
  const answer: BidPackageSplit = {
    packages: results,
    unassigned: unassigned.lines(),
    uncoded: uncoded.lines(),
    doubleAssigned,
    deliberateSplits,
    empty: results.filter((r) => r.lines.length === 0).map((r) => r.id),
    namedProblems,
    groupedBy,
    measuredElements: measured.size,
    spacesLeftOut,
  };
  let byKey = answers.get(elements);
  if (!byKey) answers.set(elements, (byKey = new Map<string, BidPackageSplit>()));
  // A live editor can compare many different scopes on the same model.
  // Bound retained full-model answers even while that model stays open.
  if (byKey.size >= 8) {
    const oldest = byKey.keys().next();
    if (!oldest.done) byKey.delete(oldest.value);
  }
  byKey.set(key, answer);
  return answer;
}
