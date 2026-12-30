// SPDX-License-Identifier: Apache-2.0
/** Upload only the visible crop. Never send the original file, metadata or hidden alpha pixels. */
async function crop(file: File) {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 20 * 1024 * 1024) {
    throw new Error("Choose a JPG, PNG or WebP up to 20 MB.");
  }
  const source = await createImageBitmap(file).catch(() => {
    throw new Error("This image could not be opened. Try a different file.");
  });
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 960;
    canvas.height = 540;
    canvas.setAttribute("aria-label", "New cover preview");
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw new Error("This browser cannot prepare a cover. Try another browser.");
    // Flatten transparency on white paper regardless of the owner's theme.
    context.fillStyle = "white";
    context.fillRect(0, 0, canvas.width, canvas.height);
    const scale = Math.max(canvas.width / source.width, canvas.height / source.height);
    const w = source.width * scale, h = source.height * scale;
    context.imageSmoothingQuality = "high";
    context.drawImage(source, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    const rgb = new Uint8Array(canvas.width * canvas.height * 3);
    let from = 0, to = 0;
    for (const byte of data) {
      if (++from % 4 !== 0) rgb[to++] = byte;
    }
    return { preview: canvas, body: rgb };
  } finally {
    source.close();
  }
}

async function projectRender(url: string, id: string) {
  const preview = new Image();
  preview.alt = "New cover preview";
  preview.src = url + "/" + encodeURIComponent(id);
  await preview.decode().catch(() => {
    throw new Error("This render could not be opened. Refresh the page or choose another image.");
  });
  return { preview, file: id };
}

type CoverSelection = Awaited<ReturnType<typeof crop | typeof projectRender>>;

export function mountCover(root: HTMLElement) {
  const { cover, version, link } = root.dataset;
  const input = root.querySelector("input");
  const render = root.querySelector("select");
  const save = root.querySelector<HTMLButtonElement>("[data-save]");
  const auto = root.querySelector<HTMLButtonElement>("[data-auto]");
  const cancel = root.querySelector<HTMLButtonElement>("[data-cancel]");
  const current = root.querySelector<HTMLElement>("[data-current]");
  const preview = root.querySelector<HTMLElement>("[data-preview]");
  const status = root.querySelector<HTMLElement>('[role="status"]');
  const publish = root.parentElement?.querySelector<HTMLButtonElement>('button[value="publish"]');
  if (!cover || !version || !link || !input || !save || !cancel || !current || !preview || !status) return;

  let selection: CoverSelection | undefined;
  const show = (message: string, busy = false, error = false) => {
    input.disabled = busy;
    if (render) render.disabled = busy;
    save.disabled = busy || !selection;
    cancel.hidden = !selection;
    cancel.disabled = busy;
    if (auto) auto.disabled = busy || !!selection;
    if (publish) publish.disabled = busy || !!selection;
    current.hidden = !!selection;
    preview.replaceChildren(...(selection ? [selection.preview] : []));
    status.textContent = message;
    status.toggleAttribute("data-error", error);
  };
  const reset = () => {
    input.value = "";
    if (render) render.value = "";
    selection = undefined;
    show("");
  };
  const prepare = async (file?: File, id?: string) => {
    selection = undefined;
    show("Preparing cover…", true);
    try {
      if (file) selection = await crop(file);
      else if (id) selection = await projectRender(cover, id);
      show(selection ? "Preview · Unsaved changes" : "");
    } catch (error) {
      reset();
      show(error instanceof Error ? error.message : "Choose another image.", false, true);
    }
  };
  const submit = async (change?: CoverSelection) => {
    show("Saving cover…", true);
    const headers = new Headers({
      "content-type": "application/octet-stream",
      "x-cover-version": version,
      "x-cover-link": link,
      "x-cover-action": change ? "file" in change ? "render" : "upload" : "auto",
    });
    if (change && "file" in change) headers.set("x-cover-file", change.file);
    try {
      const response = await fetch(cover, {
        method: "POST", headers, redirect: "error", mode: "same-origin",
        body: change && "body" in change ? change.body : null,
      });
      if (response.status === 204) {
        window.location.reload();
        return;
      }
      const message = response.status === 409 ? "The release changed. Refresh and review it before saving again."
        : response.status === 403 || response.status === 404 ? "Check your access to this release and refresh the page."
        : !change ? "An automatic cover is unavailable. Try a custom image."
        : "Could not save the cover. Try again or choose another image.";
      show(message, false, true);
    } catch {
      show("Could not confirm the save. Refresh the page to check the current cover.", false, true);
    }
  };

  input.addEventListener("change", () => {
    if (render) render.value = "";
    void prepare(input.files?.[0]);
  });
  render?.addEventListener("change", () => {
    input.value = "";
    void prepare(undefined, render.value);
  });
  save.addEventListener("click", () => { if (selection) void submit(selection); });
  auto?.addEventListener("click", () => { void submit(); });
  cancel.addEventListener("click", reset);
}

if (typeof document !== "undefined") document.querySelectorAll<HTMLElement>("[data-cover]").forEach(mountCover);
