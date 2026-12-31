/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { encodePng } from "@permitzip/bim-mcp";
import { showcaseUploads, type CoverScope } from "../src/showcase-uploads";

const scope: CoverScope = {
  user: "alex", grantId: "assistant", model: "m-studio",
  id: "release", link: "public-link", coverVersion: "original",
};
const original = encodePng(new Uint8Array(64 * 48 * 3).fill(64), 64, 48, { Description: "PRIVATE-NOTE".repeat(40) });
function parts(bytes: Uint8Array) {
  return Object.fromEntries((Buffer.from(bytes).toString("base64").match(/.{1,400}/g) ?? []).map((part, i) => ["part" + i, part]));
}

test("only a normalized copy survives staging, bound to the original user, grant and exact release", async () => {
  const uploads = showcaseUploads();
  const input = { ...scope };
  const token = await uploads.stage(input, parts(original));
  if (!token) throw new Error("Expected an upload");
  input.user = "other";
  const preview = uploads.preview(scope.user, scope.model, token);
  if (!preview) throw new Error("Expected a private preview");
  expect(preview.scope).toEqual(scope);
  const png = Buffer.from(preview.image);
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([960, 540]);
  expect(png.includes("PRIVATE-NOTE")).toBe(false);
  preview.image.fill(0);
  preview.scope.id = "other";
  expect(Buffer.from(uploads.get(scope, token) ?? []).equals(png)).toBe(true);
  expect(uploads.preview("other", scope.model, token)).toBeUndefined();
  expect(uploads.preview(scope.user, "other", token)).toBeUndefined();
  for (const change of [{ user: "other" }, { grantId: "other" }, { model: "other" }, { id: "other" },
    { link: null }, { link: "other" }, { coverVersion: "other" }]) {
    expect(uploads.get({ ...scope, ...change }, token)).toBeUndefined();
  }
  uploads.drop(token);
  expect(uploads.get(scope, token)).toBeUndefined();
  expect(uploads.preview(scope.user, scope.model, token)).toBeUndefined();
});

test("rejects incomplete and oversized transfers, invalid PNGs, corrupted checksums and trailing content", async () => {
  const uploads = showcaseUploads();
  const encoded = parts(original);
  const broken = Buffer.from(original);
  broken[broken.length - 1] = 0;
  const invalid: Record<string, string>[] = [
    {}, { part0: encoded.part0 ?? "" }, { ...encoded, part0: encoded.part0 + " " }, { ...encoded, extra: "text" },
    { part0: Buffer.from(original).toString("base64") }, parts(Buffer.alloc(2 * 1024 ** 2 + 1)),
    parts(Buffer.from("<svg/>")), parts(original.subarray(0, 8)), parts(broken),
    parts(Buffer.concat([original, Buffer.from("trailing")])), parts(encodePng(new Uint8Array(4097 * 3), 4097, 1)),
  ];
  for (const value of invalid) expect(await uploads.stage(scope, value)).toBeUndefined();
  expect(await uploads.stage(scope, encoded)).toBeDefined();
});

test("limits previews even across concurrent requests and expires both reads after thirty minutes", async () => {
  const uploads = showcaseUploads();
  const stage = () => uploads.stage({ ...scope, link: null }, parts(original));
  const token = await stage();
  if (!token) throw new Error("Expected a private upload");
  expect(await stage()).toBeDefined();
  expect((await Promise.all([stage(), stage()])).filter(Boolean)).toHaveLength(1);
  expect(await stage()).toBeUndefined();
  for (let i = 0; i < 13; i++) expect(await uploads.stage({ ...scope, user: "peer" + i }, parts(original))).toBeDefined();
  expect(await uploads.stage({ ...scope, user: "late" }, parts(original))).toBeUndefined();
  const now = jest.spyOn(Date, "now").mockReturnValue(Date.now() + 30 * 60_000);
  try {
    expect(uploads.get({ ...scope, link: null }, token)).toBeUndefined();
    expect(uploads.preview(scope.user, scope.model, token)).toBeUndefined();
    expect(await stage()).toBeDefined();
  } finally {
    now.mockRestore();
  }
});
