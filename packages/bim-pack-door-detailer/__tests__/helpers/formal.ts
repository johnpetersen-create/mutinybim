/** Readers for the package's formal/ folder: the cases, their configs, and (once TLC has run) its graphs and receipt. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseConfig, type TlcConfig } from "../../scripts/tlc-graph.mjs";

export const ROOT = join(__dirname, "..", "..");
export const FORMAL = join(ROOT, "formal");
export const STR1_DIR = join(FORMAL, "openings", "STR-1");
export const openingDir = (id: string) => join(FORMAL, "openings", id);

export interface CaseRow {
  readonly id: string;
  readonly short: string;
  readonly module: string;
  readonly config: string;
  readonly expected: { readonly kind: "pass" | "invariant" | "action"; readonly name?: string; readonly witnessStates?: number };
  readonly completeGraph: { readonly generated: number; readonly states: number; readonly edges: number };
  readonly description: string;
  readonly cfg: TlcConfig;
}

export function loadCases(dir = STR1_DIR): CaseRow[] {
  const rows = JSON.parse(readFileSync(join(dir, "cases.json"), "utf8")) as Omit<CaseRow, "cfg" | "short">[];
  return rows.map((r) => ({ ...r, short: r.id.replace(/^[^/]+\//, ""), cfg: parseConfig(readFileSync(join(dir, r.config), "utf8")) }));
}

export const graphFile = (short: string, dir = STR1_DIR) => join(dir, "graph", `${short}.graph.json`);
export const pendingFile = (dir = STR1_DIR) => join(dir, "graph", "PENDING-TLC.md");
export const resultsFile = (dir = STR1_DIR) => join(dir, "results.json");

export function graphFilesPresent(dir = STR1_DIR): string[] {
  const g = join(dir, "graph");
  return existsSync(g) ? readdirSync(g).filter((f) => f.endsWith(".graph.json")).sort() : [];
}

export interface TlcReceipt {
  readonly tool: string;
  readonly jarSha256: string;
  readonly moduleSha256: Readonly<Record<string, string>>;
  readonly casesSha256: string;
  readonly allExpectedResultsMatched: boolean;
  readonly allGraphsAgree: boolean;
  readonly cases: readonly {
    readonly id: string;
    readonly configSha256: string;
    readonly matched: boolean;
    readonly actual: { readonly kind: string; readonly name?: string };
    readonly generated: number | null;
    readonly distinct: number | null;
    readonly traceStates: number;
    readonly trace: readonly { readonly action: string | null; readonly state: Readonly<Record<string, boolean | number | string>> }[];
  }[];
  /**
   * One per case. `file` is null when the graph is over GRAPH_FILE_LIMIT_BYTES and pinned by `sha256` only. `bytes` and
   * the repeated-edge pin (`repeatedEdges`, `repeatedSha256`) are in receipts written since step 3, not in earlier ones.
   */
  readonly graphs: readonly {
    readonly id: string;
    readonly file: string | null;
    readonly bytes?: number;
    readonly sha256: string;
    readonly generated: number;
    readonly states: number;
    readonly edges: number;
    readonly repeatedEdges?: number;
    readonly repeatedSha256?: string;
    readonly depth: number | null;
  }[];
}

/** Standard modules TLC ships; a receipt doesn't bind them. */
const STANDARD_MODULES = new Set(["Naturals", "Integers", "Reals", "Sequences", "FiniteSets", "Bags", "TLC", "TLCExt"]);

/**
 * The files a TLC run of `module` reads from formal/parts: the module and every module it EXTENDS or INSTANCEs, at any
 * depth, sorted. A receipt is bound to these bytes; adding an unrelated module to formal/parts doesn't touch it.
 */
export function moduleClosure(module: string): string[] {
  const seen = new Set<string>();
  const visit = (name: string): void => {
    if (STANDARD_MODULES.has(name) || seen.has(name)) return;
    seen.add(name);
    const text = readFileSync(join(FORMAL, "parts", `${name}.tla`), "utf8").replace(/\(\*[\s\S]*?\*\)/g, "").replace(/\\\*.*$/gm, "");
    for (const m of /^EXTENDS\s+(.+)$/m.exec(text)?.[1]?.split(",") ?? []) visit(m.trim());
    for (const [, m] of text.matchAll(/\bINSTANCE\s+(\w+)/g)) visit(m!);
  };
  visit(module);
  return [...seen].map((m) => `${m}.tla`).sort();
}

export function loadReceipt(dir = STR1_DIR): TlcReceipt | null {
  return existsSync(resultsFile(dir)) ? (JSON.parse(readFileSync(resultsFile(dir), "utf8")) as TlcReceipt) : null;
}
