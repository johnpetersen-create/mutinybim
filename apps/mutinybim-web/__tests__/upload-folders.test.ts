/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { webRest } from "../src/db-supabase";
import { managedFiles } from "../src/managed-files";
import type { Fetch } from "../src/oauth";
import { folderChange } from "../src/upload-folders";
import { createUploads } from "../src/uploads";

const setup = (fetchImpl: Fetch) => {
  const config = { url: "https://example.test", secretKey: "test", fetchImpl };
  return createUploads(webRest(config), { id: "test", managed: managedFiles(config) });
};
const id = randomUUID(), other = randomUUID();
const create = { action: "create", name: "Plans", audience: "all", parentId: null } as const;
const file = {
  id: randomUUID(), model_id: "m", committed: true, size_bytes: 7, storage_backend_id: "test",
  category: "drawing", name: "plan.pdf", audience: "all",
};

test("folder commands validate ids, audience, previous values and path-free names", () => {
  for (const name of ["", "   ", ".", " .. ", "a/b", "a\\b", "a\nb", "a".repeat(101)]) {
    expect(folderChange.safeParse({ ...create, name }).success).toBe(false);
  }
  for (const bad of [
    { ...create, parentId: "root" }, { ...create, audience: "view" }, { ...create, model: "other" },
    { action: "rename", id, name: "Revised" }, { action: "remove", id },
    { action: "move", id, parentId: null }, { action: "file", id, expectedParentId: null },
  ]) expect(folderChange.safeParse(bad).success).toBe(false);
  expect(folderChange.parse({ ...create, name: "  Plans  " })).toEqual(create);
});

test("a viewer sees only shared folder metadata and direct files, scoped before pagination", async () => {
  const queries: URL[] = [];
  const uploads = setup(async input => {
    const url = new URL(input);
    queries.push(url);
    // Also return out-of-scope rows to test the final visibility check.
    if (url.pathname.endsWith("/storage_upload_folders")) return Response.json([
      { id, name: "Plans", audience: "all", parent_id: null, extra: "ignored" },
      { id: other, name: "Internal", audience: "editors", parent_id: null },
    ]);
    return Response.json([file, { ...file, id: other, audience: "editors", folder_id: other }, { ...file, id, folder_id: id }]);
  });
  expect(await uploads.folders.list("m", "view")).toEqual([{ id, name: "Plans", parentId: null, audience: "all" }]);
  expect(await uploads.list("m", "view", 2, id)).toEqual([{ ...file, id, folder_id: id }]);
  expect(await uploads.list("m", "view", 0, null)).toEqual([file]);
  expect(await uploads.folders.list("m", "edit")).toHaveLength(2);
  expect(await uploads.list("m", "owner")).toHaveLength(3);
  const filters = queries.map(url => Object.fromEntries(url.searchParams));
  expect(filters[0]).toMatchObject({ model_id: "eq.m", audience: "eq.all", order: "name,id", limit: "201" });
  expect(filters[1]).toMatchObject({
    model_id: "eq.m", audience: "eq.all", folder_id: "eq." + id, committed: "is.true",
    name: "neq.model-content", limit: "101", offset: "200", order: "created_at.desc,id",
  });
  expect(filters[2]).toMatchObject({ folder_id: "is.null" });
  expect(filters[3]).not.toHaveProperty("audience");
  expect(filters[4]).not.toHaveProperty("audience");
  expect(filters[4]).not.toHaveProperty("folder_id");
});

test("one server-side change checks the actor, model and stale parent together", async () => {
  const change = { action: "file", id, parentId: null, expectedParentId: other } as const;
  let calls = 0;
  const uploads = setup(async (input, init) => {
    expect(new URL(input).pathname).toBe("/rest/v1/rpc/web_change_upload_folder");
    expect(JSON.parse(String(init?.body))).toEqual({ p_user: "u", p_model: "m", p_change: change });
    return Response.json(++calls === 1 ? id : null);
  });
  expect(await uploads.folders.change("u", "m", { ...change, id: "bad" })).toBeNull();
  expect(await uploads.folders.change("u", "m", change)).toEqual({ id });
  expect(await uploads.folders.change("u", "m", change)).toBeNull();
  expect(calls).toBe(2);
});

test("an older host still lists unfiled uploads and never widens a requested folder", async () => {
  const uploads = setup(async input => {
    const url = new URL(input);
    if (url.pathname.endsWith("/storage_uploads") && !url.searchParams.has("folder_id")) return Response.json([file]);
    const code = url.searchParams.has("folder_id") ? "42703" : url.pathname.includes("/rpc/") ? "PGRST202" : "PGRST205";
    return Response.json({ code }, { status: 404 });
  });
  expect(await uploads.folders.list("m", "edit")).toBeNull();
  expect(await uploads.folders.change("u", "m", create)).toBeNull();
  expect(await uploads.list("m", "owner", 0, null)).toEqual([file]);
  expect(await uploads.list("m", "owner", 0, id)).toEqual([]);
  const failed = setup(async () => Response.json({ code: "42501" }, { status: 403 }));
  await expect(failed.folders.list("m", "edit")).rejects.toMatchObject({ code: "42501" });
  await expect(failed.folders.change("u", "m", create)).rejects.toMatchObject({ code: "42501" });
});
