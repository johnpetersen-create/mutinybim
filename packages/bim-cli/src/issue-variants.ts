// SPDX-License-Identifier: Apache-2.0
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { IssueVariantSelection } from "@permitzip/bim-kernel";
import type { MutinyIo } from "./cli";

export const ISSUE_VARIANTS_USAGE = `mutiny variants pin <model.json>
mutiny variants prepare <model.json> --spec <variants.json> --snapshot <digest> --out <new-directory>
  Prepare two review PDFs and exact receipts locally. No issue or signature is made.
`;

const ids = z.array(z.string());
const selectionsSchema: z.ZodType<readonly IssueVariantSelection[]> = z.array(z.looseObject({
  id: z.string(),
  name: z.string(),
  projectLabel: z.string(),
  monochrome: z.boolean(),
  sheets: z.array(z.looseObject({
    sheetId: z.string(),
    title: z.string(),
    number: z.string(),
    views: z.array(z.looseObject({ viewportId: z.string(), title: z.string(), wallIds: ids })),
    noteIds: ids,
  })),
}));

const decode = new TextDecoder("utf-8", { fatal: true });

export async function runIssueVariantsCommand(args: readonly string[], io: Pick<MutinyIo, "readFile" | "stdout" | "stderr">): Promise<number> {
  const [action, sourcePath, ...flags] = args;
  if (action === "--help" || action === "help") { io.stdout(ISSUE_VARIANTS_USAGE); return 0; }
  if (!sourcePath || sourcePath.startsWith("--") || (action !== "pin" && action !== "prepare")) throw new Error(ISSUE_VARIANTS_USAGE);
  const values = new Map<string, string>();
  for (let i = 0; i < flags.length; i += 2) {
    const flag = flags[i] ?? "";
    const value = flags[i + 1];
    if (action !== "prepare" || !["--snapshot", "--spec", "--out"].includes(flag) || values.has(flag) || !value || value.startsWith("--")) throw new Error(ISSUE_VARIANTS_USAGE);
    values.set(flag, value);
  }
  // Loaded after the usage checks, so help and a mistyped command answer at once.
  (await import("@permitzip/bim-first-party")).installFirstPartyAddOns();
  const { issueVariantSnapshotPin } = await import("@permitzip/bim-kernel");
  const { parseModelFile } = await import("./model-file");
  const model = parseModelFile(decode.decode(await io.readFile(sourcePath)), sourcePath);
  const pin = issueVariantSnapshotPin(model);
  if (action === "pin") {
    io.stdout(JSON.stringify({ revision: model.revision, snapshot: pin }, null, 2) + "\n");
    return 0;
  }
  const expected = values.get("--snapshot");
  const spec = values.get("--spec");
  const output = values.get("--out");
  if (!expected || !spec || !output) throw new Error(ISSUE_VARIANTS_USAGE);
  if (pin !== expected) throw new Error("The saved model no longer matches the retained snapshot. Review both variants again.");
  const selections: unknown = JSON.parse(decode.decode(await io.readFile(spec)));
  if (!Array.isArray(selections) || selections.length !== 2) throw new Error("Give two variant selection objects in one JSON array.");
  const read = selectionsSchema.safeParse(selections);
  if (!read.success) throw new Error(`${spec} can't be used: ${read.error.issues.slice(0, 3).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}.`);
  const { prepareIssueVariants } = await import("@permitzip/bim-sheets");
  const prepared = await prepareIssueVariants(model, expected, read.data);
  await mkdir(output, { mode: 0o700 });
  for (const artifact of prepared) {
    const destination = join(output, artifact.receipt.id);
    await mkdir(destination, { mode: 0o700 });
    await writeFile(join(destination, artifact.receipt.pdf.file), artifact.pdf, { flag: "wx", mode: 0o600 });
    await writeFile(join(destination, "receipt.json"), artifact.receiptBytes, { flag: "wx", mode: 0o600 });
  }
  io.stdout(JSON.stringify({ status: "prepared_not_issued", snapshot: pin,
    variants: prepared.map((artifact) => ({ id: artifact.receipt.id, receipt: artifact.receiptDigest, pages: artifact.receipt.pages.length })) }, null, 2) + "\n");
  return 0;
}
