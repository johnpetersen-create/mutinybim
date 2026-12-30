// SPDX-License-Identifier: Apache-2.0
import { readAnswer } from "@permitzip/bim-editor/contracts/read-answer";
import * as z from "zod/mini";
import { bindFolders, organize, showFolder } from "./upload-folders";
import { uploadFile } from "./upload";

/** The page always sends these parts together, so a missing one is a broken page. */
function part(within: HTMLElement, selector: string): HTMLElement {
  const found = within.querySelector<HTMLElement>(selector);
  if (!found) throw new Error(`The upload card has no ${selector}.`);
  return found;
}

function selectedAudience(root: HTMLElement): "all" | "editors" {
  if (root.dataset.access === "editors") return "editors";
  const chosen = root.querySelector<HTMLInputElement>('input[name="upload-audience"]:checked');
  return chosen?.value === "editors" ? "editors" : "all";
}

for (const root of document.querySelectorAll<HTMLElement>("[data-upload-model]")) {
  const model = root.dataset.uploadModel;
  const picker = root.querySelector<HTMLInputElement>('input[type="file"]');
  if (model === undefined || !picker) throw new Error("The upload card has no model or file input.");
  const status = part(root, "[role=status]");
  const cancel = part(root, "[data-cancel]");
  const progress = part(root, "[data-progress]");
  const bar = part(progress, "[role=progressbar]");
  const fill = part(bar, "[data-slot=progress-indicator]");
  let filename = "";
  const update = (percent: number) => {
    bar.setAttribute("aria-valuenow", String(percent));
    fill.style.transform = `translateX(-${100 - percent}%)`;
    status.textContent = percent === 100 ? "Verifying file…" : `Uploading ${filename} · ${percent}%`;
    cancel.hidden = percent === 100;
  };
  const upload = async (files: File[], folder: string | undefined, audience: "all" | "editors") => {
    if (!files.length || picker.disabled) return;
    const controller = new AbortController();
    cancel.onclick = () => controller.abort();
    progress.hidden = false;
    picker.disabled = true;
    let saved = 0;
    try {
      for (const file of files) {
        filename = file.name;
        update(0);
        const id = await uploadFile(model, file, controller.signal, update, audience);
        saved++;
        if (folder) {
          try {
            await organize(model, { action: "file", id, parentId: folder, expectedParentId: null });
          } catch {
            throw new Error(`Saved ${filename}, but could not confirm its folder. Check All files before retrying.`);
          }
        }
      }
      showFolder(folder ?? (new URL(location.href).searchParams.has("folder") ? null : undefined));
    } catch (error) {
      status.textContent = (saved ? `${saved} of ${files.length} saved. ` : "") + (error instanceof Error ? error.message : "Upload failed.");
      picker.value = "";
      picker.disabled = false;
      cancel.hidden = progress.hidden = true;
    }
  };
  picker.onchange = () => upload(Array.from(picker.files ?? []), root.dataset.location, selectedAudience(root));
  bindFolders(root, model, () => selectedAudience(root), upload);
}

const audienceResult = z.looseObject({ id: z.uuid(), audience: z.enum(["all", "editors"]) });

for (const panel of document.querySelectorAll<HTMLElement>("[data-audience-change]")) {
  const id = panel.dataset.audienceChange;
  const model = panel.dataset.audienceModel;
  const submit = panel.querySelector<HTMLButtonElement>("[data-audience-submit]");
  const status = panel.querySelector<HTMLElement>("[data-audience-status]");
  if (!id || !model || !submit || !status) continue;
  const confirmBox = panel.querySelector<HTMLInputElement>("[data-audience-confirm]");
  const target = submit.dataset.targetAudience === "editors" ? "editors" : "all";
  if (confirmBox) {
    submit.disabled = !confirmBox.checked;
    confirmBox.onchange = () => { submit.disabled = !confirmBox.checked; };
  }
  submit.onclick = async () => {
    if (confirmBox && !confirmBox.checked) return;
    submit.disabled = true;
    status.textContent = "Updating access…";
    try {
      await readAnswer(
        fetch(`/api/models/${encodeURIComponent(model)}/uploads/${encodeURIComponent(id)}/audience`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ audience: target, ...(confirmBox ? { confirm: confirmBox.checked } : {}) }),
        }),
        audienceResult,
        "update file access",
      );
      location.replace(location.pathname);
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : "Could not update file access.";
      submit.disabled = confirmBox ? !confirmBox.checked : false;
    }
  };
}
