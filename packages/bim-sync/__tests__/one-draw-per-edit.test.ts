/** @jest-environment node */
import type { Actor } from "@permitzip/bim-kernel";
import { SyncClient, type ClientMessage, type CommitOutcome, type SaveState } from "../src";
import { avery, jordan, settle, startHost } from "./support/b8-branch-host";

type Host = Awaited<ReturnType<typeof startHost>>;

/** Someone with the model open, whose page draws the whole building each time the client says what it looks like. */
function open(host: Host, actor: Actor, { copies = false, refuses = false } = {}) {
  const page = { draws: [] as { revision: number; waiting: number }[], outcomes: [] as CommitOutcome["status"][], saves: [] as SaveState[] };
  // A host that keeps its own copies answers "saved" only once the copy is, long after the edit itself.
  const conn = { id: actor.id, send: (data: string) => { client.receive(data); }, ...(copies ? { confirmSavedSnapshot: async () => true } : {}) };
  const send = (data: string) => {
    const asked = JSON.parse(data) as ClientMessage;
    if (!refuses || asked.type !== "command") return void host.main.hub.handle(conn, data);
    const outcome: CommitOutcome = { status: "rejected", authorizationRevision: "1", error: { code: "forbidden", message: "View only", elementIds: [] } };
    queueMicrotask(() => { client.receive(JSON.stringify({ type: "outcome", idempotencyKey: asked.request.idempotencyKey, outcome })); });
  };
  const client: SyncClient = new SyncClient(
    { send, close: () => { host.main.hub.leave(conn); } },
    actor,
    {
      onView: (_view, { confirmedRevision, pending }) => { page.draws.push({ revision: confirmedRevision, waiting: pending }); },
      onOutcome: (_request, { status }) => { page.outcomes.push(status); },
      onSaveState: (state) => { page.saves.push(state); },
    },
    60_000,
    { clientSessionId: `${actor.id}-tab`, meter: null, modelId: "site-1" },
  );
  host.main.hub.join(conn, { actorId: actor.id, canWrite: true });
  client.opened();
  return { ...page, client };
}

const airflow = { type: "set_terminal_cfm", terminalId: "sd-1", cfm: 380 } as const;

test.each([false, true])("an edit is drawn once by everyone who hears of it, and not again when it is saved (the host keeps copies: %s)", async (copies) => {
  const host = await startHost();
  const mine = open(host, avery, { copies }), theirs = open(host, jordan, { copies });
  await settle();
  const { revision } = await host.main.store.head();
  mine.draws.length = theirs.draws.length = 0;

  expect(mine.client.submit(airflow).ok).toBe(true);
  // At once, before the server has it.
  expect(mine.draws).toEqual([{ revision, waiting: 1 }]);
  expect(mine.saves.at(-1)?.pending).toBe(1);
  await settle();
  expect(mine.draws).toEqual([{ revision, waiting: 1 }, { revision: revision + 1, waiting: 0 }]);
  expect(theirs.draws).toEqual([{ revision: revision + 1, waiting: 0 }]);
  // The answer still reaches whoever waits for it, once, and the page says it is saved.
  expect(mine.outcomes).toEqual(["committed"]);
  expect(mine.saves.at(-1)?.pending).toBe(0);
});

test("a refused edit is taken off the drawing again", async () => {
  const host = await startHost();
  const page = open(host, avery, { refuses: true });
  await settle();
  const { revision } = await host.main.store.head();
  page.draws.length = 0;
  page.client.submit(airflow);
  await settle();
  expect(page.outcomes).toEqual(["rejected"]);
  expect(page.draws).toEqual([{ revision, waiting: 1 }, { revision, waiting: 0 }]);
  expect(page.saves.at(-1)?.pending).toBe(0);
});
