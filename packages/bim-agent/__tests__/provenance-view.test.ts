/**
 * @jest-environment node
 * @mutinybim-bare-kernel
 */
// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { cleanForRecord, extractDeclaredReads, sha384Of, summarizeDeclaredReads } from "../src/provenance-view";

jest.mock("@permitzip/bim-mcp", () => {
  throw new Error("The approval view must work without starting the tool server.");
});

it("renders evidence without loading the server and hashes the exact UTF-8 script", async () => {
  const script = 'const tool = { reads: { kinds: ["wall", "door"] } }; // 北 /tmp/demo.ifc';
  expect(summarizeDeclaredReads(extractDeclaredReads(script))).toEqual(["wall", "door"]);
  expect(cleanForRecord(script)).not.toContain("/tmp/demo.ifc");
  expect(await sha384Of(script)).toBe("sha384:" + createHash("sha384").update(script).digest("hex"));
});
