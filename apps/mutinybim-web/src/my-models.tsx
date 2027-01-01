/** @jsxRuntime automatic */
/**
 * My models: each model is a sheet of paper with its own drawing on it. The
 * page works without a script. `client/my-models.ts` adds Find, retries for
 * pictures still being drawn, local dates and focus.
 */
import { cardHref, openingSheet } from "./model-opening";
import type { ReactNode } from "react";
import { randomUUID } from "node:crypto";
import { Badge, Button, buttonVariants, ChoiceChip, cn, Field, FieldHint, Input, Label, Menu, MenuItem, MenuPanel, MenuTrigger, NativeSelect, Paper, PaperDrawing } from "@permitzip/bim-ui";
import { Ellipsis, Search } from "lucide-react";
import { accountModelLimit, type OAuthProviderConfig, type WebConfig } from "./config";
import type { LinkedModelRow, ModelCreation, ModelRow, SharedModelRow, UserRow } from "./db";
import type { Directory } from "./organizations";
import { NewModelAudience, OrganizationInvites } from "./organization-views";
import { EarlyAccessInvite, type EarlyAccessProvider } from "./early-access";
import type { LinkedView } from "./linked-hosts";
import type { LargeModelFile } from "./model-file-size";
import type { ForkUpdate } from "./fork-permissions";
import type { InvitationCard } from "./model-invitations";
import type { Transfer } from "./model-transfers";
import { DEFAULT_STARTER, HOST_STARTER_ADDONS, previewsOfStarters, TEMPLATE_START, type StarterPreview } from "./models";
import { ConfirmForm, frameUser, modelSlotOverage, providerName } from "./pages";
import { Day, NoticeRow, page, type Flash } from "./ui";
import { amount, StorageLink } from "./upload-views";
import type { Usage } from "./uploads";

/** The models a person may open on their linked hosts, and the state of each host. */
export interface LinkedModelsView {
  readonly sections: readonly LinkedView[];
  /** A provider is a linked host but the server has no link key (shown to people who use that provider). */
  readonly keyMissing: readonly OAuthProviderConfig[];
  /** Organization providers whose configured email domain matches the signed-in user and are not yet linked or dismissed. */
  readonly linkPrompts?: readonly OAuthProviderConfig[];
}

export interface MyModels {
  readonly companies?: ReadonlyMap<string, import("./company-models").CompanyModel>;
  readonly directory?: Directory;
  readonly models: readonly ModelRow[];
  readonly shared: readonly SharedModelRow[];
  readonly recoveries?: readonly import("./company-recovery").CompanyRecovery[];
  readonly forkRequests?: readonly import("./fork-permissions").ForkRequest[];
  readonly forkable?: ReadonlyMap<string, number>;
  readonly upstream?: ReadonlyMap<string, ForkUpdate>;
  readonly flash?: Flash;
  readonly linked?: LinkedModelsView;
  readonly pending?: readonly ModelCreation[];
  readonly inbox?: readonly Transfer[];
  readonly invitations?: readonly InvitationCard[];
  readonly usage?: Usage | undefined;
  readonly offer?: EarlyAccessProvider["offer"] | undefined;
  readonly large?: ReadonlyMap<string, LargeModelFile>;
  /** The starting point New model opens with: a starter's kind, or `template:` and a template's id. */
  readonly start?: string | null;
  readonly templatesAvailable?: boolean;
  readonly importAvailable?: boolean;
}

const GRID = "grid grid-cols-[repeat(auto-fill,minmax(min(100%,16.5rem),1fr))] gap-x-6 gap-y-8";
const SHEET = "aspect-[4/3]";
/** Buttons that sit beside a name: quiet until the pointer is on them. */
const QUIET = "font-normal text-(--mutiny-muted) hover:text-(--mutiny-text)";
/** A sheet the page opens by its address (`#new-model`), so it works without a script. */
const OPENS = "hidden scroll-mt-24 flex-col gap-3 target:flex";
const RAISED = "ring-2 ring-(--mutiny-selection) ring-offset-2 ring-offset-(--mutiny-surface)";

/** Spaces alone are no name. The browser says so before the form is sent, so nothing chosen in it is lost. */
const NAMED = { pattern: ".*\\S.*", title: "Type a name" };

function MainLink({ id }: { id: string }) {
  const target = openingSheet(id);
  if (!target) return null;
  if (target.branch !== "main") return <span>Opens a branch if shared · <a className="underline" href={`/m/${id}?view=plan`}>Open Main</a> · </span>;
  if (target.sheet === "ifc") return <span>Linked IFC · Opens in 3D · </span>;
  if (target.sheet === "level") return <span>Source contains only a level · </span>;
  return <span>Opens sheet {target.sheet} · <a className="underline" href={`/m/${id}?view=3d&opening=1`}>3D</a> · </span>;
}

