import type { ElementKind } from "@permitzip/bim-kernel";

/** The command was not understood: the usage follows. */
export class UsageError extends Error {}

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
