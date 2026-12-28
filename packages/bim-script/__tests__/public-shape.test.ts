/**
 * @jest-environment node
 *
 * The script kit's public shape is committed in golden/kit-shape.txt: the
 * name and signature of every function in the generated kit reference, and
 * the type of every edit command `ctx.edit` takes. Renaming, removing or
 * changing the signature of one fails here until the file is rewritten
 * (`UPDATE_GOLDEN=1`) in the same change, so a reviewer sees the public change
 * in the diff. See docs/COMPATIBILITY.md.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { KIT_ENTRIES, scriptCommands } from "../src/index";

const GOLDEN = path.join(__dirname, "golden", "kit-shape.txt");

/** One line per signature: whitespace inside it is not part of the shape. */
const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

function kitShape(): string {
  const functions = KIT_ENTRIES.map((e) => `${e.name} :: ${oneLine(e.signature)}`).sort();
  const commands = [...new Set(scriptCommands().map((c) => `${c.type} (${c.from})`))].sort();
  // Keep the inventory mergeable when independent changes add distinct rows.
  // The complete sorted lists below already capture additions and removals.
  return [
    "# Script kit public shape. Written by packages/bim-script/__tests__/public-shape.test.ts;",
    "# rewrite with UPDATE_GOLDEN=1 and commit the result. See docs/COMPATIBILITY.md.",
    "",
    "## Kit functions (name :: signature)",
    ...functions,
    "",
    "## Edit commands (type (from))",
    ...commands,
    "",
  ].join("\n");
}

describe("script kit public shape", () => {
  it("names every kit function once", () => {
    const names = KIT_ENTRIES.map((e) => e.name);
    expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([]);
  });

  it("matches the committed snapshot (UPDATE_GOLDEN=1 rewrites it)", () => {
    const text = kitShape();
    if (process.env.UPDATE_GOLDEN === "1") {
      mkdirSync(path.dirname(GOLDEN), { recursive: true });
      writeFileSync(GOLDEN, text);
    }
    // A public kit signature or command changed: rerun with UPDATE_GOLDEN=1 and commit golden/kit-shape.txt.
    expect(text).toBe(readFileSync(GOLDEN, "utf8").replace(/\r\n/g, "\n"));
  }, 120_000);
});
