import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { scriptReadsSchema } from "@permitzip/bim-library";
import { audienceWithheld } from "@permitzip/bim-kernel";
import { defineScript, runScript, sliceModel } from "../src";
import example from "../examples/shared-only-draft";

/** SH-25: a script that drafts from the shared view only never runs on a slice carrying private notes. */
describe("reads: { sharedOnly: true }", () => {
  const model = createShowcaseDemoModel("shared-only-reads-test");
  /** What the shared view leaves out of the decisions, the only kind the example reads. */
  const decisionNotes = () => audienceWithheld({ ...model, elements: Object.fromEntries(Object.entries(model.elements).filter(([, e]) => e.kind === "determination")) });
  const kinds = ["determination", "part_instance"];
  const script = defineScript({
    kind: "layout",
    reads: { kinds, sharedOnly: true },
    parameters: {},
    run(ctx) {
      ctx.report("notes", JSON.stringify(ctx.model.ofKind("determination")).includes("privateNote"));
    },
  });

  test("is a declared read the manifest keeps", () => {
    expect(scriptReadsSchema.parse({ sharedOnly: true })).toEqual({ sharedOnly: true });
    expect(script.manifest.reads).toEqual({ kinds, sharedOnly: true });
  });

  test("runs on the outside view, and refuses a slice a host built with private notes before the script reads anything", async () => {
    const outside = sliceModel(model, { kinds }, [], [], {}, { includePrivateNotes: false });
    const ran = await runScript(script, { slice: outside, values: {}, scriptHash: "shared-only-outside" });
    expect(ran.report?.[0]?.value).toBe(false);

    const inside = sliceModel(model, { kinds }, [], [], {}, { includePrivateNotes: true });
    expect(JSON.stringify(inside)).toContain("privateNote");
    await expect(runScript(script, { slice: inside, values: {}, scriptHash: "shared-only-inside" }))
      .rejects.toThrow("drafts from the shared view only (reads: { sharedOnly: true }), but its model slice included private notes. Nothing was run.");
  });
  test("a shared-only read narrows the full slice even between two privileged reads on the same host", () => {
    const options = { includePrivateNotes: true };
    const privileged = () => sliceModel(model, { kinds }, [], [], {}, options).elements["det-rpz-selection"];
    const before = privileged();
    const outside = sliceModel(model, { all: true, sharedOnly: true }, [], [], {}, options);
    expect(outside.includePrivateNotes).toBeUndefined();
    expect(outside.elements["det-rpz-selection"]).not.toHaveProperty("determination.privateNote");
    expect(outside.audienceWithheld?.outside.notes).toBeGreaterThan(0);
    expect(before).toHaveProperty("determination.privateNote", expect.stringContaining("Internal QA"));
    expect(privileged()).toEqual(before);
  });

  test("still strips stored notes if a host supplies private fields without declaring a private slice", async () => {
    const inside = sliceModel(model, { kinds }, [], [], {}, { includePrivateNotes: true });
    expect(JSON.stringify(inside)).toContain("privateNote");
    const mislabeled = { ...inside, includePrivateNotes: false };
    const ran = await runScript(script, { slice: mislabeled, values: {}, scriptHash: "shared-only-mislabeled" });
    expect(ran.report?.[0]?.value).toBe(false);
  });

  test("the shared-only-draft example drafts RPZ-1 from its public note and counts what it could not see", async () => {
    const reads = example.manifest.reads;
    expect(reads).toMatchObject({ sharedOnly: true });
    const sharedSlice = sliceModel(model, reads, [], [], {}, { includePrivateNotes: false });
    const allPages: string[] = [];
    let start: number | null = 0;
    while (start !== null) {
      const ran = await runScript(example, { slice: sharedSlice, values: start === 0 ? {} : { start }, scriptHash: "shared-only-draft" });
      const report = Object.fromEntries((ran.report ?? []).map((r) => [r.label, r.value]));
      const serialized = JSON.stringify(report);
      expect(serialized).not.toContain("Internal QA");
      expect(report["Private notes this draft could not see"]).toBe(decisionNotes().notes);
      expect(report["Private notes in the draft"]).toBe(0);
      allPages.push(serialized);
      const next = (report["Draft page"] as { next?: number | null } | undefined)?.next;
      start = typeof next === "number" ? next : null;
    }
    expect(allPages.join("\n")).toContain("IPC 608.15.2");
    // A host that ignores the declaration and sends a privileged slice is still refused.
    const privateSlice = sliceModel(model, { ...reads, sharedOnly: false }, [], [], {}, { includePrivateNotes: true });
    await expect(runScript(example, { slice: privateSlice, values: {}, scriptHash: "shared-only-draft" }))
      .rejects.toThrow("Nothing was run.");
  });

  test("Showcase G-925 quotes what a shared-only script reads and counts what the shared view leaves out", () => {
    const sheet = Object.values(model.elements).find((e) => e.kind === "sheet" && (e as { number?: string }).number === "G-925");
    expect(sheet?.id).toBe("sheet-g925-shared-only");
    const note = JSON.stringify(model.elements["note-g925-shared-only"] ?? Object.values(model.elements).find((e) => JSON.stringify(e).includes("note-g925-shared-only")));
    expect(note).toContain("IPC 608.15.2");
    expect(note).not.toContain("Internal QA");
    const withheld = decisionNotes();
    expect(withheld.notes).toBeGreaterThan(0);
    expect(note).toContain(`${withheld.notes} private notes on ${withheld.records} decisions`);
  });
});
