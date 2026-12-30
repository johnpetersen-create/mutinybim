// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { pdfLimit } from "./pdf-file";
import { uploadInput } from "./uploads";

const chunkLimit = 2 * 1024 ** 2;
export { pdfLimit };
type Session = { readonly user: string; readonly grantId: string; readonly runId: string };
type Transfer = Session & {
  model: string; name: string; data: Buffer; offset: number; expires: number; timer: NodeJS.Timeout;
};
export type PdfPart = { bytes: Buffer; name: string } | { upload: string; offset: string };
/** MCP values have a 400-character limit and each request must fit inside 4 MiB of JSON. */
function decode(parts: Record<string, string>) {
  const count = Object.keys(parts).length;
  if (!count || count > Math.ceil(chunkLimit / 300)) return;
  let encoded = "";
  for (let i = 0; i < count; i++) {
    const part = parts["part" + i];
    if (!part || (i < count - 1 && part.length !== 400)) return;
    encoded += part;
  }
  const bytes = Buffer.from(encoded, "base64");
  if (!bytes.length || bytes.length > chunkLimit || bytes.toString("base64") !== encoded) return;
  return bytes;
}
/** Transient, sequential uploads. One partial PDF per user, 64 MiB per host. */
export function pdfParts() {
  const pending = new Map<string, Transfer>();
  const ttl = 10 * 60_000;
  const complete = (name: string, bytes: Buffer) =>
    bytes.subarray(-1024).toString("latin1").trimEnd().endsWith("%%EOF") ? { name, bytes } : undefined;
  return (session: Session, model: string, values: Record<string, string>): PdfPart | undefined => {
    const { name, totalBytes, upload, offset, ...parts } = values;
    const chunk = decode(parts);
    if (!chunk || !name || !/\.pdf$/i.test(name) || /[\u202a-\u202e\u2066-\u2069]/u.test(name)) return;
    const size = totalBytes === undefined ? chunk.length : Number(totalBytes);
    const input = uploadInput.safeParse({ name, size });
    if (!input.success || size > pdfLimit || name !== input.data.name || chunk.length > size) return;
    let token = upload;
    const { user, grantId, runId } = session;
    if (token === undefined) {
      if (offset !== undefined || !chunk.subarray(0, 5).equals(Buffer.from("%PDF-"))) return;
      if (size === chunk.length) return complete(name, chunk);
      const rows = [...pending.values()];
      if (rows.some(row => row.user === user) || rows.reduce((n, row) => n + row.data.length, size) > 2 * pdfLimit) return;
      const id = randomUUID();
      token = id;
      const timer = setTimeout(() => pending.delete(id), ttl).unref();
      pending.set(token, { user, grantId, runId, model, name, data: Buffer.alloc(size), offset: 0, expires: Date.now() + ttl, timer });
    }
    const row = pending.get(token);
    if (!row || row.expires <= Date.now() || row.model !== model || row.user !== user || row.grantId !== grantId ||
        row.runId !== runId || row.name !== name || row.data.length !== size || row.offset + chunk.length > size ||
        String(row.offset) !== (offset ?? "0")) return;
    chunk.copy(row.data, row.offset);
    row.offset += chunk.length;
    if (row.offset < size) return { upload: token, offset: String(row.offset) };
    pending.delete(token);
    clearTimeout(row.timer);
    return complete(name, row.data);
  };
}
