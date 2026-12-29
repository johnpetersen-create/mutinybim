/** @jsxRuntime automatic */
/**
 * The frame every server-rendered page shares: header, flash message, body,
 * footer. Drawn with the MutinyBIM primitives and theme (packages/bim-ui),
 * the same ones the editor uses; the theme arrives as `--mutiny-*`
 * variables from `themeStyleSheet`, light, dark or the computer's setting.
 */
import type { ComponentProps, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Alert, AlertDescription, AlertTitle, Badge, Button, cn, Menu, MenuItem, MenuPanel, MenuTrigger, MutinyWordmark, themeStyleSheet, type MutinyColorScheme } from "@permitzip/bim-ui";
import { ChevronDown, UserRound } from "lucide-react";
import type { WaitingApproval } from "./assistant-approvals";
import type { QuoteConfig } from "./config";

const THEME_CSS = themeStyleSheet();

export interface FrameUser {
  readonly displayName: string;
  readonly email: string;
  readonly scheme: MutinyColorScheme;
  /** Changes from outside assistants waiting for this person's answer (shown in the header when any). */
  readonly waitingApprovals: readonly WaitingApproval[];
}

let waitingApprovals: (userId: string) => readonly WaitingApproval[] = () => [];
/** The app tells the frame how to find what is waiting for a person's answer. */
export function setWaitingApprovals(find: (userId: string) => readonly WaitingApproval[]): void {
  waitingApprovals = find;
}
export function waitingApprovalsOf(userId: string): readonly WaitingApproval[] {
  return waitingApprovals(userId);
}

export type Flash = { readonly kind: "ok" | "error"; readonly text: string } | null;

export interface FrameOptions {
  readonly title: string;
  readonly user: FrameUser | null;
  readonly quote: QuoteConfig | null;
  /** Which header link is the current page. */
  readonly current?: "models" | "meet" | "connect" | "settings" | "quote" | "approvals";
  /** A one-line message above the page (after a save, or a problem). */
  readonly flash?: Flash;
  readonly scripts?: readonly string[];
  /** Narrow column for sign-in forms. */
  readonly narrow?: boolean;
  /** The full width of the window, with one font for everything. */
  readonly wide?: boolean;
  /** More rows (`NoticeRow`) for the block of notices at the top. */
  readonly notices?: readonly ReactNode[];
  /** Where the message's Dismiss goes: this page's own address, without the message. */
  readonly dismissHref?: string;
  /** A search box, and the page's main button, in the header. */
  readonly find?: ReactNode;
  readonly action?: ReactNode;
}

const PAGE_WIDTH = "mx-auto w-full max-w-[100rem] px-4 sm:px-8";

function NavLink({ current, className, ...link }: { current: boolean } & ComponentProps<"a">) {
  return (
    <Button asChild variant="ghost" className={cn("relative h-10 px-1.5 font-normal sm:px-2 lg:h-14", current ? "text-(--mutiny-text) after:absolute after:inset-x-1.5 after:-bottom-px sm:after:inset-x-2 after:h-0.5 after:bg-(--mutiny-selection)" : "text-(--mutiny-muted) hover:text-(--mutiny-text)", className)}>
      <a aria-current={current ? "page" : undefined} {...link} />
    </Button>
  );
}

const SCHEMES: readonly { readonly value: MutinyColorScheme; readonly label: string }[] = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "Auto" },
];

/** Light / Dark / Auto, saved in the account (the editor reads the same choice). */
export function SchemeToggle({ scheme }: { scheme: MutinyColorScheme }) {
  return (
    <form method="post" action="/settings/scheme" className="inline-flex rounded-(--mutiny-radius) border border-(--mutiny-border) bg-(--mutiny-field) p-0.5" aria-label="Theme">
      {SCHEMES.map((s) => (
        <Button key={s.value} type="submit" name="scheme" value={s.value} size="sm" variant="ghost" aria-pressed={scheme === s.value} className={cn("text-sm font-normal", scheme === s.value ? "bg-(--mutiny-accent-subtle) text-(--mutiny-text) shadow-[inset_0_0_0_1px_var(--mutiny-selection)]" : "text-(--mutiny-muted)")} title={s.value === "system" ? "Match your computer's light or dark setting" : `${s.label} theme`}>
          {s.label}
        </Button>
      ))}
    </form>
  );
}

