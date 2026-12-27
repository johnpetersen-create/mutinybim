/**
 * @jest-environment node
 *
 * Idea #408 from Mike's idea bank, first step: a bank lint for `may_change`.
 * CK-13 once said "the living room circuit"; the checker reads "the NAME KIND"
 * with a NAME without spaces, so every run of CK-13 left `may_change`
 * unchecked and nothing said so until the runs were read. The lint parses
 * every `may_change` line of a request set the way the checker does and lists
 * the pieces it can't read.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { MAY_CHANGE_FORMS, ModelView, evaluateNothingElse, unreadableMayChange } from "../src/check";
import { checkChangeRules } from "../src/change-preflight";
import { parseRequestSet } from "../src/plan";

const line = (id: string, may_change: unknown) => ({ id, nothing_else_changed: { may_add: "nothing", may_remove: "nothing", may_change } });

describe("the may_change bank lint", () => {
  it("lists the pieces no form reads, by request, and passes the forms it reads", () => {
    const unread = unreadableMayChange([
      line("OK-1", "nothing (the base model is empty)"),
      line("OK-2", "the LP-1 part (its feeds list)"),
      line("OK-3", "dcw-1 and dhw-1 run_segments and run_fittings, drawing_items"),
      line("CK-13", "the living room service_link"),
      line("CK-04", "wh-1, hp-1 and ckt-hp-wh"),
      line("NT-1", ["the LP-1 part"]),
      { id: "NONE" },
    ]);
    expect(unread).toEqual([
      { id: "CK-13", text: "the living room service_link", piece: "the living room service_link" },
      { id: "CK-04", text: "wh-1, hp-1 and ckt-hp-wh", piece: "wh-1" },
      { id: "CK-04", text: "wh-1, hp-1 and ckt-hp-wh", piece: "hp-1 and ckt-hp-wh" },
      { id: "NT-1", text: JSON.stringify(["the LP-1 part"]), piece: "(not text)" },
    ]);
    expect(MAY_CHANGE_FORMS.join("\n")).toMatch(/NAME without spaces/);
  });

  it("agrees with the checker: a piece the lint lists is unchecked in a run, one it reads is checked", () => {
    const model = { revision: 1, elements: { "lp-1": { id: "lp-1", kind: "part", mark: "LP-1" }, "sl-1": { id: "sl-1", kind: "service_link", name: "living room" } } };
    const view = new ModelView(model);
    const diff = { added: [], removed: [], changed: [], unchanged: 2, by_kind: {}, settings_changed: false } as unknown as Parameters<typeof evaluateNothingElse>[1];
    const mayChange = (text: string) => evaluateNothingElse({ may_add: "nothing", may_remove: "nothing", may_change: text }, diff, view, view).find((i) => i.id.endsWith("may_change"))?.status;
    expect(mayChange("the living room service_link")).toBe("unchecked");
    expect(unreadableMayChange([line("A", "the living room service_link")])).toHaveLength(1);
    expect(mayChange("the LP-1 part")).toBe("pass");
    expect(unreadableMayChange([line("B", "the LP-1 part")])).toEqual([]);
  });

  it("reads a kind only a model holds (a slab) as the run does, and still lists an unknown kind", () => {
    const model = { revision: 1, elements: { "s-1": { id: "s-1", kind: "slab", name: "S-1" } } };
    const view = new ModelView(model);
    const diff = { added: [], removed: [], changed: [], unchanged: 1, by_kind: {}, settings_changed: false } as unknown as Parameters<typeof evaluateNothingElse>[1];
    const mayChange = (text: string) => evaluateNothingElse({ may_add: "nothing", may_remove: "nothing", may_change: text }, diff, view, view).find((i) => i.id.endsWith("may_change"))?.status;
    for (const text of ["slabs", "the S-1 slab"]) {
      expect(mayChange(text)).toBe("pass");
      expect(unreadableMayChange([line("S", text)])).toEqual([]);
    }
    expect(unreadableMayChange([line("T", "the S-1 slabb")])).toHaveLength(1);
  });

  it("reports physical line numbers and accepted forms without copying private text", () => {
    const row = { ...line("A", "nothing except private project data"), task: "edit", model: "empty", request: "private" };
    const text = "\r\n\r\n" + JSON.stringify(row);
    const logs: string[] = [];
    expect(checkChangeRules(text, parseRequestSet(text), (s) => logs.push(s))).toBe(false);
    expect(logs.join(" ")).toContain("Line 3 (A)");
    expect(logs.join(" ")).toContain("NAME without spaces");
    expect(logs.join(" ")).not.toContain("private");
    const valid = text.replace("nothing except private project data", "nothing (informational note)");
    expect(checkChangeRules(valid, parseRequestSet(valid), () => undefined)).toBe(true);
  });

  // The shipped sets, as of this change. New lines must be readable: these counts only go down.
  it.each([
    ["pilot.jsonl", 8],
    ["requests.v3.jsonl", 36],
    ["requests-100.v2.jsonl", 29],
  ])("%s has no more unreadable may_change pieces than it had (%i)", (file, most) => {
    const requests = parseRequestSet(readFileSync(path.join(__dirname, "..", "requests", file), "utf8"));
    expect(unreadableMayChange(requests).length).toBeLessThanOrEqual(most);
    const text = readFileSync(path.join(__dirname, "..", "requests", file), "utf8").replace(/\r?\n/g, "\r\n");
    expect(checkChangeRules(text, requests, () => undefined)).toBe(true);
    expect(checkChangeRules(text + "\n", requests, () => undefined)).toBe(false);
  });
});
