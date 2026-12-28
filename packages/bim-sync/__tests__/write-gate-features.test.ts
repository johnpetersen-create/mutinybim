/**
 * @jest-environment node
 *
 * A feature the kernel's write gate asks for has to be announced by both the
 * model server and the page. One left out of a list is refused as "an older
 * version" by a server and a page that are both current, so nobody can save it.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import * as kernel from "@permitzip/bim-kernel";
import { activeServiceRegistry, exampleFloorDrain, type Command, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";
import { InMemoryCommitStore, Sequencer, SyncHub, clientProtocol, serverProtocol, type ServerMessage } from "../src";

const GATE = path.join(__dirname, "../../bim-kernel/src/services/write-gate.ts");

/** Every feature constant the gate names. Read from its source, so a new check is covered the day it is written. */
function gateFeatures(): string[] {
  const names = [...new Set(readFileSync(GATE, "utf8").match(/\b[A-Z][A-Z0-9_]*_FEATURE\b/g))];
  const values = new Map<string, unknown>(Object.entries(kernel));
  return names.map((name) => {
    const value = values.get(name);
    if (typeof value !== "string") throw new Error(`The write gate uses ${name}, but the kernel doesn't export it, so the protocol can't announce it.`);
    return value;
  });
}

test("the model server and the page both announce every feature the write gate can ask for", () => {
  // The gate also asks for whatever a service row names, and those rows come from the packs.
  const services = activeServiceRegistry().rows.flatMap((row) => (row.feature ? [row.feature] : []));
  expect(services).toEqual(expect.arrayContaining([kernel.SERVICES_REGISTRY_FEATURE, kernel.ROUTING_PROFILE_FEATURE]));
  const needed = [...new Set([...gateFeatures(), ...services])];
  expect(needed).toContain("parts:connector_values");
  expect(needed.filter((feature) => !serverProtocol().features.includes(feature))).toEqual([]);
  expect(needed.filter((feature) => !clientProtocol().features.includes(feature))).toEqual([]);
});

