/**
 * @jest-environment node
 *
 * The sync protocol's public shape is committed in golden/protocol-shape.txt:
 * the version, every named feature, what a server of this release advertises
 * and what a client reads. A change to any of them fails here until the file
 * is rewritten (`UPDATE_GOLDEN=1`) in the same change, so a reviewer sees it in
 * the diff. A served feature leaves only by being listed in
 * `RETIRED_SERVER_FEATURES`: the rewrite refuses otherwise. See
 * docs/COMPATIBILITY.md.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { PROTOCOL_FEATURES, PROTOCOL_VERSION, RETIRED_SERVER_FEATURES, clientProtocol, serverProtocol } from "../src/protocol-version";

const GOLDEN = path.join(__dirname, "golden", "protocol-shape.txt");

interface ProtocolShape {
  readonly version: number;
  /** `PROTOCOL_FEATURES` as `key = value`, sorted by key. */
  readonly named: readonly string[];
  readonly served: readonly string[];
  readonly read: readonly string[];
  readonly retired: readonly string[];
}

const sorted = (items: Iterable<string>): string[] => [...new Set(items)].sort();

function currentShape(): ProtocolShape {
  return {
    version: PROTOCOL_VERSION,
    named: Object.entries(PROTOCOL_FEATURES).map(([key, value]) => `${key} = ${value}`).sort(),
    served: sorted(serverProtocol().features),
    read: sorted(clientProtocol().features),
    retired: sorted(RETIRED_SERVER_FEATURES.map((r) => r.feature)),
  };
}

const SECTIONS = {
  named: "## Named features (PROTOCOL_FEATURES, key = wire value)",
  served: "## Advertised by a model server of this release (serverProtocol())",
  read: "## Read by a client of this release (clientProtocol())",
  retired: "## Retired (RETIRED_SERVER_FEATURES)",
} as const;

function render(shape: ProtocolShape): string {
  return [
    "# Sync protocol public shape. Written by packages/bim-sync/__tests__/protocol-shape.test.ts;",
    "# rewrite with UPDATE_GOLDEN=1 and commit the result. See docs/COMPATIBILITY.md.",
    "",
    `PROTOCOL_VERSION = ${shape.version}`,
    "",
    SECTIONS.named, ...shape.named, "",
    SECTIONS.served, ...shape.served, "",
    SECTIONS.read, ...shape.read, "",
    SECTIONS.retired, ...shape.retired, "",
  ].join("\n");
}

/** The served features and named wire values a committed snapshot lists. */
function parse(text: string): { readonly served: readonly string[]; readonly values: readonly string[] } {
  const served: string[] = [];
  const values: string[] = [];
  const sections = new Set<string>();
  let section = "";
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("## ")) { section = line; sections.add(line); continue; }
    if (!line || line.startsWith("#")) continue;
    if (section === SECTIONS.served) served.push(line);
    else if (section === SECTIONS.named) values.push(line.slice(line.indexOf(" = ") + 3));
  }
  if (!sections.has(SECTIONS.served) || !sections.has(SECTIONS.named)) throw new Error("Missing named or served section in protocol-shape.txt");
  return { served, values };
}

/**
 * Features the earlier snapshot served or named that the current shape has
 * dropped without retiring them. Empty when every withdrawal is listed.
 */
function unretiredDrops(
  before: { readonly served: readonly string[]; readonly values: readonly string[] },
  now: { readonly served: readonly string[]; readonly values: readonly string[] },
  retired: readonly string[],
): string[] {
  const nowServed = new Set(now.served);
  const nowValues = new Set(now.values);
  const gone = [...before.served.filter((f) => !nowServed.has(f)), ...before.values.filter((v) => !nowValues.has(v))];
  const ok = new Set(retired);
  return sorted(gone.filter((f) => !ok.has(f)));
}

