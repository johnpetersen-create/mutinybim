/** @jest-environment node */
import { mkdtemp, rm, stat, truncate, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createApp, type App } from "../src/app";
import type { WebConfig } from "../src/config";
import type { ModelRow, UserRow } from "../src/db";
import { LARGE_MODEL_FILE_BYTES, largeModelFile } from "../src/model-file-size";
import { ModelStore } from "../src/models";
import { modelsPage } from "../src/my-models";
import { digest, randomToken } from "../src/secrets";

/** #2824: a model's file grew for months with nothing on any page saying so. */
let dir: string;
beforeEach(async () => { dir = await mkdtemp(path.join(os.tmpdir(), "mutiny-large-model-")); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const modelId = "m-0123456789abcdef0123";
const inside = ["host", "main", "head"];
const config: WebConfig = {
  port: 0, host: "127.0.0.1", origin: "http://127.0.0.1:0", dataDir: "", modelLimit: 4, signupOpen: false, providers: [], quote: null, secure: false, scripts: { mode: "off" },
};
const warnings = (html: string) => html.match(/<div[^>]*data-testid="large-model-file".*?<\/div><\/div><\/div>/gs) ?? [];

test("says how much of a file is history, again after each save", async () => {
  const file = path.join(dir, "saved.json");
  const saved = { file, inside };
  const head = `{"modelId":"m","name":"é"}`;
  const text = (history: string) => `{"format":"f","host":{"main":{"head":${head},"history":[${history}]}}}`;
  for (const history of ["1", "1,2,3"]) {
    await writeFile(file, text(history));
    const bytes = Buffer.byteLength(text(history));
    const answer = { bytes, historyBytes: bytes - Buffer.byteLength(head) };
    expect(await largeModelFile(saved, bytes)).toEqual(answer);
    expect(await largeModelFile(saved, bytes)).toEqual(answer);
    expect(await largeModelFile(saved, bytes + 1)).toBeNull();
  }
  // Never changed since it was made: the file is the model itself.
  await writeFile(file, head);
  expect(await largeModelFile(saved, 1)).toEqual({ bytes: Buffer.byteLength(head), historyBytes: 0 });
  await rm(file);
  expect(await largeModelFile(saved, 1)).toBeNull();
});

test("My models warns the owner of a large model, and nobody else", async () => {
  const app: App = createApp({ ...config, dataDir: dir }, { editor: false, linkKeys: null, mailer: null });
  try {
    await app.listen();
    const address = app.server.address();
    if (!address || typeof address === "string") throw new Error("Missing test HTTP port.");
    const models = new ModelStore(path.join(dir, "models"));
    const person = async (id: string) => {
      await app.db.createUser({ id, email: `${id}@example.test`, displayName: id, passwordHash: null });
      const token = randomToken();
      await app.db.createSession(digest(token), id, new Date(Date.now() + 600_000), "test");
      return async () => {
        const answer = await fetch(`http://127.0.0.1:${address.port}/models`, { headers: { cookie: `mutinybim_session=${token}` } });
        expect(answer.status).toBe(200);
        return answer.text();
      };
    };
    const ana = await person("ana"), ben = await person("ben");
    const small = "m-abcdefabcdefabcdefab";
    for (const [id, name] of [[modelId, "Tower"], [small, "Shed"]] as const) {
      await models.create(id, "blank");
      await app.db.createModel({ id, ownerId: "ana", name });
    }
    await app.db.share({ modelId, userId: "ben", role: "edit", invitedBy: "ana" });
    await models.saveNow(modelId);
    await models.flush();
    expect(warnings(await ana())).toEqual([]);

    // Longer without taking room on the disk. The page reads only as far as the head.
    const file = path.join(dir, "models", `${modelId}.json`);
    await truncate(file, LARGE_MODEL_FILE_BYTES + 88 * 1024 * 1024);
    expect((await stat(file)).size).toBeGreaterThan(LARGE_MODEL_FILE_BYTES);
    const [warning, ...more] = warnings(await ana());
    expect(more).toEqual([]);
    expect(warning).toContain("grown to 600 MiB");
    expect(warning).toContain(`href="/models/${modelId}/fork"`);
    const shared = await ben();
    expect(shared).toContain("Tower");
    expect(warnings(shared)).toEqual([]);

    // A file that can't be read costs the warning, not the page.
    const logged = jest.spyOn(console, "error").mockImplementation(() => {});
    await writeFile(file, "{");
    await truncate(file, LARGE_MODEL_FILE_BYTES);
    const page = await ana();
    expect(page).toContain("Shed");
    expect(warnings(page)).toEqual([]);
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  } finally { await app.close(); }
});

test("a file that is mostly the design isn't sent to a fork that would be as large", () => {
  const row: ModelRow = { id: modelId, owner_id: "ana", name: "Campus", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", is_template: false };
  const user: UserRow = { id: "ana", email: "ana@example.test", email_confirmed_at: null, display_name: "Ana", password_hash: null, created_at: row.created_at, color_scheme: "light" };
  const [warning] = warnings(modelsPage(config, user, { models: [row], shared: [], large: new Map([[modelId, { bytes: 800 * 1024 ** 2, historyBytes: 100 * 1024 ** 2 }]]) }));
  expect(warning).toContain("more than one model");
  expect(warning).not.toContain("/fork");
});
