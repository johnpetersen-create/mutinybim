import { AsyncLocalStorage } from "node:async_hooks";

/** Where a script call's time went. The names are fixed in the code: never a model, person, script or record. */
export interface CallStages {
  readonly tool: string;
  /** The whole call, a person's approval included. */
  readonly ms: number;
  /** Each stage's own time: a stage inside another counts once, in the inner one. */
  readonly stages: Readonly<Record<string, number>>;
  /** Time in no stage below. */
  readonly unnamedMs: number;
  /** What the script itself took, as its runner reports it: part of the stages that wait for it. */
  readonly scriptMs?: number;
}

interface Frame {
  readonly spent: Map<string, number>;
  /** Time the stages inside this one took. */
  inner: number;
  script: { ms: number } | undefined;
  readonly call: Frame | undefined;
}

/** A call slower than this is logged, not counting a person's approval. */
export const SLOW_CALL_MS = 5_000;
export const APPROVAL_STAGE = "wait for approval";

const current = new AsyncLocalStorage<Frame>();

/** Runs one tool call and hands `report` where its time went, however it ends. */
export async function withStages<T>(tool: string, work: () => Promise<T>, report: (call: CallStages) => void = logSlowCall): Promise<T> {
  const frame: Frame = { spent: new Map(), inner: 0, script: undefined, call: undefined };
  const since = performance.now();
  try {
    return await current.run(frame, work);
  } finally {
    const ms = performance.now() - since;
    report({
      tool,
      ms: Math.round(ms),
      stages: Object.fromEntries([...frame.spent].map(([name, spent]) => [name, Math.round(spent)])),
      unnamedMs: Math.max(0, Math.round(ms - frame.inner)),
      ...(frame.script ? { scriptMs: Math.round(frame.script.ms) } : {}),
    });
  }
}

/** Times `work` as a stage of the call it runs in. Outside a call it only runs it. */
export async function stage<T>(name: string, work: () => T | Promise<T>): Promise<T> {
  const outer = current.getStore();
  if (!outer) return work();
  const call = outer.call ?? outer;
  const frame: Frame = { spent: call.spent, inner: 0, script: undefined, call };
  const since = performance.now();
  try {
    return await current.run(frame, async () => work());
  } finally {
    const took = performance.now() - since;
    outer.inner += took;
    call.spent.set(name, (call.spent.get(name) ?? 0) + Math.max(0, took - frame.inner));
  }
}

/** The script's own time, as its runner measured it. */
export function noteScriptMs(ms: number): void {
  const frame = current.getStore();
  if (!frame) return;
  const call = frame.call ?? frame;
  call.script = { ms: (call.script?.ms ?? 0) + ms };
}

function logSlowCall(call: CallStages): void {
  if (call.ms - (call.stages[APPROVAL_STAGE] ?? 0) < SLOW_CALL_MS) return;
  // Standard error: a local server's standard output carries the protocol.
  console.error("[bim-mcp] a slow script call", call);
}
