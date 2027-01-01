// SPDX-License-Identifier: Apache-2.0
import { createHash, randomUUID } from "node:crypto";
import { parseContentDigest } from "@permitzip/bim-kernel";
import { pdfLimit } from "./pdf-file";
import { decodeUploadParts } from "./upload-parts";
import { uploadInput } from "./uploads";

export { pdfLimit };
type Session = { readonly user: string; readonly grantId: string; readonly runId: string };
type Transfer = Session & {
  expectedDigest: string | undefined;
  model: string; name: string; data: Buffer; offset: number; expires: number; timer: NodeJS.Timeout;
};
export type PdfPart = { bytes: Buffer; name: string } | { upload: string; offset: string };
/** Transient, sequential uploads. One partial PDF per user, 64 MiB per host. */
export function pdfParts() {
  const pending = new Map<string, Transfer>();
  const ttl = 10 * 60_000;
  return (session: Session, model: string, values: Record<string, string>): PdfPart | undefined => {
    const { name, totalBytes, upload, offset, expectedDigest, ...parts } = values;
    // Reconnecting is opt-in. Pin the entire original before accepting its first chunk.
    const pin = expectedDigest === undefined ? null : parseContentDigest(expectedDigest);
    if (expectedDigest !== undefined && (!pin || pin.alg === "sha256")) return;
    const chunk = decodeUploadParts(parts);
    if (!chunk || !name || !/\.pdf$/i.test(name) || /[\u202a-\u202e\u2066-\u2069]/u.test(name)) return;
    const size = totalBytes === undefined ? chunk.length : Number(totalBytes);
    const input = uploadInput.safeParse({ name, size });
    if (!input.success || size > pdfLimit || name !== input.data.name || chunk.length > size) return;
    const complete = (bytes: Buffer) => {
      if (!bytes.subarray(-1024).toString("latin1").trimEnd().endsWith("%%EOF")) return;
      if (pin && createHash(pin.alg).update(bytes).digest("hex") !== pin.hex) return;
      return { name, bytes };
    };
    let token = upload;
    const { user, grantId, runId } = session;
    if (token === undefined) {
      if (offset !== undefined || !chunk.subarray(0, 5).equals(Buffer.from("%PDF-"))) return;
      if (size === chunk.length) return complete(chunk);
      const rows = [...pending.values()];
      if (rows.some(row => row.user === user) || rows.reduce((n, row) => n + row.data.length, size) > 2 * pdfLimit) return;
      const id = randomUUID();
      token = id;
      const timer = setTimeout(() => pending.delete(id), ttl).unref();
      pending.set(token, { user, grantId, runId, expectedDigest, model, name, data: Buffer.alloc(size), offset: 0, expires: Date.now() + ttl, timer });
    }
    const row = pending.get(token);
    if (!row || row.expires <= Date.now() || row.model !== model || row.user !== user || row.grantId !== grantId ||
        row.expectedDigest !== expectedDigest || (!pin && row.runId !== runId) ||
        row.name !== name || row.data.length !== size || row.offset + chunk.length > size ||
        String(row.offset) !== (offset ?? "0")) return;
    chunk.copy(row.data, row.offset);
    row.offset += chunk.length;
    if (row.offset < size) return { upload: token, offset: String(row.offset) };
    pending.delete(token);
    clearTimeout(row.timer);
    return complete(row.data);
  };
}
