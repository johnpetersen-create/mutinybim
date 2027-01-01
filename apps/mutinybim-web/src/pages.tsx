/** @jsxRuntime automatic */
/**
 * The app's pages, each a function of what it shows, drawn only with the
 * MutinyBIM primitives (packages/bim-ui). Every list has an empty state;
 * every form says what went wrong in words.
 */
import type { HostedApprovalCard, HostedApprovalDetail, HostedApprovalSubmission } from "./hosted-approvals";
import type { ComponentProps, ReactNode } from "react";
import { randomUUID } from "node:crypto";
import { StorageCard, UploadCard, type UploadListing } from "./upload-views";
import type { Usage } from "./uploads";
import { assistantAnchor, labels as permissionLabels, groups as permissionGroups, type Choices } from "./assistant-permissions";
import type { PermissionReview } from "./permission-proposals";
import { cliGrant } from "./cli-grant";
import { requestedPlanReview, returnedPlanReview } from "./approval-feedback";
import { ApprovalPlanView, type ApprovalPlanMode } from "./approval-plan-view";
import { approvalPlanEvidence, outdatedWords, type ApprovalStanding } from "./approval-plan";
import { approvalProvenance } from "./approval-provenance";
import { ApprovalProvenanceCard } from "./approval-provenance-card";
import { Alert, AlertDescription, AlertTitle, Badge, Button, Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle, Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle, Field, FieldHint, Input, Label, NativeSelect, Separator, Textarea } from "@permitzip/bim-ui";
import type { OAuthProviderConfig, QuoteConfig, WebConfig } from "./config";
import { approvalPicture, approvalTitle, hasReviewPicture, type PendingApproval } from "./assistant-approvals";
import { savedByNewer } from "./approval-work";
import { ConsequencesCard } from "./consequences-card";
import { CONSEQUENCES_HEADING, readConsequenceLines } from "@permitzip/bim-script";
import type { ActiveSessionRow, AgentKeyRow, AssistantGrantRow, ModelAccess, ModelRow, ShareRow, UserRow } from "./db";
import type { LinkedProvider } from "./linked-hosts";
import { isLinkedAlias } from "./linked-alias";
import type { PrivateCopySharing } from "./models";
import type { ModelSummary } from "./model-summary";
import type { PortableAssetIssue, PortablePackageSource, SavedVersion } from "@permitzip/bim-kernel";
import type { PortableExportTargets } from "./portable-package";
import { fileGroups, fileKindHint, fileKindLabel, formatBytes, laterIssues, type ModelFile, type ModelFileDetail } from "./model-files";
import { IssuedSheetSharesSection, type FilesIssuedSheetSharesProps } from "./issued-sheet-share-views";
import { showcaseEmbed, type Release } from "./showcases";
import type { Directory } from "./organizations";
import { Organizations, OrganizationShares } from "./organization-views";
import { INVITATION_DAYS, type Invitation, type InvitationCard } from "./model-invitations";
import type { ModelAudience } from "./model-audience";
import { WhoCanOpenCard } from "./who-can-open-card";
import type { Transfer } from "./model-transfers";
import type { PublishableNote } from "./note-publication";
import { formatWhen, page, REVIEW_PAGE_WORDS, waitingApprovalsOf, type Flash, type FrameUser } from "./ui";

export function frameUser(user: UserRow): FrameUser {
  return { displayName: user.display_name, email: user.email, scheme: user.color_scheme, waitingApprovals: waitingApprovalsOf(user.id) };
}

export function providerName(p: OAuthProviderConfig): string {
  return p.label.replace(/^Log in with /i, "");
}

function PageTitle({ children, lede }: { children: ReactNode; lede?: ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <h1 className="text-3xl leading-tight">{children}</h1>
      {lede ? <p className="max-w-prose text-base/relaxed text-(--mutiny-muted)">{lede}</p> : null}
    </div>
  );
}

function GoogleMark() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4 shrink-0" fill="currentColor">
      <path d="M21.35 11.1h-9.18v2.98h5.27c-.23 1.24-.92 2.29-1.97 2.99v2.48h3.19c1.86-1.72 2.94-4.25 2.94-7.24 0-.42-.04-.83-.11-1.21h-.14Z" />
      <path d="M12.17 22c2.66 0 4.89-.88 6.52-2.38l-3.19-2.48c-.88.59-2.01.94-3.33.94-2.56 0-4.73-1.73-5.51-4.05H3.37v2.55A9.83 9.83 0 0 0 12.17 22Z" />
      <path d="M6.66 14.03a5.9 5.9 0 0 1 0-3.79V7.69H3.37a9.83 9.83 0 0 0 0 8.89l3.29-2.55Z" />
      <path d="M12.17 5.92c1.45 0 2.74.5 3.76 1.48l2.82-2.82C17.05 2.99 14.82 2 12.17 2a9.83 9.83 0 0 0-8.8 5.69l3.29 2.55c.78-2.32 2.95-4.05 5.51-4.32Z" />
    </svg>
  );
}

function GoogleAuthButton({ config, returnTo }: { config: WebConfig; returnTo: string }) {
  if (!config.supabase?.google) return null;
  return (
    <>
      <Button asChild size="lg" variant="outline" className="w-full">
        <a href={`/auth/supabase/google/start?return_to=${encodeURIComponent(returnTo)}`}>
          <GoogleMark />
          Continue with Google
        </a>
      </Button>
      <div className="flex items-center gap-3 text-xs text-(--mutiny-muted)">
        <Separator className="flex-1" />
        or with email
        <Separator className="flex-1" />
      </div>
    </>
  );
}

function OrgProviderButtons({ providers, returnTo, mode }: { providers: readonly OAuthProviderConfig[]; returnTo: string; mode: "login" | "signup" }) {
  if (providers.length === 0) return null;
  const heading = mode === "signup" ? "Already have an organization account?" : "or with an organization";
  const hint =
    mode === "signup"
      ? "Only for existing accounts on that platform — use the form above to create a free MutinyBIM account."
      : "For existing organization accounts only (not for new public sign-ups).";
  return (
    <div className="flex flex-col gap-2 pt-1">
      <div className="flex items-center gap-3 text-xs text-(--mutiny-muted)">
        <Separator className="flex-1" />
        {heading}
        <Separator className="flex-1" />
      </div>
      <p className="text-xs text-(--mutiny-muted)">{hint}</p>
      <div className="flex flex-col gap-2">
        {providers.map((p) => (
          <Button key={p.id} asChild size="default" variant="outline" className="w-full">
            <a href={`/auth/${p.id}/start?return_to=${encodeURIComponent(returnTo)}`}>{p.label}</a>
          </Button>
        ))}
      </div>
    </div>
  );
}

function TextField({ label, hint, ...input }: { label: string; hint?: string } & ComponentProps<typeof Input>) {
  const id = `f-${input.name ?? label}`;
  return (
    <Field>
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} {...input} />
      {hint ? <FieldHint>{hint}</FieldHint> : null}
    </Field>
  );
}

export function ConfirmForm({ action, question, children, className }: { action: string; question: string; children: ReactNode; className?: string }) {
  return (
    <form method="post" action={action} data-confirm={question} className={className}>
      {children}
    </form>
  );
}

export function landingPage(config: WebConfig): string {
  const points: readonly [string, string][] = [
    ["Your models, saved.", "Open them from any computer, with branches and saved versions kept."],
    ["Work together.", "Share a model with a colleague to view or edit, and see each other's changes live."],
    ["Your AI, your bill.", "Paste your own Claude, ChatGPT, Grok or OpenRouter key, or connect your assistant app. This app pays for no AI and never sees your key."],
    ["Open source.", "The same engine runs on your own computer with npm run demo."],
  ];
  return page(
    <div className="flex flex-col gap-8 py-6">
      <div className="flex flex-col items-start gap-5">
        <Badge variant="secondary">Free · open source · every trade</Badge>
        <h1 className="max-w-3xl text-4xl leading-tight sm:text-5xl">A building model you can open in a browser, free.</h1>
        <p className="max-w-2xl text-lg/relaxed text-(--mutiny-muted)">MutinyBIM is an open-source building model for every trade: plans, 3D, sheets and schedules, with several people editing the same model live. Bring your own AI assistant to work beside you.</p>
        <div className="flex flex-wrap gap-2">
          {config.signupOpen ? (
            <Button asChild size="lg">
              <a href="/signup">Create a free account</a>
            </Button>
          ) : null}
          <Button asChild size="lg" variant="outline">
            <a href="/login">Log in</a>
          </Button>
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {points.map(([title, text]) => (
          <Card key={title} className="gap-1.5 p-4">
            <CardTitle className="text-base">{title}</CardTitle>
            <CardDescription>{text}</CardDescription>
          </Card>
        ))}
      </div>
    </div>,
    { title: "Free building models", user: null, quote: null },
  );
}

export function loginPage(config: WebConfig, options: { email?: string; returnTo: string; flash?: Flash }): string {
  return page(
    <Card>
      <CardHeader>
        <CardTitle className="text-2xl">Log in</CardTitle>
        <CardDescription>Open your models and the ones shared with you.</CardDescription>
      </CardHeader>
      <CardContent>
        <GoogleAuthButton config={config} returnTo={options.returnTo} />
        <form method="post" action="/login" className="flex flex-col gap-3">
          <input type="hidden" name="return_to" value={options.returnTo} />
          <TextField label="Email" name="email" type="email" autoComplete="email" required defaultValue={options.email ?? ""} />
          <TextField label="Password" name="password" type="password" autoComplete="current-password" required minLength={8} />
          <Button type="submit" size="lg">
            Log in
          </Button>
        </form>
        <OrgProviderButtons providers={config.providers} returnTo={options.returnTo} mode="login" />
      </CardContent>
      <CardFooter className="justify-between text-sm text-(--mutiny-muted)">
        <a href="/forgot">Forgot your password?</a>
        {config.signupOpen ? <a href={options.returnTo === "/models" ? "/signup" : `/signup?return_to=${encodeURIComponent(options.returnTo)}`}>Create a free account</a> : null}
      </CardFooter>
    </Card>,
    { title: "Log in", user: null, quote: null, flash: options.flash ?? null, narrow: true },
  );
}

export function signupPage(config: WebConfig, options: { email?: string; name?: string; returnTo: string; flash?: Flash }): string {
  const loginHref = options.returnTo === "/models" ? "/login" : `/login?return_to=${encodeURIComponent(options.returnTo)}`;
  if (!config.signupOpen) {
    return page(
      <Card>
        <CardHeader>
          <CardTitle className="text-2xl">Sign-ups are closed for now</CardTitle>
          <CardDescription>New accounts can't be made on this server right now.</CardDescription>
        </CardHeader>
        <CardFooter>
          <Button asChild>
            <a href={loginHref}>Log in to an existing account</a>
          </Button>
        </CardFooter>
      </Card>,
      { title: "Sign up", user: null, quote: null, narrow: true },
    );
  }
  return page(
    <Card>
      <CardHeader>
        <CardTitle className="text-2xl">Create a free account</CardTitle>
        <CardDescription>Free models, shared with whoever you choose.</CardDescription>
      </CardHeader>
      <CardContent>
        <GoogleAuthButton config={config} returnTo={options.returnTo} />
        <form method="post" action="/signup" className="flex flex-col gap-3">
          <input type="hidden" name="return_to" value={options.returnTo} />
          <TextField label="Your name" hint="People editing with you see it." name="name" autoComplete="name" required maxLength={80} defaultValue={options.name ?? ""} />
          <TextField label="Email" name="email" type="email" autoComplete="email" required defaultValue={options.email ?? ""} />
          <TextField label="Password" hint="At least 8 characters." name="password" type="password" autoComplete="new-password" required minLength={8} />
          <label className="flex items-start gap-2 text-sm text-(--mutiny-muted)">
            <input type="checkbox" name="agree" value="1" required className="mt-1" />
            <span>
              I agree to the <a href="/terms">Terms of use</a> and the <a href="/privacy">Privacy notice</a>.
            </span>
          </label>
          <Button type="submit" size="lg">
            Create account
          </Button>
        </form>
        <OrgProviderButtons providers={config.providers} returnTo={options.returnTo} mode="signup" />
      </CardContent>
      <CardFooter className="text-sm text-(--mutiny-muted)">
        Already have one?&nbsp;<a href={loginHref}>Log in</a>
      </CardFooter>
    </Card>,
    { title: "Sign up", user: null, quote: null, flash: options.flash ?? null, narrow: true },
  );
}

/** A short legal page: a title and paragraphs, in the same narrow frame as the forms. */
function legalPage(title: string, paragraphs: ReactNode[]): string {
  return page(
    <div className="flex flex-col gap-4 text-sm/relaxed">
      <h1 className="text-2xl">{title}</h1>
      {paragraphs.map((text, i) => (
        <p key={i}>{text}</p>
      ))}
      <p className="text-(--mutiny-muted)">Last updated November 9, 2026.</p>
    </div>,
    { title, user: null, quote: null, narrow: true },
  );
}

/**
 * Terms of use. Short on purpose: the software is Apache-2.0, the hosted
 * service is provided as-is, and the person keeps their models.
 */
export function termsPage(): string {
  return legalPage("Terms of use", [
    "These terms cover the hosted MutinyBIM app at app.mutinybim.com, run by PermitZIP. The MutinyBIM software itself is open source under the Apache License 2.0: you can read, use and change the code from the public repository, and that license governs the code.",
    <>
      <strong>The service is provided as is.</strong> It is free and comes with no warranty of any kind, including that it will be available, error-free or fit for a particular purpose. To the fullest extent the law allows, PermitZIP is not liable for any loss or damage from using the service, including lost models or lost time. Nothing here limits liability the law does not let us limit.
    </>,
    "You own the models you make. You give us permission only to store them and to show them to the people you share them with. Don't upload anything you don't have the right to, and don't use the service to break the law or to attack the service or other people.",
    "You can stop using the service at any time, and you can ask us to delete your account and models. We may suspend or close an account that breaks these terms, and we may change or stop the service. If we change these terms, the date at the bottom changes and the new terms apply from then on.",
  ]);
}

/**
 * Privacy notice. What is stored, what never reaches the server (the AI key),
 * and how to ask for deletion.
 */
export function privacyPage(): string {
  return legalPage("Privacy notice", [
    "This notice covers the hosted MutinyBIM app at app.mutinybim.com, run by PermitZIP.",
    <>
      <strong>What we store:</strong> your name, your email address, a one-way hash of your password (never the password itself), your models, and who you share them with. We also keep a short server log of requests, which includes your IP address, so we can run and protect the service.
    </>,
    <>
      <strong>What we never see:</strong> your AI key. It stays in your browser and goes straight from there to your own AI provider. We don't receive it, store it or pay for your AI use.
    </>,
    "We use this information to run your account and your models, and for nothing else. We don't sell it and we don't use it for advertising. If you sign in with another provider, we receive only the name and email that provider shares.",
    "You can ask us to export or delete your account and models, and to correct your name or email. Email the address on the PermitZIP website and we'll do it. Some records, such as server logs, are kept only as long as we need them to run and secure the service.",
  ]);
}

/** Password recovery: sends a reset email through Supabase Auth or the app's own mail, otherwise explains local recovery. */
export function forgotPage(config: WebConfig, options: { email?: string; flash?: Flash; mail?: boolean } = {}): string {
  if (config.supabase || options.mail) {
    return page(
      <Card>
        <CardHeader>
          <CardTitle className="text-2xl">Reset your password</CardTitle>
          <CardDescription>Enter the email address on your account and we'll send a one-time reset link.</CardDescription>
        </CardHeader>
        <CardContent>
          <form method="post" action="/forgot" className="flex flex-col gap-3">
            <TextField label="Email" name="email" type="email" autoComplete="email" required defaultValue={options.email ?? ""} />
            <Button type="submit" size="lg">
              Send reset link
            </Button>
          </form>
          {config.supabase?.google ? (
            <p className="text-xs text-(--mutiny-muted)">
              Signed up with Google? You don't need a password — use <strong>Continue with Google</strong> on the log-in page.
            </p>
          ) : null}
        </CardContent>
        <CardFooter>
          <Button asChild variant="ghost">
            <a href="/login">Back to log in</a>
          </Button>
        </CardFooter>
      </Card>,
      { title: "Forgot your password", user: null, quote: null, flash: options.flash ?? null, narrow: true },
    );
  }
  return page(
    <Card>
      <CardHeader>
        <CardTitle className="text-2xl">Forgot your password?</CardTitle>
        <CardDescription>This server sends no email, so there are two ways back in.</CardDescription>
      </CardHeader>
      <CardContent>
        {config.providers.length > 0 ? (
          <div className="flex flex-col gap-2">
            <p>
              <strong>If you linked {config.providers.map(providerName).join(" or ")}</strong> to your account, log in with it, then set a new password under Settings → Password. No old password is needed for ten minutes after that sign-in.
            </p>
            {config.providers.map((p) => (
              <Button key={p.id} asChild variant="outline" className="w-full">
                <a href={`/auth/${p.id}/start?return_to=%2Fsettings%23password`}>{p.label}</a>
              </Button>
            ))}
          </div>
        ) : null}
        <p>
          <strong>Otherwise, ask whoever runs this server</strong> for a reset link. They make one with <code>npm run web:reset-password -- you@example.com</code>; it works once, for one hour.
        </p>
      </CardContent>
      <CardFooter>
        <Button asChild variant="ghost">
          <a href="/login">Back to log in</a>
        </Button>
      </CardFooter>
    </Card>,
    { title: "Forgot your password", user: null, quote: null, flash: options.flash ?? null, narrow: true },
  );
}