/** One sheet in the grid: paper, then its name with what you can do, then a line about it. */
function Tile({ name, find = name, paper, actions, children, href, testid }: {
  name: string; find?: string; paper: ReactNode; actions?: ReactNode; children?: ReactNode; href?: string; testid?: string;
}) {
  return (
    <li className="flex min-w-0 flex-col" data-find={find} data-testid={testid}>
      {paper}
      <div className="mt-2 flex items-start gap-1">
        <h3 className="line-clamp-3 min-w-0 flex-1 py-1 text-base leading-6 [overflow-wrap:anywhere]" title={name}>
          {href ? <a data-slot="model-name" href={href} className="rounded-(--mutiny-radius) outline-none hover:underline focus-visible:ring-2 focus-visible:ring-(--mutiny-focus-ring)">{name}</a> : name}
        </h3>
        {actions}
      </div>
      {children && <p className="text-sm text-(--mutiny-muted) [overflow-wrap:anywhere]">{children}</p>}
    </li>
  );
}

/** The drawing opens the model too. The name beside it is the same link, so a keyboard or screen reader meets only that one. */
function Picture({ id }: { id: string }) {
  return (
    <a data-slot="model-picture" href={cardHref(id)} aria-hidden="true" tabIndex={-1} className="block">
      <Paper className={cn(SHEET, "transition-shadow hover:ring-2 hover:ring-(--mutiny-selection)")}>
        <PaperDrawing src={`/models/${id}/picture`} alt="No drawing yet" loading="lazy" decoding="async" data-model-picture="" className="p-3" />
        <span hidden data-no-picture="" className="absolute bottom-4 left-4 text-sm text-(--mutiny-muted)">No drawing yet</span>
      </Paper>
    </a>
  );
}

/** A blank sheet that asks for an answer. It grows when the words need more room. */
function AskSheet({ children, actions }: { children: ReactNode; actions: ReactNode }) {
  return (
    <Paper className={cn(SHEET, "flex flex-col justify-end gap-3 p-4 text-sm")}>
      <p className="[overflow-wrap:anywhere]">{children}</p>
      <div className="flex flex-wrap gap-2">{actions}</div>
    </Paper>
  );
}

function MoreMenu({ name, children }: { name: string; children: ReactNode }) {
  return (
    <Menu>
      <MenuTrigger size="icon" className={QUIET} aria-label={`More for ${name}`}><Ellipsis aria-hidden="true" /></MenuTrigger>
      <MenuPanel>{children}</MenuPanel>
    </Menu>
  );
}

function MenuLink({ href, children }: { href: string; children: ReactNode }) {
  return <MenuItem asChild><a href={href}>{children}</a></MenuItem>;
}

/** Rename opens inside the menu, so the name stays in view above it. No autocomplete: on Back, the browser would fill in what was half typed. */
function RenameItem({ m }: { m: ModelRow }) {
  return (
    <details>
      <MenuItem asChild><summary>Rename</summary></MenuItem>
      <form method="post" action={`/models/${m.id}/rename`} className="flex gap-1.5 p-1.5">
        <Input name="name" required {...NAMED} maxLength={120} autoComplete="off" defaultValue={m.name} aria-label="New name" className="h-8" />
        <Button type="submit" variant="outline" className="bg-transparent font-normal">Save</Button>
      </form>
    </details>
  );
}

/** Asks inside the menu, not in a script's dialog: a delete can't be undone, so it must ask with scripts off too. */
function DeleteItem({ m, question }: { m: ModelRow; question: string }) {
  return (
    <details>
      <MenuItem asChild destructive><summary>Delete</summary></MenuItem>
      <form method="post" action={`/models/${m.id}/delete`} className="flex flex-col gap-2 px-2.5 py-1.5 text-sm">
        <p className="[overflow-wrap:anywhere]">{question}</p>
        <Button type="submit" variant="destructive">Yes, delete</Button>
      </form>
    </details>
  );
}

function ShareButton({ model: m }: { model: ModelRow }) {
  return <Button asChild variant="ghost" className={QUIET}><a href={`/models/${m.id}/share`} aria-label={`Share ${m.name}`}>Share</a></Button>;
}

function Upstream({ update }: { update: ForkUpdate }) {
  const { name, modelId, revision, head, revisionsSinceFork } = update;
  return <span className="mt-1 block">
    Forked from <a className="underline" href={`/m/${modelId}?view=plan`}>{name}</a> at Rev {revision}
    {head === null || revisionsSinceFork === null ? " · Latest revision unavailable"
      : revisionsSinceFork === 0 ? " · Source unchanged"
        : <span className="block font-medium text-(--mutiny-text)">
          Source at Rev {head} · {revisionsSinceFork} {revisionsSinceFork === 1 ? "revision" : "revisions"} since fork
        </span>}
  </span>;
}

