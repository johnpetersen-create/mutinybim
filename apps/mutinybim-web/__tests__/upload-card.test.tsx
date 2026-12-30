// SPDX-License-Identifier: Apache-2.0
import { TextDecoder, TextEncoder } from "node:util";

Object.assign(globalThis, { TextDecoder, TextEncoder });

test("the served upload card has every part its script needs, sends the chosen audience, and requires confirmation to widen restricted files", async () => {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { UploadCard } = await import("../src/upload-views");
  const restrictedId = "48821acc-23ca-4db4-980f-336972cc63ab";
  document.body.innerHTML = renderToStaticMarkup(
    <UploadCard
      items={[{
        id: restrictedId,
        model_id: "demo",
        size_bytes: 1400,
        name: "scope-brief.txt",
        category: "brief",
        storage_backend_id: "test",
        committed: true,
        audience: "editors",
      }]}
      page={0}
      model="demo"
      writable
      usage={{ used: 1400, reserved: 0, quota: 1024 ** 3, categories: { brief: 1400 } }}
    />,
  );
  // Clear disclosure explains geometry/text reveal and inability to recall prior downloads.
  const disclosure = document.querySelector('[data-testid="upload-audience-disclosure"]')?.textContent ?? "";
  expect(disclosure).toContain("Linking geometry");
  expect(disclosure).toContain("copying text");
  expect(disclosure).toContain("cannot recall copies already downloaded");
  // Plain-text brief is download-only (no audio/video preview) and labeled with its audience.
  expect(document.querySelector('[data-upload-audience-badge="editors"]')?.textContent).toBe("Owner and editors only");
  expect(document.querySelector("audio, video")).toBeNull();

  jest.spyOn(console, "error").mockImplementation(() => {});
  const asked = jest.fn().mockRejectedValue(new Error("offline"));
  Object.assign(globalThis, { fetch: asked });
  await import("../client/uploads");

  const picker = document.querySelector<HTMLInputElement>('input[type="file"]');
  const editorsRadio = document.querySelector<HTMLInputElement>('input[name="upload-audience"][value="editors"]');
  const progress = document.querySelector<HTMLElement>("[data-progress]");
  const fill = document.querySelector<HTMLElement>("[data-slot=progress-indicator]");
  if (!picker || !editorsRadio || !progress || !fill) throw new Error("The card was not rendered.");
  editorsRadio.checked = true;
  Object.defineProperty(picker, "files", { value: [new File(["hello"], "brief.txt")] });
  Object.defineProperty(picker, "value", { value: "brief.txt", writable: true });
  // The card is served at 0%, so move the bar first to see the script put it back.
  fill.style.transform = "none";
  picker.dispatchEvent(new Event("change"));
  expect(progress.hidden).toBe(false);
  expect(picker.disabled).toBe(true);
  expect(document.querySelector("[role=status]")?.textContent).toBe("Uploading brief.txt · 0%");
  expect(fill.style.transform).toBe("translateX(-100%)");

  await new Promise(done => { setTimeout(done, 0); });
  expect(asked).toHaveBeenCalledWith(
    "/api/models/demo/uploads",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ name: "brief.txt", size: 5, audience: "editors" }),
    }),
  );
  expect(document.querySelector("[role=status]")?.textContent).toContain("Check your connection and try again.");
  expect(progress.hidden).toBe(true);
  expect(picker.disabled).toBe(false);
  // A browser reports choosing the same file again only when the last choice was cleared.
  expect(picker.value).toBe("");
  picker.dispatchEvent(new Event("change"));
  await new Promise(done => { setTimeout(done, 0); });
  expect(asked).toHaveBeenCalledTimes(2);

  // Widening a restricted file requires checking the confirmation box first.
  const confirmBox = document.querySelector<HTMLInputElement>("[data-audience-confirm]");
  const widenButton = document.querySelector<HTMLButtonElement>("[data-audience-submit]");
  if (!confirmBox || !widenButton) throw new Error("Missing audience confirmation controls.");
  expect(widenButton.disabled).toBe(true);
  confirmBox.checked = true;
  confirmBox.dispatchEvent(new Event("change"));
  expect(widenButton.disabled).toBe(false);
  widenButton.click();
  await new Promise(done => { setTimeout(done, 0); });
  expect(asked).toHaveBeenLastCalledWith(
    `/api/models/demo/uploads/${restrictedId}/audience`,
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ audience: "all", confirm: true }),
    }),
  );
});