function nowOf(shape: ProtocolShape): { served: readonly string[]; values: readonly string[] } {
  return { served: shape.served, values: shape.named.map((l) => l.slice(l.indexOf(" = ") + 3)) };
}

/** A pull request runs on a test merge. The queue may include several commits,
 * so use the group's base in the source checks job, which has full history. */
function receivingSnapshot(): string | undefined {
  let base: string;
  if (process.env.GITHUB_EVENT_NAME === "pull_request") {
    base = "HEAD^1";
  } else if (process.env.GITHUB_EVENT_NAME === "merge_group" && process.env.CI_JOB_KEY === "lint") {
    const file = process.env.GITHUB_EVENT_PATH;
    if (!file) throw new Error("Missing GITHUB_EVENT_PATH for the merge group");
    const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
    const event = z.looseObject({ merge_group: z.looseObject({ base_sha: z.string().regex(/^[0-9a-f]{40}$/) }) }).safeParse(raw);
    if (!event.success) throw new Error(`Cannot read the merge group's base from ${file}`);
    base = event.data.merge_group.base_sha;
  } else return undefined;

  const root = path.resolve(__dirname, "../../..");
  const file = path.relative(root, GOLDEN).split(path.sep).join("/");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  // Only the first snapshot has no predecessor. A missing commit or unreadable blob must fail.
  if (!git("ls-tree", "--name-only", base, "--", file).trim()) return undefined;
  return git("cat-file", "blob", `${base}:${file}`);
}

function missingRetirements(shape: ProtocolShape, working: string | undefined, receiving: string | undefined): string[] {
  const now = nowOf(shape);
  return sorted([working, receiving].flatMap(text => text === undefined ? [] : unretiredDrops(parse(text), now, shape.retired)));
}

describe("protocol public shape", () => {
  const shape = currentShape();
  const working = existsSync(GOLDEN) ? readFileSync(GOLDEN, "utf8") : undefined;
  const missing = missingRetirements(shape, working, receivingSnapshot());

  it("retires every feature removed from either the working or receiving snapshot", () => {
    expect(missing).toEqual([]);
  });

  it("matches the committed snapshot (UPDATE_GOLDEN=1 rewrites it)", () => {
    const text = render(shape);
    if (process.env.UPDATE_GOLDEN === "1" && missing.length === 0) {
      mkdirSync(path.dirname(GOLDEN), { recursive: true });
      writeFileSync(GOLDEN, text);
    }
    // The protocol's public shape changed: rerun with UPDATE_GOLDEN=1 and commit golden/protocol-shape.txt.
    expect(text).toBe(readFileSync(GOLDEN, "utf8").replace(/\r\n/g, "\n"));
  });

  it("still requires retirement after a replacement snapshot has been committed", () => {
    const next = { version: 2, named: ["b = b:two"], served: ["b:two"], read: [], retired: [] };
    const prior = render({ ...next, named: ["a = a:one", ...next.named], served: ["a:one", ...next.served] });
    const replacement = render(next);
    expect(missingRetirements(next, replacement, prior)).toEqual(["a:one"]);
    expect(missingRetirements(next, prior, undefined)).toEqual(["a:one"]);
    expect(missingRetirements({ ...next, retired: ["a:one"] }, replacement, prior)).toEqual([]);
    expect(missingRetirements(next, replacement, undefined)).toEqual([]);
  });

  it("serves no retired feature", () => {
    const { served, retired } = currentShape();
    expect(retired.filter((f) => served.includes(f))).toEqual([]);
  });

  it("names an unretired drop and lets a retired one go", () => {
    const before = { served: ["a:one", "b:two"], values: ["a:one", "b:two", "c:three"] };
    const now = { served: ["b:two"], values: ["b:two"] };
    expect(unretiredDrops(before, now, [])).toEqual(["a:one", "c:three"]);
    expect(unretiredDrops(before, now, ["a:one", "c:three"])).toEqual([]);
    expect(unretiredDrops(before, before, [])).toEqual([]);
  });
});