function OwnModel({ m, organizations, upstream, company }: { company: string | undefined; m: ModelRow; organizations: string; upstream: ForkUpdate | undefined }) {
  return (
    <Tile name={m.name} find={organizations ? `${m.name} ${organizations}` : m.name} href={cardHref(m.id)} paper={<Picture id={m.id} />} testid="own-model" actions={<>
      <ShareButton model={m} />
      <MoreMenu name={m.name}>
        <MenuLink href={`/models/${m.id}/files`}>Files</MenuLink>
        <MenuLink href={`/models/${m.id}/publish-notes`}>Publish notes</MenuLink>
        <MenuLink href={`/models/${m.id}/fork`}>Fork</MenuLink>
        <MenuLink href={`/models/${m.id}/export`}>Export package</MenuLink>
        <RenameItem m={m} />
        <DeleteItem m={m} question={`Delete “${m.name}”? People editing it are disconnected and lose access, and its printed and issued sets are deleted. This can't be undone from here.`} />
      </MoreMenu>
    </>}>
      {company ? <Badge variant="outline">{company} · Company</Badge> : organizations && `Shared with ${organizations} · `}<MainLink id={m.id} /><Day iso={m.updated_at} relative />
      {upstream && <Upstream update={upstream} />}
    </Tile>
  );
}

function SharedModel({ m, forkable, request, company }: { company: string | undefined; m: SharedModelRow; forkable: number | undefined; request: import("./fork-permissions").ForkRequest | undefined }) {
  const whose = company ? `${company} · Company` : `${m.owner_name}${m.team_names.length > 0 ? ` via ${m.team_names.join(", ")}` : ""}`;
  return (
    <Tile name={m.name} find={`${m.name} ${whose}`} href={cardHref(m.id)} paper={<Picture id={m.id} />} testid="shared-model" actions={<>
      <ShareButton model={m} />
      <MoreMenu name={m.name}>
        <MenuLink href={`/models/${m.id}/files`}>Files</MenuLink>
        {forkable !== undefined && <MenuLink href={`/models/${m.id}/fork`}>Check fork and copy to My models</MenuLink>}
      </MoreMenu>
    </>}>
      {request && (request.state === "pending" || request.state === "declined") &&
        <a className="underline" href={`/models/${m.id}/share`}>Fork {request.state} · Rev {request.revision}</a>}{" "}
      {forkable !== undefined && <Badge variant="outline">Fork permission · Rev {forkable}</Badge>} <MainLink id={m.id} />{whose}, <Day iso={m.updated_at} relative />{m.role === "edit" ? null : ", view only"}
    </Tile>
  );
}

function OwnTemplate({ m, canStart }: { m: ModelRow; canStart: boolean }) {
  const start = `${TEMPLATE_START}${m.id}`;
  return (
    <Tile name={m.name} href={cardHref(m.id)} paper={<Picture id={m.id} />} testid="own-template" actions={<>
      {canStart && (
        <Button asChild variant="ghost" className={QUIET}>
          <a href={`/models?start=${encodeURIComponent(start)}#new-model`} data-start={start} aria-label={`Start a model from ${m.name}`}>Start a model</a>
        </Button>
      )}
      <MoreMenu name={m.name}>
        <MenuLink href={cardHref(m.id)}>Edit</MenuLink>
        <RenameItem m={m} />
        <DeleteItem m={m} question={`Delete the template “${m.name}”? Models already made from it stay as they are. This can't be undone from here.`} />
      </MoreMenu>
    </>}>
      <Day iso={m.updated_at} relative />
    </Tile>
  );
}

const count = (n: number, one: string, many = `${one}s`) => `${n === 0 ? "no" : n} ${n === 1 ? one : many}`;

