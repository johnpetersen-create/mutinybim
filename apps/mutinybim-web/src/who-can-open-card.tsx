/** @jsxRuntime automatic */
import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Separator } from "@permitzip/bim-ui";
import type { ShareRole } from "./db";
import {
  INVITATION_HISTORY_LIMIT,
  SHARE_HISTORY_LIMIT,
  type AccessWay,
  type AnsweredState,
  type ModelAudience,
  type ShareEvent,
  type ShareEventKind,
} from "./model-audience";
import { Day } from "./ui";

const ROLE: Record<ShareRole, string> = { edit: "Can edit", view: "View only" };
const ANSWER: Record<AnsweredState, string> = { accepted: "Accepted", declined: "Declined", cancelled: "Cancelled" };
const EVENT_BADGE: Record<ShareEventKind, string> = { granted: "Shared", role_changed: "Role changed", removed: "Removed" };
const ROW = "flex flex-wrap items-center gap-x-3 gap-y-1.5 wrap-anywhere rounded-(--mutiny-radius) border border-(--mutiny-border) bg-(--mutiny-field) px-3 py-2";

interface WayProps {
  readonly way: AccessWay;
  readonly modelId: string;
  readonly modelName: string;
  readonly company?: string | undefined;
  readonly pendingTransferRecipientId: string | null;
}

function Way({ way, modelId, modelName, company, pendingTransferRecipientId }: WayProps) {
  if (way.kind === "owner") {
    return (
      <li className={ROW} data-way="owner">
        <span className="min-w-0 basis-full sm:grow sm:basis-44"><strong>{way.name}</strong> <span className="text-(--mutiny-muted)">({way.email})</span></span>
        <span className="text-sm text-(--mutiny-muted)">{company ? `Holds the model for ${company}` : "Owns the model"}</span>
        <Badge variant="outline">{company ? "Company custodian" : "Owner"}</Badge>
      </li>
    );
  }
  if (way.kind === "share") {
    const confirmQuestion = `Stop sharing “${modelName}” directly with ${way.name}? ` + (
      pendingTransferRecipientId === way.userId
        ? "This ends their ownership offer. Any team access still applies."
        : "Any team access still applies."
    );
    return (
      <li className={ROW} data-way="share">
        <span className="min-w-0 basis-full sm:grow sm:basis-44"><strong>{way.name}</strong> <span className="text-(--mutiny-muted)">({way.email})</span></span>
        <span className="text-sm text-(--mutiny-muted)">
          Personal share since <Day iso={way.since} />
          {way.invitation ? <> · Accepted an invitation to {way.invitation.email} on <Day iso={way.invitation.accepted} /></> : null}
        </span>
        <Badge variant="secondary">{ROLE[way.role]}</Badge>
        {!company && <form method="post" action={`/models/${modelId}/share/${way.userId}/delete`} data-confirm={confirmQuestion}>
          <Button type="submit" size="sm" variant="ghost" className="text-(--mutiny-danger)" aria-label={`Remove ${way.name}’s personal share`}>
            Remove
          </Button>
        </form>}
      </li>
    );
  }
  return (
    <li className={ROW} data-way="team">
      <span className="min-w-0 basis-full sm:grow sm:basis-44"><strong>A team</strong></span>
      <span className="text-sm text-(--mutiny-muted)">
        Team grant since <Day iso={way.since} /> · Manage on the <a href="/organizations" className="underline">Organizations</a> page
      </span>
      <Badge variant="secondary">{ROLE[way.role]}</Badge>
    </li>
  );
}

function ShareEventSummary({ event }: { readonly event: ShareEvent }) {
  if (event.event_kind === "granted" && event.role) {
    return <>Shared as {ROLE[event.role]} by {event.actor_name} on <Day iso={event.recorded_at} /></>;
  }
  if (event.event_kind === "role_changed" && event.previous_role && event.role) {
    return <>Role changed from {ROLE[event.previous_role]} to {ROLE[event.role]} by {event.actor_name} on <Day iso={event.recorded_at} /></>;
  }
  if (event.event_kind === "removed" && event.previous_role) {
    return <>Removed ({ROLE[event.previous_role]}) by {event.actor_name} on <Day iso={event.recorded_at} /></>;
  }
  return <>Updated by {event.actor_name} on <Day iso={event.recorded_at} /></>;
}