/** What an invitation link shows the signed-in account. Nothing about the invitation shows unless the address matches and is confirmed. */
export function invitationPage(user: UserRow, view: { readonly state: "open"; readonly card: InvitationCard } | { readonly state: "unconfirmed"; readonly mail: boolean } | { readonly state: "unavailable" }): string {
  const frame = { title: "Invitation", user: frameUser(user), quote: null, flash: null, narrow: true };
  if (view.state === "unavailable") {
    return page(
      <Card>
        <CardHeader>
          <CardTitle className="text-2xl">This invitation doesn't work here</CardTitle>
          <CardDescription>
            It may be for a different address, cancelled, replaced by a newer invitation, already answered or expired. You're logged in as {user.email}. If it was meant for you, ask the model's owner to invite this address again.
          </CardDescription>
        </CardHeader>
        <CardFooter>
          <Button asChild><a href="/models">My models</a></Button>
        </CardFooter>
      </Card>,
      frame,
    );
  }
  if (view.state === "unconfirmed") {
    return page(
      <Card>
        <CardHeader>
          <CardTitle className="text-2xl">Confirm your email first</CardTitle>
          <CardDescription>
            {view.mail
              ? `Invitations open for a confirmed address. Check ${user.email} for a confirmation link, or send a new one in Settings. Confirm your email, then open this invitation again.`
              : `Invitations open for a confirmed address, and ${user.email} isn't confirmed yet. This server sends no email, so ask whoever runs this server to confirm it, or link a sign-in provider that vouches for it in Settings.`}
          </CardDescription>
        </CardHeader>
        <CardFooter>
          <Button asChild><a href="/settings">Go to Settings</a></Button>
        </CardFooter>
      </Card>,
      frame,
    );
  }
  const { card } = view;
  return page(
    <Card data-testid="invitation">
      <CardHeader>
        <CardTitle className="text-2xl">Join “{card.model_name}”?</CardTitle>
        <CardDescription>
          {card.inviter_name} invited {card.email} to {card.role === "edit" ? "edit" : "view"} this model. The invitation expires {formatWhen(card.expires_at)}.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex gap-2">
        <form method="post" action={`/invitations/${card.id}/accept`}>
          <Button type="submit" size="lg">Accept invitation</Button>
        </form>
        <form method="post" action={`/invitations/${card.id}/decline`}>
          <Button type="submit" size="lg" variant="outline">Decline</Button>
        </form>
      </CardContent>
    </Card>,
    frame,
  );
}

/** Confirms the signed-in account's address from a mailed link, with one button so nothing changes on a plain visit. */
export function confirmEmailPage(user: UserRow, options: { token: string; refused?: boolean }): string {
  const email = user.email;
  const confirmed = Boolean(user.email_confirmed_at);
  if (options.refused) {
    return page(
      <Card>
        <CardHeader>
          <CardTitle className="text-2xl">That confirmation link doesn't work here</CardTitle>
          <CardDescription>
            It may be for a different account, already used, more than a day old, or sent to an earlier address. You're logged in as {email}. Send a new link from Settings.
          </CardDescription>
        </CardHeader>
        <CardFooter>
          <Button asChild>
            <a href="/settings">Go to Settings</a>
          </Button>
        </CardFooter>
      </Card>,
      { title: "Confirm your email", user: frameUser(user), quote: null, flash: null, narrow: true },
    );
  }
  return page(
    <Card>
      <CardHeader>
        <CardTitle className="text-2xl">Confirm your email</CardTitle>
        <CardDescription>
          {confirmed ? `${email} is already confirmed.` : `Confirm ${email} for the account you're logged in to.`}
        </CardDescription>
      </CardHeader>
      {confirmed ? null : (
        <CardContent>
          <form method="post" action={`/confirm/${encodeURIComponent(options.token)}`} className="flex flex-col gap-3">
            <Button type="submit" size="lg">
              Confirm {email}
            </Button>
          </form>
        </CardContent>
      )}
      <CardFooter>
        <Button asChild variant="ghost">
          <a href="/settings">Back to Settings</a>
        </Button>
      </CardFooter>
    </Card>,
    { title: "Confirm your email", user: frameUser(user), quote: null, flash: null, narrow: true },
  );
}

export function supabaseResetPage(options: { email: string; flash?: Flash }): string {
  return page(
    <Card>
      <CardHeader>
        <CardTitle className="text-2xl">Set a new password</CardTitle>
        <CardDescription>For {options.email}. You are signed out everywhere else once it is saved.</CardDescription>
      </CardHeader>
      <CardContent>
        <form method="post" action="/reset-password" className="flex flex-col gap-3">
          <TextField label="New password" hint="At least 8 characters." name="password" type="password" autoComplete="new-password" required minLength={8} />
          <Button type="submit" size="lg">
            Save and log in
          </Button>
        </form>
      </CardContent>
    </Card>,
    { title: "Reset your password", user: null, quote: null, flash: options.flash ?? null, narrow: true },
  );
}

export function resetPage(options: { token: string; email: string | null; flash?: Flash }): string {
  if (!options.email) {
    return page(
      <Card>
        <CardHeader>
          <CardTitle className="text-2xl">That reset link doesn't work</CardTitle>
          <CardDescription>It was already used, or it is more than an hour old. Ask for a new one.</CardDescription>
        </CardHeader>
        <CardFooter>
          <Button asChild>
            <a href="/forgot">Ways back in</a>
          </Button>
        </CardFooter>
      </Card>,
      { title: "Reset your password", user: null, quote: null, flash: options.flash ?? null, narrow: true },
    );
  }
  return page(
    <Card>
      <CardHeader>
        <CardTitle className="text-2xl">Set a new password</CardTitle>
        <CardDescription>For {options.email}. You are signed out everywhere else once it is saved.</CardDescription>
      </CardHeader>
      <CardContent>
        <form method="post" action={`/reset/${encodeURIComponent(options.token)}`} className="flex flex-col gap-3">
          <TextField label="New password" hint="At least 8 characters." name="password" type="password" autoComplete="new-password" required minLength={8} />
          <Button type="submit" size="lg">
            Save and log in
          </Button>
        </form>
      </CardContent>
    </Card>,
    { title: "Reset your password", user: null, quote: null, flash: options.flash ?? null, narrow: true },
  );
}

