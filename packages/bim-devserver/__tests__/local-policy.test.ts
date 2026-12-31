/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLocalPolicyStore, LOCAL_POLICY_ROUTE } from "../src/local-policy";

async function library(file?: string) {
  const folder = mkdtempSync(join(tmpdir(), "local-policy-"));
  const path = join(folder, "policy.json");
  if (file !== undefined) writeFileSync(path, file);
  const store = createLocalPolicyStore(folder);
  const server = createServer((req, res) => {
    void store.handle(req, res, new URL(req.url ?? "/", "http://localhost"));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing local port");
  const url = "http://127.0.0.1:" + address.port + LOCAL_POLICY_ROUTE;
  return {
    store, path, folder,
    request: async (method: string, query = "", body?: unknown) => {
      const response = await fetch(url + query, {
        method, headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      });
      await response.text();
      return response.status;
    },
    close: () => {
      server.close();
      server.closeAllConnections();
      rmSync(folder, { force: true, recursive: true });
    },
  };
}

it("preserves an unreadable policy library instead of overwriting it with defaults", async () => {
  const lib = await library("{");
  try {
    expect(lib.store.policyFor("a").availability).toBe("unavailable");
    expect(await lib.request("PUT", "", { scope: "firm", lifecycleStage: "Design" })).toBe(503);
    expect(await lib.request("DELETE", "?scope=firm")).toBe(503);
    expect(readFileSync(lib.path, "utf8")).toBe("{");
  } finally {
    lib.close();
  }
});

it("keeps other project settings after a scoped clear and rejects an accidental global clear", async () => {
  const lib = await library();
  try {
    for (const scope of ["firm", "project:a", "project:b"]) {
      expect(await lib.request("PUT", "", { scope, lifecycleStage: scope })).toBe(200);
    }
    expect(await lib.request("DELETE")).toBe(400);
    expect(await lib.request("DELETE", "?scope=project:a")).toBe(200);
    const reopened = createLocalPolicyStore(lib.folder);
    expect(reopened.policyFor("a").lifecycleStage).toBe("firm");
    expect(reopened.policyFor("b").lifecycleStage).toBe("project:b");
  } finally {
    lib.close();
  }
});
