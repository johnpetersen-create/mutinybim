/** @jest-environment node */
import { asElementId, asRevision, buildSheetSceneFor, DEFAULT_SETTINGS, orphanedMarkups, sceneToSvg, type ModelState } from "@permitzip/bim-kernel";
import { summarizeModel, validationIssues } from "../src";
import { attach, avery, expectAnswer, settle, startHost } from "./support/b8-branch-host";

const review = { tool: "marker", widthMm: 2, color: "#dc2626", status: "open", markupKind: "callout" } as const;
const points = [{ x: 120, y: 64 }, { x: 104, y: 64 }, { x: 80, y: 80 }];

it("reports missing, retired and replaced sheet owners without treating an omitted owner as deleted", () => {
  const base = { version: 1, authoredRev: {} };
  const mark = { ...base, kind: "drawing_item", shape: "markup", points, ownerId: asElementId("gone"),
    markup: { ...review, note: "Private review detail" } } as const;
  const model: ModelState = {
    modelId: "loaded", revision: asRevision(2), settings: DEFAULT_SETTINGS, connections: [],
    elements: {
      lost: { ...mark, id: asElementId("lost") },
      erased: { ...mark, id: asElementId("erased"), deleted: true },
      changed: { ...mark, id: asElementId("changed"), ownerId: asElementId("lost"), markup: { ...review, status: "addressed" } },
      past: { ...mark, id: asElementId("past"), ownerId: asElementId("old"), markup: { ...review, status: "resolved" } },
      old: { ...base, id: asElementId("old"), kind: "sheet", number: "A-101", title: "Plan", viewIds: [], deleted: true },
    },
  };
  const findings = orphanedMarkups(model, "whole-model");
  expect(findings).toHaveLength(3);
  expect(findings).toEqual(expect.arrayContaining([
    expect.objectContaining({ markupId: "lost", status: "open", reason: "missing", elementIds: ["lost", "gone"] }),
    expect.objectContaining({ markupId: "past", status: "resolved", reason: "deleted" }),
    expect.objectContaining({ markupId: "changed", status: "addressed", reason: "not_sheet" }),
  ]));
  expect(JSON.stringify(findings)).not.toContain("Private review detail");
  expect(validationIssues(model, 1)).toMatchObject({ total: 3, issues: [expect.objectContaining({ code: "orphaned_markup" })] });
  expect(summarizeModel(model).openIssues).toBe(3);
  expect(validationIssues(model, 10, "visible-slice")).toMatchObject({ total: 0, note: expect.stringContaining("not checked") });
  expect(summarizeModel(model, "visible-slice").openIssues).toBe(0);
});

it("keeps branch callouts and explains why one disappears from review prints after rebase", async () => {
  const host = await startHost();
  const main = attach(host.main.hub, avery, "main", { modelId: "site-1" }).client;
  await settle();
  for (const sheetId of ["A-801", "M-801"]) {
    main.submit({ type: "create_sheet", sheetId, number: sheetId, name: "Review" });
    await settle();
  }
  const { branch } = expectAnswer(await main.request({ type: "branch_create", name: "Backcheck" }), "branch_saved");
  const served = await host.open(branch.modelId);
  if (!served) throw new Error("no branch");
  const client = attach(served.hub, avery, "review", { modelId: branch.modelId }).client;
  await settle();
  for (const sheetId of ["A-801", "M-801"]) {
    client.submit({ type: "add_sheet_markup", sheetId, itemId: "mk-" + sheetId, points, markup: { ...review, note: "Review " + sheetId } });
    await settle();
  }
  const before = client.confirmedModel()!;
  expect(orphanedMarkups(before, "whole-model")).toEqual([]);
  const print = (model: ModelState, id: string) => sceneToSvg(buildSheetSceneFor(model, id, { projectName: "Review", includeMarkups: true }));
  expect(print(before, "M-801")).toContain("Review M-801");
  main.submit({ type: "delete_sheet", sheetId: "M-801" });
  await settle();
  const result = expectAnswer(await client.request({ type: "branch_rebase" }), "branch_rebase_result");
  expect(result.status).toBe("rebased");
  expect(result.message).toContain("mk-M-801");
  await settle();
  const after = client.confirmedModel()!;
  expect(print(after, "A-801")).toContain("Review A-801");
  expect(print(after, "A-801")).not.toContain("Review M-801");
  expect(after.elements["mk-M-801"]).toMatchObject({ markup: { note: "Review M-801", status: "open" } });
  expect(validationIssues(after).issues).toContainEqual(expect.objectContaining({ code: "orphaned_markup", elementIds: ["mk-M-801", "M-801"] }));
  const restored = { ...after, elements: { ...after.elements, "M-801": before.elements["M-801"]! } };
  expect(orphanedMarkups(restored, "whole-model")).toEqual([]);
  expect(print(restored, "M-801")).toContain("Review M-801");
  expect(main.confirmedModel()!.elements["mk-M-801"]).toBeUndefined();
});
