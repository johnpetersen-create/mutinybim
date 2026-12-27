import type { MutinyIo } from "./cli";
import { parseFlags, targetsServer, UsageError } from "./options";

/** Checking original files needs no model, add-ons, script runner or MCP host. */
export async function runMutiny(argv: readonly string[], io: MutinyIo): Promise<number> {
  const [command, ...rest] = argv;
  if (command !== "audience-preflight" && command !== "plot-receipt" && command !== "doctor") return (await import("./cli")).runModelCommand(argv, io);
  try {
    // Read only: loads its own packages inside the check, so a broken install is reported, not thrown.
    if (command === "doctor") return await (await import("./doctor")).runDoctor(rest, io);
    const parsed = parseFlags(rest);
    if (targetsServer(parsed)) throw new UsageError("Unsupported remote command.");
    if (command === "plot-receipt") {
      const [file] = parsed.positional, expectation = parsed.named.get("expect");
      const dest = parsed.named.get("out");
      if (!file || parsed.positional.length !== 1 || !expectation) throw new UsageError("Use mutiny plot-receipt <author.pdf> --expect <review.json> [--out <receipt.json>].");
      if (dest && !dest.toLowerCase().endsWith(".json")) throw new UsageError("Write the receipt to a new .json file, separate from the author PDF.");
      if (dest && await io.readFileIfExists(dest) !== null) {
        io.stderr("Choose a new receipt filename. Existing files are not overwritten.");
        return 1;
      }
      const { inspectReceivedPlot } = await import("@permitzip/bim-mcp-packs/drawings/external-plot");
      const receipt = await inspectReceivedPlot(await io.readFile(file), JSON.parse(new TextDecoder().decode(await io.readFile(expectation))));
      const result = JSON.stringify(receipt, null, 2);
      if (dest) await io.writeFile(dest, new TextEncoder().encode(result + "\n"));
      io.stdout(parsed.on.has("json") ? result : result + "\n");
      return receipt.assessment.status === "matches_selected_controls" ? 0 : 1;
    }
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
