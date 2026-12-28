/** @jest-environment node */
import { exampleFloorDrain, PARTS_EXTENDED_GEOMETRY_FEATURE, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { clientProtocol, type ServerMessage } from "../src";
import { admit, avery, BASE, expectLineage, settle, startCopies, type Session } from "./support/w11-copies";

async function save(session: Session, count: number) {
  const definition: PartTypeDefinition = { ...exampleFloorDrain(),
    geometry: Array.from({ length: count }, (_, i) => ({ kind: "box" as const, center: [i * 20, 0, 0], size: [10, 10, 10] })) };
  session.client.submit({ type: "save_part_types", types: [{ typeId: "the-type", definition }] });
  await settle();
  expect(session.outcomes.at(-1)).toMatchObject({ status: "committed" });
}

async function older(session: Session) {
  const { hub, principal } = session;
  const messages: ServerMessage[] = [];
  const conn = { id: "older", send: (data: string) => void messages.push(JSON.parse(data) as ServerMessage) };
  const current = clientProtocol();
  const protocol = { ...current, features: current.features.filter(f => f !== PARTS_EXTENDED_GEOMETRY_FEATURE) };
  hub.join(conn, principal);
  await hub.handle(conn, JSON.stringify({ type: "hello", actor: avery, lastRevision: -1, protocol }));
  expect(messages.at(-1)?.type).toBe("welcome");
  messages.length = 0;
  return { messages, compare: async (a: string, b: string) => {
    await hub.handle(conn, JSON.stringify({ type: "lineage_compare", requestId: "check", a, b }));
    return messages.at(-1);
  } };
}

it("compares both directions without sending unsupported definitions to an older page", async () => {
  const env = await startCopies();
  const editor = await admit(env, avery, BASE);
  await save(editor, 1);
  const copy = expectLineage(await editor.ask({ type: "lineage_create", name: "Study", role: "proposal" }), "lineage_saved").lineage;
  const branch = await admit(env, avery, BASE + "~" + copy.id);
  const current = await admit(env, avery, BASE);
  const old = await older(current);
  await save(branch, 64);
  expect(await old.compare("main", copy.id)).toMatchObject({ type: "lineage_compare_result", differences: [{ kind: "part_type" }] });
  old.messages.length = 0;
  await save(branch, 65);
  for (const [a, b] of [["main", copy.id], [copy.id, "main"]] as const) {
    const result = expectLineage(await current.ask({ type: "lineage_compare", a, b }), "lineage_compare_result");
    const field = result.differences[0]?.fields?.find(f => f.key === "definition");
    expect(a === "main" ? field?.after : field?.before).toMatchObject({ geometry: { length: 65 } });
    expect(await old.compare(a, b)).toMatchObject({ type: "request_refused", requestId: "check", reason: expect.stringMatching(/reload/i) });
  }
  expect(old.messages.some(m => m.type === "lineage_compare_result")).toBe(false);
});

it("withholds the rebased snapshot from an older branch page and requests a reload", async () => {
  const env = await startCopies();
  const main = await admit(env, avery, BASE);
  await save(main, 1);
  const opened = await main.client.request({ type: "branch_create", name: "Study" });
  if (opened.type !== "branch_saved") throw new Error("Expected a branch");
  const branch = await admit(env, avery, opened.branch.modelId);
  const old = await older(branch);
  await save(main, 65);
  expect(await branch.client.request({ type: "branch_rebase" })).toMatchObject({ type: "branch_rebase_result", status: "rebased" });
  expect(old.messages).toContainEqual(expect.objectContaining({ type: "denied", reason: expect.stringMatching(/reload/i) }));
  expect(old.messages.some(m => m.type === "welcome")).toBe(false);
});
