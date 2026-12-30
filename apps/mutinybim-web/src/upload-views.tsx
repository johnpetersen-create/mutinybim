// SPDX-License-Identifier: Apache-2.0
import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, FileDropzone, Input, Progress, Separator } from "@permitzip/bim-ui";
import { canOpenPdf } from "./pdf-file";
import { formatBytes } from "./model-files";
import { acceptUploads, categories, mediaType, type Upload, type Usage } from "./uploads";
import { FolderPanel, folderPaths } from "./upload-folder-views";
import type { UploadFolder } from "./upload-folders";

export const amount = (bytes: number) => bytes < 1024 ** 3 ? formatBytes(bytes).replace("KB", "KiB").replace("MB", "MiB") : Number((bytes / 1024 ** 3).toFixed(2)) + " GiB";

export function StorageLink({ usage }: { usage: Usage }) {
  return <> · <a className="tabular-nums" href="/settings#storage">{amount(usage.used)} of {amount(usage.quota)} uploads</a></>;
}

export function StorageCard({ usage }: { usage: Usage }) {
  const available = usage.quota - usage.used - usage.reserved;
  return <Card id="storage">
    <CardHeader>
      <CardTitle>Storage</CardTitle>
      <p className="tabular-nums">{amount(usage.used)} used of {amount(usage.quota)} included</p>
    </CardHeader>
    <CardContent>
      <Progress aria-label="Upload space used" value={100 * usage.used / usage.quota} className="h-2" />
      {usage.reserved > 0 && <p>{amount(usage.reserved)} reserved for pending uploads. Cancelled uploads release space within 30 minutes.</p>}
      {available <= usage.quota / 5 && <p role="status">{amount(available)} left for new uploads.</p>}
      <CardDescription>Only files you upload count. Your models, branches and version history don’t use this space.</CardDescription>
      <dl className="grid gap-2">{Object.entries(categories).map(([key, label]) => {
        const size = usage.categories[key as keyof typeof categories];
        return size ? <div key={key} className="flex justify-between"><dt>{label}</dt><dd className="tabular-nums">{amount(size)}</dd></div> : null;
      })}</dl>
      {usage.destination !== undefined && <>
        <Separator />
        <details className="grid gap-3 text-sm">
          <summary className="cursor-pointer font-medium">Bring your own bucket{usage.destination && " · " + usage.destination}</summary>
          <p className="my-3">New model files go directly to your private bucket and don’t count toward your allowance. Library assets still use included storage. Switching keeps saved keys encrypted so earlier links work. Revoking them at the provider will break those links.</p>
          {usage.destination && <form action="/settings/storage" method="post">
            <Button variant="outline" name="action" value="disconnect">Switch to included storage</Button>
          </form>}
          <form action="/settings/storage" method="post" autoComplete="off" className="mt-3 grid gap-3">
            <label>Provider
              <select name="provider" className="block rounded-md border border-(--mutiny-control-border) p-2">
                <option value="r2">Cloudflare R2</option><option value="aws">Amazon S3</option>
                <option value="supabase">Supabase Storage (S3)</option>
              </select>
            </label>
            <label>Bucket name<Input name="bucket" required /></label>
            <label>R2 account ID or Supabase project ref<Input name="account" placeholder="Leave blank for AWS" /></label>
            <label>AWS or Supabase region<Input name="region" placeholder="us-east-1" /></label>
            <label>Access key ID<Input name="accessKeyId" required autoComplete="off" /></label>
            <label>Secret access key<Input name="secretAccessKey" type="password" required autoComplete="new-password" /></label>
            <CardDescription>Limit keys to the uploads/ prefix. Allow PUT from this site with Content-Type and If-None-Match in your bucket’s CORS rules. Testing writes and deletes a temporary object.</CardDescription>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" name="action" value="test">Test connection</Button>
              <Button name="action" value="save">Save &amp; use my bucket</Button>
            </div>
          </form>
        </details>
      </>}
    </CardContent>
  </Card>;
}

