/** @jsxRuntime automatic */
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, Separator } from "@permitzip/bim-ui";
import type { ShareRole } from "./db";
import { INVITATION_HISTORY_LIMIT, type AccessWay, type AnsweredState, type ModelAudience } from "./model-audience";
import { Day } from "./ui";

const ROLE: Record<ShareRole, string> = { edit: "Can edit", view: "View only" };
const ANSWER: Record<AnsweredState, string> = { accepted: "Accepted", declined: "Declined", cancelled: "Cancelled" };
const ROW = "flex flex-wrap items-center gap-x-3 gap-y-1.5 wrap-anywhere rounded-(--mutiny-radius) border border-(--mutiny-border) bg-(--mutiny-field) px-3 py-2";

function Way({ way }: { readonly way: AccessWay }) {
  if (way.kind === "owner") {
    return (
      <li className={ROW} data-way="owner">
        <span className="min-w-0 basis-full sm:grow sm:basis-44"><strong>{way.name}</strong> <span className="text-(--mutiny-muted)">({way.email})</span></span>
        <span className="text-sm text-(--mutiny-muted)">Owns the model</span>
        <Badge variant="outline">Owner</Badge>
      </li>
    );
  }
  if (way.kind === "share") {
    return (
      <li className={ROW} data-way="share">
        <span className="min-w-0 basis-full sm:grow sm:basis-44"><strong>{way.name}</strong> <span className="text-(--mutiny-muted)">({way.email})</span></span>
        <span className="text-sm text-(--mutiny-muted)">
          Personal share since <Day iso={way.since} />
          {way.invitation ? <> · Accepted an invitation to {way.invitation.email} on <Day iso={way.invitation.accepted} /></> : null}
        </span>
        <Badge variant="secondary">{ROLE[way.role]}</Badge>
      </li>
    );
  }
  return (
    <li className={ROW} data-way="team">
      <span className="min-w-0 basis-full sm:grow sm:basis-44"><strong>A team</strong></span>
      <span className="text-sm text-(--mutiny-muted)">Team grant since <Day iso={way.since} /></span>
      <Badge variant="secondary">{ROLE[way.role]}</Badge>
    </li>
  );
}

/**
 * The owner's read-only list of every way into a model, and what each can
 * take away: everyone listed can download the stored files. Team grants show
 * their role and date only.
 */
export function WhoCanOpenCard({ audience }: { readonly audience: ModelAudience }) {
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
          {audience.ways.map((way, i) => <Way key={i} way={way} />)}
        </ul>
        <p className="text-sm" data-testid="download-reach">
          {files === 0
            ? "Everyone listed could download this model's stored drawing sets and files. It has none yet."
            : `Everyone listed can download this model's ${files} stored ${files === 1 ? "file" : "files"}, including printed and issued drawing sets.`}
        </p>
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
        <p className="text-sm text-(--mutiny-muted)" data-testid="audience-limits">
          Removed shares and role changes aren't recorded today, so they don't appear here.
        </p>
      </CardContent>
    </Card>
  );
}
