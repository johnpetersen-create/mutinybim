import type { MutinyIo } from "./cli";
import { parseFlags, targetsServer, UsageError } from "./options";

/** Checking original files needs no model, add-ons, script runner or MCP host. */
export async function runMutiny(argv: readonly string[], io: MutinyIo): Promise<number> {
  const [command, ...rest] = argv;
  if (command !== "audience-preflight") return (await import("./cli")).runModelCommand(argv, io);
  try {
    const parsed = parseFlags(rest);
    if (targetsServer(parsed)) throw new UsageError("Unsupported remote command.");
    const [request] = parsed.positional;
    const { runAudiencePreflight, AUDIENCE_PREFLIGHT_USAGE } = await import("./audience-preflight");
    if (!request || parsed.positional.length !== 1) throw new UsageError(`Use mutiny ${AUDIENCE_PREFLIGHT_USAGE}.`);
    const result = await runAudiencePreflight(request, parsed.named.get("out"), parsed.named.get("receipt"));
    io.stdout(JSON.stringify(result, null, 2));
    return result.status === "reviewable" ? 0 : 1;
  } catch (err) {
    if (err instanceof UsageError) {
      const { USAGE } = await import("./cli");
      io.stderr(`${err.message}\n\n${USAGE}`);
      return 2;
    }
    console.error("[mutiny] command failed", { command, err });
    io.stderr(err instanceof Error ? err.message : String(err));
    return 1;
  }
}
