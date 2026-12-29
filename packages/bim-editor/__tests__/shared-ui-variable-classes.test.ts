/**
 * @jest-environment node
 *
 * A class that takes its size or color from a CSS variable needs `h-(--name)`. Tailwind 4 turns the older `h-[--name]`
 * into `height: --name`, which browsers ignore, so the size is lost without an error.
 */
import { globSync, readFileSync } from "node:fs";
import path from "node:path";

const PACKAGES = path.join(__dirname, "../..");

it("no class in the UI packages names a CSS variable the old way", () => {
  const files = globSync("{bim-editor,bim-ui,bim-grid,bim-schedules-ui,bim-pack-*}/src/**/*.{ts,tsx}", { cwd: PACKAGES });
  expect(files.length).toBeGreaterThan(100);
  const old = files.flatMap((file) => (readFileSync(path.join(PACKAGES, file), "utf8").match(/[\w:-]+-\[(?:[\w-]+:)?--[\w-]+[\],]/g) ?? []).map((name) => `${file}: ${name}`));
  expect(old).toEqual([]);
});