function StarterContents({ starter }: { starter: StarterPreview }) {
  const shown = starter.sheets.slice(0, 3);
  const more = starter.sheets.length - shown.length;
  return (
    <div data-testid={`starter-preview-${starter.kind}`}>
      <p>{starter.kind === "sample" ? "A finished building to look around in, with " : "An empty model with "}
        {count(starter.levels.length, "level")} and <span data-testid="starter-sheet-count">{count(starter.sheets.length, "sheet")}</span>.</p>
      <details>
        <summary className="cursor-pointer underline underline-offset-2">What&apos;s in it</summary>
        <dl className="mt-1 flex flex-col gap-1">
          <div>
            <dt className="text-(--mutiny-text)">Levels and datums</dt>
            <dd>{starter.levels.length ? starter.levels.map(({ name, datum }) => datum ? `${name} (datum)` : name).join(", ") : "None"}</dd>
          </div>
          {shown.length > 0 && (
            <div>
              <dt className="text-(--mutiny-text)">Sheets</dt>
              <dd>{shown.map(({ number, title }) => `${number} ${title}`).join(" · ")}{more > 0 ? ` · ${more} more` : ""}</dd>
            </div>
          )}
          <div>
            <dt className="text-(--mutiny-text)">Add-ons pinned by this starter</dt>
            <dd>{starter.pins.length ? starter.pins.map(({ id, version }) => `${id} ${version}`).join(", ") : "None"}</dd>
          </div>
          <div>
            <dt className="text-(--mutiny-text)">Built-in add-ons, in every model here</dt>
            <dd>{HOST_STARTER_ADDONS.map(({ name, version }) => `${name} ${version}`).join(", ")}</dd>
          </div>
        </dl>
      </details>
    </div>
  );
}

/** Clears the sheet's form, and the page's script then closes it. Without scripts, loading the page again does both. */
function Cancel() {
  return <>
    <Button type="reset" size="lg" variant="ghost" className={cn(QUIET, "noscript:hidden")}>Cancel</Button>
    <Button asChild size="lg" variant="ghost" className={cn(QUIET, "hidden noscript:inline-flex")}><a href="/models">Cancel</a></Button>
  </>;
}

/** The blank sheet at the front of the grid. `first`: the person has nothing yet, so it is already open. */
function NewModel({ templates, start, first, groups }: { groups: Directory["groups"]; templates: readonly ModelRow[]; start: string | null; first: boolean }) {
  const starters = previewsOfStarters();
  const choices = [
    ...starters.map((starter) => ({ value: starter.kind as string, label: starter.label, picture: null, about: <StarterContents starter={starter} /> })),
    ...templates.map((m) => ({ value: `${TEMPLATE_START}${m.id}`, label: m.name, picture: `/models/${m.id}/picture`, about: <p>Your title blocks, styles and levels, ready to use.</p> })),
  ];
  // An old link can ask for a template that is gone. Then nothing is chosen, so the person never gets a different start than they asked for.
  const chosen = choices.find(({ value }) => value === (start ?? DEFAULT_STARTER));
  return (
    <li id="new-model" className={cn(OPENS, first && "flex group-has-[#new-template:target]/page:hidden")} data-testid="new-model">
      {choices.length === 0 ? <AskSheet actions={null}>No starting points are available on this server right now.</AskSheet> : (
        <form method="post" action="/models" className="flex flex-col gap-2">
          <input type="hidden" name="creation_key" value={randomUUID()} />
          {!chosen && <>
            <input type="hidden" name="choose_start" value="1" />
            <p role="alert" className="text-sm text-(--mutiny-danger)" data-start-for="">That starting point is no longer available. Choose another one below.</p>
          </>}
          <Paper className={cn(SHEET, RAISED, "flex flex-col gap-2 p-2")}>
            <div className="relative min-h-28 flex-1 noscript:invisible">
              {choices.map(({ value, picture }) => picture && (
                <div key={value} hidden={value !== chosen?.value} data-start-for={value}>
                  <PaperDrawing src={picture} loading="lazy" data-model-picture="" />
                </div>
              ))}
            </div>
            <fieldset className="flex min-w-0 flex-wrap gap-1">
              <legend className="sr-only">Start from</legend>
              {choices.map(({ value, label }) => <ChoiceChip key={value} name="start" value={value} required data-direct={value === DEFAULT_STARTER ? "" : undefined} defaultChecked={value === chosen?.value}>{label}</ChoiceChip>)}
            </fieldset>
          </Paper>
          <noscript>
            <div className="flex flex-col gap-2 text-sm text-(--mutiny-muted)">
              {starters.map((starter) => <div key={starter.kind}><strong>{starter.label}</strong><StarterContents starter={starter} /></div>)}
              {templates.length > 0 && <p>A template brings its title blocks, styles and levels.</p>}
            </div>
          </noscript>
          {first && <p className="text-sm text-(--mutiny-muted)">No models yet. Name your first one.</p>}
          <div className="text-sm text-(--mutiny-muted) noscript:hidden" aria-live="polite">
            {choices.map(({ value, about }) => <div key={value} hidden={value !== chosen?.value} data-start-for={value}>{about}</div>)}
          </div>
          <NewModelAudience groups={groups} />
          <Input name="name" required {...NAMED} maxLength={120} placeholder="Name, such as Sample Warehouse" aria-label="Name of the new model" />
          <div className="flex gap-2">
            <Button type="submit" size="lg" className="font-semibold">Create</Button>
            {!first && <Cancel />}
          </div>
        </form>
      )}
    </li>
  );
}

