/** @jest-environment node */
// @mutinybim-bare-kernel
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import sharedBuild from "../shared-build.cjs";
import { sharedShowcase } from "../shared-showcase.js";

let folder;
let file;
beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), "jest-shared-build-"));
  file = path.join(folder, "showcase");
});
afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

// Actual child processes, with a tiny fixture standing in for the campus.
function worker(action) {
  const script = `
    const fs = require("node:fs");
    const sharedBuild = require(${JSON.stringify(require.resolve("../shared-build.cjs"))});
    const file = process.argv[1];
    const content = sharedBuild(file, output => {
      fs.appendFileSync(file + ".count", "B");
      fs.writeFileSync(output, "partial");
      ${action}
      fs.writeFileSync(output, "complete");
    });
    process.stdout.write(content);`;
  const child = spawn(process.execPath, ["-e", script, file]);
  return new Promise((resolve, reject) => {
    let text = "", errors = "";
    child.stdout.on("data", (s) => { text += s; });
    child.stderr.on("data", (s) => { errors += s; });
    child.once("error", reject);
    child.once("close", (code) => {
      if (errors || (code !== 0 && code !== 42)) reject(new Error(errors || `Worker exited ${code}`));
      else resolve({ code, text });
    });
  });
}

it("builds once for competing workers and publishes no partial file", async () => {
  const start = () => worker("Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);");
  const results = await Promise.all([start(), start(), start()]);
  expect(results).toEqual(Array(3).fill({ code: 0, text: "complete" }));
  expect(fs.readFileSync(file + ".count", "utf8")).toBe("B");
});

it("can rebuild after the owner dies without publishing its staged data", async () => {
  expect(await worker("process.exit(42);")).toEqual({ code: 42, text: "" });
  expect(fs.existsSync(file)).toBe(false);
  expect(await worker("")).toEqual({ code: 0, text: "complete" });
  expect(fs.readFileSync(file + ".count", "utf8")).toBe("BB");
});

it("does not replace an active owner and limits the wait", () => {
  expect(String(sharedBuild(file, (out) => {
    expect(() => sharedBuild(file, () => { throw new Error("second builder"); }, 5)).toThrow(/Timed out/);
    fs.writeFileSync(out, "complete");
  }))).toBe("complete");
});

it("throws a failed builder's error and removes its temporary files", () => {
  expect(() => sharedBuild(file, (out) => {
    fs.writeFileSync(out, "partial");
    throw new Error("build failed");
  })).toThrow("build failed");
  expect(fs.readdirSync(folder)).toEqual([]);
});

it("hands each reader the original bytes without running another builder", () => {
  const fresh = Buffer.from([0, 127, 255, 12]);
  const build = jest.fn((output) => fs.writeFileSync(output, fresh));
  const first = sharedShowcase(folder, build);
  first[1] = 42;
  expect(sharedShowcase(folder, build)).toEqual(fresh);
  expect(build).toHaveBeenCalledTimes(1);
  expect(fs.readdirSync(folder)).toEqual(["showcase"]);
});