/** Settings, the theme and Log out. Below desktop width the name gives way to an icon. `quote`: a page whose header has no room for that button. */
function AccountMenu({ user, current, quote }: { user: FrameUser; current: boolean; quote: QuoteConfig | null }) {
  return (
    <Menu className="static lg:relative">
      <MenuTrigger size="lg" className="font-normal text-(--mutiny-muted) hover:text-(--mutiny-text)" aria-label={`Account: ${user.displayName}`}>
        <UserRound aria-hidden="true" className="xl:hidden" />
        <span className="hidden max-w-[16ch] truncate xl:block">{user.displayName}</span>
        <ChevronDown aria-hidden="true" className="hidden xl:block" />
      </MenuTrigger>
      <MenuPanel className="right-4 top-auto w-64 sm:right-8 lg:right-0">
        <p className="px-2.5 py-1.5 text-sm [overflow-wrap:anywhere]">
          <span className="block">{user.displayName}</span>
          <span className="block text-(--mutiny-muted)">{user.email}</span>
        </p>
        <MenuItem asChild><a href="/organizations">Organizations</a></MenuItem>
        <MenuItem asChild><a href="/settings" aria-current={current ? "page" : undefined}>Settings</a></MenuItem>
        {quote ? <MenuItem asChild className="xl:hidden"><a href="/quote">{quote.label}</a></MenuItem> : null}
        <div className="px-1.5 py-1"><SchemeToggle scheme={user.scheme} /></div>
        <form method="post" action="/logout"><MenuItem type="submit">Log out</MenuItem></form>
      </MenuPanel>
    </Menu>
  );
}

function Header({ user, quote, current, find, action }: Pick<FrameOptions, "user" | "quote" | "current" | "find" | "action">) {
  return (
    <header className="relative z-30 border-b border-(--mutiny-border) bg-(--mutiny-surface) lg:sticky lg:top-0">
      <div className={cn(PAGE_WIDTH, "flex flex-wrap items-center gap-x-3 lg:flex-nowrap")}>
        <a href={user ? "/models" : "/"} data-slot="brand" className="flex h-14 items-center gap-2 text-(--mutiny-text) lg:mr-3" aria-label="MutinyBIM home">
          <img src="/assets/bim-ui/mutiny-icon.svg" alt="" width={24} height={24} />
          <MutinyWordmark className="h-4.5" title="MutinyBIM" />
        </a>
        {user ? (
          <>
            <nav className="order-last -mx-1.5 flex w-[calc(100%+0.75rem)] items-center overflow-x-auto sm:-mx-2 sm:w-[calc(100%+1rem)] sm:gap-x-1 lg:order-none lg:mx-0 lg:w-auto lg:overflow-visible" aria-label="Main">
              <NavLink href="/models" current={current === "models"}>My models</NavLink>
              <NavLink href="/meet" current={current === "meet"}>Meet</NavLink>
              <NavLink href="/approvals" current={current === "approvals"} aria-label={user.waitingApprovals.length > 0 ? `Approvals, ${user.waitingApprovals.length} waiting for you` : "Approvals"} data-approvals-nav="" data-testid="nav-approvals">
                Approvals
                <Badge variant="destructive" className="px-1.5 py-0 text-sm" hidden={user.waitingApprovals.length === 0} data-approvals-count="" data-testid="nav-approvals-count">
                  {user.waitingApprovals.length}
                </Badge>
              </NavLink>
              <NavLink href="/connect" current={current === "connect"}>Connect an assistant</NavLink>
            </nav>
            {find ? <div className="order-3 flex w-full min-w-0 pb-1 lg:order-none lg:ml-auto lg:w-auto lg:pb-0">{find}</div> : null}
            <div className={cn("ml-auto flex items-center gap-2", find && "lg:ml-0")}>
              {quote ? (
                <Button asChild size="lg" variant={current === "quote" || action ? "outline" : "default"} className={action ? "hidden bg-transparent font-normal xl:inline-flex" : undefined}>
                  <a href="/quote">{quote.label}</a>
                </Button>
              ) : null}
              <AccountMenu user={user} current={current === "settings"} quote={action ? quote : null} />
              {action}
            </div>
          </>
        ) : (
          <div className="ml-auto flex items-center gap-2">
            <Button asChild size="sm" variant="ghost">
              <a href="/login">Log in</a>
            </Button>
            <Button asChild size="sm">
              <a href="/signup">Sign up free</a>
            </Button>
          </div>
        )}
      </div>
    </header>
  );
}

