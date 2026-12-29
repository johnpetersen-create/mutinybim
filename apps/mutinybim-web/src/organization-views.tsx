/** @jsxRuntime automatic */
import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Field, Input, Label, NativeSelect, Textarea } from "@permitzip/bim-ui";
import type { Directory, Organization } from "./organizations";
import { NoticeRow } from "./ui";

const row = "flex flex-wrap items-center justify-between gap-2";
const muted = "text-sm text-(--mutiny-muted)";
const list = "flex flex-col gap-3";
const count = (g: Organization) => g.size === 1 ? "1 person" : `${g.size} people`;

export function OrganizationInvites({ inbox }: Pick<Directory, "inbox">) {
  return <>{inbox.map((i) => (
    <NoticeRow key={i.id} tone="ask" title={`Join ${i.name}?`} actions={
      <form method="post" action="/organizations" className={row}>
        <input type="hidden" name="id" value={i.id} />
        <Button type="submit" name="action" value="accept">Join organization</Button>
        <Button type="submit" name="action" value="decline" variant="ghost">Decline</Button>
      </form>
    }>
      {i.owner} owns this organization. Members see your name. You get access to models shared with everyone.
    </NoticeRow>
  ))}</>;
}

export function Organizations({ directory, actor, confirmed, mail }: {
  directory: Directory; actor: string; confirmed: boolean; mail: boolean;
}) {
  return <>
    <div className="flex flex-col gap-2">
      <h1 className="text-2xl font-semibold">Organizations</h1>
      <p>Invite people once. Choose the organization in <a className="underline" href="/models#new-model">New model</a> or Share to give everyone access. Sharing one model leaves all others unchanged.</p>
    </div>
    <OrganizationInvites inbox={directory.inbox} />
    {!confirmed && <NoticeRow>Confirm your email in <a className="underline" href="/settings">Settings</a> to create an organization, accept invitations or share models.</NoticeRow>}
    {directory.groups.map((g) => {
      const manage = g.role === "owner" || g.role === "manager";
      const pending = directory.pending.filter((i) => i.team === g.id);
      return <Card key={g.id} id={`org-${g.id}`}>
        <CardHeader>
          <CardTitle className="[overflow-wrap:anywhere]">{g.name}</CardTitle>
          <CardDescription>{count(g)} · You’re {g.role === "owner" ? "the owner" : g.role === "manager" ? "a manager" : "a member"}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-5">
          {manage && confirmed && <form method="post" action="/organizations" className={list}>
            <input type="hidden" name="team" value={g.id} />
            <Field>
              <Label htmlFor={`emails-${g.id}`}>Invite by email</Label>
              <Textarea id={`emails-${g.id}`} name="emails" required rows={2} placeholder="alex@example.com, bea@example.com" />
              <p className={muted}>Paste up to 30 addresses, separated by commas or new lines. {mail ? "We’ll email them." : "Email is off. Ask them to sign in and open My models."} Invitations expire in 7 days.</p>
            </Field>
            <div><Button type="submit" name="action" value="invite">Invite people</Button></div>
          </form>}
          {pending.length > 0 && <div className={list}>
            <h2 className="font-semibold">Pending invitations</h2>
            {pending.map((i) => <form className={row} method="post" action="/organizations" key={i.id}>
              <span className="break-all">{i.email}</span>
              <input type="hidden" name="id" value={i.id} />
              <Button type="submit" name="action" value="cancel" variant="outline" size="sm">Cancel invitation</Button>
            </form>)}
          </div>}
          <div className={list}>
            <h2 className="font-semibold">Members</h2>
            {directory.members.filter((m) => m.team === g.id).map((m) => <div key={m.id} className={row}>
              <span className="[overflow-wrap:anywhere]">{m.name}{actor === m.id && " (you)"} <Badge variant="secondary">{m.role}</Badge></span>
              {m.role !== "owner" && (actor === m.id || g.role === "owner" || (manage && m.role === "member")) &&
                <div className={row}>
                  {g.role === "owner" && <form method="post" action="/organizations">
                    <MemberFields member={m} />
                    <Button type="submit" variant="outline" size="sm" name="action" value={m.role === "member" ? "promote" : "demote"}>
                      {m.role === "member" ? "Make manager" : "Make member"}
                    </Button>
                  </form>}
                  <form method="post" action="/organizations" data-confirm={`Remove ${m.name} from ${g.name}? Access through this organization ends. Personal shares and ownership stay in place.`}>
                    <MemberFields member={m} />
                    <input type="hidden" name="action" value="remove" />
                    <Button type="submit" variant="ghost" size="sm">{actor === m.id ? "Leave organization" : "Remove"}</Button>
                  </form>
                </div>}
            </div>)}
            <p className={muted}>Managers can invite people and remove members. Leaving removes access through this organization. Models you own and separate shares stay in place.</p>
          </div>
        </CardContent>
      </Card>;
    })}
    {confirmed && <Card>
      <CardHeader><CardTitle>Create an organization</CardTitle></CardHeader>
      <CardContent>
        <form method="post" action="/organizations" className="flex flex-wrap items-end gap-2">
          <Field className="min-w-48 flex-1">
            <Label htmlFor="organization-name">Organization name</Label>
            <Input id="organization-name" name="name" required maxLength={80} placeholder="Studio name" />
          </Field>
          <Button type="submit" name="action" value="create">Create organization</Button>
        </form>
      </CardContent>
    </Card>}
    <a href="/models" className="underline">Back to My models</a>
  </>;
}

