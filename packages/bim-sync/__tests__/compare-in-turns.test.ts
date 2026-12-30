/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { partDeltaDigest, type BimElement, type Command } from "@permitzip/bim-kernel";
import { DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { computeMerge, InMemoryBranchHost } from "../src";

const owner = { id: "owner", name: "Owner", kind: "human" as const };
const model = "m-turns", changed = 2400;

test("a large branch is compared with its parent in turns, and its digest stays the one of its records", async () => {
  const elements = Object.fromEntries(Array.from({ length: changed }, (_, i) => [`L${i}`, { id: `L${i}`, kind: "level", name: `Level ${i}`, elevationMm: i, version: 0, notes: "x".repeat(400) }]));
  const host = await InMemoryBranchHost.start({ modelId: model, revision: 0, connections: [], settings: DEFAULT_SETTINGS, elements } as unknown as ModelState);
  const ref = await host.registry.create({ baseModelId: model, baseRevision: 0, createdBy: owner.id, name: "Big" });
  const branch = (await host.open(ref.modelId))!;
  for (let at = 0; at < changed; at += 100) {
    const command = { type: "batch_edits", summary: "Rename", label: "Rename", commands: Array.from({ length: 100 }, (_, k) => ({ type: "update_level", levelId: `L${at + k}`, name: `Renamed ${at + k}` })) } as unknown as Command;
    expect(await branch.sequencer.submit({ idempotencyKey: `k-${at}`, actor: owner, baseRevision: (await branch.sequencer.head()).revision, command })).toMatchObject({ status: "committed" });
  }
  const head = await branch.sequencer.head();
  const sides = { branch: ref, mainHistory: (await host.line("main")).history, branchHistory: (await host.line(ref.branchId)).history, branchHead: head };
  let turns = 0, counting = true;
  const count = () => { turns += 1; if (counting) setImmediate(count); };
  setImmediate(count);
  const { preview } = await computeMerge(sides, { responsibilities: [], approvals: [], rules: {}, leads: [{ ref: owner.id, label: "Owner" }] });
  counting = false;
  expect(turns).toBeGreaterThan(1);
  expect(preview.parts).toHaveLength(1);
  const [part] = preview.parts;
  expect(part!.elementIds).toHaveLength(changed);
  expect(part!.deltaDigest).toBe(partDeltaDigest(part!, 0, (id): BimElement | null => head.elements[id] ?? null));
}, 60_000);
