import { mkdtempSync, rmSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildScriptRunner, previewPart, ScriptSandbox } from "@permitzip/bim-script-runner";

async function build(root: string) {
  const dir = mkdtempSync(join(tmpdir(), "mutiny-part-preview-"));
  process.once("exit", () => rmSync(dir, { recursive: true, force: true }));
  const runnerDir = join(dir, "runner");
  await buildScriptRunner(runnerDir, root);
  return new ScriptSandbox({ runnerDir, workDir: join(dir, "work"), bindCurrentNode: !process.execPath.startsWith("/usr/") });
}

let sandbox: Promise<ScriptSandbox> | undefined;

export async function localPartPreview(req: IncomingMessage, root: string) {
  // Compile only after a valid, same-origin request. All tabs share one queue.
  const get = () => sandbox ??= build(root).catch((err: unknown) => {
    sandbox = undefined;
    throw err;
  });
  return previewPart(req, "local", {
    availability: async () => (await get()).availability(),
    run: async (user, run) => (await get()).run(user, run),
  });
}