export interface WhoCanOpenCardProps {
  readonly audience: ModelAudience;
  readonly modelId: string;
  readonly modelName: string;
  readonly company?: string | undefined;
  readonly pendingTransferRecipientId?: string | null;
}

/**
 * The owner's view of every way into a model, what each can take away, and
 * recent personal share history. Owners can remove a direct share from this
 * card; team grants remain read-only with role and date only.
 */
export function WhoCanOpenCard({ audience, modelId, modelName, company, pendingTransferRecipientId = null }: WhoCanOpenCardProps) {
  const teams = audience.ways.filter((w) => w.kind === "team").length;
  const files = audience.fileCount;
  return (
    <Card data-testid="who-can-open" aria-label="Who can open this model">
      <CardHeader>
        <CardTitle>Who can open this model</CardTitle>
        <CardDescription>
          Each way in, from the records this server keeps. {teams > 0
            ? "A team grant gives every member of that team its role. Team names and members aren't shown here."
            : "No team holds a grant on this model."}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <ul className="flex flex-col gap-2" data-testid="access-ways">
          {audience.ways.map((way, i) => (
            <Way
              key={way.kind === "share" ? `share:${way.userId}` : `${way.kind}:${i}`}
              way={way}
              company={company}
              modelId={modelId}
              modelName={modelName}
              pendingTransferRecipientId={pendingTransferRecipientId}
            />
          ))}
        </ul>
        <p className="text-sm" data-testid="download-reach">
          {files === 0
            ? "Everyone listed could download this model's stored drawing sets and files. It has none yet."
            : `Everyone listed can download this model's ${files} stored ${files === 1 ? "file" : "files"}, including printed and issued drawing sets.`}
        </p>
        <Separator />
        <section className="flex flex-col gap-2" aria-label="Share history">
          <h3 className="text-sm font-medium">Share history</h3>
          {audience.shareHistory.length > 0 ? (
            <ul className="flex flex-col gap-2" data-testid="share-history">
              {audience.shareHistory.map((event) => (
                <li key={event.id} className={ROW} data-event={event.event_kind}>
                  <span className="min-w-0 basis-full sm:grow sm:basis-44">
                    <strong>{event.target_name}</strong> <span className="text-(--mutiny-muted)">({event.target_email})</span>
                  </span>
                  <span className="text-sm text-(--mutiny-muted)">
                    <ShareEventSummary event={event} />
                  </span>
                  <Badge variant={event.event_kind === "granted" ? "secondary" : "outline"}>{EVENT_BADGE[event.event_kind]}</Badge>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-(--mutiny-muted)">No recorded share changes yet.</p>}
          <p className="text-sm text-(--mutiny-muted)">Shows up to {SHARE_HISTORY_LIMIT} recent personal share grants, role changes and removals, newest first.</p>
        </section>
        <Separator />
        <section className="flex flex-col gap-2" aria-label="Past invitations">
          <h3 className="text-sm font-medium">Past invitations</h3>
          {audience.history.length > 0 ? (
            <ul className="flex flex-col gap-2" data-testid="invitation-history">
              {audience.history.map((i) => (
                <li key={i.id} className={ROW} data-state={i.state}>
                  <span className="min-w-0 basis-full sm:grow sm:basis-44"><strong>{i.email}</strong> <span className="text-(--mutiny-muted)">sent <Day iso={i.created_at} /></span></span>
                  <span className="text-sm text-(--mutiny-muted)">{ANSWER[i.state]} <Day iso={i.answered_at} /></span>
                  <Badge variant="outline">{ROLE[i.role]}</Badge>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-(--mutiny-muted)">No past invitations to show.</p>}
          <p className="text-sm text-(--mutiny-muted)">The latest outcome for up to {INVITATION_HISTORY_LIMIT} addresses you invited. Addresses with a pending invitation appear above instead.</p>
        </section>
      </CardContent>
    </Card>
  );
}