function MemberFields({ member }: { member: Directory["members"][number] }) {
  return <>
    <input type="hidden" name="team" value={member.team} />
    <input type="hidden" name="person" value={member.id} />
    <input type="hidden" name="since" value={member.since} />
  </>;
}

export function NewModelAudience({ groups }: Pick<Directory, "groups">) {
  if (!groups.length) return null;
  return <Field>
    <Label htmlFor="new-audience">Share with</Label>
    <NativeSelect id="new-audience" name="audience" defaultValue="">
      <option value="">Only me</option>
      {groups.map((g) => <optgroup key={g.id} label={`${g.name} · ${g.owner} · ${count(g)}`}>
        <option value={`view:${g.id}`}>{g.name} · View only</option>
        <option value={`edit:${g.id}`}>{g.name} · Can edit</option>
      </optgroup>)}
    </NativeSelect>
    <p className={muted}>Includes future members. You keep ownership.</p>
  </Field>;
}

export function OrganizationShares({ groups, model, confirmed }: Pick<Directory, "groups"> & { model: string; confirmed: boolean }) {
  return <Card>
    <CardHeader>
      <CardTitle>Share with an organization</CardTitle>
      <CardDescription>Everyone in the organization gets access, including future members. You keep ownership. Removing this access leaves other shares in place.</CardDescription>
    </CardHeader>
    <CardContent className={list}>
      {groups.map((g) => <div className={row} key={g.id}>
        <div>
          <p className="font-semibold [overflow-wrap:anywhere]">{g.name}</p>
          <p className={muted}>{g.owner} · {count(g)} · {g.grant === "edit" ? "Can edit" : g.grant === "view" ? "View only" : "No access"}</p>
        </div>
        <div className={row}>
          {g.role && confirmed && <form className={row} method="post" action={`/models/${model}/organizations`}>
            <input type="hidden" name="team" value={g.id} />
            <input type="hidden" name="previous" value={g.grant ?? ""} />
            <NativeSelect className="w-auto" name="grant" defaultValue={g.grant ?? "view"} aria-label={`Access for ${g.name}`}>
              <option value="view">View only</option><option value="edit">Can edit</option>
            </NativeSelect>
            <Button type="submit">{g.grant ? "Save" : "Share"}</Button>
          </form>}
          {g.grant && <form method="post" action={`/models/${model}/organizations`} data-confirm={`Stop sharing with ${g.name}? Other shares still apply.`}>
            <input type="hidden" name="team" value={g.id} />
            <input type="hidden" name="previous" value={g.grant} />
            <input type="hidden" name="grant" value="remove" />
            <Button type="submit" variant="ghost">Stop sharing</Button>
          </form>}
        </div>
      </div>)}
      <div><Button asChild variant="outline"><a href="/organizations">{groups.length ? "Manage organizations" : "Create an organization"}</a></Button></div>
    </CardContent>
  </Card>;
}
