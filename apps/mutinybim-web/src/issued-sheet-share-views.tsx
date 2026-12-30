// SPDX-License-Identifier: Apache-2.0
/** @jsxRuntime automatic */
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Field,
  FieldHint,
  Input,
  Label,
  NativeSelect,
} from "@permitzip/bim-ui";
import type { WebConfig } from "./config";
import type { ModelRow, UserRow } from "./db";
import {
  DEFAULT_ISSUED_SHEET_SHARE_DAYS,
  MAX_ISSUED_SHEET_SHARE_DAYS,
  isShareableIssuedFile,
  issuedSheetShareStatus,
  type IssuedSheetShare,
  type IssuedSheetShareRecipientView,
} from "./issued-sheet-shares";
import { formatBytes, type ModelFile } from "./model-files";
import { frameUser } from "./pages";
import { formatWhen, page, type Flash } from "./ui";

export interface FilesIssuedSheetSharesProps {
  readonly model: ModelRow;
  readonly files: readonly ModelFile[];
  readonly grants: readonly IssuedSheetShare[];
  readonly flash?: Flash;
  readonly createdLink?: { readonly recipientEmail: string; readonly url: string; readonly fileName: string; readonly expiresAt: string } | null;
  readonly recipientEmail?: string;
}

/**
 * Shown on a model's Files page to owners and editors only. Lets them mint
 * recipient-specific HTTPS links for one immutable issued sheet without
 * granting access to the model, and revoke existing grants immediately.
 */
