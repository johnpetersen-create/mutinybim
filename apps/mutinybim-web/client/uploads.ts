// SPDX-License-Identifier: Apache-2.0
import { uploadFile } from "./upload";

/** The page always sends these parts together, so a missing one is a broken page. */
function part(within: HTMLElement, selector: string): HTMLElement {
  const found = within.querySelector<HTMLElement>(selector);
  if (!found) throw new Error(`The upload card has no ${selector}.`);
  return found;
}

for (const root of document.querySelectorAll<HTMLElement>("[data-upload-model]")) {
  const model = root.dataset.uploadModel;
  const picker = root.querySelector("input");
  if (model === undefined || !picker) throw new Error("The upload card has no model or file input.");
  const status = part(root, "[role=status]");
  const cancel = part(root, "[data-cancel]");
  const progress = part(root, "[data-progress]");
  const bar = part(progress, "[role=progressbar]");
  const fill = part(bar, "[data-slot=progress-indicator]");
  const update = (percent: number) => {
    bar.setAttribute("aria-valuenow", String(percent));
    fill.style.transform = `translateX(-${100 - percent}%)`;
    status.textContent = percent === 100 ? "Verifying file…" : `Uploading ${picker.files?.[0]?.name} · ${percent}%`;
    cancel.hidden = percent === 100;
  };
  picker.onchange = async () => {
    const file = picker.files?.[0];
    if (!file) return;
    const controller = new AbortController();
    cancel.onclick = () => controller.abort();
    progress.hidden = false;
    picker.disabled = true;
    update(0);
    try {
      await uploadFile(model, file, controller.signal, update);
      location.replace(location.pathname);
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : "Upload failed.";
      picker.value = "";
      picker.disabled = false;
      cancel.hidden = progress.hidden = true;
    }
  };
}
