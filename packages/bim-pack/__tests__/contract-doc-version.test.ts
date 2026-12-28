/**
 * @jest-environment node
 *
 * The contract version named in the docs is the one the code enforces. The
 * short guide (`docs/ADD-ON-CONTRACT.md`) and the full reference
 * (`PACK-CONTRACT.md`) each say which version they describe; a contract bump
 * that forgets either one fails here.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { PACK_CONTRACT_VERSION } from "@permitzip/bim-pack";

const PACKAGE = path.resolve(__dirname, "..");
const REPO = path.resolve(PACKAGE, "../..");

function read(file: string): string {
  return readFileSync(file, "utf8");
}

describe("contract version in the docs", () => {
  it("PACK-CONTRACT.md is titled with the code's contract version", () => {
    const title = (read(path.join(PACKAGE, "PACK-CONTRACT.md")).split("\n")[0] ?? "").trimEnd();
    expect(title).toBe(`# MutinyBIM pack contract, version ${PACK_CONTRACT_VERSION}`);
  });

  it("docs/ADD-ON-CONTRACT.md states the code's contract version", () => {
    const status = read(path.join(REPO, "docs", "ADD-ON-CONTRACT.md")).match(/The contract is at version (\d+\.\d+\.\d+)\./);
    expect(status?.[1]).toBe(PACK_CONTRACT_VERSION);
  });
});