export interface UploadListing {
  items: Upload[]; page: number; usage: Usage;
  folders?: UploadFolder[]; folderId?: string | null | undefined;
}

export function UploadCard({ items, usage, model, writable, page, folders, folderId }: UploadListing & { model: string; writable: boolean }) {
  const paths = folders && folderPaths(folders);
  const current = paths?.find(f => f.id === folderId);
  const filter = folderId === undefined ? "" : "&folder=" + (folderId ?? "unfiled");
  const base = "/api/models/" + model + "/uploads";
  return <Card>
    <CardHeader>
      <CardTitle>Model files</CardTitle>
      <CardDescription>
        {writable
          ? "Choose who can access each file before uploading. Uploading a drawing, IFC, or plain-text brief keeps the original file as a reference without changing the model. Plain-text briefs (.txt) are download-only and are never executed as instructions."
          : "Source files shared with everyone who can open this model. Plain-text briefs (.txt) are download-only references."}
      </CardDescription>
    </CardHeader>
    <CardContent data-catalog={paths && writable ? model : undefined}
      className={paths ? "grid min-w-0 gap-5 lg:grid-cols-[14rem_minmax(0,1fr)]" : "grid gap-4"}>
      {paths && <FolderPanel paths={paths} folderId={folderId} writable={writable} />}
      <div className="grid min-w-0 content-start gap-4">
      {paths && <div className="grid gap-1">
        <h3 className="break-words font-semibold">{current?.label ?? (folderId === null ? "Unfiled" : "All files")}</h3>
        {writable && <p role="alert" data-folder-error="" className="text-sm empty:hidden" />}
      </div>}
      {writable && <div data-upload-model={model} data-location={current?.id} data-access={current?.audience} className="grid min-w-0 gap-3">
        {current ? <p className="text-sm">Uploads here are visible to {current.audience === "editors" ? "the owner and editors only" : "all model readers"}.</p> : <fieldset data-upload-audience="" className="grid gap-2 rounded-md border border-(--mutiny-border) p-3 text-sm">
          <legend className="px-1 font-medium">Who can access this upload</legend>
          <label className="flex items-start gap-2 cursor-pointer">
            <input type="radio" name="upload-audience" value="all" defaultChecked className="mt-1" />
            <span>
              <strong className="font-medium">All model readers</strong>
              <span className="block text-xs text-(--mutiny-muted)">Everyone who can open this model, including view-only collaborators, can list and download this file.</span>
            </span>
          </label>
          <label className="flex items-start gap-2 cursor-pointer">
            <input type="radio" name="upload-audience" value="editors" className="mt-1" />
            <span>
              <strong className="font-medium">Owner and editors only</strong>
              <span className="block text-xs text-(--mutiny-muted)">Only the model owner and editors can list, inspect metadata, or download this file. View-only collaborators cannot see it.</span>
            </span>
          </label>
        </fieldset>}
        <p data-testid="upload-audience-disclosure" className="text-xs text-(--mutiny-muted)">
          Linking geometry from a restricted drawing or IFC, or copying text from a brief into the shared model, can reveal its content to all model readers. Restricting a file only affects future access and cannot recall copies already downloaded.
        </p>
        <FileDropzone multiple aria-label="Upload a model file" accept={acceptUploads}
          hint="IFC, DWG, DXF, PDF, TXT briefs, WebM, MP4, OGG, MP3, GLB, PNG, JPEG, EXR or WebP" />
        <div className="flex items-center justify-between gap-2">
          <span role="status" className="min-w-0 break-words text-xs text-(--mutiny-muted)">{usage.destination || amount(usage.quota - usage.used - usage.reserved) + " available"} · 512 MiB per file · 150 MiB for IFC · 1 MiB for TXT briefs</span>
          <div hidden data-cancel=""><Button size="sm" variant="outline">Cancel</Button></div>
        </div>
        <div hidden data-progress=""><Progress aria-label="Upload progress" value={0} /></div>
      </div>}
      {(page > 0 || items.length > 100) && <nav className="flex gap-4" aria-label="File pages">
        {page > 0 && <a href={`?page=${page - 1}${filter}`}>Newer files</a>}
        {items.length > 100 && <a href={`?page=${page + 1}${filter}`}>Older files</a>}
      </nav>}
      {paths && !items.length && <p className="text-sm text-(--mutiny-muted)">No files here yet.</p>}
      {Object.entries(categories).map(([category, label]) => {
        const group = items.slice(0, 100).filter(f => f.category === category);
        return group.length ? <section key={category} className="grid gap-2">
          <h3 className="font-semibold">{label}</h3>
          {group.map(item => {
            const href = base + "/" + item.id;
            const type = item.category === "brief" ? undefined : mediaType(item.name);
            const restricted = item.audience === "editors";
            return <div key={item.id} data-upload-item={item.id} draggable={!!paths && writable}
              data-name={item.name} data-audience={item.audience} data-parent={item.folder_id ?? ""} className="grid min-w-0 gap-2 border-t border-(--mutiny-border) pt-2">
              <div className="flex flex-wrap items-center gap-3">
                <div className="min-w-0 basis-40 grow">
                  <p className="break-words font-medium" title={item.name}>{item.name}</p>
                  {paths && folderId === undefined && <a className="break-words text-xs text-(--mutiny-muted) underline"
                    href={"?folder=" + (item.folder_id ?? "unfiled")}>{paths.find(f => f.id === item.folder_id)?.label ?? "Unfiled"}</a>}
                </div>
                {paths && writable && <Button variant="outline" size="sm" data-organize="file" aria-label={"Move " + item.name}>Move</Button>}
                <Badge variant={restricted ? "secondary" : "outline"} data-upload-audience-badge={item.audience}>
                  {restricted ? "Owner and editors only" : "All model readers"}
                </Badge>
                <span className="text-xs text-(--mutiny-muted)">{amount(item.size_bytes)}</span>
                {canOpenPdf(item.category, item.name, item.size_bytes) && <Button asChild size="sm" variant="outline"><a href={`/m/${model}?pdf=${item.id}`}>Open PDF</a></Button>}
                <Button asChild size="sm" variant="outline"><a download href={href + "?download"}>Download</a></Button>
              </div>
              {writable && <details data-audience-change={item.id} data-audience-model={model} className="text-xs text-(--mutiny-muted)">
                <summary className="cursor-pointer font-medium">
                  {restricted ? "Share with all model readers" : "Restrict to owner and editors"}
                </summary>
                <div className="mt-2 grid gap-2 rounded-md border border-(--mutiny-border) p-3">
                  {item.folder_id && <p>Changing access moves this file to Unfiled.</p>}
                  {restricted ? <>
                    <p>Making this restricted file visible to all model readers lets view-only collaborators list and download it. Once downloaded, copies cannot be recalled.</p>
                    <label className="flex items-start gap-2 cursor-pointer text-(--mutiny-fg)">
                      <input type="checkbox" data-audience-confirm="" className="mt-0.5" />
                      <span>I understand this will make “{item.name}” visible to all model readers.</span>
                    </label>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button type="button" size="sm" variant="outline" disabled data-audience-submit="" data-target-audience="all">
                        Make visible to all readers
                      </Button>
                      <span role="status" data-audience-status=""></span>
                    </div>
                  </> : <>
                    <p>Restricting this file hides it from view-only collaborators for future reads, but cannot recall copies already downloaded.</p>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button type="button" size="sm" variant="outline" data-audience-submit="" data-target-audience="editors">
                        Restrict to owner and editors
                      </Button>
                      <span role="status" data-audience-status=""></span>
                    </div>
                  </>}
                </div>
              </details>}
              {type && <details><summary className="cursor-pointer">Preview</summary>
                {type.startsWith("audio") ? <audio controls preload="none" src={href} className="w-full" /> :
                  <video controls preload="none" src={href} className="max-h-96 w-full" />}
              </details>}
            </div>;
          })}
        </section> : null;
      })}
      </div>
    </CardContent>
  </Card>;
}
