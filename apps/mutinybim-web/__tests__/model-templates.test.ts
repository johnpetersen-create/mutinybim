/** @jest-environment node */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { asElementId, canonicalJson, executeCommand, type Command, type ModelState, type Wall, withUpgradePolicy } from "@permitzip/bim-kernel";
import { createApp, type App } from "../src/app";
import { starterModel } from "../src/models";
import { digest, randomToken } from "../src/secrets";

let dir: string;
let app: App;
let origin: string;
let ana: string;
let ben: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "mutiny-templates-"));
  app = createApp({
    port: 0, host: "127.0.0.1", origin: "http://127.0.0.1:0", dataDir: dir,
    modelLimit: 4, signupOpen: false, providers: [], quote: null, secure: false, scripts: { mode: "off" },
  }, { editor: false, linkKeys: null, mailer: null });
  await app.listen();
  const address = app.server.address();
  if (!address || typeof address === "string") throw new Error("Missing test HTTP port.");
  origin = `http://127.0.0.1:${address.port}`;
  ana = await person("ana");
  ben = await person("ben");
});

afterEach(async () => {
  await app.close();
  await rm(dir, { recursive: true, force: true });
});

async function person(id: string): Promise<string> {
  await app.db.createUser({ id, email: `${id}@example.test`, displayName: id, passwordHash: null });
  const token = randomToken();
  await app.db.createSession(digest(token), id, new Date(Date.now() + 600_000), "test");
  return `mutinybim_session=${token}`;
}

const send = (route: string, form: Record<string, string>, cookie = ana) => fetch(`${origin}${route}`, {
  method: "POST", redirect: "manual", headers: { origin, cookie, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form),
});
const modelsHtml = async (cookie = ana) => (await fetch(`${origin}/models`, { headers: { cookie } })).text();
const meetHtml = async (cookie = ana) => (await fetch(`${origin}/meet`, { headers: { cookie } })).text();

async function made(response: Response): Promise<string> {
  const id = response.headers.get("location")?.match(/^\/m\/(m-[a-f0-9]{20})\?view=plan$/)?.[1];
  if (!id) throw new Error(`No model was made: ${response.status}`);
  return id;
}

const wall: Wall = {
  id: asElementId("wall-1"), kind: "wall", version: 1, authoredRev: {}, partition: { level: "Level 1", zone: "Z1", discipline: "architecture" },
  start: { x: 0, y: 0 }, end: { x: 6000, y: 0 }, thickness: 150, height: 3000, wallType: "Sample partition",
};

/** A project with one wall, an office text style and a sheet, saved before the app first opens it. */
async function seedProject(id = "m-aaaaaaaaaaaaaaaaaaaa", ownerId = "ana"): Promise<string> {
  const commands: readonly Command[] = [
    { type: "create_text_style", styleId: "txt-office", name: "Office note", textSizeMm: 3, background: "transparent", defaultFor: ["note"] },
    { type: "create_sheet", sheetId: "s-1", number: "A-101", name: "Plan", titleBlock: "iso_a1_mutinybim", fields: { project_number: "P-104" } },
  ];
  const model = commands.reduce<ModelState>((m, command) => {
    const done = withUpgradePolicy(() => true, () => executeCommand(m, command));
    if (!done.ok) throw new Error(done.error.message);
    return done.model;
  }, starterModel(id, "blank"));
  // The first create makes the models folder.
  await made(await send("/models", { name: "Folder", start: "blank", creation_key: randomUUID() }));
  await writeFile(path.join(dir, "models", `${id}.json`), canonicalJson({ ...model, elements: { ...model.elements, "wall-1": wall } }));
  await app.db.createModel({ id, ownerId, name: "Sample Warehouse" });
  return id;
}

