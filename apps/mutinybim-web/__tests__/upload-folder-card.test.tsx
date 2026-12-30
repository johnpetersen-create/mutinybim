// SPDX-License-Identifier: Apache-2.0
import { TextDecoder, TextEncoder } from "node:util";

Object.assign(globalThis, { TextDecoder, TextEncoder });
jest.mock("../client/upload", () => ({ uploadFile: jest.fn() }));

test("folder uploads inherit access and stop on a filing failure without retrying committed bytes", async () => {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { UploadCard } = await import("../src/upload-views");
  const { uploadFile } = await import("../client/upload");
  const folder = { id: "92584e24-d5f5-498b-958a-78b653895446", name: "Review", parentId: null, audience: "editors" as const };
  const id = "9457ace7-146a-42ab-a15b-a669b066c522";
  document.body.innerHTML = renderToStaticMarkup(<UploadCard
    items={[]} folders={[folder]} folderId={folder.id} model="demo" writable page={0}
    usage={{ used: 0, reserved: 0, quota: 1024 ** 3, categories: {} }}
  />);
  jest.mocked(uploadFile).mockResolvedValue(id);
  const warning = jest.spyOn(console, "error").mockImplementation(() => {});
  const fetch = jest.fn().mockRejectedValue(new Error("offline"));
  Object.assign(globalThis, { fetch });
  await import("../client/uploads");
  const picker = document.querySelector<HTMLInputElement>('input[type="file"]');
  if (!picker) throw new Error("Missing picker");
  expect(picker.multiple).toBe(true);
  expect(document.querySelector('input[name="upload-audience"]')).toBeNull();
  const first = new File(["content"], "A101.pdf");
  Object.defineProperty(picker, "files", { value: [first, new File(["other"], "A102.pdf")] });
  picker.dispatchEvent(new Event("change"));
  await new Promise(done => { setTimeout(done, 0); });
  expect(uploadFile).toHaveBeenCalledTimes(1);
  expect(uploadFile).toHaveBeenCalledWith("demo", first, expect.any(AbortSignal), expect.any(Function), "editors");
  expect(fetch).toHaveBeenCalledWith("/api/models/demo/uploads/folders", expect.objectContaining({
    body: JSON.stringify({ action: "file", id, parentId: folder.id, expectedParentId: null }),
  }));
  expect(document.querySelector("[role=status]")?.textContent).toContain("1 of 2 saved. Saved A101.pdf");
  warning.mockRestore();
  expect(picker.disabled).toBe(false);
});
