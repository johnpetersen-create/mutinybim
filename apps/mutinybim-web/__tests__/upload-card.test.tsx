// SPDX-License-Identifier: Apache-2.0
import { TextDecoder, TextEncoder } from "node:util";

Object.assign(globalThis, { TextDecoder, TextEncoder });

test("the served upload card has every part its script needs, and the same file can be sent again after a failure", async () => {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { UploadCard } = await import("../src/upload-views");
  document.body.innerHTML = renderToStaticMarkup(
    <UploadCard items={[]} page={0} model="demo" writable usage={{ used: 0, reserved: 0, quota: 1024 ** 3, categories: {} }} />,
  );
  jest.spyOn(console, "error").mockImplementation(() => {});
  const asked = jest.fn().mockRejectedValue(new Error("offline"));
  Object.assign(globalThis, { fetch: asked });
  await import("../client/uploads");

  const picker = document.querySelector("input");
  const progress = document.querySelector<HTMLElement>("[data-progress]");
  const fill = document.querySelector<HTMLElement>("[data-slot=progress-indicator]");
  if (!picker || !progress || !fill) throw new Error("The card was not rendered.");
  Object.defineProperty(picker, "files", { value: [new File(["hello"], "notes.pdf")] });
  Object.defineProperty(picker, "value", { value: "notes.pdf", writable: true });
  // The card is served at 0%, so move the bar first to see the script put it back.
  fill.style.transform = "none";
  picker.dispatchEvent(new Event("change"));
  expect(progress.hidden).toBe(false);
  expect(picker.disabled).toBe(true);
  expect(document.querySelector("[role=status]")?.textContent).toBe("Uploading notes.pdf · 0%");
  expect(fill.style.transform).toBe("translateX(-100%)");

  await new Promise(done => { setTimeout(done, 0); });
  expect(asked).toHaveBeenCalledWith("/api/models/demo/uploads", expect.anything());
  expect(document.querySelector("[role=status]")?.textContent).toContain("Check your connection and try again.");
  expect(progress.hidden).toBe(true);
  expect(picker.disabled).toBe(false);
  // A browser reports choosing the same file again only when the last choice was cleared.
  expect(picker.value).toBe("");
  picker.dispatchEvent(new Event("change"));
  await new Promise(done => { setTimeout(done, 0); });
  expect(asked).toHaveBeenCalledTimes(2);
});