test("a stale template link needs a new choice and gives no information about another owner", async () => {
  const template = await made(await send("/models/templates", { creation_key: randomUUID(), name: "Secret office", from: "", keeps: "setup" }));
  const link = `${origin}/models?start=template%3A${template}`;
  const unavailable = async (cookie: string) => {
    const response = await fetch(link, { headers: { cookie } });
    expect(response.headers.get("cache-control")).toBe("no-store");
    const html = await response.text();
    expect(html).toContain("That starting point is no longer available.");
    expect(html).not.toContain("Secret office");
    expect(html).not.toContain(template);
    expect(html).toContain('name="choose_start"');
    const choices = html.match(/<input[^>]*name="start"[^>]*>/g) ?? [];
    expect(choices).toHaveLength(2);
    for (const choice of choices) {
      expect(choice).toContain("required");
      expect(choice).not.toContain("checked");
    }
  };
  await unavailable(ben);
  expect((await send(`/models/${template}/delete`, {})).status).toBe(303);
  await unavailable(ana);
  const form = { creation_key: randomUUID(), name: "New office", choose_start: "1" };
  expect((await send("/models", form)).status).toBe(400);
  expect(await app.db.modelsOf("ana")).toEqual([]);
  await made(await send("/models", { ...form, start: "blank" }));
  const page = await modelsHtml();
  expect(page).not.toContain('name="choose_start"');
  expect(page).toMatch(/<input(?=[^>]*name="start")(?=[^>]*checked="")[^>]*value="blank"/);
  expect(page).toMatch(/<button[^>]*type="reset"[^>]*>Cancel<\/button>/);
  await made(await send("/models", { name: "Direct" }));
  expect(await app.db.modelsOf("ana")).toHaveLength(2);
});

test("a template made from a project keeps its drawing setup, and a model started from it is separate", async () => {
  const project = await seedProject();
  const form = { creation_key: randomUUID(), name: "Office standard", from: project, keeps: "setup" };
  const template = await made(await send("/models/templates", form));
  const held = await app.models.head(template);
  expect(held.elements["txt-office"]).toBeDefined();
  expect(held.elements["s-1"]).toMatchObject({ number: "A-101", props: { titleBlock: "iso_a1_mutinybim" } });
  expect(held.elements["wall-1"]).toBeUndefined();
  expect(JSON.stringify(held)).not.toContain("P-104");
  // A repeated submit opens the same template.
  expect(await made(await send("/models/templates", form))).toBe(template);

  const page = await modelsHtml();
  expect(page).toMatch(new RegExp(`<input(?=[^>]*type="radio")(?=[^>]*name="start")[^>]*value="template:${template}"`));
  expect(page).toContain(`href="/models?start=template%3A${template}#new-model"`);
  const chosen = await (await fetch(`${origin}/models?start=template%3A${template}`, { headers: { cookie: ana } })).text();
  expect(chosen.match(/<input[^>]*checked=""[^>]*>/g)).toEqual([expect.stringContaining(`template:${template}`)]);
  expect(page.match(/data-testid="own-templates">[\s\S]*?<\/ul>/)?.[0]).toContain(template);
  expect(page.match(/data-testid="own-model">/g)).toHaveLength(2);

  const model = await made(await send("/models", { creation_key: randomUUID(), name: "Next job", start: `template:${template}` }));
  const meet = await meetHtml();
  expect(meet).toContain("Next job");
  expect(meet).not.toContain("Office standard");
  expect(model).not.toBe(template);
  expect(await app.models.head(model)).toMatchObject({ modelId: model, revision: 0, elements: { "txt-office": {}, "s-1": {} } });
  expect(await app.db.modelById(model)).toMatchObject({ name: "Next job", is_template: false });
  expect((await app.models.head(project)).elements["wall-1"]).toBeDefined();

  expect((await send(`/models/${template}/delete`, {})).status).toBe(303);
  expect((await app.models.head(model)).elements["txt-office"]).toBeDefined();
  // A form that was open when the template went is refused, and then nothing is chosen. Another mistake keeps the start that was chosen.
  const refused = await (await send("/models", { creation_key: randomUUID(), name: "Late", start: `template:${template}` })).text();
  expect(refused).toContain("That template is no longer yours to use.");
  expect(refused).not.toMatch(/<input[^>]*checked=""/);
  const unnamed = await (await send("/models", { creation_key: randomUUID(), name: " ", start: "sample" })).text();
  expect(unnamed.match(/<input[^>]*checked=""[^>]*>/g)).toEqual([expect.stringContaining('value="sample"')]);
});

