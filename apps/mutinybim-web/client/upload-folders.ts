// SPDX-License-Identifier: Apache-2.0
import { readAnswer } from "@permitzip/bim-editor/contracts/read-answer";
import * as z from "zod/mini";
import type { FolderChange, UploadAudience } from "../src/upload-folders";

export async function organize(model: string, change: FolderChange) {
  return readAnswer(fetch(`/api/models/${encodeURIComponent(model)}/uploads/folders`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(change),
  }), z.looseObject({ id: z.uuid() }), "organize files");
}

export function showFolder(id?: string | null) {
  location.replace(location.pathname + (id === undefined ? "" : "?folder=" + (id ?? "unfiled")));
}

export function bindFolders(root: HTMLElement, model: string, audience: () => UploadAudience,
  upload: (files: File[], folder: string | undefined, access: UploadAudience) => Promise<void>) {
  const panel = root.closest<HTMLElement>("[data-catalog]");
  if (!panel) return;
  const dialog = panel.querySelector<HTMLDialogElement>("[data-folder-dialog]");
  const error = panel.querySelector<HTMLElement>("[data-folder-error]");
  const form = dialog?.querySelector("form");
  const title = dialog?.querySelector("h3");
  const context = dialog?.querySelector<HTMLElement>("[data-context]");
  const note = dialog?.querySelector<HTMLElement>("[role=alert]");
  const name = form?.querySelector<HTMLInputElement>("[name=folderName]");
  const access = form?.querySelector<HTMLSelectElement>("[name=access]");
  const destination = form?.querySelector<HTMLSelectElement>("[name=destination]");
  const submit = form?.querySelector<HTMLButtonElement>("[type=submit]");
  const dismiss = form?.querySelector<HTMLButtonElement>("[data-dismiss]");
  if (!dialog || !error || !form || !title || !context || !note || !name || !access || !destination || !submit || !dismiss)
    throw new Error("Incomplete folder controls.");
  const current = panel.querySelector<HTMLElement>("[data-folder][aria-current]");
  const message = (e: unknown) => e instanceof Error ? e.message : "Refresh Files and try again.";
  dismiss.onclick = () => dialog.close();
  for (const button of panel.querySelectorAll<HTMLButtonElement>("[data-organize]")) {
    button.onclick = () => {
      const action = button.dataset.organize;
      const source = button.closest<HTMLElement>("[data-upload-item]") ?? current;
      const id = source?.dataset.uploadItem ?? source?.dataset.folder ?? "";
      const parent = source?.dataset.parent ?? "";
      const label = source?.dataset.name ?? "";
      const moving = action === "move" || action === "file";
      const creating = action === "create";
      title.textContent = moving ? "Move " + (action === "file" ? "file" : "folder") :
        creating ? button.textContent : action === "rename" ? "Rename folder" : "Delete empty folder";
      context.textContent = creating ? (current ? "Inside " + current.title + " with the same access." : "At the top level.") : label;
      note.textContent = "";
      name.value = creating ? "" : label;
      name.disabled = !creating && action !== "rename";
      access.disabled = !creating || !!current;
      access.value = audience();
      destination.disabled = !moving;
      for (const control of [name, access, destination]) {
        if (control.parentElement) control.parentElement.hidden = control.disabled;
      }
      for (const option of destination.options) {
        if (!option.value) option.text = action === "file" ? "Unfiled" : "Top level";
        option.disabled = option.hidden = option.value === parent || (!!option.value &&
          (option.dataset.audience !== source?.dataset.audience || !!option.dataset.path?.split("/").includes(id)));
      }
      destination.selectedIndex = Array.from(destination.options).findIndex(o => !o.disabled);
      submit.disabled = moving && destination.selectedIndex < 0;
      if (submit.disabled) note.textContent = "Create another folder with matching access first.";
      submit.textContent = moving ? "Move" : creating ? "Create" : action === "remove" ? "Delete" : "Rename";
      form.onsubmit = async event => {
        event.preventDefault();
        if (submit.disabled) return;
        submit.disabled = dismiss.disabled = true;
        dialog.oncancel = e => e.preventDefault();
        try {
          const change: FolderChange = creating
            ? { action: "create", name: name.value, parentId: current?.dataset.folder ?? null, audience: access.value === "editors" ? "editors" : "all" }
            : action === "rename" ? { action, id, name: name.value, expectedName: label }
            : action === "remove" ? { action, id, expectedName: label }
            : { action: action === "file" ? action : "move", id, parentId: destination.value || null, expectedParentId: parent || null };
          const saved = await organize(model, change);
          showFolder(change.action === "remove" ? parent || undefined : change.action === "file" ? change.parentId : saved.id);
        } catch (e) {
          note.textContent = message(e);
          submit.disabled = dismiss.disabled = false;
          dialog.oncancel = null;
        }
      };
      dialog.showModal();
    };
  }

  // Never trust an ID supplied by another window's DataTransfer.
  let dragged: HTMLElement | null = null;
  for (const item of panel.querySelectorAll<HTMLElement>("[data-folder],[data-upload-item]")) {
    item.ondragstart = event => {
      if (event.target !== item || !event.dataTransfer) return;
      event.dataTransfer.clearData();
      event.dataTransfer.setData("application/x-mutiny-item", "move");
      event.dataTransfer.effectAllowed = "move";
      dragged = item;
    };
    item.ondragend = () => { dragged = null; };
  }
  for (const target of panel.querySelectorAll<HTMLElement>("[data-drop]")) {
    target.ondragover = e => {
      if (!dragged && !e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      target.dataset.over = "";
    };
    target.ondragleave = () => { delete target.dataset.over; };
    target.ondrop = async e => {
      e.preventDefault();
      delete target.dataset.over;
      const source = dragged;
      dragged = null;
      const parentId = target.dataset.drop || null;
      error.textContent = "";
      try {
        if (source) {
          const id = source.dataset.uploadItem ?? source.dataset.folder;
          const expectedParentId = source.dataset.parent || null;
          if (!id || parentId === id || parentId === expectedParentId) return;
          if (parentId && source.dataset.audience !== target.dataset.audience) throw new Error("Choose a folder with the same access.");
          await organize(model, { action: source.dataset.uploadItem ? "file" : "move", id, parentId, expectedParentId });
          showFolder(source.dataset.uploadItem ? parentId : id);
        } else if (e.dataTransfer?.files.length) {
          const restricted = target.dataset.audience === "editors";
          if (parentId && !restricted && audience() === "editors")
            throw new Error("This folder is shared with all readers. Open it first to upload here.");
          await upload(Array.from(e.dataTransfer.files), parentId ?? undefined, restricted ? "editors" : audience());
        }
      } catch (e) {
        error.textContent = message(e);
        error.scrollIntoView({ block: "nearest" });
      }
    };
  }
}
