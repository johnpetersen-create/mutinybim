/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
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
