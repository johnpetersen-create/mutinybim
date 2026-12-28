/** @jest-environment node */
import { kitDeclarations, referenceTopic, searchReference } from "../src";
import { typeCheck } from "./support/type-check";

it.each(["marked sheets", "sheets with markups"])("finds the sheet reader for %s", (query) => {
  expect(searchReference(query, 5).map((entry) => entry.name)).toContain("markups.sheetsWithMarkups");
});

it("keeps the sheet renderer discoverable for an explicit render request", () => {
  expect(searchReference("render all marked sheets", 5).map((entry) => entry.name)).toContain("markups.renderAllMarkedSheets");
});

it("finds the existing review mark when asked to highlight completed comments", () => {
  expect(searchReference("highlight completed comments", 1)[0]?.name).toBe("markups.markAddressed");
});

it("type-checks the backcheck example and the single and batch status helpers", () => {
  const entry = referenceTopic("markups.markAddressed");
  expect(entry?.kind).toBe("function");
  expect(entry!.example).toContain("ctx.note(");
  const calls = `
import { markups, type ScriptContext } from "@permitzip/bim-script";
declare const ctx: ScriptContext;
for (const ids of ["pin", ["pin", "line"]] as const) {
  markups.markAddressed(ctx, ids, { note: "Moved the grille.", addressedColor: "#ffe066" });
  markups.resolve(ctx, ids, { note: "Checked." });
  markups.reopen(ctx, ids);
}
// @ts-expect-error The runtime does not accept a reviewer identity here.
markups.markAddressed(ctx, ["pin"], { addressedBy: "Reviewer" });
markups.markAddressed(ctx, ["pin"], { highlightColor: "#ffe066" });
`;
  expect(typeCheck(new Map([
    ["/kit/bim-script.d.ts", kitDeclarations()],
    ["/example.ts", entry!.example],
    ["/calls.ts", calls],
  ]))).toEqual([]);
});
