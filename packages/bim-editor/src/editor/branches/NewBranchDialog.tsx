"use client";

import { useState } from "react";
import { Button } from "../../ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../ui/dialog";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "../../ui/field";
import { Input } from "../../ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../ui/select";
import { Spinner } from "../../ui/spinner";
import type { VersionEntry } from "../../contracts/building-model/branch-versions";

export interface NewBranchDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** Versions to start from ("Now" first); null while they load. */
  readonly versions: readonly VersionEntry[] | null;
  readonly versionError?: string;
  readonly retryVersions?: () => void;
  /** Preselected version key (from Versions › New branch from this version). */
  readonly fromKey?: string;
  /** Starts the branch; throws an Error with words to show when refused. */
  readonly onCreate: (
    name: string,
    fromRevision: number | undefined,
  ) => Promise<void>;
}

/** New branch: a name and where it starts (now, or a saved or issued version). Esc and Cancel close it without starting anything. */
export function NewBranchDialog({
  open,
  onOpenChange,
  versions,
  versionError,
  retryVersions,
  fromKey,
  onCreate,
}: NewBranchDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New branch</DialogTitle>
          <DialogDescription>
            A copy of the model you and others can change. Main is not changed
            until a merge lands.
          </DialogDescription>
        </DialogHeader>
        {/* Mounted per opening, so every opening starts blank at the chosen version. */}
        {open ? (
          <NewBranchForm
            key={fromKey ?? "now"}
            versions={versions}
            versionError={versionError}
            retryVersions={retryVersions}
            fromKey={fromKey}
            onCreate={onCreate}
            onDone={() => onOpenChange(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function NewBranchForm({
  versions,
  versionError,
  retryVersions,
  fromKey,
  onCreate,
  onDone,
}: Pick<NewBranchDialogProps, "versions" | "versionError" | "retryVersions" | "fromKey" | "onCreate"> & {
  readonly onDone: () => void;
}) {
  const [name, setName] = useState("");
  const [from, setFrom] = useState(fromKey ?? "now");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // History anchors stay fixed if Main advances while the dialog is open.
  // The server still checks that this revision exists on the current lineage.
  const anchor = /^history:(\d+)$/.exec(fromKey ?? "");
  const revision = anchor ? Number(anchor[1]) : NaN;
  const history = Number.isSafeInteger(revision) && fromKey
    ? { kind: "history", revision, key: fromKey, label: "Revision history", detail: `Start at revision ${revision}.` }
    : null;
  const picked = history && from === history.key ? history : versions?.find((v) => v.key === from) ?? null;
  const trimmed = name.trim();
  const blocked =
    trimmed.length === 0
      ? "Give the branch a name."
      : from !== "now" && !picked
        ? versionError ?? (versions === null ? "Versions are still loading." : "Choose an available version.")
        : null;

  async function submit() {
    if (blocked) return;
    setSaving(true);
    setError(null);
    try {
      await onCreate(
        trimmed,
        picked && picked.kind !== "now" ? picked.revision : undefined,
      );
      onDone();
    } catch (err) {
      console.error("[NewBranchDialog] starting the branch failed", err);
      setError(
        err instanceof Error
          ? err.message
          : "Couldn't start the branch. Try again.",
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="new-branch-name">Name</FieldLabel>
          <Input
            id="new-branch-name"
            value={name}
            maxLength={80}
            autoFocus
            placeholder="Lobby option B"
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="new-branch-from">Start from</FieldLabel>
          {versions === null ? (
            <div
              role="status"
              className="flex items-center gap-2 text-sm text-muted-foreground"
            >
              {from === "now" && <strong>Now</strong>}
              {history && from === history.key && <strong>Revision {history.revision}</strong>}
              {versionError ? (
                <>
                  <span>{versionError}</span>
                  {retryVersions && <Button type="button" size="sm" variant="outline" onClick={retryVersions}>Retry</Button>}
                </>
              ) : (
                <><Spinner aria-hidden /> Loading saved versions…</>
              )}
            </div>
          ) : (
            <Select value={from} onValueChange={setFrom}>
              <SelectTrigger id="new-branch-from" aria-label="Start from">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {history && <SelectItem value={history.key}>Revision {history.revision}</SelectItem>}
                {versions.map((v) => (
                  <SelectItem key={v.key} value={v.key}>
                    {v.kind === "now"
                      ? "Now"
                      : `${v.label} (version ${v.revision})`}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {from !== "now" && versions && !picked && <FieldError>That version is unavailable. Choose a different starting point.</FieldError>}
          {picked ? <FieldDescription>{picked.detail}</FieldDescription> : null}
        </Field>
        {error ? <FieldError>{error}</FieldError> : null}
      </FieldGroup>
      <DialogFooter className="mt-4">
        <DialogClose asChild>
          <Button type="button" variant="outline">
            Cancel
          </Button>
        </DialogClose>
        <Button
          type="submit"
          disabled={blocked !== null || saving}
          title={blocked ?? undefined}
        >
          {saving ? <Spinner aria-hidden /> : null}
          Start branch
        </Button>
      </DialogFooter>
    </form>
  );
}
