/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
// @mutinybim-bare-kernel File browsing is independent of model add-ons.
import { editorFiles } from "../client/editor-files";

const base = "/api/models/demo/uploads/";
const tree = editorFiles("demo", base);
const folder = { id: "814a593e-995f-4acf-a34e-444f81c31b6c", name: "Details", parentId: null, audience: "all" };
const pdf = {
  id: "9710a733-0059-4185-b5ba-17e16ff63386", name: "Valve.pdf", parentId: folder.id,
  audience: "all", canOpenPdf: true,
};
const first = { page: 0, nextPage: 1, canEdit: true, folders: [folder], files: [pdf] };
const last = { page: 1, nextPage: null, canEdit: true, folders: [], files: [] };

afterEach(() => { jest.restoreAllMocks(); });

test("loads the full shared catalog by ID with fresh authorization and a single cancellation signal", async () => {
  const folder2 = { ...folder, id: "9820f0e1-6839-4a14-87c7-01c8d01dd730", parentId: folder.id, name: "Issued" };
  const later = { ...pdf, id: "64052573-9975-4db1-a145-b0892eb53a8e", parentId: folder2.id, canOpenPdf: false };
  const fetch = jest.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ ...first, canEdit: false, moreFields: true }))
    .mockResolvedValueOnce(Response.json({ ...last, canEdit: false, folders: [folder, folder2], files: [pdf, later] }));
  const { signal } = new AbortController();
  await expect(tree.list(signal)).resolves.toEqual({ canEdit: false, folders: [folder, folder2], files: [pdf, later] });
  expect(fetch.mock.calls).toEqual([
    ["/api/models/demo/uploads?tree=1&page=0", { signal, cache: "no-store" }],
    ["/api/models/demo/uploads?tree=1&page=1", { signal, cache: "no-store" }],
  ]);
});

test.each([
  { ...last, page: 0 },
  { ...last, nextPage: 1 },
  { ...last, nextPage: 3 },
  { ...last, canEdit: false },
])("refuses a repeated page, invalid continuation or changed access without returning partial files ($#)", async reply => {
  const fetch = jest.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json(first))
    .mockResolvedValueOnce(Response.json(reply));
  await expect(tree.list(new AbortController().signal)).rejects.toThrow("Files changed");
  expect(fetch).toHaveBeenCalledTimes(2);
});

test.each([
  { ...last, files: [{ ...pdf, canOpenPdf: "true" }] },
  { ...last, files: [{ ...pdf, parentId: "../other" }] },
  { ...last, folders: [{ ...folder, audience: "everyone" }] },
  { ...last, folders: [{ ...folder, id: "wrong" }] },
  { ...last, files: null },
  { ...last, nextPage: 1.5 },
])("discards the entire list if a later page is malformed ($#)", async reply => {
  jest.spyOn(console, "error").mockImplementation(() => {});
  jest.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json(first)).mockResolvedValueOnce(Response.json(reply));
  await expect(tree.list(new AbortController().signal)).rejects.toThrow("list model files");
});

test("surfaces a revoked grant on the last page instead of showing earlier rows", async () => {
  jest.spyOn(console, "error").mockImplementation(() => {});
  jest.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json(first))
    .mockResolvedValueOnce(Response.json({ error: "Access changed." }, { status: 403 }));
  await expect(tree.list(new AbortController().signal)).rejects.toThrow("Access changed.");
});

test("propagates an interrupted catalog read to the previous model's caller", async () => {
  const stopped = new DOMException("Switched models", "AbortError");
  jest.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json(first)).mockRejectedValueOnce(stopped);
  await expect(tree.list(new AbortController().signal)).rejects.toBe(stopped);
});