function ModelEmpty({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Empty className="rounded-[calc(var(--mutiny-radius)*2)] border border-dashed border-(--mutiny-border) bg-(--mutiny-panel)">
      <EmptyHeader>
        <EmptyMedia>
          <img src="/assets/bim-ui/mutiny-icon.svg" alt="" width={44} height={44} />
        </EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{children}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

/** A model this person can open, and any meetings on it now. */
export interface MeetRow {
  readonly id: string;
  readonly name: string;
  /** Whose it is, when somebody shared it. */
  readonly owner: string | null;
  readonly changed: string;
  readonly meetings: readonly { readonly modelId: string; readonly people: number }[];
}

/** Opening one of these puts the person straight into the meeting, or starts it. Access is checked there as for any model link. */
function meetHref(row: MeetRow, modelId = row.id): string {
  const branch = modelId === row.id ? "" : `&branch=${encodeURIComponent(modelId.slice(row.id.length + 1))}`;
  return `/m/${row.id}?view=3d&meet=1${branch}`;
}

/** Pick a project and go in. Meetings that are on come first. */
export function meetPage(config: WebConfig, user: UserRow, rows: readonly MeetRow[]): string {
  return page(
    <>
      <PageTitle lede="Walk a project together and talk while you do. Pick one to go straight in.">Meet</PageTitle>
      <div><Button asChild variant="outline"><a href="/meet/settings">Meeting settings and links</a></Button></div>
      {rows.length === 0 ? (
        <ModelEmpty title="No projects yet">
          <a href="/models">Make a model</a> or ask someone to share theirs, then meet in it.
        </ModelEmpty>
      ) : (
        <ul className="flex flex-col gap-2" data-testid="meet-projects">
          {rows.map((row) => (
            <li key={row.id} className="flex flex-wrap items-center gap-3 rounded-(--mutiny-radius) border border-(--mutiny-border) bg-(--mutiny-field) px-3 py-2.5" data-meet-model={row.id}>
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-semibold">{row.name}</span>
                <span className="text-xs text-(--mutiny-muted)">
                  {row.owner && `${row.owner}'s · `}changed {formatWhen(row.changed)}
                </span>
              </div>
              {!row.owner && <Button asChild variant="outline" size="sm"><a href={`/meet/link?model=${encodeURIComponent(row.id)}`}>Generate meeting link</a></Button>}
              {row.meetings.map((m) => (
                <Button key={m.modelId} asChild size="sm">
                  <a href={meetHref(row, m.modelId)}>
                    {m.people} {m.people === 1 ? "person" : "people"} in{m.modelId === row.id ? "" : " a copy"} now · Join
                  </a>
                </Button>
              ))}
              {row.meetings.some((m) => m.modelId === row.id) ? null : (
                <Button asChild size="sm" variant="outline">
                  <a href={meetHref(row)}>Start</a>
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </>,
    { title: "Meet", user: frameUser(user), quote: config.quote, current: "meet" },
  );
}

export function forkPage(config: WebConfig, user: UserRow, model: ModelRow, revision: number, permission?: string): string {
  return page(
    <Card>
      <CardHeader>
        <CardTitle>Fork “{model.name}”</CardTitle>
        <CardDescription>
          {permission && <>You’ll own this editable copy in My models, even if sharing ends. Updates are manual. With shared edit access, use Reconcile another model to review changes. </>}
          Create a separate model from saved revision {revision}. The design is copied without internal notes, sharing grants,
          history, or issued files. Edits to the new model do not affect the original.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form method="post" action={`/models/${model.id}/fork`} className="flex flex-col gap-4">
          <input type="hidden" name="creation_key" value={randomUUID()} />
          <input type="hidden" name="source_revision" value={revision} />
          {permission && <input type="hidden" name="fork_permission" value={permission} />}
          <Field>
            <Label htmlFor="fork-model-name">New model name</Label>
            <Input id="fork-model-name" name="name" required maxLength={120} defaultValue={`${model.name} copy`.slice(0, 120)} />
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button type="submit">Create fork</Button>
            <Button asChild variant="outline"><a href="/models">Cancel</a></Button>
          </div>
        </form>
      </CardContent>
    </Card>,
    { title: "Fork model", user: frameUser(user), quote: config.quote, flash: null, narrow: true },
  );
}

export function exportModelPage(
  config: WebConfig,
  user: UserRow,
  model: ModelRow,
  targets: PortableExportTargets,
  flash: Flash = null,
): string {
  return page(
    <Card>
      <CardHeader>
        <CardTitle>Export native package for “{model.name}”</CardTitle>
        <CardDescription>
          Download a versioned portable MutinyBIM package (.mutinybim.json) for a selected saved Main or branch revision.
          Source accounts, credentials, sharing grants, internal notes, and revision history are excluded. The original model is not changed.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form method="post" action={`/models/${model.id}/export`} className="flex flex-col gap-4" data-testid="export-package-form">
          <Field>
            <Label htmlFor="export-target">Saved Main or branch</Label>
            <NativeSelect id="export-target" name="target" defaultValue="main">
              <option value="main">Main — saved Rev {targets.mainRevision}</option>
              {targets.branches.map((branch) => (
                <option key={branch.branchId} value={`branch:${branch.branchId}`}>
                  Branch: {branch.name} ({branch.state}) — saved Rev {branch.headRevision}
                </option>
              ))}
              {targets.savedVersions.map((version) => (
                <option key={`${version.versionId}:${version.revision}`} value={`version:${version.revision}`}>
                  Saved version: {version.name} — Main Rev {version.revision}
                </option>
              ))}
            </NativeSelect>
            <FieldHint>
              Choose Main, any saved branch, or a named saved version. Portable packages preserve native rooms, walls, openings, parts, views, sheets, and embedded mesh assets.
            </FieldHint>
          </Field>
          <Field>
            <Label htmlFor="export-revision">Specific saved revision (optional)</Label>
            <Input
              id="export-revision"
              name="revision"
              type="number"
              min="0"
              step="1"
              inputMode="numeric"
              placeholder="Leave blank for the selected target's saved head"
            />
            <FieldHint>
              Leave blank to export the selected target&apos;s current saved head, or enter an earlier saved revision number on that line.
            </FieldHint>
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" data-testid="export-package-submit">Download native package</Button>
            <Button asChild variant="outline"><a href="/models">Cancel</a></Button>
          </div>
        </form>
      </CardContent>
    </Card>,
    { title: "Export native package", user: frameUser(user), quote: config.quote, current: "models", flash, narrow: true },
  );
}

/** Losing an exemption keeps every model. Freeing one slot may still leave the account full. */
export function modelSlotOverage(used: number, pending: number, limit: number): string | null {
  if (used <= limit) return null;
  const unfinished = pending ? `, including ${pending} unfinished` : "";
  const discard = pending ? " or Discard on unfinished models" : "";
  return `You use ${used} model slots${unfinished}. Your limit is ${limit}. Existing models stay available. Free ${used - limit + 1} slots to add another. In My models, choose Delete from the ⋯ menu on models or templates${discard}.`;
}

export function importModelPage(
  config: WebConfig,
  user: UserRow,
  options: {
    readonly full?: { used: number; pending: number; limit: number };
    readonly flash?: Flash;
    readonly defaultName?: string;
  },
): string {
  return page(
    <Card>
      <CardHeader>
        <CardTitle>Import native model package</CardTitle>
        <CardDescription>
          Restore a versioned MutinyBIM package (.mutinybim.json) as a new, private, editable model owned only by your account.
          Source accounts, credentials, sharing grants, and internal notes are never carried over.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {options.full ? (
          <Alert role="status" data-testid="import-slots-full">
            <AlertTitle>Model slots full</AlertTitle>
            <AlertDescription>
              {modelSlotOverage(options.full.used, options.full.pending, options.full.limit) ?? <>
                {options.full.limit === 1
                  ? "Your model slot is in use."
                  : `All ${options.full.limit} of your model slots are in use.`}{" "}
                Delete a model or template under My models to free a slot before importing.
              </>}
            </AlertDescription>
          </Alert>
        ) : (
          <form
            method="post"
            action="/models/import"
            encType="multipart/form-data"
            className="flex flex-col gap-4"
            data-testid="import-package-form"
          >
            <input type="hidden" name="creation_key" value={randomUUID()} />
            <Field>
              <Label htmlFor="import-package-file">Portable native package (.mutinybim.json)</Label>
              <Input
                id="import-package-file"
                name="package"
                type="file"
                accept=".json,.mutinybim.json,application/json"
                required
              />
              <FieldHint>
                Select a package downloaded from another MutinyBIM instance. Its SHA-384/SHA-512 digest is verified before anything is created.
              </FieldHint>
            </Field>
            <Field>
              <Label htmlFor="import-model-name">New model name (optional)</Label>
              <Input
                id="import-model-name"
                name="name"
                maxLength={120}
                defaultValue={options.defaultName ?? ""}
                placeholder="Leave blank to use the package label"
              />
              <FieldHint>
                The imported model starts at revision 0 as a private model visible only to you until you share it.
              </FieldHint>
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" data-testid="import-package-submit">Import as private model</Button>
              <Button asChild variant="outline"><a href="/models">Cancel</a></Button>
            </div>
          </form>
        )}
      </CardContent>
    </Card>,
    { title: "Import native package", user: frameUser(user), quote: config.quote, current: "models", flash: options.flash ?? null, narrow: true },
  );
}

export function importResultPage(
  config: WebConfig,
  user: UserRow,
  result: {
    readonly modelId: string;
    readonly name: string;
    readonly source: PortablePackageSource;
    readonly restoredAssets: number;
    readonly issues: readonly PortableAssetIssue[];
  },
): string {
  const originLine = result.source.scope === "branch"
    ? `branch “${result.source.branchName ?? "branch"}” (saved Rev ${result.source.revision})`
    : `Main (saved Rev ${result.source.revision})`;
  return page(
    <Card data-testid="import-result-card">
      <CardHeader>
        <CardTitle>Imported “{result.name}”</CardTitle>
        <CardDescription>
          Created as a new, private, editable model from {originLine}. No source accounts, credentials, or sharing grants were carried over.
          {result.restoredAssets > 0 ? ` Restored ${result.restoredAssets} embedded native ${result.restoredAssets === 1 ? "asset" : "assets"}.` : ""}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {result.issues.length > 0 && (
          <Alert role="status" data-testid="import-asset-issues">
            <AlertTitle>Unsupported or missing assets ({result.issues.length})</AlertTitle>
            <AlertDescription>
              <p className="mb-2">
                The native model was restored and is editable, but the following assets could not be carried over automatically:
              </p>
              <ul className="list-disc space-y-1 pl-5 text-sm">
                {result.issues.map((issue, i) => (
                  <li key={`${issue.kind}-${issue.assetRef}-${i}`}>
                    <Badge variant="outline" className="mr-1.5 font-normal">{issue.kind}</Badge>
                    <span>{issue.reason}</span>
                  </li>
                ))}
              </ul>
            </AlertDescription>
          </Alert>
        )}
        <div className="flex flex-wrap gap-2">
          <Button asChild>
            <a href={`/m/${result.modelId}?view=plan`} data-testid="open-imported-model">Open in editor</a>
          </Button>
          <Button asChild variant="outline">
            <a href="/models">Back to My models</a>
          </Button>
        </div>
      </CardContent>
    </Card>,
    { title: "Import complete", user: frameUser(user), quote: config.quote, current: "models", flash: null, narrow: true },
  );
}

/** Confidential text is shown only in the author's own protected review. */
export function notePublicationPage(config: WebConfig, user: UserRow, model: ModelRow, notes: readonly PublishableNote[]): string {
  return page(
    <>
      <PageTitle lede="Only verified determination notes you authored on Main are shown. Review the exact public wording before it becomes visible to anyone who can read the model.">Publish notes from “{model.name}”</PageTitle>
      {notes.length === 0 ? <ModelEmpty title="No notes you can publish">Older notes without a verified author stay internal.</ModelEmpty> : notes.map((note) => (
        <Card key={note.id}>
          <CardHeader>
            <CardTitle>{note.title}</CardTitle>
            <CardDescription>Reviewed against saved model Rev {note.revision} on Main.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <div className="rounded-(--mutiny-radius) border border-(--mutiny-border) p-3">
              <strong>Current internal note</strong>
              <p className="whitespace-pre-wrap">{note.privateNote}</p>
            </div>
            {note.publicNote ? <div className="rounded-(--mutiny-radius) border border-(--mutiny-border) p-3">
              <strong>Current public note</strong>
              <p className="whitespace-pre-wrap">{note.publicNote}</p>
            </div> : null}
            <form method="post" action={`/models/${model.id}/publish-notes`} className="flex flex-col gap-3">
              <input type="hidden" name="note_id" value={note.id} />
              <input type="hidden" name="note_digest" value={note.digest} />
              <Field>
                <Label htmlFor={`public-note-${note.id}`}>Exact wording to make public</Label>
                <Textarea id={`public-note-${note.id}`} name="public_note" maxLength={1000} rows={4} required />
                <FieldHint>This replaces the public note on the determination. It does not publish the original internal text unless you include it.</FieldHint>
              </Field>
              <div><Button type="submit">Review publication</Button></div>
            </form>
          </CardContent>
        </Card>
      ))}
      <Button asChild variant="outline"><a href="/models">Back to My models</a></Button>
    </>,
    { title: "Publish my notes", user: frameUser(user), quote: config.quote, current: "models" },
  );
}

/** #2390: the owner copies one link per person the model is already shared with. A link gives nobody new access. */
export function savedVersionSharePage(config: WebConfig, user: UserRow, model: ModelRow, version: SavedVersion,
  recipients: readonly { readonly name: string; readonly email: string; readonly link: string }[]): string {
  return page(
    <>
      <PageTitle lede="Send a read-only summary of this saved version to someone with a personal share. Each link works only for that account while the share is active.">
        Share this saved version
      </PageTitle>
      <Card>
        <CardHeader>
          <CardTitle>{version.name}</CardTitle>
          <CardDescription>{model.name} · Saved version {version.revision}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {recipients.length === 0 ? (
            <Empty>
              <EmptyHeader>
                <EmptyTitle>No personal shares yet</EmptyTitle>
                <EmptyDescription>Team access alone does not create a link. Share the model directly with a person. Their link appears here once they accept.</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <p className="text-sm text-(--mutiny-muted)">Copy the link beside the person you mean. Removing their share ends the link, even if you share the model with them again later.</p>
          )}
          {recipients.map((recipient, index) => (
            <Field key={recipient.link}>
              <Label htmlFor={`saved-version-link-${index}`}>{recipient.name} · {recipient.email}</Label>
              <Input id={`saved-version-link-${index}`} value={recipient.link} readOnly data-testid="saved-version-link" />
            </Field>
          ))}
        </CardContent>
        <CardFooter>
          <Button asChild size="sm" variant="outline"><a href={`/models/${model.id}/share`}>Manage who the model is shared with</a></Button>
        </CardFooter>
      </Card>
    </>,
    { title: "Share this saved version", user: frameUser(user), quote: config.quote, current: "models" },
  );
}

/** The longest list the summary shows of levels or element kinds; it says how many it left out. */
const SAVED_VERSION_ROWS = 40;

/** #2390: one saved version, read only. Not the live model, an issued set or a download. */
export function savedVersionPage(config: WebConfig, user: UserRow, model: ModelRow, version: SavedVersion, summary: ModelSummary): string {
  const kinds = Object.entries(summary.byKind).sort(([a], [b]) => a.localeCompare(b));
  const levels = [...summary.levels].sort((a, b) => a.localeCompare(b));
  return page(
    <>
      <PageTitle lede="What this saved version held when it was saved. It is read only, and later changes to the model don't show here.">
        Saved version
      </PageTitle>
      <Card data-testid="saved-version">
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">{version.name}<Badge variant="secondary">Read only</Badge></CardTitle>
          <CardDescription>{model.name} · Saved version {summary.revision}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <dl className="grid gap-3 sm:grid-cols-3">
            <div><dt className="text-sm text-(--mutiny-muted)">Elements</dt><dd className="text-2xl">{summary.elements}</dd></div>
            <div><dt className="text-sm text-(--mutiny-muted)">Levels</dt><dd className="text-2xl">{levels.length}</dd></div>
            <div><dt className="text-sm text-(--mutiny-muted)">Connections</dt><dd className="text-2xl">{summary.connections}</dd></div>
          </dl>
          <Separator />
          <section className="flex flex-col gap-2">
            <h2 className="text-sm font-semibold">Levels</h2>
            {levels.length ? <ul className="flex flex-col gap-1 text-sm">{levels.slice(0, SAVED_VERSION_ROWS).map((name, i) => <li key={i}>{name}</li>)}</ul> : <p className="text-sm text-(--mutiny-muted)">No levels in this saved version.</p>}
            {levels.length > SAVED_VERSION_ROWS ? <p className="text-sm text-(--mutiny-muted)">Showing {SAVED_VERSION_ROWS} of {levels.length} levels.</p> : null}
          </section>
          <section className="flex flex-col gap-2">
            <h2 className="text-sm font-semibold">Elements by kind</h2>
            {kinds.length ? (
              <dl className="flex flex-col gap-1 text-sm">
                {kinds.slice(0, SAVED_VERSION_ROWS).map(([kind, count]) => <div key={kind} className="flex justify-between gap-4"><dt>{kind.replaceAll("_", " ")}</dt><dd>{count}</dd></div>)}
              </dl>
            ) : <p className="text-sm text-(--mutiny-muted)">No elements in this saved version.</p>}
            {kinds.length > SAVED_VERSION_ROWS ? <p className="text-sm text-(--mutiny-muted)">Showing {SAVED_VERSION_ROWS} of {kinds.length} kinds.</p> : null}
          </section>
        </CardContent>
      </Card>
    </>,
    { title: "Saved version", user: frameUser(user), quote: config.quote, current: "models" },
  );
}

/** A model's stored files (#30): its printed and issued sets, for everyone who can open the model. */
export function filesPage(
  config: WebConfig,
  user: UserRow,
  model: ModelRow,
  access: ModelAccess,
  files: readonly ModelFile[],
  details: ReadonlyMap<string, ModelFileDetail> = new Map(),
  copy?: { readonly id: string; readonly name: string },
  uploads?: UploadListing,
  sheetShares?: Omit<FilesIssuedSheetSharesProps, "model" | "files">,
): string {
  const issuedAgain = copy ? new Map<string, never>() : laterIssues(files, details);
  return page(
    <>
      <div className="flex flex-col gap-3">
        <nav aria-label="Where you are" className="flex flex-wrap items-center gap-2 text-sm text-(--mutiny-muted)" data-testid="files-trail">
          <a href="/models">My models</a>
          <span aria-hidden="true">›</span>
          <a href={`/m/${model.id}?view=plan${copy ? `&branch=${encodeURIComponent(copy.id)}` : ""}`} className="max-w-64 truncate">
            {copy ? `${model.name} · ${copy.name}` : model.name}
          </a>
          <span aria-hidden="true">›</span>
          <span aria-current="page" className="font-semibold text-(--mutiny-text)">
            Files
          </span>
        </nav>
        <PageTitle lede={uploads ? "Source uploads and drawing sets for this model." : copy ? "Saved exports from this exact copy. Only people who can open the copy can download them." : access === "view" ? "This model’s printed and issued drawing sets. You can download them with view-only access." : "This model’s printed and issued drawing sets. Anyone the model is shared with can download them."}>Files of “{copy?.name ?? model.name}”</PageTitle>
      </div>
      {uploads && <UploadCard {...uploads} model={model.id} writable={access !== "view"} />}
      <Card>
        <CardHeader>
          <CardTitle>{copy ? "Saved copy exports" : "Drawing sets"}</CardTitle>
          <CardDescription>{files.length === 0 ? "Nothing stored yet." : `${files.length} ${files.length === 1 ? "file" : "files"}. ${copy ? "Newest first." : "Issued sets first, each list newest first."}`}</CardDescription>
        </CardHeader>
        <CardContent>
          {files.length === 0 ? (
            <ModelEmpty title={uploads ? "No drawing sets yet" : "No files yet"}>
              {copy ? "An export appears here once it has been prepared from a saved revision of this copy." : <>Sheets you draw in the editor stay in the model. A set is listed here once it is printed or issued, which an assistant connected to your account does for you. See <a href="/connect">Connect an assistant</a>.</>}
            </ModelEmpty>
          ) : (
            <div className="flex flex-col gap-6" data-testid="model-files">
              {fileGroups(files).map((group) => (
                <section key={group.kind} className="flex flex-col gap-2" data-testid="model-file-group">
                  <div className="flex flex-col">
                    <h3 className="text-base font-semibold">
                      {group.title} <span className="font-normal text-(--mutiny-muted)">({group.files.length})</span>
                    </h3>
                    {group.about ? <p className="text-xs text-(--mutiny-muted)">{group.about}</p> : null}
                  </div>
                  <ul className="flex flex-col gap-2">
                    {group.files.map((f) => {
                      const detail = details.get(f.id);
                      const sheets = detail?.sheets ?? [];
                      const again = issuedAgain.get(f.id);
                      return (
                        <li key={f.id} className="flex flex-col gap-2 rounded-(--mutiny-radius) border border-(--mutiny-border) bg-(--mutiny-field) px-3 py-2.5" data-testid="model-file">
                          <div className="flex flex-wrap items-center gap-3">
                            <div className="flex min-w-0 flex-1 flex-col">
                              <span className="truncate font-semibold">{f.name}</span>
                              <span className="text-xs text-(--mutiny-muted)">
                                {f.revision === null ? "" : `Model Rev ${f.revision} · `}
                                <span title={`SHA-256 ${f.sha256}`}>{formatBytes(f.size_bytes)}</span>
                                {f.created_by_name ? ` · from ${f.created_by_name}’s assistant` : ""}
                                {f.created_by_name && detail?.madeWith ? ` (${detail.madeWith})` : ""} · {formatWhen(f.created_at)}
                              </span>
                            </div>
                            <Badge variant={f.kind === "issued_set" ? "outline" : "secondary"} className="cursor-help" title={fileKindHint(f)}>
                              {fileKindLabel(f.kind)}
                            </Badge>
                            {again?.every ? (
                              <Badge variant="secondary" data-testid="model-file-issued-again-badge" title="Every sheet of this set was issued again in a later set. This set stays as it was issued.">
                                Issued again
                              </Badge>
                            ) : null}
                            <Button asChild size="sm">
                              <a href={copy ? `/models/${model.id}/files/copy/${encodeURIComponent(copy.id)}/${f.id}` : `/files/${f.id}`} download>
                                Download
                              </a>
                            </Button>
                          </div>
                          {again ? (
                            <p className="text-xs text-(--mutiny-muted)" data-testid="model-file-issued-again">
                              {again.every ? "Every sheet was issued again later: " : "Issued again later: "}
                              {again.later.map((l) => `${l.sheets.join(", ")} in “${l.file.name}” (${formatWhen(l.file.created_at)})`).join("; ")}. This set stays as it was issued; copies already downloaded are not changed.
                            </p>
                          ) : null}
                          {sheets.length > 0 ? (
                            <details className="text-xs text-(--mutiny-muted)" data-testid="model-file-sheets">
                              <summary className="cursor-pointer">
                                {sheets.length} {sheets.length === 1 ? "sheet" : "sheets"}: {sheets[0]?.number}
                                {sheets.length > 1 ? ` to ${sheets[sheets.length - 1]?.number}` : ""}
                              </summary>
                              <ul className="mt-2 grid gap-x-6 gap-y-1 sm:grid-cols-2">
                                {sheets.map((sheet, index) => (
                                  <li key={`${sheet.number}-${index}`} className="truncate">
                                    <span className="font-semibold text-(--mutiny-text)">{sheet.number}</span>
                                    {sheet.title ? ` ${sheet.title}` : ""}
                                    {sheet.revision ? ` (Rev ${sheet.revision})` : ""}
                                  </li>
                                ))}
                              </ul>
                            </details>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </CardContent>
        <CardFooter className="flex flex-wrap items-center gap-3">
          <Button asChild size="sm" variant="outline">
            <a href={`/m/${model.id}?view=plan`}>Open the model</a>
          </Button>
          <a href="/models">Back to my models</a>
        </CardFooter>
      </Card>
      {!copy && access !== "view" && sheetShares ? (
        <IssuedSheetSharesSection model={model} files={files} {...sheetShares} />
      ) : null}
    </>,
    { title: `Files of ${model.name}`, scripts: uploads && access !== "view" ? ["/static/uploads.js"] : [], user: frameUser(user), quote: config.quote, current: "models" },
  );
}

/** The creator's private working copies, never the project or any other person's copies. */
export function copyAccessPage(config: WebConfig, user: UserRow, model: ModelRow, copies: readonly PrivateCopySharing[], people: ReadonlyMap<string, UserRow>, saved: boolean): string {
  return page(
    <>
      <PageTitle lede="Name people who already have access to the model. This changes only the selected private working copy, with no change to Main or to other copies.">Private copies of “{model.name}”</PageTitle>
      {saved ? <Alert>Copy access saved.</Alert> : null}
      {copies.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>No private working copies created by you</EmptyTitle>
            <EmptyDescription>Open Copies in the model and choose Private option when you make a copy.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : copies.map((copy) => {
        const copyPath = `/models/${model.id}/copy-access/${copy.id}`;
        return (
          <Card key={copy.id}>
            <CardHeader>
              <CardTitle>{copy.name}</CardTitle>
              <CardDescription className="flex flex-wrap gap-3">
                <a className="underline" href={`/m/${model.id}?branch=${encodeURIComponent(copy.id)}`}>Open this copy</a>
                <a className="underline" href={`/models/${model.id}/files?branch=${encodeURIComponent(copy.id)}`}>Saved copy exports</a>
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              {copy.shares.length > 0 ? (
                <ul className="flex flex-col gap-2">
                  {copy.shares.map((share) => (
                    <li key={share.userId} className="flex flex-wrap items-center gap-2">
                      <span className="grow">{people.get(share.userId)?.email ?? "Former model member"}</span>
                      <Badge variant="outline">{share.capability === "edit" ? "Can edit" : "Can view"}</Badge>
                      <form method="post" action={copyPath}>
                        <input type="hidden" name="recipient" value={share.userId} />
                        <Button type="submit" name="copy_access" value="remove" variant="outline" size="sm">Remove share</Button>
                      </form>
                    </li>
                  ))}
                </ul>
              ) : <CardDescription>Only you can open this copy so far.</CardDescription>}
              {copy.open ? (
                <form method="post" action={copyPath} className="flex flex-wrap items-end gap-3">
                  <Field className="min-w-52 grow">
                    <Label htmlFor={`copy-email-${copy.id}`}>Model member email</Label>
                    <Input id={`copy-email-${copy.id}`} type="email" name="email" required maxLength={254} />
                  </Field>
                  <Field>
                    <Label htmlFor={`copy-access-${copy.id}`}>Access</Label>
                    <NativeSelect id={`copy-access-${copy.id}`} name="copy_access">
                      <option value="read">Can view</option>
                      <option value="edit">Can edit</option>
                    </NativeSelect>
                  </Field>
                  <Button type="submit">Save copy access</Button>
                </form>
              ) : <CardDescription>This copy is closed. Existing shares can be removed.</CardDescription>}
            </CardContent>
          </Card>
        );
      })}
      <Button asChild variant="outline"><a href={`/m/${model.id}`}>Back to Main</a></Button>
    </>,
    { title: "Private copy access", user: frameUser(user), quote: config.quote, current: "models" },
  );
}

export function organizationsPage(config: WebConfig, user: UserRow, directory: Directory, mail: boolean,
  inventory: Awaited<ReturnType<typeof import("./company-access").companyInventory>> = [],
  recoveries: readonly import("./company-recovery").CompanyRecovery[] = []): string {
  return page(<Organizations recoveries={recoveries} inventory={inventory} directory={directory} actor={user.id} confirmed={!!user.email_confirmed_at} mail={mail} />, {
    title: "Organizations", user: frameUser(user), quote: config.quote, scripts: ["/static/confirm.js"],
  });
}

export interface ShareOptions {
  readonly mayFork?: boolean;
  readonly panel?: import("./company-access").AccessPanel | undefined;
  readonly directFork?: {
    grantId: string; revision: number | null;
    forkRequest: ReturnType<typeof import("./fork-request-actions").describeRequest>;
  };
  readonly forkOptions?: { requests?: readonly import("./fork-permissions").ForkRequest[] | undefined; previous: ReadonlyMap<string, string> | null; revision: number | null; permissions: readonly import("./fork-permissions").ForkPin[] };
  readonly access?: ModelAccess;
  readonly groups?: Directory["groups"];
  readonly email?: string;
  readonly flash?: Flash;
  readonly offer?: Transfer | null;
  readonly companyCovers?: boolean;
  readonly invitations?: readonly Invitation[];
  /** Whether this server emails invitations. Without mail, the inviter copies each link. */
  readonly mail?: boolean;
  /** A link to copy, shown once right after an invitation is saved with mail off. */
  readonly link?: { readonly email: string; readonly url: string };
  /** Every way into the model, for its owner only. */
  readonly audience?: ModelAudience;
}

function RequestCopy({ model, direct }: { model: ModelRow; direct: NonNullable<ShareOptions["directFork"]> }) {
  const { revision, grantId, forkRequest } = direct;
  const pending = forkRequest?.state === "pending";
  return <CardContent className="flex flex-wrap items-center gap-3">
    {forkRequest && <span className="text-sm" role="status">{pending ? `Waiting for the owner to approve revision ${forkRequest.revision}.`
      : forkRequest.state === "approved" ? `The previous approval for revision ${forkRequest.revision} is no longer active.`
      : `Request for revision ${forkRequest.revision} ${forkRequest.state}.`}</span>}
    {pending && <ConfirmForm action={`/models/${model.id}/fork-request`} question={`Cancel your fork request for revision ${forkRequest.revision}?`}>
      <input type="hidden" name="action" value="cancelForkRequest" />
      <input type="hidden" name="source_revision" value={forkRequest.revision} />
      <input type="hidden" name="request_id" value={forkRequest.requestId} />
      <Button size="sm" variant="outline" type="submit">Cancel request</Button>
    </ConfirmForm>}
    {revision === null ? <span>Reload Share to check Main.</span> : (!pending || forkRequest.revision !== revision) &&
      <ConfirmForm action={`/models/${model.id}/fork-request`}
        question={`Ask the owner to let you keep an independent copy of “${model.name}” at revision ${revision}?`}>
        <input type="hidden" name="action" value="requestFork" />
        <input type="hidden" name="grant_id" value={grantId} />
        <input type="hidden" name="source_revision" value={revision} />
        {forkRequest && <input type="hidden" name="previous_request" value={forkRequest.requestId} />}
        <Button type="submit">{pending ? "Replace request" : "Request fork"} · Rev {revision}</Button>
      </ConfirmForm>}
  </CardContent>;
}

function ForkPermission({ model, share, options }: { model: ModelRow; share: ShareRow; options: NonNullable<ShareOptions["forkOptions"]> }) {
  const pin = options.permissions.find(p => p.grantId === share.grant_id && p.recipientId === share.user_id);
  const pending = options.requests?.find(r => r.grantId === share.grant_id && r.recipientId === share.user_id && r.state === "pending");
  if (pending) {
    const current = pending.revision === options.revision;
    return <div className="flex w-full flex-wrap items-center gap-2 border-t border-(--mutiny-border) pt-2">
      <span className="min-w-48 flex-1 text-sm">{share.display_name} requested a fork of revision {pending.revision}.{" "}
        {current ? "They can keep their own copy even after sharing ends. You keep the original."
          : options.revision === null ? "Reload Share to check Main." : `Main is now revision ${options.revision}. They need to request the latest revision.`}</span>
      {["approve", "decline"].map(choice => {
        const approve = choice === "approve";
        if (approve && !current) return null;
        return <ConfirmForm key={choice} action={`/models/${model.id}/fork-request`}
          question={approve ? `Allow ${share.email} to keep an independent copy of “${model.name}” at revision ${pending.revision} even if sharing ends?`
            : `Decline the request from ${share.email} for revision ${pending.revision}?`}>
          <input type="hidden" name="action" value={approve ? "approveForkRequest" : "declineForkRequest"} />
          <input type="hidden" name="request_id" value={pending.id} />
          <input type="hidden" name="source_revision" value={pending.revision} />
          <Button size="sm" type="submit" variant={approve ? "default" : "outline"}>{approve ? "Approve fork" : "Decline request"}</Button>
        </ConfirmForm>;
      })}
    </div>;
  }
  const revision = pin?.revision ?? options.revision;
  if (revision === null || (!pin && !options.previous)) return <span className="text-sm">Reload Share to check which revision can be forked.</span>;
  const stale = options.revision !== null && revision !== options.revision;
  return (
    <ConfirmForm action={`/models/${model.id}/fork-permission`} className="flex w-full flex-wrap items-center gap-2 border-t border-(--mutiny-border) pt-2"
      question={pin ? `Stop allowing forks for ${share.display_name}? They keep any copies already made.`
        : `Let ${share.display_name} (${share.email}) keep an independent copy of “${model.name}” at revision ${revision}, even if sharing ends?`}>
      <input type="hidden" name="recipient" value={share.user_id} />
      <input type="hidden" name="grant_id" value={share.grant_id} />
      <input type="hidden" name="source_revision" value={revision} />
      <input type="hidden" name="action" value={pin ? "revoke" : "allow"} />
      {!pin && options.previous?.has(share.grant_id) &&
        <input type="hidden" name="previous_permission" value={options.previous.get(share.grant_id)} />}
      {pin && <input type="hidden" name="fork_permission" value={pin.id} />}
      <span className="min-w-48 flex-1 text-sm">
        {stale ? `Main is now revision ${options.revision}. Stop the old permission before allowing a new fork.`
          : pin ? `Fork allowed for revision ${revision}. Stopping it leaves existing copies intact.`
          : `They can keep and edit a copy of revision ${revision} even after sharing ends. You keep the original.`}
      </span>
      <Button type="submit" size="sm" variant="outline">{pin ? "Stop allowing forks" : "Allow fork"}</Button>
    </ConfirmForm>
  );
}

function OwnershipCard({ panel }: { panel: import("./company-access").AccessPanel }) {
  const company = panel.ownership === "company";
  const targets = panel.groups.filter(g => g.role && g.grant === "edit");
  return <Card>
    <CardHeader>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <CardTitle>{panel.owner}</CardTitle>
        <Badge variant="outline">{company ? "Company owned" : "Individually owned"}</Badge>
      </div>
      <CardDescription>{company
        ? panel.canManage ? "You manage access for this company. Current and future members can edit." : "Company owners and admins control sharing. Your access comes from a separate invitation or organization membership."
        : panel.canManage ? "You control access. To move this project to a company, share it with that company for editing first."
          : <>You can {panel.access === "edit" ? "edit" : "view"} this model. {panel.via.length > 0 && <>Shared with {panel.via.join(", ")}. </>}
            {panel.owner} controls sharing while the model is individually owned.</>}</CardDescription>
      {panel.creator && <CardDescription>Created by {panel.creator}</CardDescription>}
    </CardHeader>
    {!company && panel.canManage && targets.length > 0 && <CardContent className="flex flex-col gap-2">
      <p className="text-sm">Moving keeps the model, history and current shares together. Company owners and admins take over access. Your access then follows your membership.</p>
      {targets.map(g => <ConfirmForm key={g.team} action={`/models/${panel.modelId}/company-access`}
        question={`Move “${panel.name}” into ${g.name}? Company owners and admins take over sharing and all members can edit. This cannot be reversed here.`}>
        <input type="hidden" name="action" value="adoptCompany" />
        <input type="hidden" name="organization" value={g.team} />
        <Button type="submit" variant="outline">Move to {g.name}</Button>
      </ConfirmForm>)}
    </CardContent>}
  </Card>;
}

function RecoveryCard({ item }: { item: import("./company-access").AccessPanel["recoveries"][number] }) {
  const route = `/models/${item.modelId}/company-access`;
  const transfer = `Move “${item.name}” from ${item.ownerName} to ${item.company} without the creator’s signature?`;
  const decision = (value: "approve" | "decline" | "cancel", label: string) => (
    <ConfirmForm action={route} question={value === "approve" ? transfer + " Confirm your authority. This cannot be reversed here." : label + "?"}>
      <input type="hidden" name="action" value="decideRecovery" />
      <input type="hidden" name="organization" value={item.organization} />
      <input type="hidden" name="requestId" value={item.requestId ?? ""} />
      <input type="hidden" name="decision" value={value} />
      <Button type="submit" variant={value === "approve" ? "default" : "outline"}>{label}</Button>
    </ConfirmForm>
  );
  return <Card id="recovery" className="[overflow-wrap:anywhere]">
    <CardHeader>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <CardTitle>Company recovery</CardTitle>
        <Badge variant="outline">{item.state}</Badge>
      </div>
      <CardDescription>{item.company} had edit access when {item.ownerName} created this project.</CardDescription>
    </CardHeader>
    <CardContent className="flex flex-col gap-3 text-sm">
      {item.requestedAt && <div className="flex flex-col gap-1 border-l-2 pl-3">
        <p>{item.direct ? "Recovered directly by" : "Requested by"} {item.requesterName ?? item.requestedBy} on {item.requestedAt.slice(0, 10)} (UTC)</p>
        <p><bdi>{item.reason}</bdi></p>
        {item.decidedAt && <p>Decision by {item.reviewerName ?? item.decidedBy} on {item.decidedAt.slice(0, 10)} (UTC)</p>}
        {item.state === "pending" && item.expiresAt && <p>Expires {item.expiresAt.slice(0, 16).replace("T", " ")} UTC</p>}
      </div>}
      {(item.canRecover || item.canRequest || item.canDecide) && <p>Verify that {item.company} owns this work.
        The project, history and existing shares stay together. The creator loses individual control and keeps access through membership.</p>}
      {item.canRecover && item.settingsVersion && <ConfirmForm action={route} className="flex flex-col items-start gap-3"
        question={`Confirm your authority to transfer “${item.name}” to ${item.company} immediately.${item.canCancel ? " This also withdraws your pending request." : ""} This cannot be undone here.`}>
        <input type="hidden" name="action" value="recoverCompany" />
        <input type="hidden" name="organization" value={item.organization} />
        <input type="hidden" name="ownerId" value={item.ownerId} />
        <input type="hidden" name="settingsVersion" value={item.settingsVersion} />
        {item.requestId && <input type="hidden" name="previousRequest" value={item.requestId} />}
        <p>As an eligible owner, you can transfer this model immediately without another owner’s approval.
          {item.canCancel && " This withdraws your pending request and records a separate transfer."}</p>
        <Field>
          <Label htmlFor="direct-recovery-reason">Why does this project belong to {item.company}?</Label>
          <Input id="direct-recovery-reason" name="reason" required minLength={10} maxLength={500} />
          <FieldHint>Use 10–500 characters. Company owners can read the recorded reason.</FieldHint>
        </Field>
        <Button type="submit">Recover for {item.company}</Button>
      </ConfirmForm>}
      {item.canRequest && <details open={!item.canRecover}>
        <summary className="cursor-pointer font-medium">Request a second owner’s review</summary>
        <ConfirmForm action={route} className="mt-3 flex flex-col items-start gap-3"
          question={`Confirm you have authority to request recovery for ${item.company}. Another owner must approve the transfer.`}>
          <input type="hidden" name="action" value="requestRecovery" />
          <input type="hidden" name="organization" value={item.organization} />
          <input type="hidden" name="ownerId" value={item.ownerId} />
          <input type="hidden" name="previousRequest" value={item.requestId ?? ""} />
          <p>Two owners, including the owner who holds the company’s model slots, must confirm within seven days.</p>
          <Field>
            <Label htmlFor="recovery-reason">Explain the company’s claim to this work</Label>
            <Input id="recovery-reason" name="reason" required minLength={10} maxLength={500} />
            <FieldHint>Use 10–500 characters. Company owners can read the recorded reason.</FieldHint>
          </Field>
          <Button type="submit">Request recovery</Button>
        </ConfirmForm>
      </details>}
      {item.canCancel && <><p>Waiting for another owner to review. Ownership has not changed.</p>{decision("cancel", "Cancel request")}</>}
      {item.canDecide && <div className="flex flex-wrap gap-2">{decision("approve", "Approve recovery")}{decision("decline", "Decline recovery")}</div>}
    </CardContent>
  </Card>;
}

function OfferCompany({ panel }: { panel: import("./company-access").AccessPanel }) {
  const choices = panel.groups.filter(g => g.canOffer);
  if (!panel.directGrantId || !choices.length) return null;
  return <Card>
    <CardHeader><CardTitle>Work with your company</CardTitle>
      <CardDescription>Identify your company to the model administrators so they can give all members access. They choose whether to share. Withdrawing leaves existing access unchanged.</CardDescription>
    </CardHeader>
    <CardContent className="flex flex-col gap-2">
      {choices.map(g => <ConfirmForm key={g.team} action={`/models/${panel.modelId}/company-access`}
        question={g.offered ? `Withdraw ${g.name}? Existing access stays in place.` : `Let ${panel.owner} choose to share this model with everyone in ${g.name}?`}>
        <input type="hidden" name="action" value="offerCompany" />
        <input type="hidden" name="organization" value={g.team} />
        <input type="hidden" name="grantId" value={panel.directGrantId ?? ""} />
        <Button type="submit" variant="outline" name="active" value={String(!g.offered)}>{g.offered ? "Withdraw" : "Identify"} {g.name}</Button>
      </ConfirmForm>)}
    </CardContent>
  </Card>;
}

function CompanyAccess({ panel, user, options, model }: { panel: import("./company-access").AccessPanel; user: UserRow; options: ShareOptions; model: ModelRow }) {
  const partners = panel.groups.filter(g => g.team !== panel.organization);
  const route = `/models/${model.id}/company-access`;
  const row = "flex flex-wrap items-center gap-2 rounded-(--mutiny-radius) border border-(--mutiny-border) px-3 py-2";
  return <>
    <Card>
      <CardHeader>
        <CardTitle>Partner organizations</CardTitle>
        <CardDescription>Give another organization access without changing who owns the model. This applies to current and future members.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        {!partners.length && <p className="text-sm text-(--mutiny-muted)">For an outside firm, invite an owner or admin by email below. After accepting, they can identify their company here. You decide whether to share with its members.</p>}
        {partners.map(g => <ConfirmForm key={g.team} action={route} question={`Change access for all of ${g.name}?`} className={row}>
          <input type="hidden" name="action" value="companyShare" />
          <input type="hidden" name="organization" value={g.team} />
          <input type="hidden" name="previous" value={g.grant ?? "none"} />
          <div className="min-w-36 flex-1"><strong>{g.name}</strong><p className="text-sm">{g.grant === "edit" ? "Can edit" : g.grant ? "View only" : "No access"}</p>
            {g.offeredBy && <p className="text-sm [overflow-wrap:anywhere]">Identified by {g.offeredBy}</p>}</div>
          {(g.role || g.offered || g.grant === "edit") && g.grant !== "view" && <Button type="submit" name="grant" value="view" variant="outline" size="sm">Allow viewing</Button>}
          {(g.role || g.offered) && g.grant !== "edit" && <Button type="submit" name="grant" value="edit" variant="outline" size="sm">Allow editing</Button>}
          {g.grant && <Button type="submit" name="grant" value="none" variant="ghost" size="sm">Stop sharing</Button>}
        </ConfirmForm>)}
      </CardContent>
    </Card>
    <Card>
      <CardHeader><CardTitle>Individual access</CardTitle><CardDescription>Changing a personal share leaves organization access in place.</CardDescription></CardHeader>
      <CardContent className="flex flex-col gap-2">
        {!panel.personal.length && <p className="text-sm text-(--mutiny-muted)">No personal shares yet.</p>}
        {panel.personal.map(s => <div className={row} key={s.grant_id}>
          <div className="min-w-40 flex-1 [overflow-wrap:anywhere]"><strong>{s.display_name}</strong><p className="text-sm">{s.email} · {s.role === "edit" ? "Can edit" : "View only"}</p></div>
          {s.user_id !== user.id && <>
            <ConfirmForm action={route} question={`Change personal access for ${s.email}?`} className="flex flex-wrap gap-2">
              <input type="hidden" name="action" value="personalShare" />
              <input type="hidden" name="recipientId" value={s.user_id} />
              <input type="hidden" name="grantId" value={s.grant_id} />
              <input type="hidden" name="previous" value={s.role} />
              <Button type="submit" name="grant" value={s.role === "edit" ? "view" : "edit"} size="sm" variant="outline">{s.role === "edit" ? "Switch to view only" : "Allow editing"}</Button>
              <Button type="submit" name="grant" value="none" variant="ghost" size="sm">Remove</Button>
            </ConfirmForm>
            {options.forkOptions && <ForkPermission model={model} share={s} options={options.forkOptions} />}
          </>}
        </div>)}
      </CardContent>
    </Card>
  </>;
}

export function sharePage(config: WebConfig, user: UserRow, model: ModelRow, shares: readonly ShareRow[], options: ShareOptions = {}): string {
  const owner = user.id === model.owner_id;
  const canInviteEditors = owner || options.access === "edit";
  const panel = options.panel;
  const company = panel?.ownership === "company";
  const intro = company ? panel.canManage ? "Manage access for this company model." : "You can invite people up to your access level." : owner ? "Share with an organization or invite people by email." : "Invite people by email. Only the owner can change or remove personal shares.";
  const invitations = options.invitations ?? [];
  const now = new Date().toISOString();
  return page(
    <>
      <PageTitle lede={`${intro} Recipients accept on My models after confirming their email. Anyone with access can invite others up to their own access level. ${options.mail ? "This server emails each invitation." : "This server sends no email, so you send each invitation's link yourself."}`}>Share “{model.name}”</PageTitle>
      {panel && <OwnershipCard panel={panel} />}
      {panel?.recoveries.map(item => <RecoveryCard key={item.organization} item={item} />)}
      {company && !panel.canManage && <OfferCompany panel={panel} />}
      {company && panel.canManage && <CompanyAccess panel={panel} user={user} options={options} model={model} />}
      {!owner && options.mayFork !== undefined && (!company || options.directFork || options.mayFork) && <Card>
        <CardHeader><CardTitle>Independent copy</CardTitle>
          <CardDescription>{options.mayFork
            ? "You can keep an editable copy in My models. Changes to your copy won’t affect this model."
            : options.directFork ? "The owner sees your request in My models. After approval, you can create a copy that stays yours even if sharing ends."
            : "Your organization access does not include a personal fork grant. A fork needs an accepted personal share and permission from the owner."}</CardDescription>
        </CardHeader>
        {!options.mayFork && options.directFork && <RequestCopy model={model} direct={options.directFork} />}
        {options.mayFork && <CardContent><Button asChild><a href={`/models/${model.id}/fork`}>Fork to My models</a></Button></CardContent>}
      </Card>}
      {!owner && options.companyCovers && <Card>
        <CardHeader><CardTitle>Company showcase covers</CardTitle>
          <CardDescription>Your organization role lets you update the picture on public listings. The model owner controls publication.</CardDescription>
        </CardHeader>
        <CardContent><Button asChild variant="outline"><a href={`/models/${model.id}/releases`}>Manage showcase covers</a></Button></CardContent>
      </Card>}
      {owner && !model.is_template && <Card>
        <CardHeader><CardTitle>Showcase releases</CardTitle>
          <CardDescription>Freeze a walk and optional drawings. Review it privately before sharing a link or listing it publicly.</CardDescription>
        </CardHeader>
        <CardContent><Button asChild variant="outline"><a href={`/models/${model.id}/releases`}>Manage releases</a></Button></CardContent>
      </Card>}
      {options.link ? (
        <Card data-testid="invitation-link">
          <CardHeader>
            <CardTitle>Send this link to {options.link.email}</CardTitle>
            <CardDescription>
              It's shown only this once. It works for {INVITATION_DAYS} days, and only for an account whose confirmed address is {options.link.email}, so sending it to someone else shares nothing.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Field>
              <Label htmlFor="invitation-url">Invitation link</Label>
              <Input id="invitation-url" readOnly value={options.link.url} className="font-mono text-sm" />
            </Field>
          </CardContent>
        </Card>
      ) : null}
      {(owner || panel?.canManage) && <>
      {!company && <>
      {!model.is_template && <OrganizationShares groups={options.groups ?? []} model={model.id} confirmed={!!user.email_confirmed_at} />}
      <Card>
        <CardHeader>
          <CardTitle>Owner and personal shares</CardTitle>
        </CardHeader>
        <CardContent>
          <ul className="flex flex-col gap-2" data-testid="shares">
            <li className="flex items-center gap-3 rounded-(--mutiny-radius) border border-(--mutiny-border) bg-(--mutiny-field) px-3 py-2">
              <span className="flex-1">
                <strong>{user.display_name}</strong> <span className="text-(--mutiny-muted)">({user.email})</span>
              </span>
              <Badge variant="outline">Owner</Badge>
            </li>
            {shares.map((s) => (
              <li key={s.user_id} className="flex flex-wrap items-center gap-3 rounded-(--mutiny-radius) border border-(--mutiny-border) bg-(--mutiny-field) px-3 py-2">
                <span className="min-w-0 flex-1">
                  <strong>{s.display_name}</strong> <span className="text-(--mutiny-muted)">({s.email})</span>
                </span>
                <form method="post" action={`/models/${model.id}/share/${s.user_id}/role`} className="flex items-center gap-1.5">
                  <input type="hidden" name="grant_id" value={s.grant_id} />
                  <NativeSelect name="role" defaultValue={s.role} aria-label={`What ${s.display_name} can do`} className="h-8 w-auto">
                    <option value="view">View only</option>
                    <option value="edit">Can edit</option>
                  </NativeSelect>
                  <Button type="submit" size="sm" variant="outline">
                    Change
                  </Button>
                </form>
                <ConfirmForm action={`/models/${model.id}/share/${s.user_id}/delete`}
                  question={`Stop sharing “${model.name}” directly with ${s.display_name}? ` + (options.offer?.recipient_id === s.user_id
                    ? "This ends their ownership offer. Any team access still applies."
                    : "Any team access still applies.")}>
                  <Button type="submit" size="sm" variant="ghost" className="text-(--mutiny-danger)">
                    Remove
                  </Button>
                </ConfirmForm>
                {owner && options.forkOptions && <ForkPermission model={model} share={s} options={options.forkOptions} />}
              </li>
            ))}
          </ul>
          {shares.length === 0 ? <p className="text-(--mutiny-muted)">No personal shares yet.</p> : null}
        </CardContent>
      </Card>
      </>}
      <Card>
        <CardHeader>
          <CardTitle>Invitations</CardTitle>
          <CardDescription>Waiting for an answer. A new invitation to the same address replaces the old one.</CardDescription>
        </CardHeader>
        <CardContent>
          {invitations.length > 0 ? <ul className="flex flex-col gap-2" data-testid="invitations">
            {invitations.map((invite) => {
              const expired = invite.expires_at <= now;
              return (
                <li key={invite.id} className="flex flex-wrap items-center gap-3 rounded-(--mutiny-radius) border border-(--mutiny-border) bg-(--mutiny-field) px-3 py-2">
                  <span className="min-w-0 flex-1">
                    <strong>{invite.email}</strong>{" "}
                    <span className="text-(--mutiny-muted)">{expired ? "expired" : `expires ${formatWhen(invite.expires_at)}`}</span>
                  </span>
                  <Badge variant={expired ? "outline" : "secondary"}>{expired ? "Expired" : invite.role === "edit" ? "Can edit" : "View only"}</Badge>
                  <form method="post" action={`/models/${model.id}/invitations/${invite.id}/cancel`}>
                    <Button type="submit" size="sm" variant="ghost" className="text-(--mutiny-danger)">
                      {expired ? "Remove" : "Cancel"}
                    </Button>
                  </form>
                </li>
              );
            })}
          </ul> : <p className="text-(--mutiny-muted)">No invitations waiting.</p>}
        </CardContent>
      </Card>
      {options.audience ? (
        <WhoCanOpenCard
          audience={options.audience}
          company={company ? panel.owner : undefined}
          modelId={model.id}
          modelName={model.name}
          pendingTransferRecipientId={options.offer?.recipient_id ?? null}
        />
      ) : null}
      </>}
      <Card>
        <CardHeader>
          <CardTitle>Invite someone</CardTitle>
          <CardDescription>{user.email_confirmed_at
            ? !canInviteEditors ? "You can invite people to view this model."
              : "“Can edit” lets them change the model, make branches and save versions. A personal “View only” share can coexist with edit access through a team."
            : options.mail
              ? "Send a confirmation link from Settings to confirm your address before inviting someone."
              : "This server sends no email. Ask whoever runs it to confirm your address, or link a sign-in provider in Settings before inviting someone."}</CardDescription>
        </CardHeader>
        {user.email_confirmed_at ? <form method="post" action={`/models/${model.id}/share`} className="flex flex-wrap items-end gap-2">
          <Field className="min-w-60 flex-1">
            <Label htmlFor="share-email">Their email</Label>
            <Input id="share-email" name="email" type="email" required defaultValue={options.email ?? ""} placeholder="colleague@example.com" />
          </Field>
          <Field>
            <Label htmlFor="share-role">Can</Label>
            <NativeSelect id="share-role" name="role" defaultValue={canInviteEditors ? "edit" : "view"}>
              {canInviteEditors && <option value="edit">Edit</option>}
              <option value="view">View only</option>
            </NativeSelect>
          </Field>
          <Button type="submit" size="lg">
            Invite
          </Button>
        </form> : <CardContent><Button asChild><a href="/settings">Go to Settings</a></Button></CardContent>}
      </Card>
      {owner && !company && (options.offer ? (
        <Card>
          <CardHeader>
            <CardTitle>Ownership offered to {options.offer.recipient_name}</CardTitle>
            <CardDescription>You own this model until they accept. The offer expires {formatWhen(options.offer.expires_at)}.</CardDescription>
          </CardHeader>
          <CardContent><form method="post" action={`/transfers/${options.offer.id}/cancel`}>
            <Button type="submit" variant="outline">Cancel offer</Button>
          </form></CardContent>
        </Card>
      ) : shares.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Transfer ownership</CardTitle>
            <CardDescription>The model and its history stay together. When the recipient accepts, existing showcase snapshots and public links are removed. For cover changes, use organization permissions instead.</CardDescription>
          </CardHeader>
          <CardContent>
            <ConfirmForm action={`/models/${model.id}/transfer`} question={`Send an ownership offer for “${model.name}”?`} className="flex flex-col gap-3">
              <Field><Label htmlFor="transfer-recipient">New owner</Label>
                <NativeSelect name="recipient" id="transfer-recipient" data-confirm-label="New owner" required defaultValue="">
                  <option value="" disabled>Choose someone with a share</option>
                  {shares.map((s) => <option key={s.user_id} value={s.user_id}>{s.display_name} ({s.email})</option>)}
                </NativeSelect>
              </Field>
              <Field><Label htmlFor="transfer-retained">Your personal access after transfer</Label>
                <NativeSelect name="retained" id="transfer-retained" data-confirm-label="Your personal access after transfer" defaultValue="edit">
                  <option value="edit">Can edit</option><option value="view">Can view</option><option value="none">None</option>
                </NativeSelect>
              </Field>
              <div><Button type="submit">Send ownership offer</Button></div>
            </ConfirmForm>
          </CardContent>
        </Card>
      ))}
      <div>
        <Button asChild variant="ghost">
          <a href="/models">← Back to my models</a>
        </Button>
      </div>
    </>,
    { title: `Share ${model.name}`, user: frameUser(user), quote: config.quote, current: "models", flash: options.flash ?? null, scripts: ["/static/confirm.js"] },
  );
}

/** Each linked host's switch on the settings page: on, needs reconnecting, or off. */
export type LinkedSwitch = "on" | "reconnect" | "off";

function LinkedModelsSwitch({ provider, state }: { provider: LinkedProvider; state: LinkedSwitch }) {
  const label = provider.models.label;
  const start = `/auth/${provider.id}/models/start?return_to=%2Fsettings`;
  return (
    <div className="flex flex-wrap items-center gap-2 pl-4 text-sm">
      <span>Show {label}:</span>
      {state === "on" ? (
        <>
          <Badge>On</Badge>
          <ConfirmForm action={`/settings/linked/${provider.id}/off`} question={`Stop showing ${label} here? This app and your connected assistants stop seeing them at once. Nothing changes in ${providerName(provider)} or in your own models.`}>
            <Button type="submit" size="sm" variant="ghost" className="text-(--mutiny-danger)">
              Turn off
            </Button>
          </ConfirmForm>
        </>
      ) : state === "reconnect" ? (
        <>
          <Badge variant="destructive">Needs reconnecting</Badge>
          <Button asChild size="sm" variant="outline">
            <a href={start}>Reconnect</a>
          </Button>
        </>
      ) : (
        <>
          <Badge variant="secondary">Off</Badge>
          <Button asChild size="sm" variant="outline">
            <a href={start}>Show them</a>
          </Button>
        </>
      )}
    </div>
  );
}

export interface SettingsSessionItem extends ActiveSessionRow {
  /** Number of live WebSocket model tabs currently open on this server for this session. */
  readonly liveModels?: number;
}

function sessionViaLabel(via: string, providers: readonly OAuthProviderConfig[]): string {
  if (via === "password") return "Password";
  if (via === "reset" || via === "recovery") return "Password reset";
  if (via === "google") return "Google";
  if (via === "supabase") return "Email";
  const match = providers.find((p) => p.id === via);
  return match ? providerName(match) : via;
}

export function settingsPage(
  config: WebConfig,
  user: UserRow,
  linked: readonly string[],
  options: {
    flash?: Flash;
    usage?: Usage;
    earlyAccess?: string;
    passwordFree?: boolean;
    mail?: boolean;
    linkedModels?: readonly { readonly provider: LinkedProvider; readonly state: LinkedSwitch }[];
    sessions?: readonly SettingsSessionItem[];
  } = {},
): string {
  const canUnlinkProvider = Boolean(user.password_hash) || linked.length > 1;
  const activeSessions = options.sessions ?? [];
  const hasOtherSessions = activeSessions.some((s) => !s.current);
  return page(
    <>
      <PageTitle>Settings</PageTitle>
      <Button asChild variant="outline"><a href="/meet/settings">Meeting hours and Google Calendar</a></Button>
      <Card>
        <CardHeader>
          <CardTitle>Your account</CardTitle>
          {options.earlyAccess && <a className="text-sm" href="/early-access">{options.earlyAccess} early access</a>}
          <CardDescription className="flex flex-wrap items-center gap-2">
            <span>Email: {user.email}</span>
            {user.email_confirmed_at ? <Badge data-testid="email-confirmed">Confirmed</Badge> : <Badge variant="secondary" data-testid="email-unconfirmed">Not confirmed</Badge>}
          </CardDescription>
        </CardHeader>
        {user.email_confirmed_at ? null : options.mail ? (
          <form method="post" action="/settings/confirm-email" className="flex flex-wrap items-center gap-2">
            <p className="text-sm">Confirm that you can receive email at this address, so you can accept invitations sent to it.</p>
            <Button type="submit" variant="outline" size="sm">
              Send confirmation link
            </Button>
          </form>
        ) : (
          <p className="text-sm text-(--mutiny-muted)">This server sends no email. A sign-in provider that vouches for your address confirms it, or whoever runs this server can confirm it.</p>
        )}
        <form method="post" action="/settings/profile" className="flex flex-wrap items-end gap-2">
          <Field className="min-w-60 flex-1">
            <Label htmlFor="profile-name">Name</Label>
            <Input id="profile-name" name="name" required maxLength={80} defaultValue={user.display_name} />
          </Field>
          <Button type="submit" variant="outline" size="lg">
            Save name
          </Button>
        </form>
        {config.providers.length > 0 || linked.includes("google") ? (
          <>
            <Separator />
            <div className="flex flex-col gap-2">
              <h3 className="text-sm">Ways to log in</h3>
              <ul className="flex flex-col gap-2">
                {linked.includes("google") ? (
                  <li className="flex flex-wrap items-center gap-2 text-sm">
                    <strong>Google</strong>
                    <Badge>Linked</Badge>
                  </li>
                ) : null}
                {config.providers.map((p) => {
                  const isLinked = linked.includes(p.id);
                  const switchFor = isLinked ? options.linkedModels?.find((m) => m.provider.id === p.id) : undefined;
                  return (
                    <li key={p.id} className="flex flex-col gap-1.5">
                      <div className="flex flex-wrap items-center gap-2 text-sm">
                        <strong>{providerName(p)}</strong>
                        {isLinked ? (
                          <>
                            <Badge>Linked</Badge>
                            {canUnlinkProvider ? (
                              <form method="post" action={`/settings/identities/${p.id}/unlink`}>
                                <Button type="submit" size="sm" variant="outline">
                                  Unlink
                                </Button>
                              </form>
                            ) : (
                              <span className="text-xs text-(--mutiny-muted)">Set a password first to unlink</span>
                            )}
                          </>
                        ) : (
                          <>
                            <Badge variant="secondary">Not linked</Badge>
                            <Button asChild size="sm" variant="outline">
                              <a href={`/auth/${p.id}/start?link=1&return_to=%2Fsettings`}>Link it</a>
                            </Button>
                          </>
                        )}
                      </div>
                      {switchFor ? <LinkedModelsSwitch provider={switchFor.provider} state={switchFor.state} /> : null}
                    </li>
                  );
                })}
              </ul>
            </div>
          </>
        ) : null}
      </Card>
      <Card id="sessions">
        <CardHeader>
          <CardTitle>Active sessions</CardTitle>
          <CardDescription>
            Browsers signed in to your account. Ending a session signs out that browser and closes its open model tabs right away.
          </CardDescription>
        </CardHeader>
        {activeSessions.length === 0 ? (
          <p className="text-sm text-(--mutiny-muted)">No active browser sessions recorded.</p>
        ) : (
          <div className="flex flex-col gap-3">
            <ul className="flex flex-col gap-2">
              {activeSessions.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-(--mutiny-border) px-3 py-2 text-sm">
                  <div className="flex flex-col gap-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <strong>{s.label}</strong>
                      {s.current ? <Badge>This browser</Badge> : null}
                      {s.liveModels && s.liveModels > 0 ? (
                        <Badge variant="secondary">{s.liveModels === 1 ? "1 open model" : `${s.liveModels} open models`}</Badge>
                      ) : null}
                    </div>
                    <span className="text-xs text-(--mutiny-muted)">
                      Signed in via {sessionViaLabel(s.via, config.providers)} · started {formatWhen(s.created_at)} · last active {formatWhen(s.last_seen_at)}
                    </span>
                  </div>
                  <form method="post" action={`/settings/sessions/${encodeURIComponent(s.id)}/revoke`}>
                    <Button type="submit" size="sm" variant="outline">
                      {s.current ? "Sign out" : "Revoke"}
                    </Button>
                  </form>
                </li>
              ))}
            </ul>
            {hasOtherSessions ? (
              <div>
                <form method="post" action="/settings/sessions/revoke-others">
                  <Button type="submit" size="sm" variant="outline">
                    Sign out all other browsers
                  </Button>
                </form>
              </div>
            ) : null}
          </div>
        )}
      </Card>
      <Card id="password">
        <CardHeader>
          <CardTitle>Password</CardTitle>
          <CardDescription>
            {config.supabase
              ? "Changing it signs out all other browsers, revokes all agent keys and AI assistant connections, and closes their open model sessions. Signed up with Google? Use Forgot your password to set an email password."
              : user.password_hash
                ? "Changing it signs out all other browsers, revokes all agent keys and AI assistant connections, and closes their open model sessions."
                : "You sign in through a linked account. Set a password to also log in with your email."}
          </CardDescription>
        </CardHeader>
        <form method="post" action="/settings/password" className="flex flex-col gap-3">
          {(config.supabase || user.password_hash) && !options.passwordFree ? <TextField label="Current password" name="current" type="password" autoComplete="current-password" required /> : null}
          {!config.supabase && user.password_hash && options.passwordFree ? <FieldHint>You just logged in with a linked account, so no current password is needed for the next few minutes.</FieldHint> : null}
          <TextField label="New password" hint="At least 8 characters." name="password" type="password" autoComplete="new-password" required minLength={8} />
          <div>
            <Button type="submit" variant="outline" size="lg">
              {config.supabase || user.password_hash ? "Change password" : "Set password"}
            </Button>
          </div>
        </form>
      </Card>
      {options.usage && <StorageCard usage={options.usage} />}
      <Card id="ai">
        <CardHeader>
          <CardTitle>Your AI</CardTitle>
          <CardDescription>
            This app pays for no AI. Paste a key from your own AI provider and <strong>Ask AI</strong> in the model menu uses it. The key is kept <strong>only in this browser</strong>: never sent to this server, never saved in your account, never in our logs. Your browser sends your questions straight to the provider, and the provider bills you.
          </CardDescription>
        </CardHeader>
        <div id="ai-settings" className="group flex flex-col gap-3" data-state="loading">
          <p className="text-sm text-(--mutiny-muted) group-data-[state=ready]:hidden">Loading your AI settings…</p>
          <Field>
            <Label htmlFor="ai-provider">Provider</Label>
            <NativeSelect id="ai-provider" name="provider">
              <option value="anthropic">Anthropic (Claude)</option>
              <option value="openai">OpenAI (ChatGPT models)</option>
              <option value="xai">xAI (Grok)</option>
              <option value="openrouter">OpenRouter (many vendors, one key)</option>
              <option value="compatible">Another provider with an OpenAI-style address</option>
            </NativeSelect>
          </Field>
          <Field className="hidden group-data-[provider=compatible]:flex">
            <Label htmlFor="ai-base">Address</Label>
            <Input id="ai-base" name="baseUrl" type="url" placeholder="https://api.example.com/v1" />
            <FieldHint>Starts with https:// and ends in /v1.</FieldHint>
          </Field>
          <Field className="group-data-[provider=compatible]:hidden">
            <Label htmlFor="ai-model-choice">Model</Label>
            <NativeSelect id="ai-model-choice" name="modelChoice" />
            <FieldHint>The models MutinyBIM knows for this provider. Pick “Another model” to type a name.</FieldHint>
          </Field>
          <Field className="hidden group-data-[model=other]:flex">
            <Label htmlFor="ai-model">Model name</Label>
            <Input id="ai-model" name="model" spellCheck={false} autoComplete="off" />
            <FieldHint>Type the name exactly as your provider writes it.</FieldHint>
          </Field>
          <FieldHint className="model-hint -mt-1" aria-live="polite" />
          <Field>
            <Label htmlFor="ai-key">API key</Label>
            <Input id="ai-key" name="key" type="password" autoComplete="off" spellCheck={false} placeholder="Paste your key" />
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button type="button" data-action="save">
              Save in this browser
            </Button>
            <Button type="button" variant="outline" data-action="test">
              Test the key
            </Button>
            <Button type="button" variant="ghost" className="text-(--mutiny-danger)" data-action="forget">
              Forget the key
            </Button>
          </div>
          <p className="status text-sm text-(--mutiny-muted) data-[kind=error]:text-(--mutiny-danger) data-[kind=ok]:text-(--mutiny-text)" role="status" aria-live="polite" />
        </div>
        <CardDescription>
          Prefer your own assistant app (Claude Desktop, ChatGPT, Cursor)? <a href="/connect">Connect it to your models</a> instead.
        </CardDescription>
      </Card>
    </>,
    { title: "Settings", user: frameUser(user), quote: config.quote, current: "settings", flash: options.flash ?? null, scripts: ["/static/settings.js", "/static/confirm.js"] },
  );
}

function Code({ children }: { children: ReactNode }) {
  return <code className="rounded-(--mutiny-radius) bg-(--mutiny-subtle) px-1 py-0.5 text-[0.85em]">{children}</code>;
}

export interface ConnectView {
  readonly savedAssistant?: string;
  readonly choices?: ReadonlyMap<string, Choices>;
  readonly models: readonly ModelRow[];
  readonly keys: readonly AgentKeyRow[];
  readonly assistants: readonly AssistantGrantRow[];
  readonly newKey: string | null;
  /** Labels of the linked hosts' models this person has turned on (assistants see those too). */
  readonly linkedLabels?: readonly string[];
}

const permissionFormId = "assistant-permission-form";

function ConnectionName({ assistant }: { assistant: AssistantGrantRow }) {
  return (
    <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
      <strong>{assistant.client_name}</strong>{" "}
      <Badge variant="outline">{assistantAnchor(assistant.id).slice(-6)}</Badge>
      <span className="mt-1 block text-xs text-(--mutiny-muted)">
        Signed in {formatWhen(assistant.created_at)} · {assistant.last_used_at ? `Last used ${formatWhen(assistant.last_used_at)}` : "Not used yet"}
      </span>
    </span>
  );
}

// The sign-out forms stay separate. All permission cards share a single submit
// so saving one card never discards work on a different connection.
function PermissionFields({ assistant, choices, saved }: { assistant: AssistantGrantRow; choices: Choices | undefined; saved: boolean }) {
  if (!choices) return null;
  const count = choices.allowed.length;
  return (
    <div className="w-full border-t border-(--mutiny-border) pt-3">
      <input form={permissionFormId} type="hidden" name={`previous.${assistant.id}`} value={choices.version} />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <strong>Allow without asking</strong>
        <Badge variant="secondary">{count} saved</Badge>
        {saved && <span role="status" className="font-medium">All changes saved.</span>}
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        {Object.entries(permissionGroups).map(([title, keys]) => (
          <fieldset key={title} className="flex min-w-0 flex-col gap-2">
            <legend className="mb-2 font-semibold">{title}<span className="sr-only"> for {assistant.client_name} {assistantAnchor(assistant.id).slice(-6)}</span></legend>
            {keys.map(key => (
              <label key={key} className="flex cursor-pointer items-baseline gap-2">
                <input form={permissionFormId} type="checkbox" name={`allow.${assistant.id}`} value={key} defaultChecked={choices.allowed.includes(key)} />
                {permissionLabels[key]}
              </label>
            ))}
          </fieldset>
        ))}
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Button form={permissionFormId} type="submit" name="focus" value={assistant.id}>Save all changes</Button>
        <span className="text-(--mutiny-muted)">Uncheck and save to ask again.</span>
      </div>
    </div>
  );
}

function PermissionTemplates() {
  return (
    <div className="flex flex-col gap-2 rounded-(--mutiny-radius) bg-(--mutiny-subtle) p-3 text-sm">
      <strong>Apply a template</strong>
      <CardDescription>Choose the connections on the next page and approve once. Save any edits below before opening a template.</CardDescription>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" asChild><a href="/connect?template=covers&amp;scope=all">Change covers for all connections</a></Button>
        <Button variant="outline" className="h-auto max-w-full whitespace-normal py-1.5" asChild><a href="/connect?template=showcase">Save snapshots and change covers</a></Button>
        <Button variant="outline" className="h-auto max-w-full whitespace-normal py-1.5" asChild><a href="/connect?template=cleanup">Withdraw showcases and remove company view access</a></Button>
      </div>
    </div>
  );
}

export function permissionReviewPage(config: WebConfig, user: UserRow, review: PermissionReview): string {
  const adding = review.mode === "add";
  const headline = adding ? "Allow without asking" : "Ask every time";
  return page(
    <>
      <PageTitle lede={review.requester === null
        ? "Choose which connections should use this permission template."
        : <>Proposed by <strong className="break-words">{review.requester}</strong>. Nothing changes until you approve.</>}>
        Review assistant permissions
      </PageTitle>
      <Card>
        <CardHeader>
          <CardTitle>{headline}</CardTitle>
          <CardDescription>
            These rules apply across the models each selected connection can access. Other permissions stay the same. Future connections are excluded.
          </CardDescription>
        </CardHeader>
        <ul className="list-disc space-y-1 pl-5 text-sm">
          {review.actions.map(key => <li key={key}>{permissionLabels[key]}</li>)}
        </ul>
      </Card>
      <Card>
        <form action="/connect/permissions/review" method="post" className="flex flex-col gap-4">
          <input type="hidden" name="proposal" value={review.id} />
          <fieldset className="flex min-w-0 flex-col gap-2">
            <legend className="mb-2 font-semibold">Connections to update</legend>
            {review.scope === "all" && <CardDescription>All listed connections are selected. Uncheck any you want to leave unchanged.</CardDescription>}
            {review.targets.map(({ assistant, choices, source }) => {
              const changes = review.actions.filter(key => choices.allowed.includes(key) !== adding);
              return (
                <label key={assistant.id} className="flex cursor-pointer items-start gap-3 rounded-(--mutiny-radius) border border-(--mutiny-border) bg-(--mutiny-field) p-3 text-sm">
                  <input className="mt-1" type="checkbox" name="target" value={assistant.id} defaultChecked={review.scope === "all" || source} />
                  <span className="flex min-w-0 flex-1 flex-col items-start gap-2">
                    <ConnectionName assistant={assistant} />
                    {source && <Badge variant="secondary">Requested this change</Badge>}
                    <span>
                      {changes.length === 0 ? "Already set. No changes." : changes.length === review.actions.length
                        ? (changes.length === 1 ? "Apply the listed change." : `Apply all ${changes.length} changes.`)
                        : <><strong>{headline}</strong> · {changes.map(key => permissionLabels[key]).join(" ")}</>}
                    </span>
                  </span>
                </label>
              );
            })}
          </fieldset>
          <CardDescription>Review expires {formatWhen(new Date(review.expires).toISOString())}.</CardDescription>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" className="h-auto max-w-full whitespace-normal py-1.5">Approve selected connections</Button>
            <Button type="submit" variant="outline" name="decline" value="yes">Decline</Button>
          </div>
        </form>
      </Card>
    </>,
    { title: "Review assistant permissions", user: frameUser(user), quote: config.quote, current: "connect" },
  );
}

export function connectPage(config: WebConfig, user: UserRow, view: ConnectView, flash?: Flash): string {
  const { models, keys, assistants, newKey } = view;
  const mcpUrl = `${config.origin}/mcp`;
  const syncUrl = `${config.origin.replace(/^http/, "ws")}/sync`;
  const modelArgs = models.length > 0 ? models.slice(0, 5).map((m) => `--model ${m.id}`).join(" ") : "--model <model id>";
  const command = `node packages/bim-mcp/bin/mutinybim-mcp.mjs --http --model-server "${syncUrl}?key=${newKey ?? "<your agent key>"}" ${modelArgs}`;
  return page(
    <>
      <PageTitle lede="Claude, ChatGPT, Grok, Cursor or any assistant that speaks the Model Context Protocol (MCP) can read and change your models. Choose what each assistant can do without asking. View-only access still prevents model edits. You pay your AI provider; this app pays nothing and sees nothing of your AI account.">Connect your own assistant</PageTitle>
      {newKey ? (
        <Card className="border-(--mutiny-selection) bg-(--mutiny-accent-subtle)" role="status">
          <CardTitle className="text-base">Your new agent key</CardTitle>
          <code className="block overflow-x-auto rounded-(--mutiny-radius) bg-(--mutiny-field) p-2 text-sm" data-testid="new-agent-key">
            {newKey}
          </code>
          <CardDescription>Copy it now. It is shown once and only its fingerprint is kept. Anyone with it can edit your models and the ones shared with you for editing, so treat it like a password.</CardDescription>
        </Card>
      ) : null}
      <Card>
        <CardHeader>
          <CardTitle>Paste this address into your assistant</CardTitle>
          <CardDescription>Add MutinyBIM as a custom connector (an MCP server) and paste:</CardDescription>
        </CardHeader>
        <code className="block overflow-x-auto rounded-(--mutiny-radius) border border-(--mutiny-border) bg-(--mutiny-field) p-3 text-base" data-testid="mcp-url">
          {mcpUrl}
        </code>
        <ul className="flex flex-col gap-2 text-sm">
          <li>
            <strong>Claude</strong> (claude.ai or Claude Desktop): Settings → Connectors → Add custom connector, paste the address, then Connect.
          </li>
          <li>
            <strong>ChatGPT:</strong> Settings → Apps &amp; Connectors → Create (developer mode), paste the address, choose OAuth, then Create.
          </li>
          <li>
            <strong>Grok:</strong> add a custom connector (MCP server) and paste the address.
          </li>
          <li>
            <strong>Claude Code:</strong> <Code>{`claude mcp add --transport http mutinybim ${mcpUrl}`}</Code>
          </li>
          <li>
            <strong>Cursor:</strong> add <Code>{`{ "mcpServers": { "mutinybim": { "url": "${mcpUrl}" } } }`}</Code> to <Code>~/.cursor/mcp.json</Code>
          </li>
        </ul>
        <CardDescription>
          Your assistant opens a MutinyBIM sign-in page: log in and press Allow. No key to copy. It starts with the core tools (ten at most): <strong>@permitzip/bim-script</strong> is the primary AI capability layer, and 138 of the 159 legacy pack tools are already covered by scripts. Legacy single-purpose MCP packs are being retired and no new MCP tools will be added.
        </CardDescription>
        <CardDescription>
          Only 21 tools remain genuine host steps (rendering view/sheet images, printing PDFs, issuing sets, firm and schedule libraries, Autodesk Docs, and lint settings). Turn on a family with <Code>bim_enable_pack</Code> only when you need one of those host steps — or, for clients that do not dynamically refresh tool lists (such as Claude remote connectors), connect directly to <Code>{`${config.origin}/packs/<family>/mcp`}</Code> (for example <Code>{`${config.origin}/packs/model/mcp`}</Code> for rendering/printing).
        </CardDescription>
        <CardDescription>
          When a change needs approval and your assistant can't ask you itself, it waits on <a href="/approvals">Approvals</a> until you press Approve. Its scripts run here in a sealed box with no network; previews never make changes.
        </CardDescription>
        {view.linkedLabels && view.linkedLabels.length > 0 ? <CardDescription>Assistants you connect here also see your {view.linkedLabels.join(" and ")}.</CardDescription> : null}
      </Card>
      <Card>
        <CardHeader>
          <CardTitle id="assistant-permissions" className="scroll-mt-24">Assistants signed in</CardTitle>
          <CardDescription>Choose what each connection can do across your models. Save once for all edited connections. If a request includes any unchecked action, you’ll be asked to approve it.</CardDescription>
        </CardHeader>
        {view.choices?.size ? (
          <>
            <PermissionTemplates />
            {view.choices.size > 1 && (
              <nav aria-label="Jump to a connection" className="flex flex-wrap items-center gap-2 text-sm">
                <strong>Jump to</strong>
                {assistants.filter(a => view.choices?.has(a.id)).map(a => (
                  <a className="[overflow-wrap:anywhere]" key={a.id} href={`#${assistantAnchor(a.id)}`}>{a.client_name} · {assistantAnchor(a.id).slice(-6)}</a>
                ))}
              </nav>
            )}
            <form id={permissionFormId} method="post" action="/connect/permissions" autoComplete="off" />
          </>
        ) : null}
        {assistants.length === 0 ? (
          <CardDescription>None yet. After you press Allow in your assistant, it is listed here, and you can sign it out.</CardDescription>
        ) : (
          <ul className="flex flex-col gap-2" data-testid="assistant-list">
            {assistants.map((a) => (
              <li key={a.id} id={assistantAnchor(a.id)} className="scroll-mt-24 target:ring-2 target:ring-(--mutiny-selection) flex flex-wrap items-center gap-2 rounded-(--mutiny-radius) border border-(--mutiny-border) bg-(--mutiny-field) px-3 py-2 text-sm">
                <ConnectionName assistant={a} />
                <ConfirmForm action={`/connect/assistants/${a.id}/delete`} question={`Sign out “${a.client_name}”? It loses access to your models at once.`}>
                  <Button type="submit" size="sm" variant="ghost" className="text-(--mutiny-danger)">
                    Sign out
                  </Button>
                </ConfirmForm>
                <PermissionFields assistant={a} choices={view.choices?.get(a.id)} saved={view.savedAssistant === a.id} />
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Or run the tool server on your own computer</CardTitle>
          <CardDescription>For an assistant that only starts local tools. You need Node 22.13 or newer, the open-source repository and an agent key.</CardDescription>
        </CardHeader>
        {keys.length === 0 ? (
          <CardDescription>No agent keys yet.</CardDescription>
        ) : (
          <ul className="flex flex-col gap-2">
            {keys.map((k) => (
              <li key={k.id} className="flex flex-wrap items-center gap-2 rounded-(--mutiny-radius) border border-(--mutiny-border) bg-(--mutiny-field) px-3 py-2 text-sm">
                <span className="min-w-0 flex-1">
                  <strong>{k.label}</strong> <span className="text-(--mutiny-muted)">ending …{k.last4} · made {formatWhen(k.created_at)} · {k.last_used_at ? `last used ${formatWhen(k.last_used_at)}` : "never used"}</span>
                </span>
                <ConfirmForm action={`/connect/keys/${k.id}/delete`} question={`Turn off “${k.label}”? Assistants using it lose access at once.`}>
                  <Button type="submit" size="sm" variant="ghost" className="text-(--mutiny-danger)">
                    Turn off
                  </Button>
                </ConfirmForm>
              </li>
            ))}
          </ul>
        )}
        <form method="post" action="/connect/keys" className="flex flex-wrap gap-2">
          <Input name="label" required maxLength={60} placeholder="Claude on my laptop" aria-label="What the key is for" className="max-w-xs" />
          <Button type="submit" variant="outline">
            Make a key
          </Button>
        </form>
        <pre className="overflow-x-auto rounded-(--mutiny-radius) border border-(--mutiny-border) bg-(--mutiny-canvas) p-3 text-xs/relaxed">
          <code>{`git clone https://github.com/permitzip/mutinybim.git\ncd mutinybim\nnpm install\n${command}`}</code>
        </pre>
        <CardDescription>
          That serves your assistant at <Code>http://127.0.0.1:3333/mcp</Code>, connected to your models here; leave out <Code>--http</Code> to let your assistant start it itself. Full guide: <a href="https://github.com/permitzip/mutinybim/blob/main/docs/CONNECT-AN-AGENT.md">Connect an AI assistant</a>.
        </CardDescription>
        {models.length > 0 ? (
          <ul className="flex flex-col gap-1 text-sm">
            {models.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center gap-2">
                <span className="min-w-40">{m.name}</span>
                <Code>{m.id}</Code>
              </li>
            ))}
          </ul>
        ) : null}
      </Card>
    </>,
    { title: "Connect an assistant", user: frameUser(user), quote: config.quote, current: "connect", flash: flash ?? null, scripts: ["/static/confirm.js"] },
  );
}

/** What the sign-in approval for an outside assistant shows. */
export interface AssistantConsent {
  readonly scope?: string;
  readonly clientName: string;
  /** Where the person goes back to after answering (the assistant's address). */
  readonly backTo: string;
  /** The original request, posted back with the answer. */
  readonly request: string;
  readonly models: number;
  readonly shared: number;
}

export function assistantConsentPage(_config: WebConfig, user: UserRow, consent: AssistantConsent): string {
  const cli = cliGrant(consent.scope ?? "");
  return page(
    <Card>
      <CardHeader>
        <CardTitle className="text-2xl">Let “{consent.clientName}” use your models?</CardTitle>
        <CardDescription>
          <strong>{user.display_name}</strong> {user.email}<br />
          You'll return to <strong>{consent.backTo}</strong>.
        </CardDescription>
      </CardHeader>
      <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">
        {cli ? (
          <>
            <li>
              {cli.kind === "branch" ? "The CLI can read and download this copy."
                : cli.target ? "The CLI can read and download this model."
                : "The CLI can read and download any model you can access."}
              {cli.target && <code className="block break-all">{cli.target}</code>}
            </li>
            {cli.kind === "links" && <li>It can link, replace, reposition and unlink shared IFC references immediately, without further approval.</li>}
            {(cli.kind === "files" || cli.kind === "links") && <li>It can download model files and upload files using your storage allowance. Uploads are immediately shared with everyone on this model.</li>}
            <li>{cli.kind === "read" ? "It can’t make changes."
              : <>It can propose edits to {cli.kind === "branch" ? "this copy" : "Main"}. You approve each edit in your browser.</>}</li>
          </>
        ) : <>
        <li>
          It can read your {consent.models} model{consent.models === 1 ? "" : "s"}
          {consent.shared > 0 ? ` and the ${consent.shared} shared with you` : ""}.
        </li>
        <li>It can see your companies, your roles and how you share models with them.</li>
        <li>New connections ask before making changes. You can give this assistant standing permissions on Connect. View-only access still prevents model edits.</li>
        <li>Only with your approval can it create a model, change company access or publish a public showcase.</li>
        </>}
        <li>{cli ? "It can’t share or delete models." : "It can’t delete models."} Your password, settings and AI keys stay private.</li>
        <li>Revoke access under <strong>Connect an assistant</strong>.</li>
      </ul>
      <CardDescription>{cli
        ? "Anyone can use this name. Only allow access if you ran the sign-in command."
        : "The name above is the one the assistant gave itself. Only allow it if you just asked your assistant to connect to MutinyBIM."}</CardDescription>
      <form method="post" action="/oauth/authorize" className="flex flex-wrap gap-2">
        <input type="hidden" name="request" value={consent.request} />
        <Button type="submit" name="decision" value="allow" size="lg">
          Allow
        </Button>
        <Button type="submit" name="decision" value="deny" size="lg" variant="outline">
          Don't allow
        </Button>
      </form>
    </Card>,
    { title: "Connect an assistant", user: frameUser(user), quote: null, narrow: true },
  );
}

const APPROVAL_STATE_WORDS: Record<PendingApproval["state"], string> = {
  waiting: "Waiting for you",
  approved: "Approved",
  declined: "Declined",
  landed: "Applied",
  failed: "Couldn't apply",
  expired: "Dropped",
};

function ApprovalBadge({ item, outdated = false }: { item: PendingApproval; outdated?: boolean }) {
  const { state } = item;
  const returned = Boolean(returnedPlanReview(item.landing));
  if (savedByNewer(item.landing)) return <Badge variant="secondary">Already saved</Badge>;
  if (outdated && state === "waiting") return <Badge variant="secondary">Out of date</Badge>;
  return <Badge variant={state === "waiting" ? "default" : !returned && (state === "failed" || state === "declined") ? "destructive" : "secondary"}>{returned ? "Returned for changes" : APPROVAL_STATE_WORDS[state]}</Badge>;
}

function ApprovalButtons({ item, stale = false }: { item: PendingApproval; stale?: boolean }) {
  if (item.state !== "waiting") return null;
  return (
    <form method="post" action={`/approvals/${item.id}`} className="flex flex-wrap gap-2">
      {hasReviewPicture(item) && <input type="hidden" name="pictureReview" value={item.id} />}
      {stale ? null : (
        <Button type="submit" name="decision" value="approve" data-testid="approve">
          Approve
        </Button>
      )}
      <Button type="submit" name="decision" value="decline" variant="outline">
        {stale ? "Dismiss" : "Decline"}
      </Button>
    </form>
  );
}

// Older linked requests and library saves only have the technical request.
function linkedProposal(item: PendingApproval) {
  if (!isLinkedAlias(item.modelId) || item.kind !== "edit" || item.details.length < 3) return null;
  const [scope, instruction, ...request] = item.details;
  return { scope, instruction, request };
}

function LinkedScope({ item }: { item: PendingApproval }) {
  const edit = linkedProposal(item);
  if (!edit) return null;
  return (
    <div className="grid gap-1 text-sm/relaxed break-words">
      <p className="font-semibold">{item.modelName}</p>
      <p>{edit.scope}</p>
      {item.state === "waiting" ? <p>{edit.instruction}</p> : null}
    </div>
  );
}

/** A request with a plan is approved on its own page; one the model has moved past can only be dismissed. */
function ApprovalListActions({ item, outdated }: { item: PendingApproval; outdated: string | undefined }) {
  if (hasReviewPicture(item)) return <Button asChild size="sm" variant="outline"><a href={`/approvals/${item.id}`}>Review picture</a></Button>;
  if (item.kind !== "retry" || !approvalPlanEvidence(item.landing)) return <ApprovalButtons item={item} />;
  const review = <Button asChild size="sm" variant="outline"><a href={`/approvals/${item.id}`}>{outdated ? "See what changed" : "Review before and after"}</a></Button>;
  return (
    <>
      <CardDescription>{outdated ?? REVIEW_PAGE_WORDS}</CardDescription>
      {outdated ? (
        <form method="post" action={`/approvals/${item.id}`} className="flex flex-wrap gap-2">
          <Button type="submit" name="decision" value="decline" size="sm" variant="outline">Dismiss</Button>
          {review}
        </form>
      ) : review}
    </>
  );
}

export function approvalsPage(config: WebConfig, user: UserRow, items: readonly PendingApproval[], hosted: readonly HostedApprovalCard[] = [],
  unavailable = false, navigation?: { back: boolean; next: string | undefined }): string {
  const more = navigation?.next && <Button asChild variant="outline"><a href={`/approvals?after=${navigation.next}`}>More requests</a></Button>;
  const outdated = new Map(waitingApprovalsOf(user.id).map((w) => [w.id, w.outdated]));
  return page(
    <>
      <PageTitle lede="Review a request and its exact scope before choosing what happens next.">Approvals</PageTitle>
      <p><a href="/connect#assistant-permissions">Choose what assistants can do without asking</a></p>
      {unavailable && <p role="alert">Project checkpoints are unavailable. <a href="/approvals">Reload approvals</a></p>}
      {(more || navigation?.back) && <nav aria-label="Project requests" className="flex flex-wrap items-center gap-3">
        {navigation?.back && <Button asChild variant="outline"><a href="/approvals">Back to first requests</a></Button>}
        {more && <span>{hosted.length} project {hosted.length === 1 ? "request" : "requests"} on this page. More available.</span>}
        {more}
      </nav>}
      {navigation?.back && !hosted.length && !more && <p>No more project requests on this page.</p>}
      {!items.length && !hosted.length && !unavailable && !navigation?.back && !more ? (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>Nothing waiting</EmptyTitle>
            <EmptyDescription>
              When an assistant you <a href="/connect">connected</a> proposes a change and can't ask you itself, it shows up here.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <ul className="flex flex-col gap-3">
          {items.map((item) => (
            <li key={item.id}>
              <Card>
                <CardHeader>
                  <CardTitle className="flex flex-wrap items-center gap-2 text-base">
                    <a href={`/approvals/${item.id}`} className="min-w-0 break-words">
                      {linkedProposal(item) ? item.summary : approvalTitle(item)}
                    </a>{" "}
                    <ApprovalBadge item={item} outdated={outdated.get(item.id) !== undefined} />
                  </CardTitle>
                  <CardDescription>
                    {item.clientName} · {formatWhen(new Date(item.createdAt).toISOString())}
                  </CardDescription>
                </CardHeader>
                <LinkedScope item={item} />
                {item.outcome ? <CardDescription>{item.outcome}</CardDescription> : null}
                <ApprovalListActions item={item} outdated={outdated.get(item.id)} />
              </Card>
            </li>
          ))}
        </ul>
      )}
      {hosted.length ? <ul className="flex flex-col gap-3" aria-label="Project checkpoints">{hosted.map(item => <li key={item.id}><Card><CardHeader><CardTitle>{item.title}</CardTitle><CardDescription>{item.summary}</CardDescription></CardHeader><CardFooter><Button asChild variant="outline"><a href={`/approvals/${item.id}`}>Review request</a></Button></CardFooter></Card></li>)}</ul> : null}
      {hosted.length > 1 && more}
    </>,
    { title: "Approvals", user: frameUser(user), quote: config.quote, current: "approvals" },
  );
}

/** Preserve the submitted operation after an uncertain response; never retry automatically. */
export function hostedApprovalUnavailablePage(config: WebConfig, user: UserRow, id: string, submission?: HostedApprovalSubmission): string {
  return page(<Card><CardHeader><CardTitle>Request unavailable</CardTitle><CardDescription>The current result could not be confirmed. The request may already have been recorded.</CardDescription></CardHeader>
    <CardContent className="flex flex-col gap-3">
      {submission ? <p>Check its status, or explicitly retry the same request. A retry keeps the original operation and cannot choose a different review.</p> : null}
      {submission ? <form method="post" action={`/approvals/${id}`}>
        <input type="hidden" name="action" value={submission.action} /><input type="hidden" name="operationId" value={submission.operationId} />
        <input type="hidden" name="confirmation" value={submission.confirmation} />
        {submission.selection ? <input type="hidden" name="selection" value={submission.selection} /> : null}
        <Button type="submit">Retry this exact request</Button>
      </form> : null}
    </CardContent><CardFooter><Button asChild variant="outline"><a href={`/approvals/${id}`}>Check request status</a></Button></CardFooter>
  </Card>, { title: "Request unavailable", user: frameUser(user), quote: config.quote, current: "approvals" });
}

/** A host supplies plain facts and opaque choices; the app never interprets approval policy. */
export function hostedApprovalPage(config: WebConfig, user: UserRow, item: HostedApprovalDetail): string {
  const model = item.model;
  const modelHref = model ? `/m/${encodeURIComponent(model.id)}${model.branchId ? `?branch=${encodeURIComponent(model.branchId)}` : ""}` : null;
  return page(<Card>
    <CardHeader><CardTitle>{item.title}</CardTitle><CardDescription>{item.summary}</CardDescription></CardHeader>
    <CardContent className="flex flex-col gap-5">
      {model && modelHref ? <p><a href={modelHref}>{model.name}</a> · Revision {model.revision}{model.branchId ? " · Working copy" : ""}</p> : null}
      <dl className="grid gap-3">{item.facts.map((fact, index) => <div key={index}><dt className="font-medium">{fact.label}</dt><dd className="whitespace-pre-wrap text-(--mutiny-muted)">{fact.value}</dd></div>)}</dl>
      {item.outcome ? <p role="status">{item.outcome}</p> : null}
      {item.actions.map(action => <form key={action.key} method="post" action={`/approvals/${item.id}`} className="flex flex-col gap-3">
        <input type="hidden" name="action" value={action.key} />
        <input type="hidden" name="operationId" value={action.operationId} />
        <input type="hidden" name="confirmation" value={action.confirmation} />
        {action.choices ? <Field><Label htmlFor={`choice-${action.key}`}>Choose an option</Label><NativeSelect id={`choice-${action.key}`} name="selection" required defaultValue=""><option value="" disabled>Choose an option</option>{action.choices.map(choice => <option key={choice.key} value={choice.key}>{choice.label}</option>)}</NativeSelect></Field> : null}
        <Button type="submit">{action.label}</Button>
      </form>)}
    </CardContent>
    <CardFooter><Button asChild variant="outline"><a href="/approvals">All approvals</a></Button></CardFooter>
  </Card>, { title: item.title, user: frameUser(user), quote: config.quote, current: "approvals" });
}

function ApprovalWords({ lines, label }: { readonly lines: readonly string[]; readonly label: string }) {
  return (
    <pre className="max-h-80 overflow-auto rounded-(--mutiny-radius) border border-(--mutiny-border) bg-(--mutiny-canvas) p-3 text-xs/relaxed whitespace-pre-wrap" aria-label={label}>
      <code>{lines.join("\n")}</code>
    </pre>
  );
}

export function approvalPage(config: WebConfig, user: UserRow, item: PendingApproval, mode: ApprovalPlanMode = "overlay", standing?: ApprovalStanding): string {
  const proposal = linkedProposal(item);
  const picture = approvalPicture(item);
  const title = proposal ? item.summary : approvalTitle(item);
  const outdated = item.state === "waiting" && standing ? outdatedWords(standing) : undefined;
  const saved = savedByNewer(item.landing);
  const review = item.kind === "retry" ? approvalPlanEvidence(item.landing) : undefined;
  const provenance = item.kind === "retry" ? approvalProvenance(item.landing) : undefined;
  const canReturn = !outdated && item.state === "waiting" && Boolean(requestedPlanReview(item.landing));
  // A linked alias only opens through the host's listing. The local editor cannot resolve it.
  const linked = isLinkedAlias(item.modelId);
  const [baseId, copyId] = item.modelId.split("~");
  const modelHref = baseId ? `/m/${encodeURIComponent(baseId)}${copyId ? `?branch=${encodeURIComponent(copyId)}` : ""}` : null;
  // The request word for word, as the assistant sent it, under the plain title.
  const details = item.summary === title ? item.details : [item.summary, ...item.details];
  // What the apply really does (read from its staged steps) is drawn as a card between the assistant's words and anything after.
  // Only the server's leading retry details carry computed consequences.
  // An assistant summary or a trailing free-text line cannot start a card.
  const read = item.kind === "retry" && item.details[0] === CONSEQUENCES_HEADING
    ? { ...readConsequenceLines(item.details), before: item.summary === title ? [] : [item.summary] }
    : { before: details, block: null, after: [] };
  return page(
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2 text-2xl">
          <span className="min-w-0 break-words">{title}</span> <ApprovalBadge item={item} outdated={outdated !== undefined} />
        </CardTitle>
        <CardDescription>
          {linked ? (
            <>{item.clientName} asked {formatWhen(new Date(item.createdAt).toISOString())}. <a href="/models">Find the linked project in My models</a></>
          ) : (
            <>{item.clientName} wants to make this change in {modelHref ? <a href={modelHref}>“{item.modelName}”</a> : item.modelName}, asked {formatWhen(new Date(item.createdAt).toISOString())}.</>
          )}
        </CardDescription>
        {!linked && !proposal && <CardDescription><a href="/connect#assistant-permissions">Set permissions for future requests</a></CardDescription>}
      </CardHeader>
      {outdated ? <Alert variant="destructive" role="status" data-testid={standing?.state === "conflict" ? "approval-conflict" : "approval-stale"}>{outdated}</Alert> : null}
      {saved ? <Alert role="status" data-testid="approval-already-saved">{item.outcome}</Alert> : null}
      {proposal ? (
        <CardContent className="grid gap-3">
          <LinkedScope item={item} />
          <details className="min-w-0 text-sm text-(--mutiny-muted)">
            <summary className="cursor-pointer py-2">Technical request</summary>
            <ApprovalWords lines={proposal.request} label="Technical request" />
          </details>
        </CardContent>
      ) : read.before.length > 0 ? <ApprovalWords lines={read.before} label={read.block ? "What the assistant sent" : "Exactly what changes"} /> : null}
      {read.block ? <ConsequencesCard block={read.block} /> : null}
      {read.after.length > 0 ? <ApprovalWords lines={read.after} label="Also" /> : null}
      {provenance ? <ApprovalProvenanceCard provenance={provenance} /> : null}
      {picture && <CardContent>
        <figure className="overflow-auto">
          <img className="max-w-full" src={picture.dataUrl} alt={picture.alt} />
          <figcaption className="break-words">{picture.alt}</figcaption>
        </figure>
      </CardContent>}
      {review ? <ApprovalPlanView id={item.id} review={review} mode={mode} canReturn={canReturn} /> : null}
      {item.state === "waiting" && standing?.state === "rebased" ? (
        <Alert role="status" data-testid="approval-rebased">
          Rebased onto Rev {standing.onto}. No tracked elements overlap with the {standing.later} later change{standing.later === 1 ? "" : "s"}. Your assistant will check the script again before saving.
        </Alert>
      ) : null}
      {item.outcome && !saved ? (
        <CardDescription role="status" data-testid="approval-outcome">
          {item.outcome}
        </CardDescription>
      ) : null}
      <ApprovalButtons item={item} stale={outdated !== undefined} />
      <CardFooter>
        <a href="/approvals">All approvals</a>
      </CardFooter>
    </Card>,
    { title: "Approve a change", user: frameUser(user), quote: config.quote, current: "approvals", narrow: !review, ...(canReturn ? { scripts: ["/static/approval-feedback.js"] } : {}) },
  );
}

export function quotePage(config: WebConfig, quote: QuoteConfig, user: UserRow, models: readonly ModelRow[], chosen: ModelRow | null, summary: ModelSummary | null): string {
  const target = new URL(quote.url);
  target.searchParams.set("source", "mutinybim");
  if (chosen) target.searchParams.set("model", chosen.name);
  target.searchParams.set("email", user.email);
  const kinds = summary
    ? Object.entries(summary.byKind)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 6)
        .map(([k, n]) => `${n} ${k.replace(/_/g, " ")}`)
        .join(", ")
    : "";
  return page(
    <>
      <PageTitle lede={quote.blurb ?? `${quote.provider} can price the engineering for your project.`}>{quote.label}</PageTitle>
      <Card>
        {models.length === 0 ? (
          <CardDescription>You have no models yet; you can still ask for a quote.</CardDescription>
        ) : (
          <form method="get" action="/quote" className="flex flex-wrap items-end gap-2">
            <Field className="min-w-60 flex-1">
              <Label htmlFor="quote-model">Which project?</Label>
              <NativeSelect id="quote-model" name="model" defaultValue={chosen?.id}>
                {models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Button type="submit" variant="outline" size="lg">
              Use this one
            </Button>
          </form>
        )}
        <Separator />
        <CardHeader>
          <CardTitle>What the quote form asks for</CardTitle>
        </CardHeader>
        <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">
          <li>
            Your name and email (yours here: <strong>{user.display_name}</strong>, {user.email})
          </li>
          <li>
            The project{chosen ? <> (<strong>{chosen.name}</strong>)</> : null}, its size and what it needs
          </li>
        </ul>
        {summary ? (
          <CardDescription>
            This model has {summary.elements} elements ({kinds || "none yet"}) on {summary.levels.length} level{summary.levels.length === 1 ? "" : "s"}. Nothing from this model is sent; {quote.provider} asks you for drawings if they need them.
          </CardDescription>
        ) : null}
        <CardFooter>
          <Button asChild size="lg">
            <a href={target.toString()} target="_blank" rel="noopener" data-testid="quote-link">
              Open {quote.provider}'s quote form
            </a>
          </Button>
        </CardFooter>
        <CardDescription>
          The form opens in a new tab on {target.host}. It is told the request came from MutinyBIM, with this project's name and your email filled in, so {quote.provider} knows where it came from. {quote.provider} replies by email.
        </CardDescription>
      </Card>
    </>,
    { title: quote.label, user: frameUser(user), quote: config.quote, current: "quote" },
  );
}

/** Right after a sign-in with a linked host: one question, asked once. */
export function linkedOfferPage(config: WebConfig, user: UserRow, provider: LinkedProvider, returnTo: string): string {
  const host = providerName(provider);
  const label = provider.models.label;
  return page(
    <Card>
      <CardHeader>
        <CardTitle className="text-2xl">Show your {label} too?</CardTitle>
        <CardDescription>
          {host} can list the projects you can open there, here under your own models, and your connected assistants can work on them too. {host} asks you to allow it next.
        </CardDescription>
      </CardHeader>
      <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">
        <li>It opens building models only: nothing else in your {host} account.</li>
        <li>What you can see and change stays up to your role in {host}, checked every time.</li>
        <li>Nothing is copied here. Turn it off any time under Settings, or in {host}.</li>
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button asChild size="lg">
          <a href={`/auth/${provider.id}/models/start?return_to=${encodeURIComponent(returnTo)}`}>Show them</a>
        </Button>
        <form method="post" action={`/auth/${provider.id}/models/offer`}>
          <input type="hidden" name="return_to" value={returnTo} />
          <Button type="submit" size="lg" variant="outline">
            Not now
          </Button>
        </form>
      </div>
    </Card>,
    { title: `Show your ${label}`, user: frameUser(user), quote: config.quote, narrow: true },
  );
}

export function messagePage(config: WebConfig, user: UserRow | null, title: string, words: string, action?: { href: string; label: string }): string {
  return page(
    <Card>
      <CardHeader>
        <CardTitle className="text-2xl">{title}</CardTitle>
        <CardDescription>{words}</CardDescription>
      </CardHeader>
      {action ? (
        <CardFooter>
          <Button asChild>
            <a href={action.href}>{action.label}</a>
          </Button>
        </CardFooter>
      ) : null}
    </Card>,
    { title, user: user ? frameUser(user) : null, quote: user ? config.quote : null, narrow: true },
  );
}

type CoverInfo = Pick<Release, "id" | "link" | "title" | "revision" | "company" | "customCover" | "coverVersion"> & { hasPoster?: boolean };

export function companyCoversPage(config: WebConfig, user: UserRow, model: ModelRow, listings: readonly CoverInfo[]) {
  const route = `/models/${model.id}/releases`;
  return page(<>
    <PageTitle lede="Your role lets you update these public pictures. The walkthrough, drawings and listings stay the same.">
      Showcase covers for {model.name}
    </PageTitle>
    {listings.map(item => <Card key={item.id}>
      <CardHeader>
        <CardTitle>{item.title}</CardTitle>
        <CardDescription>{item.company} · revision {item.revision}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <ShowcaseCover item={item} url={route} covers={[]} />
        <a className="underline" href={`/showcase/${item.link}`} target="_blank" rel="noreferrer">Open public walkthrough ↗</a>
      </CardContent>
    </Card>)}
    <a href={`/models/${model.id}/share`}>Back to sharing</a>
  </>, { title: "Company showcase covers", user: frameUser(user), quote: config.quote, flash: null,
    scripts: ["/static/showcase-cover.js"] });
}

function ShowcaseCover({ item, url, covers }: { item: CoverInfo; url: string; covers: readonly ModelFile[] }) {
  const renders = covers.filter(f => f.revision === item.revision);
  return <section aria-label={`Showcase cover for ${item.title}`} data-cover={`${url}/${item.id}/cover`}
    data-version={item.coverVersion ?? "original"} data-link={item.link ?? "private"}
    className="grid items-start gap-4 border-y border-(--mutiny-border) py-4 md:grid-cols-2">
    <div>
      <figure data-current="">
        {item.hasPoster && <img src={item.link ? `/showcase/${item.link}/poster` : `/showcase-preview/${item.id}/poster`} alt={`Saved cover for ${item.title}`}
          loading="lazy" className="aspect-video w-full rounded-(--mutiny-radius) bg-(--mutiny-canvas) object-contain" />}
        <figcaption className="mt-1 text-xs text-(--mutiny-muted)">
          {item.customCover ? "Custom cover" : item.hasPoster ? "Automatic cover" : "No cover yet"}
        </figcaption>
      </figure>
      <div data-preview="" className="[&>*]:aspect-video [&>*]:w-full [&>*]:rounded-(--mutiny-radius) [&>*]:bg-(--mutiny-canvas) [&>*]:object-contain" />
      <p role="status" className="mt-1 text-sm data-[error]:text-(--mutiny-danger)" />
    </div>
    <div className="flex min-w-0 flex-col gap-3">
      <Field>
        <Label htmlFor={`image-${item.id}`}>Showcase cover</Label>
        <Input id={`image-${item.id}`} type="file" accept="image/jpeg,image/png,image/webp" />
        <FieldHint>JPG, PNG or WebP up to 20 MB. Check the 16:9 crop before saving.</FieldHint>
      </Field>
      {renders.length > 0 && <Field>
        <Label htmlFor={`render-${item.id}`}>Or use a render from revision {item.revision}</Label>
        <NativeSelect id={`render-${item.id}`} defaultValue="">
          <option value="">Choose a render</option>
          {renders.map(f => <option key={f.id} value={f.id}>{f.name} · {f.created_at}</option>)}
        </NativeSelect>
      </Field>}
      {item.link
        ? <strong>This release is public. Saving changes the cover everywhere immediately. Only share images you have permission to publish.</strong>
        : <FieldHint>Save your cover before publishing. It stays private until you make this release public.</FieldHint>}
      <div className="flex flex-wrap gap-2">
        <Button type="button" data-save="" disabled>{item.link ? "Save public cover" : "Save cover"}</Button>
        <Button type="button" data-cancel="" variant="ghost" hidden>Cancel</Button>
        {(item.customCover || !item.hasPoster) && <Button type="button" data-auto="" variant="outline">
          {item.customCover ? "Restore automatic cover" : "Generate automatic cover"}
        </Button>}
      </div>
    </div>
  </section>;
}

export function releasesPage(config: WebConfig, user: UserRow, model: ModelRow, revision: number,
  files: readonly ModelFile[], groups: Directory["groups"], items: readonly Release[], covers: readonly ModelFile[] = []): string {
  const url = `/models/${model.id}/releases`;
  return page(<>
    <PageTitle lede="Later edits stay private. Withdraw a link to stop new visits. Anyone with a public link can keep a copy.">
      Releases for {model.name}
    </PageTitle>
    <Card>
      <CardHeader>
        <CardTitle>Save Main · revision {revision}</CardTitle>
        <CardDescription>Includes the guest walk, visible shapes and shared game views. To set the arrival camera, save a shared 3D view with ID guest-start. Private views and editing history stay out.</CardDescription>
      </CardHeader>
      <CardContent>
        {user.email_confirmed_at ? <form action={url} method="post" className="flex flex-col gap-4">
          <input type="hidden" name="revision" value={revision} />
          <input type="hidden" name="requestId" value={randomUUID()} />
          <Field><Label htmlFor="title">Public title</Label><Input id="title" name="title" required maxLength={100} /></Field>
          <Field><Label htmlFor="description">About this project and company</Label>
            <Textarea id="description" name="description" maxLength={400} /></Field>
          <Field><Label htmlFor="organization">Company credit</Label>
            <NativeSelect id="organization" name="organization" defaultValue="">
              <option value="">No company</option>
              {groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
            </NativeSelect>
            <FieldHint>Only organizations you manage that already have access to this model appear here.</FieldHint>
          </Field>
          <Field><Label htmlFor="slug">Company project URL slug (optional)</Label>
            <Input id="slug" name="slug" maxLength={120} pattern="[a-z0-9\\-]*" placeholder="river-house" /></Field>
          <Field><Label htmlFor="file">Drawing set</Label>
            <NativeSelect id="file" name="file" defaultValue="">
              <option value="">Walk only</option>
              {files.map(f => <option key={f.id} value={f.id}>{f.name} · {f.created_at}</option>)}
            </NativeSelect>
            <FieldHint>Print a PDF set at this revision to include it. Review every page, including title blocks and personal details.</FieldHint>
          </Field>
          <Button type="submit" name="action" value="save">Save private snapshot</Button>
        </form> : <p>Confirm your email in Settings to save a release.</p>}
      </CardContent>
    </Card>
    {items.map(item => {
      const link = config.origin + "/showcase/" + item.link;
      return <Card key={item.id}>
        <CardHeader>
          <CardTitle>{item.title} · revision {item.revision}</CardTitle>
          <CardDescription>{item.link ? "Public link" : "Private snapshot"}{item.listed ? " · Mutiny showcase" : ""}{item.portfolio ? " · Company portfolio" : ""}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <ShowcaseCover item={item} url={url} covers={covers} />
          {item.company && <strong>{item.company} {item.slug}</strong>}
          <p>{item.description}</p>
          <p>{item.fileName ? "PDF included · " + item.fileName : "No drawings"}</p>
          {item.omissions > 0 && <p>Some shapes, lighting or media may be missing. Check the walkthrough before sharing.</p>}
          <a className="underline" href={item.link ? link : "/showcase-preview/" + item.id} target="_blank" rel="noreferrer">Open walk and check drawings ↗</a>
          <form action={url} method="post" className="flex flex-col gap-3">
            <input type="hidden" name="id" value={item.id} />
            {item.link ? <>
              <input type="hidden" name="link" value={item.link} />
              <Label>Public link<Input readOnly value={link} /></Label>
              <Label>Embed on any website<Textarea readOnly value={showcaseEmbed(link)} /></Label>
              <Button type="submit" name="action" value="withdraw" variant="outline">Withdraw public link and listings</Button>
            </> : <>
              <label><input type="checkbox" name="listed" value="yes" /> List on the Mutiny BIM homepage</label>
              {item.organization && <label><input type="checkbox" name="portfolio" value="yes" /> List in the public {item.company} portfolio feed</label>}
              <label><input type="checkbox" name="consent" value="yes" required /> I have permission to share this walk, its cover and any attached PDF with everyone.</label>
              <Button type="submit" name="action" value="publish">Make public and get embed code</Button>
              <Button type="submit" name="action" value="discard" variant="ghost" formNoValidate>Delete private snapshot</Button>
            </>}
          </form>
        </CardContent>
      </Card>;
    })}
    <a href={`/models/${model.id}/share`}>Back to sharing</a>
  </>, { title: "Showcase releases", user: frameUser(user), quote: config.quote, flash: null,
    scripts: items.length ? ["/static/showcase-cover.js"] : [] });
}
