/**
 * @jest-environment node
 *
 * The wood framing and design readers run on every edit (lint advance, reads,
 * graphics). Each edit makes a new elements record, so a pass over every
 * element there walks the whole model again: the kernel's own guard
 * (no-full-model-scan) measured 50-160 ms for that on a 250k model. They read
 * through the kernel's kind index (`elementsOfKind`, `recordsOfKinds`), which
 * is reused across revisions.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const SRC = path.resolve(__dirname, "../src");
const SCAN = /Object\.(?:values|entries|keys)\(\s*(?:[\w$.?!]*\.)?elements\s*\)|for\s*\(\s*(?:const|let|var)\s+[\w$]+\s+in\s+(?:[\w$.?!]*\.)?elements\s*\)/;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const abs = path.join(dir, name);
    return statSync(abs).isDirectory() ? files(abs) : /\.ts$/.test(name) ? [abs] : [];
  });
}

describe("wood framing reads use the kind index", () => {
  it("no wood framing or design reader passes over every element", () => {
    const dirs = readdirSync(SRC).filter((d) => (d.startsWith("wood-") || d === "gravity-transfer") && statSync(path.join(SRC, d)).isDirectory());
    expect(dirs.length).toBeGreaterThan(0);
    const offenders = dirs.flatMap((d) => files(path.join(SRC, d))).flatMap((file) =>
      readFileSync(file, "utf8").split("\n").flatMap((line, i) => (SCAN.test(line) ? [`${path.relative(SRC, file)}:${i + 1}: ${line.trim()}`] : [])),
    );
    expect(offenders).toEqual([]);
  });

  it("catches the shapes it is meant to", () => {
    expect(SCAN.test("for (const el of Object.values(elements)) {")).toBe(true);
    expect(SCAN.test("for (const el of Object.values(ctx.model.elements)) {")).toBe(true);
    expect(SCAN.test("for (const id in elements) {")).toBe(true);
    expect(SCAN.test("for (const el of elementsOfKind(elements, \"part\")) {")).toBe(false);
  });
});
