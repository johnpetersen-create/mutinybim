import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { kitFunctionIndex } from "@permitzip/bim-script";
import { z } from "zod";

const checked = z.looseObject({
  status: z.literal("ok"),
  findings: z.array(z.unknown()).optional(),
  warnings: z.array(z.unknown()).optional(),
});
const kitWarning = z.looseObject({ line: z.number().int().positive(), rule: z.literal("kit"), message: z.string() });

// Linked hosts send several warnings under rule "kit". Only this exact diagnostic
// from kitUseWarnings says a function is absent. An omitted ctx is a different error.
const missingFunction = /^Line (\d+) calls ([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*), but the kit's \2 has no \3\./;

function mismatch(warning: unknown) {
  const kit = kitWarning.safeParse(warning).data;
  if (!kit) return;
  const match = missingFunction.exec(kit.message);
  if (!match || Number(match[1]) !== kit.line) return;
  const name = `${match[2]}.${match[3]}`;
  // The search index folds case, but a script must use the exact spelling.
  if (kitFunctionIndex().find(name)?.name !== name) return;
  return {
    line: kit.line, rule: "kit", code: "linked_kit_mismatch", name,
    message: `The local script reference lists ${name}, but the linked model's host reports that its kit lacks this function.`,
  };
}

/** Discovery is local. The linked host checks and runs the script with its own kit. */
export function linkedScriptCheck(result: CallToolResult): CallToolResult {
  if (result.isError) return result;
  const block = result.content?.[0];
  let raw: unknown;
  if (block?.type === "text") {
    try { raw = JSON.parse(block.text); } catch { return result; }
  }
  const text = checked.safeParse(raw).data;
  const structured = checked.safeParse(result.structuredContent).data;
  // Never replace a refusal, or guess when a host has changed its response shape.
  if ((block?.type === "text" && !text) || (result.structuredContent && !structured)) return result;

  // MCP can carry the same check twice. Keep the verdict and advice consistent
  // without copying unrelated fields between the two representations.
  const issues = new Map<string, NonNullable<ReturnType<typeof mismatch>>>();
  function separate({ warnings = [], ...body }: z.infer<typeof checked>) {
    const rest = warnings.filter(warning => {
      const issue = mismatch(warning);
      if (issue) issues.set(`${issue.line}:${issue.name}`, issue);
      return !issue;
    });
    return { ...body, ...(rest.length ? { warnings: rest } : {}) };
  }
  const plain = text && separate(text);
  const data = structured && separate(structured);
  if (!issues.size) return result;
  const blockRun = (body: z.infer<typeof checked>) => ({
    ...body, status: "has_issues", findings: [...(body.findings ?? []), ...issues.values()],
    next: "Stop before preview. Ask the linked host's operator to update its script kit, then repeat bim_check_output with the same model_id.",
  });
  return {
    ...result,
    ...(plain && block?.type === "text" ? { content: [{ ...block, text: JSON.stringify(blockRun(plain)) }, ...result.content.slice(1)] } : {}),
    ...(data ? { structuredContent: blockRun(data) } : {}),
  };
}
