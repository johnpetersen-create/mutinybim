/** The process side of `ChildLine`: one request on stdin, one answer on stdout. Shared by a run (`child.ts`) and a lookup (`lookup-child.ts`). */
import { getHeapStatistics } from "node:v8";
import { NEVER_FINISHED_WORDS, UNAWAITED_WORDS, type ChildLine } from "./protocol";

function say(line: ChildLine): void {
  process.stdout.write(`${JSON.stringify(line)}\n`);
}

/**
 * "Line 12: " for an error raised while the script's own code was on the
 * stack (type stripping keeps every line where it was), else "".
 */
export function scriptLineOf(err: unknown): string {
  const at = /\bscript\.ts:(\d+)(?::\d+)?/.exec(errorField(err, "stack"));
  return at ? `Line ${at[1]}: ` : "";
}

/** A field of an error from any realm: the script's errors come from its own context's Error. */
function errorField(err: unknown, field: "message" | "stack"): string {
  const value: unknown = typeof err === "object" && err !== null ? Reflect.get(err, field) : undefined;
  return typeof value === "string" ? value : "";
}

export function scriptErrorWords(err: unknown): string {
  return `${scriptLineOf(err)}${errorField(err, "message") || String(err)}`;
}

/** Says it is ready, then answers the request on stdin once. `stopped` words an error from it. */
export function answerOnce(runOnce: (raw: string) => Promise<ChildLine>, stopped: (err: unknown, words?: string) => ChildLine): void {
  say({ ready: true, heapLimitMb: getHeapStatistics().heap_size_limit / 1048576 });
  let raw = "";
  let answered = false;
  /** One answer per run: whichever comes first. */
  const answer = (line: ChildLine): void => {
    if (answered) return;
    answered = true;
    say(line);
  };
  // A promise the script made and didn't await was rejected: Node would end this process with no answer, and the host could only call that a machine fault.
  process.on("unhandledRejection", (err: unknown) => {
    answer(stopped(err, `${scriptErrorWords(err)} ${UNAWAITED_WORDS}`));
  });
  // Nothing left to wait for and still no answer: say why instead of exiting silently.
  process.on("beforeExit", () => {
    answer({ ok: false, message: NEVER_FINISHED_WORDS });
  });
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => {
    raw += chunk;
  });
  process.stdin.on("end", () => {
    runOnce(raw)
      .then(answer)
      .catch((err: unknown) => {
        answer(stopped(err));
      });
  });
}