test("a template can start blank, or keep everything in a model", async () => {
  const project = await seedProject();
  const blank = await made(await send("/models/templates", { creation_key: randomUUID(), name: "From scratch", from: "", keeps: "setup" }));
  expect(await app.db.modelById(blank)).toMatchObject({ is_template: true });
  expect(Object.keys((await app.models.head(blank)).elements)).toEqual(["level-1"]);
  const whole = await made(await send("/models/templates", { creation_key: randomUUID(), name: "Standard bay", from: project, keeps: "everything" }));
  expect((await app.models.head(whole)).elements["wall-1"]).toBeDefined();
  // Four models: the forms go, the templates stay listed, and New model says how to free a slot.
  const page = await modelsHtml();
  expect(page).toContain('data-testid="own-templates"');
  expect(page).not.toContain('action="/models/templates"');
  expect(page).not.toContain('action="/models"');
  expect(page).not.toContain("Start a model");
  expect(page).toContain("All 4 of your model slots are in use.");
  expect((await send("/models", { creation_key: randomUUID(), name: "Fifth", start: `template:${blank}` })).status).toBe(409);
});

test("nobody can start from, or make a template of, a model that isn't theirs", async () => {
  const project = await seedProject();
  const template = await made(await send("/models/templates", { creation_key: randomUUID(), name: "Office standard", from: project, keeps: "setup" }));
  await app.db.share({ modelId: template, userId: "ben", role: "edit", invitedBy: "ana" });
  await app.db.share({ modelId: project, userId: "ben", role: "edit", invitedBy: "ana" });
  const start = await send("/models", { creation_key: randomUUID(), name: "Copy", start: `template:${template}` }, ben);
  expect(start.status).toBe(400);
  expect(await start.text()).toContain("That template is no longer yours to use.");
  expect((await send("/models/templates", { creation_key: randomUUID(), name: "Copy", from: project, keeps: "setup" }, ben)).status).toBe(403);
  expect(await app.db.markTemplate?.(project, "ben")).toBe(false);
  // An ordinary model of one's own is not offered as a template either.
  expect((await send("/models", { creation_key: randomUUID(), name: "Copy", start: `template:${project}` })).status).toBe(400);
  expect(await app.db.modelsOf("ben")).toEqual([]);
});

test("a model handed over while it loads can't be copied by the person who gave it away", async () => {
  const project = await seedProject();
  const template = await made(await send("/models/templates", { creation_key: randomUUID(), name: "Office standard", from: project, keeps: "setup" }));
  const read = app.models.head.bind(app.models);
  const handedOver = jest.spyOn(app.models, "head").mockImplementation(async (id) => {
    const model = await read(id);
    await app.db.deleteModel(id, "ana");
    await app.db.createModel({ id, ownerId: "ben", name: "Handed over" });
    expect(await app.db.markTemplate?.(id, "ben")).toBe(true);
    return model;
  });
  const start = await send("/models", { creation_key: randomUUID(), name: "Copy", start: `template:${template}` });
  expect(start.status).toBe(400);
  expect((await send("/models/templates", { creation_key: randomUUID(), name: "Copy", from: project, keeps: "everything" })).status).toBeGreaterThanOrEqual(403);
  handedOver.mockRestore();
  expect((await app.db.modelsOf("ana")).map((m) => m.name)).toEqual(["Folder"]);
});

test("a blank template never marks the blank model another form made with the same key", async () => {
  const form = { creation_key: randomUUID(), name: "Warehouse" };
  const model = await made(await send("/models", { ...form, start: "blank" }));
  const template = await made(await send("/models/templates", form));
  expect(template).not.toBe(model);
  expect(await app.db.modelById(model)).toMatchObject({ is_template: false });
});