function SlotsFull({ used, limit, pending, hasTemplates }: { used: number; limit: number; pending: number; hasTemplates: boolean }) {
  return (
    <li id="new-model" className={OPENS} data-testid="slots-full">
      <AskSheet actions={<Button asChild variant="outline" size="lg" className="font-normal"><a href="#models">Close</a></Button>}>
        {modelSlotOverage(used, pending, limit) ?? <>
          {limit === 1 ? "Your model slot is in use." : `All ${limit} of your model slots are in use.`} To free one, choose Delete in the ⋯ menu of a model{hasTemplates && " or template"}{pending > 0 && ", or discard one that isn't finished"}.
        </>}
      </AskSheet>
    </li>
  );
}

function NewTemplate({ sources }: { sources: readonly ModelRow[] }) {
  return (
    <li id="new-template" className={OPENS}>
      <form method="post" action="/models/templates" className="flex flex-col gap-3">
        <input type="hidden" name="creation_key" value={randomUUID()} />
        <Paper className={cn(SHEET, RAISED, "flex flex-col justify-end p-4 text-sm")}>
          <p>Set up title blocks, text styles, view templates and levels once, then start models with them in place. Each template uses one of your model slots.</p>
        </Paper>
        <Field>
          <Label htmlFor="template-name" className="font-normal">Template name</Label>
          <Input id="template-name" name="name" required {...NAMED} maxLength={120} placeholder="Office standard" />
        </Field>
        <Field>
          <Label htmlFor="template-from" className="font-normal">Make it from</Label>
          <NativeSelect id="template-from" name="from" defaultValue="">
            <option value="">A blank model</option>
            {sources.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </NativeSelect>
        </Field>
        {sources.length > 0 && (
          <Field>
            <Label htmlFor="template-keeps" className="font-normal">Copy from that model</Label>
            <NativeSelect id="template-keeps" name="keeps" aria-describedby="template-keeps-hint" defaultValue="setup">
              <option value="setup">Drawing setup only</option>
              <option value="everything">Everything in it</option>
            </NativeSelect>
            <FieldHint id="template-keeps-hint" className="text-sm">
              The drawing setup is its title blocks, sheets, views, details, levels, types and styles. The project&apos;s
              number, address, client, engineer, dates, revisions, and placed pictures and PDFs are left out. The original model is not changed.
            </FieldHint>
          </Field>
        )}
        <div className="flex gap-2">
          <Button type="submit" size="lg" className="font-semibold">Make the template</Button>
          <Cancel />
        </div>
      </form>
    </li>
  );
}

function SectionHead({ title, note, action }: { title: string; note?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex min-h-9 flex-wrap items-center gap-x-4 gap-y-1">
      <h2 className="text-xl">{title}</h2>
      {note && <p className="text-sm text-(--mutiny-muted)">{note}</p>}
      {action && <div className="ml-auto">{action}</div>}
    </div>
  );
}

function Templates({ templates, projects, canMake }: { templates: readonly ModelRow[]; projects: readonly ModelRow[]; canMake: boolean }) {
  return (
    <section id="templates" className="flex scroll-mt-20 flex-col gap-4" data-find-section="">
      <SectionHead title="Templates" action={canMake && <Button asChild variant="outline" size="lg" className="bg-transparent font-normal"><a href="#new-template">New template</a></Button>} />
      {templates.length === 0 && <p className="max-w-prose text-sm text-(--mutiny-muted)">Set up title blocks, text styles and levels once, then start models with them in place.</p>}
      {(templates.length > 0 || canMake) && (
        <ul className={cn(GRID, templates.length === 0 && "not-has-target:hidden")} data-testid="own-templates">
          {canMake && <NewTemplate sources={[...projects, ...templates]} />}
          {templates.map((m) => <OwnTemplate key={m.id} m={m} canStart={canMake} />)}
        </ul>
      )}
    </section>
  );
}

/** Shown well before a file is too large for this app to open or save. Only the owner sees it. */
function LargeFileNotice({ m, file }: { m: ModelRow; file: LargeModelFile }) {
  const mostlyHistory = file.historyBytes >= file.bytes / 2;
  return (
    <NoticeRow role="status" data-testid="large-model-file" title={<>“{m.name}” has a large saved file.</>}>
      It has grown to {amount(file.bytes)}. {amount(file.historyBytes)} of that is the history of its changes and branches.
      The larger the file, the longer it takes to open and save, and in time it may do neither.{" "}
      {mostlyHistory
        ? <>To go on in a smaller file, <a href={`/models/${m.id}/fork`}>fork this model</a> and work in the fork. It keeps the design, but not the history, branches, internal notes, sharing or issued files. This model stays as it is.</>
        : <>Most of it is the design itself, so a fork would be large too. Consider splitting the design into more than one model.</>}
    </NoticeRow>
  );
}

function LinkPrompt({ p, domain }: { p: OAuthProviderConfig; domain: string }) {
  const host = providerName(p);
  return (
    <NoticeRow data-testid={`link-prompt-${p.id}`} title={<>Link your {host} account?</>} actions={<>
      <Button asChild variant="outline" className="bg-transparent font-normal"><a href={`/auth/${p.id}/start?link=1&return_to=%2Fmodels`}>Link {host}</a></Button>
      <form method="post" action={`/auth/${p.id}/link-prompt/dismiss`}>
        <Button type="submit" variant="ghost" className={QUIET}>Not now</Button>
      </form>
    </>}>
      You signed in with an @{domain} email. Link {host} to log in either way{p.models ? ` and reach your ${p.models.label} here` : ""}.
    </NoticeRow>
  );
}

function InvitationSheet({ invite }: { invite: InvitationCard }) {
  return (
    <Tile name={invite.model_name} find={`${invite.model_name} ${invite.inviter_name}`} testid="invitation" paper={
      <AskSheet actions={<>
        <form method="post" action={`/invitations/${invite.id}/accept`}><Button type="submit" size="lg" className="font-semibold" aria-label={`Accept the invitation to ${invite.model_name}`}>Accept</Button></form>
        <form method="post" action={`/invitations/${invite.id}/decline`}><Button type="submit" size="lg" variant="outline" className="font-normal" aria-label={`Decline the invitation to ${invite.model_name}`}>Decline</Button></form>
      </>}>
        {invite.inviter_name} invited you to {invite.role === "edit" ? "edit" : "view"} this. Nothing is shared until you accept. Expires <Day iso={invite.expires_at} />.
      </AskSheet>
    }>
      {invite.inviter_name}, invitation
    </Tile>
  );
}

function OwnershipSheet({ offer, needed }: { offer: Transfer; needed: number }) {
  return (
    <Tile name={offer.model_name} find={`${offer.model_name} ${offer.sender_name}`} testid="ownership-offer" paper={
      <AskSheet actions={<>
        <ConfirmForm action={`/transfers/${offer.id}/accept`} question={`Take ownership of “${offer.model_name}”?`}>
          <Button type="submit" size="lg" className="font-semibold" aria-label={`Accept ownership of ${offer.model_name}`}>Accept</Button>
        </ConfirmForm>
        <form method="post" action={`/transfers/${offer.id}/decline`}><Button type="submit" size="lg" variant="outline" className="font-normal" aria-label={`Decline ownership of ${offer.model_name}`}>Decline</Button></form>
      </>}>
        {offer.sender_name} offers you ownership and would {offer.retained === "none" ? "give up their personal access" : `keep personal ${offer.retained} access`}.{" "}
        {needed > 0 ? `Your model slots are full. Free ${needed === 1 ? "one" : needed} to accept this offer.` : "Accepting uses one of your model slots."} Expires <Day iso={offer.expires_at} />.
      </AskSheet>
    }>
      {offer.sender_name}, ownership offer
    </Tile>
  );
}

/** Finish loads the page again: that resumes every kind of unfinished model. Sending the form again could not rebuild a template or a fork. */
function UnfinishedSheet({ request }: { request: ModelCreation }) {
  return (
    <Tile name={request.name} testid="unfinished-model" paper={
      <AskSheet actions={<>
        <Button asChild size="lg" className="font-semibold"><a href="/models" aria-label={`Finish ${request.name}`}>Finish</a></Button>
        <form method="post" action="/models/creations/cancel">
          <input type="hidden" name="creation_key" value={request.creation_key} />
          <Button type="submit" size="lg" variant="outline" className="font-normal" aria-label={`Discard ${request.name}`}>Discard</Button>
        </form>
      </>}>
        Creating this didn&apos;t finish. It holds a model slot.
      </AskSheet>
    }>
      Not finished
    </Tile>
  );
}

function LinkedRow({ row, host }: { row: LinkedModelRow; host: string }) {
  return (
    <li className="flex min-h-13 flex-wrap items-center gap-x-4 gap-y-1 border-b border-(--mutiny-border) py-2" data-find={row.label}>
      <h3 className="min-w-0 flex-1 text-base [overflow-wrap:anywhere]">{row.label}</h3>
      {!row.can_edit && <span className="text-sm text-(--mutiny-muted)">View only</span>}
      {row.open_url ? (
        <Button asChild variant="ghost" className={cn(QUIET, "-mr-2.5")}>
          <a href={row.open_url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${row.label} in ${host}`}>Open in {host}</a>
        </Button>
      ) : <span className="text-sm text-(--mutiny-muted)">Open it from {host}.</span>}
    </li>
  );
}

function LinkedSection({ view }: { view: LinkedView }) {
  const { provider, state, rows } = view;
  const host = providerName(provider);
  const label = provider.models.label;
  const start = `/auth/${provider.id}/models/start?return_to=%2Fmodels`;
  const line = (words: string, href: string, action: string, status = true) => (
    <div className="flex flex-wrap items-center gap-3 border-y border-(--mutiny-border) py-2 text-sm" {...(status ? { role: "status" } : {})}>
      <p className="min-w-0 flex-1">{words}</p>
      <Button asChild variant="outline" size="lg" className="bg-transparent font-normal"><a href={href}>{action}</a></Button>
    </div>
  );
  return (
    <section className="flex flex-col gap-4" data-testid={`linked-${provider.id}`} data-find-section="">
      <SectionHead title={label} note={`Access and sharing are managed in ${host}.`} />
      {state === "not_linked" ? line(`See your ${label} here, with your own models.`, start, `Show my ${label}`, false)
        : state === "reconnect" ? line(`${host} needs you to reconnect. Nothing changed in your own models.`, start, "Reconnect")
        : state === "down" ? line(`${host} can't be reached right now. Your own models are fine.`, "/models?fresh=1", "Try again")
        : rows.length === 0 ? <p className="text-sm text-(--mutiny-muted)">No {label} to open. {host} lists only projects with a building model that you can open there.</p>
        : <ul className="border-t border-(--mutiny-border)" data-testid="linked-models">{rows.map((row) => <LinkedRow key={row.alias_id} row={row} host={host} />)}</ul>}
    </section>
  );
}

/** Hidden until the page's script can answer it. */
function Find() {
  return (
    <div hidden role="search" className="relative w-full lg:w-56 lg:min-w-32 lg:shrink" data-find-box="">
      <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-(--mutiny-muted)" />
      <Input type="search" placeholder="Find" aria-label="Find a model by name or owner" className="bg-transparent pl-9" autoComplete="off" />
    </div>
  );
}

/** The one main button, until the sheet it opens has a Create button of its own. */
function NewModelButton({ quiet }: { quiet: boolean }) {
  const outline = cn(buttonVariants({ variant: "outline", size: "lg" }), "bg-transparent font-normal");
  const steps = "group-has-[#new-model:target]/page:border-(--mutiny-control-border) group-has-[#new-model:target]/page:bg-transparent group-has-[#new-model:target]/page:font-normal group-has-[#new-model:target]/page:text-(--mutiny-text) group-has-[#new-model:target]/page:hover:bg-(--mutiny-subtle) group-has-[#new-template:target]/page:border-(--mutiny-control-border) group-has-[#new-template:target]/page:bg-transparent group-has-[#new-template:target]/page:font-normal group-has-[#new-template:target]/page:text-(--mutiny-text) group-has-[#new-template:target]/page:hover:bg-(--mutiny-subtle)";
  // The whole address: on a page opened by a "Start a model" link, this button must not keep that link's template.
  return <a data-slot="button" href="/models#new-model" data-new-model="" className={quiet ? outline : cn(buttonVariants({ size: "lg" }), "font-semibold", steps)}>New model</a>;
}

const newest = (a: ModelRow, b: ModelRow) => Date.parse(b.updated_at) - Date.parse(a.updated_at);

export function modelsPage(config: WebConfig, user: UserRow, view: MyModels): string {
  const { models, shared, linked = { sections: [], keyMissing: [] }, pending = [], inbox = [], invitations = [], large } = view;
  const byModel = new Map<string, string[]>();
  for (const { model, name } of view.directory?.owned ?? []) {
    const names = byModel.get(model) ?? [];
    names.push(name);
    byModel.set(model, names);
  }
  const limit = accountModelLimit(config, user.id, view.directory);
  const used = models.length + pending.length;
  const atLimit = limit !== null && used >= limit;
  const templatesAvailable = view.templatesAvailable !== false;
  const importAvailable = view.importAvailable !== false;
  const templates = models.filter((m) => m.is_template);
  const projects = models.filter((m) => !m.is_template);
  const counted = [...(templates.length > 0 ? ["templates"] : []), ...(pending.length > 0 ? ["unfinished models"] : [])];
  const listed = [...projects.map((m) => ({ m, own: true as const })), ...shared.map((m) => ({ m, own: false as const }))].sort((a, b) => newest(a.m, b.m));
  const first = !atLimit && listed.length + pending.length + inbox.length + invitations.length === 0;
  const waiting = new Set(view.forkRequests?.filter(r => r.recipientId !== user.id && r.state === "pending").map(r => r.modelId));
  const mine = new Map(view.forkRequests?.filter(r => r.recipientId === user.id).map(r => [r.modelId, r]));
  const notices: ReactNode[] = [
    ...(view.recoveries ?? []).filter(r => r.canDecide).map(r =>
      <NoticeRow key={"recovery-" + r.modelId} role="status" title={<>Company recovery requested for “{r.name}”</>}>
        <a href={`/models/${r.modelId}/share#recovery`}>Review recovery</a> before transferring ownership to {r.company}.
      </NoticeRow>),
    ...listed.map(row => row.m).filter(m => waiting.has(m.id)).map(m =>
      <NoticeRow key={"fork-" + m.id} role="status" title={<>Fork requested for “{m.name}”</>}>
        <a href={`/models/${m.id}/share`}>Review fork requests</a> to see who wants a copy and which revision they requested.
      </NoticeRow>),
    view.directory && <OrganizationInvites key="organizations" inbox={view.directory.inbox} />,
    view.offer && <EarlyAccessInvite key="early" user={user} offer={view.offer} />,
    ...projects.flatMap((m) => {
      const file = large?.get(m.id);
      return file ? [<LargeFileNotice key={m.id} m={m} file={file} />] : [];
    }),
    ...(linked.linkPrompts ?? []).map((p) => <LinkPrompt key={p.id} p={p} domain={user.email.split("@")[1] ?? ""} />),
  ];
  return page(
    <>
      <h1 className="sr-only">My models</h1>
      <section className="flex flex-col gap-6" data-find-section="">
        <h2 className="sr-only">Models</h2>
        <ul id="models" className={cn(GRID, "scroll-mt-24")} data-testid="models">
          {atLimit && !view.directory?.groups.some(g => g.role)
            ? <SlotsFull used={used} limit={limit} pending={pending.length} hasTemplates={templates.length > 0} />
            : <NewModel groups={user.email_confirmed_at ? view.directory?.groups ?? [] : []} templates={templatesAvailable ? templates : []} start={view.start ?? null} first={first} />}
          {inbox.map((offer) => <OwnershipSheet key={offer.id} offer={offer} needed={atLimit ? used - limit + 1 : 0} />)}
          {invitations.map((invite) => <InvitationSheet key={invite.id} invite={invite} />)}
          {pending.map((request) => <UnfinishedSheet key={request.model_id} request={request} />)}
          {listed.map((row) => row.own ? <OwnModel company={view.companies?.get(row.m.id)?.name} key={row.m.id} m={row.m} upstream={view.upstream?.get(row.m.id)} organizations={byModel.get(row.m.id)?.join(", ") ?? ""} /> : <SharedModel company={view.companies?.get(row.m.id)?.name} key={row.m.id} m={row.m as SharedModelRow} forkable={view.forkable?.get(row.m.id)} request={mine.get(row.m.id)} />)}
        </ul>
        <div className="flex flex-wrap items-center gap-3">
          <Button asChild variant="outline"><a href="/organizations">Organizations</a></Button>
          {importAvailable && (
            <Button asChild variant="outline">
              <a href="/models/import" data-testid="import-package-link">Import package</a>
            </Button>
          )}
          <p className="text-sm text-(--mutiny-muted)">
            Invite people once and share models with everyone{importAvailable ? ", or import a portable native package" : ""}.
          </p>
        </div>
        <p className="text-sm text-(--mutiny-muted)" data-testid="model-usage">
          {used} {limit === null ? (used === 1 ? "model · unlimited" : "models · unlimited") : <>of {limit} {limit === 1 ? "model" : "models"} on a free account</>}{counted.length > 0 && `, ${counted.join(" and ")} included`}{view.usage && <StorageLink usage={view.usage} />}
        </p>
      </section>
      <p hidden role="status" className="text-sm text-(--mutiny-muted)" data-find-none="" />
      {(templatesAvailable || templates.length > 0) &&
        <Templates templates={templates} projects={projects} canMake={templatesAvailable && !atLimit} />}
      {linked.sections.map((section) => <LinkedSection key={section.provider.id} view={section} />)}
      {linked.keyMissing.map((p) => (
        <p key={p.id} className="text-sm text-(--mutiny-muted)">Projects from {providerName(p)} can&apos;t be shown on this server yet: its operator hasn&apos;t set the key it keeps those connections under. Your own models are fine.</p>
      ))}
    </>,
    {
      title: "My models", user: frameUser(user), quote: config.quote, current: "models", flash: view.flash ?? null, notices, wide: true,
      find: <Find />, action: <NewModelButton quiet={first} />, dismissHref: "/models",
      scripts: ["/static/confirm.js", "/static/my-models.js"],
    },
  );
}