describe("a part type with more than 64 solids on a model server", () => {
  const solids = (count: number): PartTypeDefinition => ({
    ...exampleFloorDrain(),
    symbol: [{ kind: "circle", center: [0, 0], radius: 10 }],
    geometry: Array.from({ length: count }, (_, i) => ({ kind: "box" as const, center: [i * 20, 0, 0], size: [10, 10, 10] })),
  });

  /** More parameters than one save accepts, as edits to a stored part can add up to. */
  const crowded = (): PartTypeDefinition => {
    const params = (name: string) => Array.from({ length: 81 }, (_, i) => ({ name: `${name}_${i}`, label: `Note ${i}`, kind: "text" as const }));
    return { ...solids(1), typeParams: [...solids(1).typeParams, ...params("type_note")], instanceParams: params("note") };
  };

  /** The crowded part with the last entry of one list damaged. */
  const damagedLast = (list: "typeParams" | "instanceParams") => ({ [list]: crowded()[list].slice(0, 81).map((p, i, all) => (i === all.length - 1 ? { ...p, label: "" } : p)) });

  // A newer version may have saved a category or a mounting this one doesn't know. Neither is a reason to refuse.
  const newer = () => ({ ...solids(2), category: "struct.connection_plate", hosting: "roof_curb" });

  async function openModel(definitions: { base: unknown; ours: unknown; theirs: unknown } = { base: solids(65), ours: crowded(), theirs: newer() }) {
    const store = new InMemoryCommitStore(createDemoModel("many-solids"));
    const hub = new SyncHub(await Sequencer.start(store), {
      merge: async ({ requestId }) => ({
        type: "merge_preview_result", requestId,
        preview: {
          branchId: "branch", branchName: "Branch", baseRevision: 1, branchHead: 2, mainHead: 2, parts: [], alreadyOnMain: 0,
          conflicts: [{
            elementId: kernel.asElementId("the-type"), elementKind: "part_type", words: "The part changed on both sides.",
            fields: [{ path: "definition", ...definitions }],
          }],
        },
      }),
    });
    const join = async (id: string, without?: string) => {
      const actor = { id, name: id, kind: "human" } as const;
      const messages: ServerMessage[] = [];
      const conn = { id, send: (data: string) => void messages.push(JSON.parse(data) as ServerMessage) };
      hub.join(conn, { actorId: id, canWrite: true });
      const current = clientProtocol();
      const protocol = { ...current, features: current.features.filter((f) => f !== without) };
      await hub.handle(conn, JSON.stringify({ type: "hello", actor, lastRevision: -1, protocol }));
      let serial = 0;
      const submit = async (command: Command) => {
        const idempotencyKey = `${id}-edits-${++serial}`;
        await hub.handle(conn, JSON.stringify({ type: "command", request: { actor, baseRevision: (await store.head()).revision, command, idempotencyKey } }));
        const last = messages.at(-1);
        if (last?.type === "error") return last;
        const reply = messages.find((m) => m.type === "outcome" && m.idempotencyKey === idempotencyKey);
        if (reply?.type !== "outcome") throw new Error("The hub gave no answer");
        return reply.outcome;
      };
      const save = (count: number) => submit({ type: "save_part_types", types: [{ typeId: "the-type", definition: solids(count) }] });
      const preview = async () => {
        await hub.handle(conn, JSON.stringify({ type: "merge_preview", requestId: "review" }));
        return messages.at(-1);
      };
      return { save, submit, preview, messages };
    };
    return { store, join };
  }

  it.each([256, 257])("enforces the same upper bound on %i solids saved by a typed caller", count => {
    const command: Command = { type: "save_part_types", types: [{ typeId: "the-type", definition: solids(count) }] };
    const result = kernel.withUpgradePolicy(() => true, () => kernel.executeCommand(createDemoModel("typed-save"), command));
    expect(result.ok).toBe(count === 256);
    if (!result.ok) expect(result.error.message).toContain("at most 256");
  });

  it("loads and edits a legacy type and lets a typed caller repair an oversized definition", async () => {
    const { store, join } = await openModel();
    const legacy = await join("older", kernel.PARTS_EXTENDED_GEOMETRY_FEATURE);
    expect(await legacy.save(64)).toMatchObject({ status: "committed" });
    const reopened = await join("reopened", kernel.PARTS_EXTENDED_GEOMETRY_FEATURE);
    expect(reopened.messages.at(-1)?.type).toBe("welcome");
    expect(await reopened.save(63)).toMatchObject({ status: "committed" });
    const model = await store.head();
    const saved = model.elements["the-type"];
    if (saved?.kind !== "part_type") throw new Error("Missing legacy type");
    expect(saved.definition.geometry).toHaveLength(63);

    // Simulate a definition left by an older direct caller that skipped the schema.
    const damaged = { ...model, elements: { ...model.elements, "the-type": { ...saved, definition: solids(257) } } };
    const repair: Command = { type: "save_part_types", types: [{ typeId: saved.id, definition: solids(64) }] };
    const result = kernel.withUpgradePolicy(() => true, () => kernel.executeCommand(damaged, repair));
    if (!result.ok) throw new Error(result.error.message);
    const fixed = result.model.elements["the-type"];
    expect(fixed?.kind === "part_type" && fixed.definition.geometry).toHaveLength(64);
  });

  it.each([false, true])("rejects a 257th solid with extended geometry support set to %s", async extended => {
    const { store, join } = await openModel();
    const page = await join("avery", extended ? undefined : kernel.PARTS_EXTENDED_GEOMETRY_FEATURE);
    expect(kernel.partTypeDefinitionSchema.safeParse(solids(257)).success).toBe(false);
    expect(await page.save(257)).toMatchObject({ type: "error", messageType: "command" });
    expect((await store.head()).elements["the-type"]).toBeUndefined();
  });

  it.each([64, 65, 256])("saves %i solids", async (count) => {
    const { store, join } = await openModel();
    const page = await join("avery");
    expect(await page.save(count)).toMatchObject({ status: "committed" });
    const saved = (await store.head()).elements["the-type"];
    expect(saved?.kind === "part_type" && saved.definition.geometry).toHaveLength(count);
  });

  it("keeps a smaller definition when undo would restore more solids than a connected page can read", async () => {
    const { store, join } = await openModel();
    const current = await join("avery");
    expect(await current.save(65)).toMatchObject({ status: "committed" });
    expect(await current.save(64)).toMatchObject({ status: "committed" });
    const revision = (await store.head()).revision;
    const older = await join("older", kernel.PARTS_EXTENDED_GEOMETRY_FEATURE);
    expect(older.messages.at(-1)?.type).toBe("welcome");
    expect(await current.submit({ type: "undo", revision })).toMatchObject({ status: "rejected", error: { code: "undo_refused" } });
    expect((await store.head()).revision).toBe(revision);
    expect(older.messages.some(m => m.type === "denied")).toBe(false);
  });

  it("refuses only a preview whose conflict includes an unreadable definition, even in the base", async () => {
    const { join } = await openModel();
    const current = await join("avery");
    const older = await join("older", kernel.PARTS_EXTENDED_GEOMETRY_FEATURE);
    expect(await current.preview()).toMatchObject({
      type: "merge_preview_result", requestId: "review",
      preview: { conflicts: [{ fields: [{ theirs: { category: "struct.connection_plate", hosting: "roof_curb" } }] }] },
    });
    expect(await older.preview()).toMatchObject({ type: "merge_refused", requestId: "review", message: expect.stringMatching(/reload/i) });
    expect(older.messages.some(m => m.type === "merge_preview_result")).toBe(false);
  });

  it.each(["instanceParams", "typeParams"] as const)("accepts accumulated %s but still limits one save to 80", async list => {
    const { join, store } = await openModel();
    const page = await join("avery");
    const definition = { ...solids(1), [list]: crowded()[list].slice(0, 81) };
    expect(kernel.mergedPartTypeDefinitionSchema.safeParse(definition).success).toBe(true);
    expect(kernel.partTypeDefinitionSchema.safeParse({ ...definition, [list]: definition[list].slice(0, 80) }).success).toBe(true);
    expect(await page.submit({ type: "save_part_types", types: [{ typeId: "the-type", definition }] })).toMatchObject({ type: "error", messageType: "command" });
    expect((await store.head()).elements["the-type"]).toBeUndefined();
  });

  it("checks the features needed by a formula beyond the first 80 parameters", async () => {
    const ours = crowded();
    const angle = { name: "theta", label: "Theta", kind: "angle", formula: "asin(0.5)" };
    const { join } = await openModel({ base: solids(1), ours: { ...ours, instanceParams: [...ours.instanceParams, angle] }, theirs: solids(1) });
    expect(await (await join("avery")).preview()).toMatchObject({
      type: "merge_preview_result", preview: { conflicts: [{ fields: [{ ours: { instanceParams: expect.arrayContaining([angle]) } }] }] },
    });
    const older = await join("older", kernel.PARTS_FORMULA_INVERSE_TRIG_FEATURE);
    expect(await older.preview()).toMatchObject({ type: "merge_refused", message: expect.stringMatching(/reload/i) });
    expect(older.messages.some(m => m.type === "merge_preview_result")).toBe(false);
  });

  it.each([
    ["an IFC source that doesn't say whether its geometry was measured", { source: { kind: "ifc", entity: "IfcRailing", typeName: "Rail" } }],
    ["a drawing in a format this version doesn't know", { model: { ...exampleFloorDrain().model, schema: 4 } }],
    ["a damaged instance parameter past the 80th", damagedLast("instanceParams")],
    ["a damaged type parameter past the 80th", damagedLast("typeParams")],
  ])("refuses a preview with %s, on a current page and on an older one", async (_, damage) => {
    const whole = await openModel({ base: exampleFloorDrain(), ours: exampleFloorDrain(), theirs: exampleFloorDrain() });
    expect(await (await whole.join("avery")).preview()).toMatchObject({ type: "merge_preview_result" });

    const { join } = await openModel({ base: exampleFloorDrain(), ours: exampleFloorDrain(), theirs: { ...exampleFloorDrain(), ...damage } });
    for (const page of [await join("avery"), await join("older", kernel.PARTS_IFC_MEASURED_GEOMETRY_FEATURE)]) {
      expect(await page.preview()).toMatchObject({ type: "merge_refused", requestId: "review", message: expect.stringMatching(/unreadable part definition.*check the part/i) });
      expect(page.messages.some(m => m.type === "merge_preview_result")).toBe(false);
    }
  });

  it("refuses to save that many parameters at once", async () => {
    const { store, join } = await openModel();
    const page = await join("avery");
    expect(await page.submit({ type: "save_part_types", types: [{ typeId: "the-type", definition: crowded() }] })).toMatchObject({ type: "error", messageType: "command" });
    expect((await store.head()).elements["the-type"]).toBeUndefined();
  });

  it("still refuses while an older page is open, and never sends that page a part it can't read", async () => {
    const { join } = await openModel();
    const page = await join("avery");
    await join("older", kernel.PARTS_EXTENDED_GEOMETRY_FEATURE);
    expect(await page.save(64)).toMatchObject({ status: "committed" });
    expect(await page.save(65)).toMatchObject({ status: "rejected", error: { message: expect.stringContaining("64 simple solids") } });

    const later = await openModel();
    expect(await (await later.join("avery")).save(65)).toMatchObject({ status: "committed" });
    const older = await later.join("older", kernel.PARTS_EXTENDED_GEOMETRY_FEATURE);
    expect(older.messages.map((m) => m.type)).toEqual(["denied"]);
  });
});
