import { MAIN_LINE_ID, parseBranchModelId } from "@permitzip/bim-kernel";
import type { AgentSession } from "@permitzip/bim-sync";
import { NO_AREA } from "./area";
import type { ModelAccess } from "./host";

/** One budget covers all copies in a script read. */
export const SCRIPT_BRANCH_WAIT_MS = 20_000;

export const baseModelOf = (modelId: string): string => parseBranchModelId(modelId)?.baseModelId ?? modelId;

type Reader = { readonly withModel: ModelAccess["withModel"] };
type Target = { readonly project_id: string };

/** Opens one line as the caller; null when it isn't theirs to read (or the host opened something else). */
export async function openLine<T>(
  host: Reader,
  extra: unknown,
  target: Target,
  line: { readonly id: string; readonly modelId: string },
  work: (session: AgentSession) => T | Promise<T>,
  options?: { readonly fullModel?: boolean },
): Promise<T | null> {
  try {
    return await host.withModel(extra, { project_id: target.project_id, model_id: line.modelId, ...(options?.fullModel ? {} : { level: NO_AREA }), ...(line.id === MAIN_LINE_ID ? { branch: "main" } : {}) }, async (session) =>
      session.model().modelId === line.modelId ? work(session) : null);
  } catch {
    return null;
  }
}

/** The answer if it comes by `endsAt`; undefined when it is late or fails. */
export async function inTime<T>(answer: Promise<T>, endsAt: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((done) => { timer = setTimeout(() => done(undefined), Math.max(0, endsAt - Date.now())); });
  try {
    return await Promise.race([answer.catch(() => undefined), late]);
  } finally {
    clearTimeout(timer);
  }
}
