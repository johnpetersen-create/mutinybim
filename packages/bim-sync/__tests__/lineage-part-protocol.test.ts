/** @jest-environment node */
import { exampleFloorDrain, PARTS_EXTENDED_GEOMETRY_FEATURE, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { clientProtocol, type ServerMessage } from "../src";
import { admit, avery, BASE, expectLineage, settle, startCopies, type Session } from "./support/w11-copies";

async function save(session: Session, count: number, params: PartTypeDefinition["instanceParams"] = []) {
  const definition: PartTypeDefinition = { ...exampleFloorDrain(), ...(params.length > 0 ? { instanceParams: params } : {}),
    geometry: Array.from({ length: count }, (_, i) => ({ kind: "box" as const, center: [i * 20, 0, 0], size: [10, 10, 10] })) };
  session.client.submit({ type: "save_part_types", preserveInstanceParams: true, types: [{ typeId: "the-type", definition }] });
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

/**
 * One save accepts 80 parameters in each list. Saving 60 on Main, then 60 others on a copy that keeps the first 60,
 * stores 120 instance parameters. Setting 90 type values the part doesn't have adds 90 type parameters to its 4.
 */
async function startCrowdedCopy() {
  const params = (from: number) => Array.from({ length: 60 }, (_, i) => ({ name: `note_${from + i}`, label: `Note ${from + i}`, kind: "text" as const }));
  const env = await startCopies();
  const main = await admit(env, avery, BASE);
  await save(main, 1, params(0));
  const copy = expectLineage(await main.ask({ type: "lineage_create", name: "Study", role: "proposal" }), "lineage_saved").lineage;
  const branch = await admit(env, avery, BASE + "~" + copy.id);
  await save(branch, 2, params(60));
  branch.client.submit({ type: "set_parameters", id: "the-type", scope: "type", values: Object.fromEntries(Array.from({ length: 90 }, (_, i) => [`type_note_${i}`, "x"])) });
  await settle();
  expect(branch.outcomes.at(-1)).toMatchObject({ status: "committed" });
  return { env, main, branch, copy };
}

it("compares copies when a part's kept parameters add up to more than one save accepts", async () => {
  const { env, main, copy } = await startCrowdedCopy();
  const old = await older(await admit(env, avery, BASE));
  const result = expectLineage(await main.ask({ type: "lineage_compare", a: "main", b: copy.id }), "lineage_compare_result");
  expect(result.differences[0]?.fields?.find(f => f.key === "definition")?.after).toMatchObject({ instanceParams: { length: 120 }, typeParams: { length: 94 } });
  // This part uses no newer feature, so an older page reads it too.
  expect(await old.compare("main", copy.id)).toMatchObject({ type: "lineage_compare_result", differences: [{ kind: "part_type" }] });
});

it("shows the conflict when a branch with such a part is updated from Main", async () => {
  const { main, branch } = await startCrowdedCopy();
  await save(main, 3);
  const answer = await branch.client.request({ type: "branch_rebase" });
  expect(answer).toMatchObject({ type: "branch_rebase_result", status: "conflict", conflicts: [{ elementId: "the-type", elementKind: "part_type" }] });
  if (answer.type !== "branch_rebase_result") throw new Error("Expected an update result");
  // "theirs" is the branch's side.
  expect(answer.conflicts[0]?.fields?.find(f => f.path === "definition")?.theirs).toMatchObject({ instanceParams: { length: 120 }, typeParams: { length: 94 } });
});

it.each(["instanceParams", "typeParams"] as const)("withholds either comparison side when only the 81st entry in %s is damaged", async list => {
  const { env, main, copy } = await startCrowdedCopy();
  const old = await older(await admit(env, avery, BASE));
  const branch = await env.host.open(BASE + "~" + copy.id);
  if (!branch) throw new Error("Missing copy");
  const head = await branch.store.head();
  const part = head.elements["the-type"];
  if (part?.kind !== "part_type") throw new Error("Missing saved part");
  expect(await old.compare("main", copy.id)).toMatchObject({ type: "lineage_compare_result" });
  old.messages.length = 0;
  // Read an already damaged record without relaxing the save command to admit it.
  const params = part.definition[list].map((param, i) => i === 80 ? { ...param, label: "" } : param);
  const damaged = { ...part, definition: { ...part.definition, [list]: params } };
  jest.spyOn(branch.store, "head").mockResolvedValue({ ...head, elements: { ...head.elements, [part.id]: damaged } });
  for (const [a, b] of [["main", copy.id], [copy.id, "main"]] as const) {
    const refused = { type: "request_refused", reason: expect.stringMatching(/unreadable part definition/) };
    expect(await main.ask({ type: "lineage_compare", a, b })).toMatchObject(refused);
    expect(await old.compare(a, b)).toMatchObject(refused);
  }
  expect(old.messages.some(m => m.type === "lineage_compare_result")).toBe(false);
});
