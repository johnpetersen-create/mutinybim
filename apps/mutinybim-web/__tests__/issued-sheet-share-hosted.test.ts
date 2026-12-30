/** @jest-environment node */
import { confirmAddress } from "../__fixtures__/invitation";
import {
  SETS_FAMILY,
  answerOf,
  connectAssistant,
  dataDir,
  get,
  post,
  seedExistingModel,
  sha,
  signUp,
  start,
  useModelFilesHost,
  userId,
} from "../__fixtures__/model-files";
import { HOSTED_PROJECT_ID } from "../src/assistant-tools";
import { prepareStarterTemplates } from "../src/models";

useModelFilesHost();

// Prepare the full sample before listening, as the hosted server does.
// Keep this test apart from the object-store spies so it shares the real Showcase build.
beforeAll(() => { prepareStarterTemplates(); });

describe("one sheet per link", () => {
  test("retains individual PDFs from a real hosted issue without a Verify recorder", async () => {
    const running = await start();
    const ownerEmail = "owner@firm-a.example", recipientEmail = "recipient@firm-b.example";
    const owner = await signUp(ownerEmail, "Owner");
    const recipient = await signUp(recipientEmail, "Recipient");
    confirmAddress(dataDir, ownerEmail);
    confirmAddress(dataDir, recipientEmail);
    const modelId = await seedExistingModel(running, userId(ownerEmail), "Studio", "sample");
    const client = await connectAssistant(owner, SETS_FAMILY);
    const args = { project_id: HOSTED_PROJECT_ID, model_id: modelId, sheets: ["M-501", "P-501"] };
    try {
      const printed = answerOf(await client.callTool({ name: "bim_print_set_pdf", arguments: args }));
      expect(printed.status).toBe("printed");
      const issued = answerOf(await client.callTool({ name: "bim_issue_set", arguments: {
        ...args, name: "Details", expected_revision: printed.revision,
      } }));
      expect(issued.status).toBe("issued");
      const manifestPath = new URL(String(issued.manifest_url)).pathname;
      const stored = await (await get(manifestPath, owner)).json() as { sheetFiles: Array<{ number: string; sha256: string }> };
      expect(stored.sheetFiles).toHaveLength(2);
      const selected = stored.sheetFiles.find(sheet => sheet.number === "M-501")!;
      const fileId = new URL(String(issued.download_url)).pathname.split("/").at(-1)!;
      const issuedPath = `/models/${modelId}/issued-sheet-shares`;
      const form = { file_id: fileId, recipient_email: recipientEmail, expires_days: "14" };
      const page = await post(issuedPath, { ...form, sheet_number: "M-501" }, owner);
      expect(page.status).toBe(200);
      const html = await page.text();
      expect(html).toContain('name="sheet_number"');
      const link = /value="([^"]+\/shared-sheets\/[A-Za-z0-9_-]+)"/.exec(html)?.[1];
      expect(link).toBeTruthy();
      const fileResponse = await get(new URL(link!).pathname + "/download", recipient);
      expect(fileResponse.status).toBe(200);
      const fingerprint = sha(new Uint8Array(await fileResponse.arrayBuffer()));
      expect(fingerprint).toBe(selected.sha256);
      expect(issued.pdf_sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(fingerprint).not.toBe(issued.pdf_sha256);
      expect((await get(manifestPath, recipient)).status).toBe(404);
      expect((await post(issuedPath, form, owner)).status).toBe(400);
    } finally {
      await client.close();
    }
  }, 120_000);
});
