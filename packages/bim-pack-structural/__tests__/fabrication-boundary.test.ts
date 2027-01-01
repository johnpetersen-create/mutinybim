/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { shearPlatePackage } from "../src/fabrication/shear-plate";
import { REQUEST, shearPlateFrame } from "./shear-plate-kit";

const packages = path.resolve(__dirname, "../.."), fabrication = path.join(packages, "bim-pack-structural/src/fabrication"), copied = path.join(fabrication, "third-party");
const code = (dir: string): string[] => readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => /\.[jt]sx?$/.test(f) && !f.includes("node_modules")).map((f) => path.join(dir, f));
const importsOf = (file: string): string[] => [...readFileSync(file, "utf8").matchAll(/^\s*(?:import|export)\b[^;()=]*?["']([^"']+)["'];|\bimport\s*\(\s*["']([^"']+)["']/gm)].map((m) => m[1] ?? m[2] ?? "");

describe("the copied files", () => {
  it("are reached through core.js alone", () => {
    const sources = readdirSync(packages).flatMap((p) => { try { return code(path.join(packages, p, "src")); } catch { return []; } }).filter((f) => !f.startsWith(copied + path.sep));
    expect(sources.length).toBeGreaterThan(1000);
    expect(sources.filter((f) => importsOf(f).some((i) => i.includes("third-party/"))).map((f) => path.relative(packages, f))).toEqual([path.join("bim-pack-structural", "src", "fabrication", "core.js")]);
    expect(sources.filter((f) => f.startsWith(fabrication + path.sep) && importsOf(f).includes("./core.js")).map((f) => path.basename(f)).sort()).toEqual(["checks.ts", "shear-plate.ts"]);
  });

  it("import nothing from outside their folder", () => {
    const files = code(copied);
    expect(files).toHaveLength(52);
    for (const f of files) for (const i of importsOf(f)) expect({ f, i, inside: i.startsWith(".") && path.resolve(path.dirname(f), i).startsWith(copied + path.sep) }).toEqual({ f, i, inside: true });
  });

  it("hold no network, page, storage or code-loading call", () => {
    for (const f of code(copied).filter((q) => !q.endsWith("en.js"))) {
      const text = readFileSync(f, "utf8").replace(/\/\*[^]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "");
      expect({ f, found: text.match(/\b(fetch|XMLHttpRequest|WebSocket|EventSource|localStorage|sessionStorage|indexedDB|eval|require|importScripts|process)\s*[(.]|\bnew (Worker|Function|XMLHttpRequest|WebSocket)\b|\bimport\s*\(|import\.meta|\bdocument\./) }).toEqual({ f, found: null });
    }
  });

  it("run without a clock, random numbers or a network", () => {
    const model = shearPlateFrame(), stop = (what: string) => () => { throw new Error(`used ${what}`); };
    const RealDate = Date, saved = { fetch: globalThis.fetch, random: Math.random };
    const noClock = new Proxy(RealDate, {
      construct: (target, args) => (args.length ? Reflect.construct(target, args) : stop("the clock")()),
      get: (target, key) => (key === "now" ? stop("the clock") : Reflect.get(target, key)),
    });
    try {
      globalThis.Date = noClock;
      globalThis.fetch = stop("the network");
      Math.random = stop("random numbers");
      expect("files" in shearPlatePackage(model, REQUEST, { timeStamp: "2026-12-30T00:00:00Z" })).toBe(true);
    } finally {
      globalThis.Date = RealDate;
      globalThis.fetch = saved.fetch;
      Math.random = saved.random;
    }
  });
});
