/** @jest-environment node */
import { JSDOM } from "jsdom";
import { renderToStaticMarkup } from "react-dom/server";
import { Organizations } from "../src/organization-views";
import type { Directory, Organization } from "../src/organizations";

const restricted: Organization["policy"] = { admin: ["publish"], manager: [], member: ["invite"] };

function render(actor: string, policy: Organization["policy"], confirmed = true, coOwner = false) {
  const common = { team: "studio", since: "2026-01-01", policy };
  const members: Directory["members"] = [
    { ...common, id: "a", name: "Alex", role: "owner", rights: [] },
    { ...common, id: "b", name: "Bea", role: coOwner ? "owner" : "manager", rights: ["admin"] },
    { ...common, id: "c", name: "Chris", role: "manager", rights: [] },
    { ...common, id: "d", name: "Dee", role: "member", rights: ["share"] },
  ];
  const me = members.find((m) => m.id === actor)!;
  const directory: Directory = {
    groups: [{ id: "studio", name: "Studio", size: members.length, owner: "Alex", grant: null,
      delegation: null, role: me.role, rights: me.rights, policy }],
    inbox: [], pending: [], owned: [], delegated: [], members,
  };
  const { window } = new JSDOM(renderToStaticMarkup(Organizations({ directory, actor, confirmed, mail: true })));
  const { document } = window;
  function data(action: string, person?: string) {
    return Array.from(document.forms, (form) => new window.FormData(form))
      .find((fields) => fields.get("action") === action && (!person || fields.get("person") === person));
  }
  return { document, data };
}

test("owners see role defaults and can submit a complete matrix with unchecked roles", () => {
  const { document, data } = render("a", null);
  const policy = data("roles")!;
  expect(policy.get("previous")).toBe("null");
  expect(policy.getAll("includedRole")).toEqual(["admin", "manager", "member"]);
  expect(policy.getAll("includedCapability")).toEqual(["invite", "remove", "share", "publish", "covers"]);
  expect(policy.getAll("admin")).toEqual(["invite", "remove", "share"]);
  expect(policy.getAll("manager")).toEqual(["invite", "remove", "publish"]);
  expect(policy.getAll("member")).toEqual([]);
  expect(document.querySelectorAll('table input[type="checkbox"][aria-label]')).toHaveLength(15);
  expect(document.body.textContent).toContain("Some admins can also publish as managers");
  document.querySelector<HTMLInputElement>('input[name="admin"][value="publish"]')!.click();
  expect(data("roles")!.getAll("admin")).toContain("publish");
  expect(data("assignRole", "b")!.get("role")).toBe("admin");
  expect(data("assignRole", "b")!.get("previous")).toBe("manager:admin");
  expect(data("assignRole", "a")).toBeUndefined();
});

test("cover management can be checked and unchecked independently of publishing", () => {
  const { document, data } = render("a", { admin: ["covers"], manager: ["publish"], member: [] });
  const checkbox = document.querySelector<HTMLInputElement>('input[name="admin"][value="covers"]')!;
  expect(checkbox.getAttribute("aria-label")).toContain("Manage covers for published company showcases");
  expect(document.body.textContent).toContain("view-only access");
  expect(data("roles")!.getAll("admin")).toEqual(["covers"]);
  checkbox.click();
  expect(data("roles")!.getAll("admin")).toEqual([]);
  expect(data("roles")!.getAll("manager")).toEqual(["publish"]);
});

test("saved role and extra permission forms preserve separate previous values", () => {
  const { document, data } = render("a", restricted);
  expect(data("roles")!.get("previous")).toBe(JSON.stringify(restricted));
  expect(data("roles")!.getAll("manager")).toEqual([]);
  expect(data("roles")!.getAll("admin")).toEqual(["publish"]);
  expect(document.body.textContent).not.toContain("Some admins can also publish as managers");
  expect(data("assignRole", "c")!.get("role")).toBe("manager");
  expect(data("assignRole", "c")!.get("policy")).toBe(JSON.stringify(restricted));
  expect(data("permissions", "c")).toBeUndefined();
  const extras = data("permissions", "d")!;
  expect(extras.get("previous")).toBe("member:share");
  expect(extras.get("policy")).toBe(JSON.stringify(restricted));
  expect(extras.getAll("permission")).toEqual(["share"]);
  expect(document.querySelector('input[name="permission"][value="publish"], input[name="permission"][value="covers"]')).toBeNull();
});

test("admins without removal rights can assign lower roles but cannot change the policy or other admins", () => {
  const { document, data } = render("b", restricted);
  expect(data("assignRole", "c")).toBeDefined();
  expect(data("remove", "c")).toBeUndefined();
  expect(data("assignRole", "b")).toBeUndefined();
  expect(data("assignRole", "a")).toBeUndefined();
  expect(document.querySelector('option[value="admin"]')).toBeNull();
  expect(document.querySelector("table input")).toBeNull();
});

test("members and unconfirmed owners see the matrix without editing controls", () => {
  for (const { document } of [render("d", restricted), render("a", restricted, false)]) {
    expect(document.querySelectorAll("table tbody tr")).toHaveLength(5);
    expect(document.querySelector("table input, select[name=role]")).toBeNull();
    expect(document.body.textContent).not.toContain("Save role permissions");
  }
});

test("an older database still has the original forms without role settings or publish grants", () => {
  const { document, data } = render("a", undefined);
  expect(data("roles")).toBeUndefined();
  expect(data("assignRole")).toBeUndefined();
  expect(data("permissions", "c")!.getAll("permission")).toEqual(["invite", "remove"]);
  expect(document.querySelector('input[value="publish"]')).toBeNull();
});

test("both confirmed owners can edit policy and neither can change the other owner's role", () => {
  for (const actor of ["a", "b"]) {
    const { document, data } = render(actor, restricted, true, true);
    expect(document.body.textContent).toContain("You’re an owner");
    expect(data("roles")!.get("previous")).toBe(JSON.stringify(restricted));
    expect(data("assignRole", "c")).toBeDefined();
    for (const owner of ["a", "b"]) {
      expect(data("assignRole", owner)).toBeUndefined();
      expect(data("remove", owner)).toBeUndefined();
    }
  }
});
