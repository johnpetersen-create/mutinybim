import type { ElementKind } from "@permitzip/bim-kernel";

/** The command was not understood: the usage follows. */
export class UsageError extends Error {}

/** The message is the whole answer: it is shown as it stands, with nothing logged. */
export class PlainError extends Error {}

const list = (v: string | undefined) => (v ? v.split(",").map((s) => s.trim()).filter(Boolean) : undefined);

export function positiveInt(v: string | undefined, name: string, fallback: number): number {
  if (v === undefined) return fallback;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw new UsageError(`--${name} is a whole number of 1 or more, not ${v}.`);
  return n;
}

/** Parse the same query flags for a file and a remote model before either does I/O. */
export function queryOptions(named: ReadonlyMap<string, string>) {
  const kinds = list(named.get("kind")) as ElementKind[] | undefined;
  const ids = list(named.get("ids"));
  const level = named.get("level");
  // queryElements caps file results at 500. The MCP schema rejects larger limits.
  const limit = Math.min(positiveInt(named.get("limit"), "limit", 50), 500);
  return { ...(kinds ? { kinds } : {}), ...(ids ? { ids } : {}), ...(level ? { level } : {}), limit };
}

const BOOLEAN_FLAGS = new Set(["apply", "json", "strict", "force", "links", "files", "member", "main", "native", "no-shapes", "no-mesh-files", "keep-original", "probe-opt-in-addons", "runs"]);

export interface Parsed {
  readonly positional: readonly string[];
  readonly named: ReadonlyMap<string, string>;
  readonly on: ReadonlySet<string>;
}

export function parseFlags(args: readonly string[]): Parsed {
  const positional: string[] = [];
  const named = new Map<string, string>();
  const on = new Set<string>();
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (!a.startsWith("--")) {
      positional.push(a);
      continue;
    }
    const name = a.slice(2);
    if (BOOLEAN_FLAGS.has(name)) {
      on.add(name);
      continue;
    }
    const value = args[i + 1];
    if (value === undefined || value.startsWith("--")) throw new UsageError(`--${name} needs a value.`);
    if (named.has(name) && named.get(name) !== value) throw new UsageError(`Give --${name} a single value.`);
    named.set(name, value);
    i++;
  }
  return { positional, named, on };
}

export function targetsServer(parsed: Parsed): boolean {
  return parsed.named.has("server") || parsed.named.has("branch") || parsed.on.has("main") || parsed.on.has("native") || parsed.on.has("member");
}