export function IssuedSheetSharesSection({ model, files, grants, flash, createdLink, recipientEmail }: FilesIssuedSheetSharesProps) {
  const shareable = files.filter(isShareableIssuedFile);
  return (
    <Card data-testid="issued-sheet-shares-card">
      <CardHeader>
        <CardTitle>Recipient-specific issued sheet links</CardTitle>
        <CardDescription>
          Share one issued sheet or the entire issued set with a confirmed account. The link grants no access to the model, its history or other files. Revoking the link or letting it expire stops new downloads.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        {flash ? (
          <Alert variant={flash.kind === "error" ? "destructive" : "default"} data-testid="issued-sheet-share-flash">
            <AlertDescription>{flash.text}</AlertDescription>
          </Alert>
        ) : null}
        {createdLink ? (
          <Alert data-testid="issued-sheet-share-created">
            <AlertTitle>Link created for {createdLink.recipientEmail}</AlertTitle>
            <AlertDescription className="mt-1 flex flex-col gap-2">
              <span>
                Copy this HTTPS link now — it is shown once and works only when <strong>{createdLink.recipientEmail}</strong> signs in with a confirmed account before {formatWhen(createdLink.expiresAt)}. Already downloaded copies cannot be recalled.
              </span>
              <Input
                type="text"
                readOnly
                value={createdLink.url}
                aria-label="Issued sheet share link"
                data-testid="issued-sheet-share-url"
                className="font-mono text-xs"
              />
            </AlertDescription>
          </Alert>
        ) : null}
        {shareable.length > 0 ? (
          <form method="post" action={`/models/${model.id}/issued-sheet-shares`} className="grid gap-3 sm:grid-cols-4" data-testid="issued-sheet-share-form">
            <Field className="sm:col-span-2">
              <Label htmlFor="f-issued-file-id">Issued PDF</Label>
              <NativeSelect id="f-issued-file-id" name="file_id" required>
                {shareable.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name} (Rev {f.revision ?? 0})
                  </option>
                ))}
              </NativeSelect>
              <FieldHint>Only immutable issued PDFs can be shared externally.</FieldHint>
            </Field>
            <Field>
              <Label htmlFor="f-recipient-email">Recipient email</Label>
              <Input
                id="f-recipient-email"
                name="recipient_email"
                type="email"
                required
                defaultValue={recipientEmail ?? ""}
                placeholder="consultant@firm.example"
              />
              <FieldHint>Only this confirmed account can open the link.</FieldHint>
            </Field>
            <Field>
              <Label htmlFor="f-expires-days">Expires in (days)</Label>
              <Input
                id="f-expires-days"
                name="expires_days"
                type="number"
                min={1}
                max={MAX_ISSUED_SHEET_SHARE_DAYS}
                defaultValue={String(DEFAULT_ISSUED_SHEET_SHARE_DAYS)}
                required
              />
              <FieldHint>1 to {MAX_ISSUED_SHEET_SHARE_DAYS} days.</FieldHint>
            </Field>
            <Field className="sm:col-span-2">
              <Label htmlFor="f-issued-sheet-number">Sheet number</Label>
              <Input id="f-issued-sheet-number" name="sheet_number" placeholder="A-101" maxLength={60} />
              <FieldHint>For a set, enter one sheet number. Leave blank for a single-sheet PDF.</FieldHint>
            </Field>
            <Field className="sm:col-span-2">
              <Label htmlFor="f-issued-whole-set">
                <input id="f-issued-whole-set" type="checkbox" name="whole_set" value="yes" /> Share the entire issued set
              </Label>
              <FieldHint>The recipient can download every sheet in this PDF. Leave the sheet number blank.</FieldHint>
            </Field>
            <div className="sm:col-span-4">
              <Button type="submit" size="sm">Create recipient link</Button>
            </div>
          </form>
        ) : (
          <p className="text-sm text-(--mutiny-muted)">Issue a drawing set first to share an immutable sheet externally.</p>
        )}

        {grants.length > 0 ? (
          <ul className="flex flex-col gap-2" data-testid="issued-sheet-shares">
            {grants.map((grant) => {
              const status = issuedSheetShareStatus(grant);
              return (
                <li
                  key={grant.id}
                  className="flex flex-wrap items-center gap-3 rounded-(--mutiny-radius) border border-(--mutiny-border) bg-(--mutiny-field) px-3 py-2.5"
                  data-testid="issued-sheet-share-row"
                >
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="truncate font-semibold">
                      {grant.recipient_email} · {grant.file_name}
                      {grant.sheet_number ? ` (${grant.sheet_number})` : ""}
                    </span>
                    <span className="text-xs text-(--mutiny-muted)">
                      Model Rev {grant.model_revision}
                      {grant.linked_source_revisions.length > 0 ? ` · ${grant.linked_source_revisions.length} linked ${grant.linked_source_revisions.length === 1 ? "source" : "sources"}` : ""}
                      {" · "}
                      <span title={`SHA-256 ${grant.sha256}`}>SHA-256 {grant.sha256.slice(0, 12)}</span>
                      {" · "}Expires {formatWhen(grant.expires_at)}
                      {grant.revoked_at ? ` · Revoked ${formatWhen(grant.revoked_at)}` : ""}
                    </span>
                  </div>
                  <Badge variant={status === "active" ? "outline" : "secondary"} data-testid="issued-sheet-share-status">
                    {status === "active" ? "Active" : status === "revoked" ? "Revoked" : "Expired"}
                  </Badge>
                  {status === "active" ? (
                    <form method="post" action={`/models/${model.id}/issued-sheet-shares/${grant.id}/revoke`}>
                      <Button type="submit" size="sm" variant="outline">Revoke</Button>
                    </form>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-sm text-(--mutiny-muted)">No recipient-specific sheet links yet.</p>
        )}
      </CardContent>
    </Card>
  );
}

export type SharedSheetPageState =
  | { readonly state: "active"; readonly token: string; readonly share: IssuedSheetShareRecipientView }
  | { readonly state: "forbidden" }
  | { readonly state: "unconfirmed" }
  | { readonly state: "revoked" }
  | { readonly state: "expired" }
  | { readonly state: "unavailable" };

/**
 * Recipient-facing page for one immutable issued sheet. Never reveals model
 * links, model IDs, history, other files, or any metadata on denial states.
 */
export function sharedSheetPage(config: WebConfig, user: UserRow, view: SharedSheetPageState): string {
  if (view.state !== "active") {
    const copy: Readonly<Record<Exclude<SharedSheetPageState["state"], "active">, { readonly title: string; readonly message: string }>> = {
      forbidden: {
        title: "Restricted issued sheet",
        message: "This issued sheet link is restricted to its designated recipient account. Forwarding the link to another account is not permitted.",
      },
      unconfirmed: {
        title: "Confirm your email address",
        message: "Confirm your email address in Settings before downloading this recipient-specific issued sheet.",
      },
      revoked: {
        title: "Issued sheet link revoked",
        message: "This issued sheet link has been revoked and no longer permits downloads. Ask the issuer for a new link if you still need it.",
      },
      expired: {
        title: "Issued sheet link expired",
        message: "This issued sheet link has expired and no longer permits downloads. Ask the issuer for a new link if you still need it.",
      },
      unavailable: {
        title: "Issued sheet unavailable",
        message: "That issued sheet link is not available. Check the full link or ask the issuer for a new one.",
      },
    };
    const text = copy[view.state];
    return page(
      <>
        <div className="flex flex-col gap-2">
          <h1 className="text-3xl leading-tight">{text.title}</h1>
        </div>
        <Card data-testid="shared-sheet-denied">
          <CardContent className="pt-6">
            <p className="text-sm text-(--mutiny-muted)">{text.message}</p>
          </CardContent>
          <CardFooter className="flex flex-wrap gap-2">
            {view.state === "unconfirmed" ? (
              <Button asChild size="sm">
                <a href="/settings">Open Settings</a>
              </Button>
            ) : null}
            <Button asChild size="sm" variant="outline">
              <a href="/models">My models</a>
            </Button>
          </CardFooter>
        </Card>
      </>,
      { title: text.title, user: frameUser(user), quote: config.quote, narrow: true },
    );
  }

  const { share, token } = view;
  return page(
    <>
      <div className="flex flex-col gap-2">
        <h1 className="text-3xl leading-tight">
          {share.fileName}
          {share.sheetNumber ? ` · ${share.sheetNumber}` : ""}
        </h1>
        <p className="max-w-prose text-base/relaxed text-(--mutiny-muted)">
          Immutable issued sheet shared directly with your account. This link does not grant access to the underlying building model or other files.
        </p>
      </div>
      <Card data-testid="shared-sheet-card">
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle>{share.sheetNumber ? `Sheet ${share.sheetNumber}` : share.fileName}</CardTitle>
            <Badge variant="outline">Model Rev {share.modelRevision}</Badge>
          </div>
          <CardDescription>
            Shared with {share.recipientEmail}
            {share.grantedByName ? ` by ${share.grantedByName}` : ""} · Expires {formatWhen(share.expiresAt)}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 text-sm">
          <dl className="grid gap-2 sm:grid-cols-2">
            <div>
              <dt className="text-xs text-(--mutiny-muted)">File size</dt>
              <dd>{formatBytes(share.sizeBytes)}</dd>
            </div>
            <div>
              <dt className="text-xs text-(--mutiny-muted)">Model revision</dt>
              <dd>Rev {share.modelRevision}</dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="text-xs text-(--mutiny-muted)">SHA-256 digest</dt>
              <dd className="break-all font-mono text-xs" data-testid="shared-sheet-sha256">{share.sha256}</dd>
            </div>
          </dl>
          {share.linkedSourceRevisions.length > 0 ? (
            <div className="flex flex-col gap-1" data-testid="shared-sheet-linked-sources">
              <span className="text-xs text-(--mutiny-muted)">Linked source revisions captured at issue</span>
              <ul className="flex flex-col gap-1 text-xs">
                {share.linkedSourceRevisions.map((ref) => (
                  <li key={ref.id} className="rounded-(--mutiny-radius) border border-(--mutiny-border) bg-(--mutiny-field) px-2.5 py-1.5">
                    <span className="font-semibold">{ref.id}</span>
                    {ref.revision !== null && ref.revision !== undefined ? ` · Rev ${ref.revision}` : ""}
                    {ref.file ? ` · ${ref.file}` : ""}
                    {ref.sha256 ? ` · SHA-256 ${ref.sha256.slice(0, 12)}` : ""}
                    {ref.views && ref.views.length > 0 ? ` · Views: ${ref.views.join(", ")}` : ""}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <p className="text-xs text-(--mutiny-muted)">
            This issued PDF never changes when the model advances. Copies you download cannot be recalled; revoking or expiry prevents future downloads.
          </p>
        </CardContent>
        <CardFooter className="flex flex-wrap items-center gap-3">
          <Button asChild size="sm" data-testid="shared-sheet-download">
            <a href={`/shared-sheets/${encodeURIComponent(token)}/download`} download>
              Download PDF
            </a>
          </Button>
        </CardFooter>
      </Card>
    </>,
    { title: `${share.fileName} — Issued sheet`, user: frameUser(user), quote: config.quote, narrow: true },
  );
}
