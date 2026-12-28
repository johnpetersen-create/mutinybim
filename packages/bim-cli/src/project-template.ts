// SPDX-License-Identifier: Apache-2.0
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { exportProjectReference, instantiateProjectTemplate, sealProjectTemplate } from "@permitzip/bim-kernel/received-files";
import type { MutinyIo } from "./cli";

const help = `mutiny template
  template seal <reference-structure.json>                     validate and print a reference receipt
  template extract <existing-workspace.json>                   print only its retained reference
  template preview <reference-receipt.json> --project <id> [--optional <discipline,...>]
  template scaffold <reference-receipt.json> --project <id> [--optional <discipline,...>] --root <new-folder>

The reference and preview commands only print JSON. Scaffold creates a brand-new local project folder, never overwriting an existing folder.
`;

export async function runProjectTemplate(args: readonly string[], io: MutinyIo): Promise<number> {
  const [action, file, ...flags] = args;
  if (!action || ["help", "-h", "--help"].includes(action)) { io.stdout(help); return 0; }
  if (!["seal", "extract", "preview", "scaffold"].includes(action) || !file || file.startsWith("--")) throw new Error(help);
  const allowed = action === "scaffold" ? ["--project", "--optional", "--root"] : action === "preview" ? ["--project", "--optional"] : [];
  const chosen = new Map<string, string>();
  for (let i = 0; i < flags.length; i++) {
    const option = flags[i];
    if (option === undefined) throw new Error(help);
    if (option === "--json" && !chosen.has(option)) { chosen.set(option, "on"); continue; }
    const value = flags[++i];
    if (!allowed.includes(option) || chosen.has(option) || !value || value.startsWith("--")) throw new Error(help);
    chosen.set(option, value);
  }
  const raw: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await io.readFile(resolve(file))));
  if (action === "seal" || action === "extract") {
    io.stdout(JSON.stringify(action === "seal" ? sealProjectTemplate(raw) : exportProjectReference(raw), null, 2));
    return 0;
  }
  const projectId = chosen.get("--project");
  if (!projectId) throw new Error("Specify a new project ID.");
  const plan = instantiateProjectTemplate({ template: raw, projectId, enableOptional: chosen.get("--optional")?.split(",") ?? [] });
  if (action === "preview") { io.stdout(JSON.stringify(plan, null, 2)); return 0; }
  const target = chosen.get("--root");
  if (!target) throw new Error("Choose a new project folder to scaffold.");
  const root = resolve(target);
  try { await mkdir(root, { mode: 0o700 }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error("That folder already exists. Scaffold into a new folder.");
    throw error;
  }
  try {
    for (const folder of plan.folders) await mkdir(join(root, folder.path), { recursive: true, mode: 0o700 });
    await writeFile(join(root, "workspace.json"), JSON.stringify(plan, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  } catch {
    throw new Error("The new folder is incomplete. No existing project was overwritten. Inspect the new folder before retrying.");
  }
  io.stdout(JSON.stringify({ status: "created", projectId, folders: plan.folders.length,
    referenceDigest: plan.referenceTemplate.sha256, workspace: join(root, "workspace.json") }));
  return 0;
}
