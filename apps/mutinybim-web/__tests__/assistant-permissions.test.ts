/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AssistantPermissions, requiredPermissions } from "../src/assistant-permissions";

test("standing approval needs every side effect, including drawings on the saved release", () => {
  const publish = { action: "publish", id: "release", consent: true, listed: true, portfolio: true } as const;
  expect(requiredPermissions(publish, { file: "", fileName: "" })).toEqual(["publish", "listed", "portfolio"]);
  expect(requiredPermissions(publish, { file: "plans" })).toEqual(["publish", "drawings", "listed", "portfolio"]);
  expect(requiredPermissions({ action: "create", name: "Test", start: "blank", requestId: "id", organization: "team", grant: "edit" })).toEqual(["create", "edit"]);
  expect(requiredPermissions({ action: "share", previous: "edit", grant: "view", organization: "team" })).toEqual(["removeEdit", "view"]);
  expect(requiredPermissions({ action: "meetingLink", title: "Visit", requestId: "id", preview: true })).toEqual(["meetingLink", "meetingPreview"]);
});

test("preferences survive restart but never follow a client across accounts, sign-ins or revocation", () => {
  const dir = mkdtempSync(join(tmpdir(), "assistant-settings-"));
  const file = join(dir, "choices.sqlite");
  let rules = new AssistantPermissions(file);
  try {
    const optIn = new URLSearchParams("previous=initial&allow=cover&allow=save");
    expect(rules.standing("user", "grant", ["cover"])).toBeUndefined();
    expect(rules.save("user", "grant", optIn)).toBe(true);
    rules.close();
    rules = new AssistantPermissions(file);
    const version = rules.standing("user", "grant", ["cover", "save"]);
    expect(version).toBeTruthy();
    expect(rules.standing("other", "grant", ["cover"])).toBeUndefined();
    expect(rules.standing("user", "other", ["cover"])).toBeUndefined();
    expect(rules.standing("user", "grant", ["cover", "publish"])).toBeUndefined();
    expect(rules.save("user", "grant", new URLSearchParams("previous=" + version))).toBe(true);
    expect(rules.save("user", "grant", optIn)).toBe(false);
    expect(rules.standing("user", "grant", ["cover"])).toBeUndefined();
    rules.forget("user", "grant");
    expect(rules.read("user", "grant")).toEqual({ version: "initial", allowed: [] });
  } finally {
    rules.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("saving several cards rolls back the entire update on a stale card and allows clearing all boxes", () => {
  const rules = new AssistantPermissions(":memory:");
  try {
    const change = { grant: "one", previous: "initial", allowed: ["cover", "save"] };
    expect(rules.saveBatch("user", [change, { ...change, grant: "two", previous: "stale" }])).toBe(false);
    expect(rules.read("user", "one").allowed).toEqual([]);
    expect(rules.saveBatch("user", [change, { ...change, grant: "two" }])).toBe(true);
    const previous = rules.read("user", "one").version;
    expect(rules.saveBatch("user", [{ ...change, previous, allowed: [] }])).toBe(true);
    expect(rules.read("user", "one").allowed).toEqual([]);
    expect(rules.read("user", "two").allowed).toEqual(["cover", "save"]);
  } finally { rules.close(); }
});
