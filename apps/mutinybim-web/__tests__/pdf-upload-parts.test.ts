/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { pdfUploads } from "../src/pdf-upload-script";
import { pdfLimit, pdfParts } from "../src/pdf-upload-parts";

const session = { user: "person", grantId: "grant", runId: "run" };
const name = "sample.pdf";
function encode(bytes: Buffer, size: number) {
  const values: Record<string, string> = { name, totalBytes: String(size) };
  bytes.toString("base64").match(/.{1,400}/g)?.forEach((part, index) => { values["part" + index] = part; });
  return values;
}

test("transfers a large document sequentially and only for the original target, person, grant and session", () => {
  const read = pdfParts();
  const pdf = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(12 * 1024 ** 2, 32), Buffer.from("\n%%EOF")]);
  const chunk = 2 * 1024 ** 2;
  let next = read(session, "main", encode(pdf.subarray(0, chunk), pdf.length));
  if (!next || !("upload" in next)) throw new Error("Expected an incomplete document");
  const part = { ...encode(pdf.subarray(chunk, chunk * 2), pdf.length), ...next };
  for (const change of [{ user: "other" }, { grantId: "other" }, { runId: "other" }])
    expect(read({ ...session, ...change }, "main", part)).toBeUndefined();
  expect(read(session, "other", part)).toBeUndefined();
  expect(read(session, "main", { ...part, offset: "10" })).toBeUndefined();
  expect(read(session, "main", { ...part, name: "other.pdf" })).toBeUndefined();
  for (let offset = chunk; offset < pdf.length; offset += chunk) {
    if (!next || !("upload" in next)) throw new Error("Early completion");
    expect(next.offset).toBe(String(offset));
    next = read(session, "main", { ...encode(pdf.subarray(offset, offset + chunk), pdf.length), ...next });
  }
  if (!next || !("bytes" in next)) throw new Error("Incomplete document");
  expect(next.bytes.equals(pdf)).toBe(true);
  expect(read(session, "main", part)).toBeUndefined();
});

test("checks bounds, structure, file names, base64 encoding and incomplete transfer expiry", () => {
  const read = pdfParts();
  const file = Buffer.from("%PDF-1.4\n%%EOF");
  const complete = encode(file, file.length);
  const invalid: Record<string, string>[] = [{ name: "../sample.pdf" }, { name: "sheet.html" }, { extra: "something" },
    { totalBytes: String(pdfLimit + 1) }, { part0: complete.part0 + " " }, { part0: Buffer.from("no header").toString("base64") }];
  for (const change of invalid)
    expect(read(session, "main", { ...complete, ...change })).toBeUndefined();
  const first = encode(file.subarray(0, 8), file.length);
  const token = read(session, "main", first);
  if (!token || !("upload" in token)) throw new Error("Expected a token");
  const now = jest.spyOn(Date, "now").mockReturnValue(Date.now() + 11 * 60_000);
  try { expect(read(session, "main", { ...encode(file.subarray(8), file.length), ...token })).toBeUndefined(); }
  finally { now.mockRestore(); }
});

test("a completed PDF can retry after an interrupted approval but still needs a current decision", async () => {
  const pdf = Buffer.from("%PDF-1.4\n%%EOF");
  const saves: string[] = [];
  const uploads = pdfUploads({
    allow: () => true,
    async save(_user, _model, filename, bytes, authorized) {
      expect(await authorized()).toBe(true);
      expect(Buffer.from(bytes)).toEqual(pdf);
      saves.push(filename);
      return { id: "00000000-0000-4000-8000-000000000052" };
    },
  });
  let revision = 2;
  let calls = 0;
  const open = (runId: string) => uploads({
    ...session, runId, projectId: "local", access: async () => "owner" as const, revision: async () => revision,
    approvals: {
      mode: "elicitation",
      async decide() {
        calls++;
        if (calls === 1) throw new Error("interrupted");
        if (calls === 2) return { approved: false, message: "waiting" };
        return { approved: true, by: "person" };
      },
    },
  });
  const target = { model_id: "local-model", branch: "main", script: { key: "host.pdf-upload", version: "1" } };
  const preview = await open("original")("bim_run_script", { ...target, values: encode(pdf, pdf.length) }, {});
  const body = JSON.parse(preview?.content[0]?.text ?? "{}") as { apply_with: { args: object } };
  const apply = (runId: string) => open(runId)("bim_apply_output", body.apply_with.args, {});
  await expect(apply("interrupted")).rejects.toThrow("interrupted");
  expect((await apply("retry"))?.content[0]?.text).toContain("waiting");
  revision++;
  expect((await apply("new-revision"))?.isError).toBe(true);
  expect(calls).toBe(2);
  expect(saves).toEqual([]);
  const fresh = await open("fresh")("bim_run_script", { ...target, values: encode(pdf, pdf.length) }, {});
  const next = JSON.parse(fresh?.content[0]?.text ?? "{}") as { apply_with: { args: object } };
  const retry = () => open("resumed")("bim_apply_output", next.apply_with.args, {});
  expect((await retry())?.isError).toBe(false);
  expect((await retry())?.isError).toBe(true);
  expect(calls).toBe(3);
  expect(saves).toEqual([name]);
});

test.each(["sha384", "sha512"])("resuming a %s pinned transfer verifies the complete file and keeps the same grant", algorithm => {
  const read = pdfParts();
  const pdf = Buffer.from("%PDF-1.4\nsample\n%%EOF");
  const expectedDigest = algorithm + ":" + createHash(algorithm).update(pdf).digest("hex");
  const first = { ...encode(pdf.subarray(0, 8), pdf.length), expectedDigest };
  const rest = encode(pdf.subarray(8), pdf.length);
  const resume = { ...session, runId: "new" };
  const begin = () => {
    const part = read(session, "main", first);
    if (!part || !("upload" in part)) throw new Error("Missing upload ID");
    return { ...part, ...rest, expectedDigest };
  };
  expect(read(session, "main", { ...first, expectedDigest: "bad" })).toBeUndefined();
  const finish = begin();
  expect(read(resume, "main", { ...rest, upload: finish.upload, offset: finish.offset })).toBeUndefined();
  expect(read(resume, "main", { ...finish, expectedDigest: algorithm + ":" + "0".repeat(algorithm === "sha384" ? 96 : 128) })).toBeUndefined();
  expect(read({ ...resume, grantId: "other" }, "main", finish)).toBeUndefined();
  expect(read({ ...resume, user: "other" }, "main", finish)).toBeUndefined();
  expect(read(resume, "other", finish)).toBeUndefined();
  expect(read(resume, "main", { ...finish, ...encode(Buffer.from("\nchange\n%%EOF"), pdf.length) })).toBeUndefined();
  expect(read(resume, "main", finish)).toBeUndefined();
  expect(read(resume, "main", begin())).toEqual({ name, bytes: pdf });
  expect(read(session, "main", { ...encode(pdf, pdf.length), expectedDigest })).toEqual({ name, bytes: pdf });
});