test("a form that already made a model refuses another start and repeats its own", async () => {
  const project = await seedProject();
  const office = await made(await send("/models/templates", { creation_key: randomUUID(), name: "Office", from: project, keeps: "setup" }));
  const bay = await made(await send("/models/templates", { creation_key: randomUUID(), name: "Bay", from: project, keeps: "everything" }));
  const count = async () => (await app.db.modelsOf("ana")).length;
  // Leaves one free slot, which each case uses and frees again.
  const folder = (await app.db.modelsOf("ana")).find((m) => m.name === "Folder");
  await app.db.deleteModel(folder?.id ?? "", "ana");
  const cases: readonly (readonly [string, readonly Record<string, string>[]])[] = [
    ["/models", [{ start: "blank" }, { start: `template:${office}` }, { start: `template:${bay}` }]],
    ["/models/templates", [{ from: "", keeps: "setup" }, { from: project, keeps: "setup" }, { from: project, keeps: "everything" }, { from: office, keeps: "setup" }]],
  ];
  for (const [route, choices] of cases) {
    for (const first of choices) {
      const form = { creation_key: randomUUID(), name: "Next job" };
      const model = await made(await send(route, { ...form, ...first }));
      const before = await count();
      for (const other of choices.filter((choice) => choice !== first)) {
        const refused = await send(route, { ...form, ...other });
        expect(refused.status).toBe(409);
        expect(await refused.text()).toContain("This form already requested a different model.");
      }
      expect(await made(await send(route, { ...form, ...first }))).toBe(model);
      expect(await count()).toBe(before);
      await app.db.deleteModel(model, "ana");
    }
  }
});

test("a template handed over before marking is never opened or marked for the former owner", async () => {
  const form = { creation_key: randomUUID(), name: "Handed over" };
  if (!app.db.markTemplate) throw new Error("Missing template storage");
  const mark = app.db.markTemplate.bind(app.db);
  const handover = jest.spyOn(app.db, "markTemplate").mockImplementationOnce(async (modelId: string, owner: string) => {
    const offer = randomUUID();
    await app.db.share({ modelId, userId: "ben", role: "edit", invitedBy: owner });
    expect(await app.db.transfers.offer(offer, modelId, owner, "ben", "none")).toMatchObject({ state: "open" });
    expect(await app.db.transfers.respond(offer, "ben", "accept", 4)).toMatchObject({ state: "accepted" });
    return mark(modelId, owner);
  });
  const response = await send("/models/templates", form);
  handover.mockRestore();
  expect(response.status).toBe(400);
  expect(response.headers.has("location")).toBe(false);
  expect(await response.text()).toContain("no longer yours to save as a template");
  const retry = await send("/models/templates", form);
  expect(retry.status).toBe(400);
  expect(await app.db.modelsOf("ana")).toEqual([]);
  expect(await app.db.modelsOf("ben")).toEqual([expect.objectContaining({ name: form.name, is_template: false })]);
});

test("a template saved but not marked is marked when the form is sent again", async () => {
  const form = { creation_key: randomUUID(), name: "Office standard", from: await seedProject(), keeps: "setup" };
  const mark = jest.spyOn(app.db, "markTemplate").mockRejectedValueOnce(new Error("stopped"));
  expect((await send("/models/templates", form)).status).toBe(500);
  mark.mockRestore();
  const template = await made(await send("/models/templates", form));
  expect(await app.db.modelById(template)).toMatchObject({ name: "Office standard", is_template: true });
  expect((await app.db.modelsOf("ana")).filter((m) => m.name === "Office standard")).toHaveLength(1);
});

test("a template form that isn't filled in says what is missing and makes nothing", async () => {
  const before = (await app.db.modelsOf("ana")).length;
  for (const [form, words] of [
    [{ creation_key: randomUUID(), name: " " }, "Give the template a name."],
    [{ creation_key: randomUUID(), name: "T", keeps: "half" }, "Choose what the template keeps."],
    [{ creation_key: "stale", name: "T" }, "Open My models and submit a fresh template form."],
  ] as const) {
    const response = await send("/models/templates", form);
    expect(response.status).toBe(400);
    expect(await response.text()).toContain(words);
  }
  expect(await app.db.modelsOf("ana")).toHaveLength(before);
});
