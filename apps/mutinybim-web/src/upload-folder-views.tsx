// SPDX-License-Identifier: Apache-2.0
import { Button, Input } from "@permitzip/bim-ui";
import { Folder, FolderOpen, FolderPlus, Files, Inbox, LockKeyhole } from "lucide-react";
import type { UploadFolder } from "./upload-folders";

export function folderPaths(folders: UploadFolder[]) {
  const byId = new Map(folders.map(f => [f.id, f]));
  return folders.map(folder => {
    const path = [folder];
    let next = folder.parentId;
    while (next && path.length < 8) {
      const parent = byId.get(next);
      if (!parent || path.includes(parent)) break;
      path.unshift(parent);
      next = parent.parentId;
    }
    return { ...folder, path, label: path.map(f => f.name).join(" / ") };
  }).sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
}

type Paths = ReturnType<typeof folderPaths>;
const link = "flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 hover:bg-(--mutiny-subtle) aria-[current=page]:bg-(--mutiny-subtle) aria-[current=page]:font-semibold data-[over]:outline-2 data-[over]:outline-(--mutiny-selection)";
const indent = ["", "pl-2", "pl-4", "pl-6", "pl-8", "pl-10", "pl-12", "pl-14"];

export function FolderPanel({ paths, folderId, writable }: {
  paths: Paths; folderId: string | null | undefined; writable: boolean;
}) {
  const current = paths.find(f => f.id === folderId);
  return <aside className="grid min-w-0 content-start gap-3 text-sm">
    <nav aria-label="File folders" className="grid max-h-80 min-w-0 content-start gap-0.5 overflow-auto p-1 lg:max-h-[65vh]">
      <a href="?" className={link} aria-current={folderId === undefined ? "page" : undefined}><Files size={16} />All files</a>
      <a href="?folder=unfiled" data-drop="" className={link} aria-current={folderId === null ? "page" : undefined}><Inbox size={16} />Unfiled</a>
      {paths.map(f => <div key={f.id} className={indent[f.path.length - 1]}>
        <a href={"?folder=" + f.id} title={f.label} aria-current={f === current ? "page" : undefined}
          className={link} draggable={writable} data-drop={f.id} data-folder={f.id} data-parent={f.parentId ?? ""}
          data-name={f.name} data-audience={f.audience}>
          {f === current ? <FolderOpen size={16} className="shrink-0" /> : <Folder size={16} className="shrink-0" />}
          <span className="truncate">{f.name}</span>
          {f.audience === "editors" && <><LockKeyhole className="ml-auto shrink-0" size={14} /><span className="sr-only">Editors only</span></>}
        </a>
      </div>)}
    </nav>
    {writable && <>
      <Button size="sm" variant="outline" data-organize="create"><FolderPlus />{current ? "New subfolder" : "New folder"}</Button>
      {current && <div className="flex flex-wrap gap-1">
        <Button size="sm" variant="ghost" data-organize="rename">Rename</Button>
        <Button size="sm" variant="ghost" data-organize="move">Move</Button>
        <Button size="sm" variant="ghost" data-organize="remove">Delete</Button>
      </div>}
      <p className="text-xs text-(--mutiny-muted)">Drag files or folders here to move them. Locked folders are for the owner and editors only. Moves keep access unchanged.</p>
      <FolderDialog paths={paths} />
    </>}
  </aside>;
}

function FolderDialog({ paths }: { paths: Paths }) {
  return <dialog data-folder-dialog="" aria-labelledby="organize-title"
    className="m-auto w-sm max-w-[95vw] rounded-lg border border-(--mutiny-border) bg-(--mutiny-panel) p-5 text-(--mutiny-text) shadow-lg">
    <form method="dialog" className="grid min-w-0 gap-4">
      <h3 id="organize-title" className="font-semibold"></h3>
      <p data-context="" className="break-words text-(--mutiny-muted)"></p>
      <label>Folder name<Input name="folderName" required maxLength={100} /></label>
      <label>Access
        <select name="access" className="block w-full rounded-md border border-(--mutiny-control-border) bg-(--mutiny-field) p-2">
          <option value="all">All model readers</option>
          <option value="editors">Owner and editors only</option>
        </select>
      </label>
      <label>Destination
        <select name="destination" className="block w-full rounded-md border border-(--mutiny-control-border) bg-(--mutiny-field) p-2">
          <option value="">Top level</option>
          {paths.map(f => <option key={f.id} value={f.id} data-audience={f.audience}
            data-path={f.path.map(p => p.id).join("/")}>{f.label}</option>)}
        </select>
      </label>
      <p role="alert" className="empty:hidden"></p>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" data-dismiss="">Cancel</Button>
        <Button type="submit">Save</Button>
      </div>
    </form>
  </dialog>;
}
