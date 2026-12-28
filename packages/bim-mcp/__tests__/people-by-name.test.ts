/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** An organization's own list and files, in a folder: a script places somebody by name, and their file comes with the part in one save. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { meshFileBodies, meshFileNamed } from "@permitzip/bim-kernel";
import { figureFileName } from "@permitzip/bim-library";
import { listOf, offered, smallFigure } from "../../bim-script/__tests__/support/small-figure";
import { starterModel } from "../src/cli";
import { runScriptThroughCoreTools } from "../src/examples";

const reed = smallFigure();
const dir = mkdtempSync(path.join(tmpdir(), "mutinybim-figures-"));
const before = process.env.MUTINYBIM_FIGURES_DIR;
beforeAll(() => {
  writeFileSync(path.join(dir, "figures.json"), JSON.stringify(listOf(offered("firm.reed", reed), offered("firm.sedge", smallFigure(1500)))));
  writeFileSync(path.join(dir, figureFileName(reed.info.digest)), reed.bytes);
  process.env.MUTINYBIM_FIGURES_DIR = dir;
});
afterAll(() => {
  if (before === undefined) delete process.env.MUTINYBIM_FIGURES_DIR;
  else process.env.MUTINYBIM_FIGURES_DIR = before;
  rmSync(dir, { recursive: true, force: true });
});

const place = (type: string) => `import { defineScript, units, building, equipment } from "@permitzip/bim-script";
export default defineScript({ kind: "layout", reads: { levels: true, partTypes: ["${type}"] }, parameters: {}, run(ctx) {
  const level = building.level(ctx, { name: "Hall", elevation: units.ft(0) });
  for (const x of [0, 6]) equipment.place(ctx, { level, type: "${type}", at: { x: units.ft(x), y: units.ft(0) } });
} });`;
const run = (type: string) => runScriptThroughCoreTools(starterModel(`figures-${type.replaceAll(".", "-")}`), place(type), { repoRoot: path.resolve(__dirname, "../../.."), apply: true });

test("places two of somebody by name, with one file for both", async () => {
  const { ok, model } = await run("firm.reed");
  expect(ok).toBe(true);
  expect(Object.values(model.elements).filter((el) => el.kind === "part" && el.typeId === "firm.reed")).toHaveLength(2);
  expect(meshFileNamed(model.elements, reed.info.digest)).toEqual(reed.info);
  expect(meshFileBodies.has(model.modelId, reed.info.digest)).toBe(true);
}, 60_000);

test("places one of the people who come with MutinyBIM, with no folder of files", async () => {
  delete process.env.MUTINYBIM_FIGURES_DIR;
  const { ok, model } = await run("people.office-man");
  process.env.MUTINYBIM_FIGURES_DIR = dir;
  expect(ok).toBe(true);
  expect(Object.values(model.elements).filter((el) => el.kind === "part" && el.typeId === "people.office-man")).toHaveLength(2);
}, 60_000);

test("changes nothing when somebody offered can't be had yet", async () => {
  const { ok, preview, model } = await run("firm.sedge");
  expect([ok, preview?.status, model.revision]).toEqual([false, "refused", 0]);
}, 60_000);
