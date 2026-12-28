// SPDX-License-Identifier: Apache-2.0
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { audienceRuleSchema, audienceSchema, canonicalBytes } from "@permitzip/bim-kernel/audience";
import * as drawings from "@permitzip/bim-mcp-packs/drawings/audience-issue";
import { z } from "zod";

export const AUDIENCE_PREFLIGHT_USAGE = "audience-preflight <request.json> [--receipt <digest> --out <new-local-dir>]";
const requestSchema = z.object({
  audience: audienceSchema,
  rules: z.array(audienceRuleSchema).max(100),
  files: z.array(z.object({ id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/),
    kind: z.enum(drawings.AUDIENCE_FILE_TYPES), sha256: z.string().regex(/^sha256:[a-f0-9]{64}$/), file: z.string().min(1) }).strict()).min(1).max(24),
}).strict();

export async function runAudiencePreflight(path: string, out?: string, reviewed?: string) {
  if (Boolean(out) !== Boolean(reviewed)) throw new Error("Enter the reviewed receipt digest and a new local staging directory together.");
  let request: z.infer<typeof requestSchema>;
  try { request = requestSchema.parse(JSON.parse(await readFile(path, "utf8"))); }
  catch { throw new Error("The audience request must name an audience, exact files and literal phrase rules."); }
  const base = dirname(resolve(path));
  const files: drawings.AudienceIssueFile[] = [];
  let total = 0;
  for (const { file, ...pin } of request.files) {
    let bytes: Uint8Array | null = null;
    try {
      const source = resolve(base, file);
      const entry = await stat(source);
      if (entry.isFile() && entry.size <= drawings.MAX_AUDIENCE_FILE_BYTES && total + entry.size <= 60 * 1024 * 1024) {
        bytes = await readFile(source);
        total += bytes.byteLength;
      }
    } catch { /* Missing evidence becomes a blocking finding at the artifact id. */ }
    files.push({ ...pin, bytes });
  }
  const preflight = await drawings.preflightAudiencePackage({ audience: request.audience, rules: request.rules, files });
  if (!out || preflight.status === "blocked") return preflight;
  if (reviewed !== preflight.digest) throw new Error("The staged input or audience no longer matches the reviewed receipt.");
  // No destination is created until every actual byte passes the recheck.
  await mkdir(out, { mode: 0o700 });
  for (const file of files) {
    if (!file.bytes) throw new Error(`The file for ${file.id} could not be read, so it can't be staged.`);
    await writeFile(join(out, `${file.id}.${file.kind}`), file.bytes, { flag: "wx", mode: 0o600 });
  }
  await writeFile(join(out, "preflight.json"), canonicalBytes(preflight), { flag: "wx", mode: 0o600 });
  return preflight;
}
