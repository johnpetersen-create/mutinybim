/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { runModelCommand } from "../src/cli";

jest.mock("@permitzip/bim-first-party", () => ({ installFirstPartyAddOns: () => {} }));
jest.mock("../src/remote", () => ({ runRemote: async () => ({ modelId: "demo" }) }));
jest.mock("@permitzip/bim-ifc", () => {
  throw Object.assign(new Error("private module path"), { code: "ERR_MODULE_NOT_FOUND" });
});

test.each([["--model", "demo"], ["input.model.json"]])("a failed IFC import leaves no file (%s)", async (...source) => {
  const writeFile = jest.fn();
  const stderr = jest.fn();
  const stdout = jest.fn();
  const exit = await runModelCommand(["export", "ifc", ...source, "--out", "demo.ifc"], {
    repoRoot: process.cwd(), stdout, stderr, writeFile, readFile: jest.fn(), readFileIfExists: jest.fn(),
  });
  expect(exit).toBe(1);
  expect(stderr).toHaveBeenCalledTimes(1);
  expect(stderr).toHaveBeenCalledWith(expect.stringMatching(/could not load its own code \(ERR_MODULE_NOT_FOUND\).*npm ci/i));
  expect(stderr.mock.calls.flat().join(" ")).not.toContain("private module path");
  expect(stdout).not.toHaveBeenCalled();
  expect(writeFile).not.toHaveBeenCalled();
});
