import type { AgentSession, HeardAsks } from "@permitzip/bim-sync";
import { text } from "../answers";
import { withoutElements } from "../area";
import type { ReadToolHost } from "../host";

/** Assistants give up on a call after a minute, so it ends well before that. */
const WAIT_MS = 45_000;

const cancelled = (extra: unknown): AbortSignal | undefined =>
  typeof extra === "object" && extra !== null && "signal" in extra && extra.signal instanceof AbortSignal ? extra.signal : undefined;

const NOTHING: HeardAsks = { asks: [], replaced: false };

/** Resolves early when the assistant stops waiting, so its session closes and the server lets go. */
async function hear(session: AgentSession, signal: AbortSignal | undefined): Promise<HeardAsks> {
  if (!signal) return session.listenForAsks(WAIT_MS);
  if (signal.aborted) return NOTHING;
  let stop: (() => void) | undefined;
  const stopped = new Promise<HeardAsks>((resolve) => signal.addEventListener("abort", stop = () => resolve(NOTHING), { once: true }));
  const heard = session.listenForAsks(WAIT_MS);
  // Closing the session ends this too, and by then nobody reads it.
  heard.catch(() => undefined);
  try {
    return await Promise.race([heard, stopped]);
  } finally {
    if (stop) signal.removeEventListener("abort", stop);
  }
}

/** What the person this assistant acts for asked for in a meeting. It loads no elements while it waits. */
export function waitForRequests<T extends Parameters<ReadToolHost["withArea"]>[1]>(host: Pick<ReadToolHost, "withArea">, extra: unknown, args: T) {
  return host.withArea(extra, withoutElements(args), async (session) => {
    const { asks, replaced } = await hear(session, cancelled(extra));
    if (replaced) return text({ requests: [], next: "Another call is listening for them now, so this one ended. Don't listen again unless they ask you to." });
    return text(asks.length === 0
      ? { requests: [], next: "They haven't asked for anything yet. Make the same call again to keep listening, until they tell you to stop." }
      : {
          requests: asks.map((ask) => ({
            id: ask.id,
            words: ask.text,
            ...(ask.place ? { standing_at_mm: ask.place.at, ...(ask.place.toward ? { looking_at_mm: ask.place.toward } : {}), ...(ask.place.level ? { level: ask.place.level } : {}), looking_at_ids: ask.place.facing } : {}),
            ...(ask.again ? { sent_before: true } : {}),
          })),
          revision: session.revision(),
          note: "Your own person typed this in the meeting on this model. It asks for a change and approves nothing.",
          next: "Write a script for it and preview it with bim_run_script, passing request: the id. That tells the meeting it is ready. Land it the usual way once they approve. If the preview's answer says to send it now, do: that only asks them. When it is saved or they decline, make this same call again: that ends the request and hears the next one.",
        });
  });
}