/** One line in the block of notices: what happened in bold, more about it, then what you can do. `ask` waits for an answer. */
export function NoticeRow({ tone = "plain", title, actions, className, children, ...props }: { tone?: "plain" | "ask" | "error"; title?: ReactNode; actions?: ReactNode } & Omit<ComponentProps<typeof Alert>, "title" | "variant">) {
  return (
    <Alert role={undefined} variant={tone === "error" ? "destructive" : "default"} className={cn("flex flex-wrap items-center gap-x-4 gap-y-2 rounded-none border-0 [&_a:not([data-slot])]:text-(--mutiny-text) bg-(--mutiny-subtle) px-4 py-2.5 lg:flex-nowrap", tone === "ask" && "bg-(--mutiny-accent-subtle) [--mutiny-control-border:var(--mutiny-muted)]", tone === "error" && "bg-(--mutiny-panel)", className)} {...props}>
      <div className="flex min-w-0 grow basis-full flex-wrap gap-x-1.5 [overflow-wrap:anywhere] lg:basis-0">
        {title ? <AlertTitle className="font-semibold">{title}</AlertTitle> : null}
        {children ? <AlertDescription>{children}</AlertDescription> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-1">{actions}</div> : null}
    </Alert>
  );
}

function FlashMessage({ flash, dismissHref }: { flash: Flash; dismissHref?: string | undefined }) {
  if (!flash) return null;
  return (
    <NoticeRow tone={flash.kind === "error" ? "error" : "plain"} role={flash.kind === "error" ? "alert" : "status"} data-testid="flash"
      actions={dismissHref ? <Button asChild variant="ghost" className="font-normal text-(--mutiny-muted)"><a href={dismissHref}>Dismiss</a></Button> : null}>
      <span className={flash.kind === "error" ? "text-(--mutiny-danger)" : "text-(--mutiny-text)"}>{flash.text}</span>
    </NoticeRow>
  );
}

const NOTICES_SHOWN = 3;
/** Why a notice has no Approve button while its request can still be approved. */
export const REVIEW_PAGE_WORDS = "Approve or decline it on the review page, after you see the before and after.";

/** What is waiting for the person's answer, on every signed-in page but Approvals itself (which lists it all). */
function WaitingNotices({ waiting, listed }: { waiting: readonly WaitingApproval[]; listed: boolean }) {
  const more = waiting.length - NOTICES_SHOWN;
  return (
    <section aria-label="Waiting for your approval" className="contents" data-approvals-shown={waiting.map((w) => w.id).join(",")} data-testid="approval-notices">
      {listed
        ? null
        : waiting.slice(0, NOTICES_SHOWN).map((w) => (
            <NoticeRow key={w.id} tone="ask" role="status" data-approval-notice={w.id} data-testid="approval-notice"
              title={<>{w.assistant} {w.outdated ? "asked" : "is waiting"} for your approval to change {w.modelId ? `“${w.modelName}”` : w.modelName}</>}
              actions={
                <form method="post" action={w.href} className="flex flex-wrap items-center gap-1">
                  {!w.hasPlan && !w.hasPicture ? <Button type="submit" name="decision" value="approve" variant="outline" className="bg-transparent font-normal">Approve</Button> : null}
                  <Button asChild variant={(w.hasPlan || w.hasPicture) && !w.outdated ? "outline" : "ghost"} className="bg-transparent font-normal"><a href={w.href}>{w.outdated ? "See what changed" : w.hasPicture ? "Review picture" : w.hasPlan ? "Review before and after" : "See exactly what changes"}</a></Button>
                  <Button type="submit" name="decision" value="decline" variant="ghost" className="font-normal text-(--mutiny-muted)">
                    {w.outdated ? "Dismiss" : "Decline"}
                  </Button>
                </form>
              }>
              {w.title}
              {w.hasPlan ? <> <span data-approval-why="">{w.outdated ?? REVIEW_PAGE_WORDS}</span></> : null}
            </NoticeRow>
          ))}
      {!listed && more > 0 ? (
        <NoticeRow tone="ask" data-approval-more="">
          And {more} more waiting on <a href="/approvals">Approvals</a>.
        </NoticeRow>
      ) : null}
      <NoticeRow tone="ask" role="status" hidden data-approvals-new="" title="A new change is waiting for your approval.">
        <a href="/approvals">Review it on Approvals</a>
      </NoticeRow>
      <NoticeRow tone="error" role="alert" hidden data-approvals-problem="">
        <span className="text-(--mutiny-danger)">This page couldn&apos;t check for new approval requests. Reload it to see what is waiting.</span>
      </NoticeRow>
    </section>
  );
}

/** One font and two weights for a whole page, over the headings' slab. */
const ONE_FONT = "[--mutiny-font-heading:var(--mutiny-font-body)] [--mutiny-heading-weight:600]";

export function page(body: ReactNode, options: FrameOptions): string {
  const scheme = options.user?.scheme ?? "system";
  const waiting = options.user?.waitingApprovals ?? [];
  const scripts = [...(options.scripts ?? []), ...(options.user ? ["/static/approvals.js", "/static/menus.js"] : [])];
  const markup = renderToStaticMarkup(
    <html lang="en" data-mutiny-scheme={scheme}>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{`${waiting.length > 0 ? `(${waiting.length}) ` : ""}${options.title} · MutinyBIM`}</title>
        <link rel="icon" type="image/svg+xml" href="/assets/bim-ui/mutiny-icon.svg" />
        <style dangerouslySetInnerHTML={{ __html: THEME_CSS }} />
        <link rel="stylesheet" href="/static/app.css" />
      </head>
      <body className={cn("group/page flex min-h-dvh flex-col antialiased", options.wide && ONE_FONT)}>
        <Header user={options.user} quote={options.quote} current={options.current} find={options.find} action={options.action} />
        <main className={options.wide ? cn(PAGE_WIDTH, "flex flex-1 flex-col gap-8 py-8") : cn("mx-auto flex w-full flex-1 flex-col gap-5 px-4 py-8", options.narrow ? "max-w-md" : "max-w-4xl sm:px-8")}>
          <div className="hidden gap-px overflow-hidden rounded-(--mutiny-radius) border border-(--mutiny-border) bg-(--mutiny-border) has-[[data-slot=alert]:not([hidden])]:grid" data-testid="notices">
            <FlashMessage flash={options.flash ?? null} dismissHref={options.dismissHref} />
            {options.user ? <WaitingNotices waiting={waiting} listed={options.current === "approvals"} /> : null}
            {options.notices}
          </div>
          {body}
        </main>
        <footer className="border-t border-(--mutiny-border) text-sm text-(--mutiny-muted) [&_a]:text-(--mutiny-muted)">
          <div className={cn(PAGE_WIDTH, "py-4")}>
          MutinyBIM is open source (Apache-2.0). <a href="https://github.com/permitzip/mutinybim">Source code</a> · <a href="/terms">Terms</a> · <a href="/privacy">Privacy</a> · Bring your own AI: this app pays for none and sees none of your keys.
          </div>
        </footer>
        {scripts.map((src) => (
          <script key={src} type="module" src={src} />
        ))}
      </body>
    </html>,
  );
  return `<!doctype html>${markup}`;
}

export function formatWhen(iso: string): string {
  const date = new Date(iso);
  return date.toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: "UTC" }) + " UTC";
}

/**
 * A date without its time. The server writes it in UTC, and the page's script
 * rewrites it for the reader's own day (`relative`: Today and Yesterday too).
 */
export function Day({ iso, relative = false }: { iso: string; relative?: boolean }) {
  const date = new Date(iso);
  const thisYear = date.getUTCFullYear() === new Date().getUTCFullYear();
  return (
    <time dateTime={iso} title={formatWhen(iso)} data-day={relative ? "relative" : "date"}>
      {date.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(thisYear ? {} : { year: "numeric" }), timeZone: "UTC" })}
    </time>
  );
}

/** Escapes text for the few places a page still writes raw HTML (the editor page shell). */
export function esc(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);
}
