/** Every tool a model check's fix names, in its `tool` or its hint, must be one the tool server lists. */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import toolNames from "./fixtures/tool-names.json";

const PACKAGES = join(__dirname, "../..");
/** A tool written as a fix's `tool`, one handed on by name (`fixTool`, `const FIX`), and any `bim_` name in the text. A helper's argument without `bim_` is not seen. */
const NAMED = /\btool: "([^"]+)"|\bfixTool: "([^"]+)"|\bconst (?:[A-Z_]*_)?FIX = "([^"]+)"|\b(bim_[a-z0-9_]+)/g;
const COMMENT_LINE = /^\s*(\/\/|\/?\*).*$/gm;

it("every tool a check's fix names exists", () => {
  const listed = new Set<string>(toolNames.order);
  const missing: string[] = [];
  let read = 0;
  for (const pkg of readdirSync(PACKAGES).filter((name) => name === "bim-lint" || name.startsWith("bim-pack-"))) {
    for (const file of readdirSync(join(PACKAGES, pkg, "src"), { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".ts"))) {
      const source = readFileSync(join(PACKAGES, pkg, "src", file), "utf8").replace(COMMENT_LINE, "");
      for (const [, ...names] of source.matchAll(NAMED)) {
        const tool = names.find((name) => name !== undefined) ?? "";
        read++;
        if (!listed.has(tool)) missing.push(`${pkg}/src/${file}: ${tool}`);
      }
    }
  }
  expect(read).toBeGreaterThan(100);
  expect(missing).toEqual([]);
});
