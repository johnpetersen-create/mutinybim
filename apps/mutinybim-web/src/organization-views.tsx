/** @jsxRuntime automatic */
import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Field, Input, Label, NativeSelect, Textarea } from "@permitzip/bim-ui";
import type { Directory, Organization } from "./organizations";
import { can, canAssign, canRemove, capabilities, version } from "./organization-permissions";
import { NoticeRow } from "./ui";

const row = "flex flex-wrap items-center justify-between gap-2";
const memberRow = "flex flex-wrap items-start justify-between gap-2";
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
      const delegated = directory.delegated.filter((d) => d.team === g.id);
      const pending = directory.pending.filter((i) => i.team === g.id);
      return <Card key={g.id} id={`org-${g.id}`}>
        <CardHeader>
          <CardTitle className="[overflow-wrap:anywhere]">{g.name}</CardTitle>
          <CardDescription>{count(g)} · You’re {g.role === "owner" ? "the owner" : can(g, "admin") ? "an admin" : g.role === "manager" ? "a manager" : "a member"}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-5">
          {can(g, "invite") && confirmed && <form method="post" action="/organizations" className={list}>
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
            {directory.members.filter((m) => m.team === g.id).map((m) => <div key={m.id} className={memberRow}>
              <span className="pt-1 [overflow-wrap:anywhere]">{m.name}{actor === m.id && " (you)"}{" "}
                <Badge variant="secondary">{m.rights.includes("admin") ? "admin" : m.role}</Badge>
                {m.rights.map((right) => right !== "admin" && <span key={right} className={muted}> · {capabilities[right]}</span>)}
              </span>
              {m.role !== "owner" && (actor === m.id || canRemove(g, m)) &&
                <div className={memberRow}>
                  {confirmed && actor !== m.id && canAssign(g, m) && (g.delegation !== undefined
                    ? <Permissions member={m} owner={g.role === "owner"} />
                    : <form method="post" action="/organizations">
                      <MemberFields member={m} />
                      <Button type="submit" variant="outline" size="sm" name="action" value={m.role === "member" ? "promote" : "demote"}>
                        {m.role === "member" ? "Make manager" : "Make member"}
                      </Button>
                    </form>)}
                  <form method="post" action="/organizations" data-confirm={`Remove ${m.name} from ${g.name}? Access through this organization ends. Personal shares and ownership stay in place.`}>
                    <MemberFields member={m} />
                    <input type="hidden" name="action" value="remove" />
                    <Button type="submit" variant="ghost" size="sm">{actor === m.id ? "Leave organization" : "Remove"}</Button>
                  </form>
                </div>}
            </div>)}
            <p className={muted}>Managers invite people and remove ordinary members. {g.delegation !== undefined &&
              "Admins can also assign individual permissions and manage delegated shares. Only the owner can appoint or remove admins."}</p>
            <p className={muted}>Leaving ends your access through this organization. You keep your models and personal shares.</p>
          </div>
          {delegated.length > 0 && <div className={list}>
            <h2 className="font-semibold">Delegated model shares</h2>
            <p className={muted}>Changes apply to every current and future member. Stopping a share also ends delegation.</p>
            {delegated.map((d) => <form key={d.model} method="post" action="/organizations" className={row}
              data-confirm={`Change access to ${d.name} for everyone in ${g.name}? Stopping the share ends delegation.`}>
              <div className="[overflow-wrap:anywhere]">{d.name} <span className={muted}>· {d.owner} · {d.grant === "edit" ? "Can edit" : "View only"}</span></div>
              <input type="hidden" name="action" value="manageShare" />
              <input type="hidden" name="team" value={d.team} />
              <input type="hidden" name="model" value={d.model} />
              <input type="hidden" name="id" value={d.id} />
              <input type="hidden" name="previous" value={d.grant} />
              {confirmed && <div className={row}>
                <Button type="submit" name="grant" value={d.grant === "edit" ? "view" : "edit"} size="sm" variant="outline">
                  {d.grant === "edit" ? "Switch to view only" : "Allow editing"}
                </Button>
                <Button type="submit" name="grant" value="remove" size="sm" variant="ghost">Stop sharing</Button>
              </div>}
            </form>)}
          </div>}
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

function Permissions({ member, owner }: { member: Directory["members"][number]; owner: boolean }) {
  const admin = can(member, "admin");
  const fields = <>
    <MemberFields member={member} />
    <input type="hidden" name="action" value="permissions" />
    <input type="hidden" name="previous" value={version(member)} />
  </>;
  return <details className="max-w-xs text-sm">
    <summary className="cursor-pointer py-1 underline" aria-label={`Permissions for ${member.name}`}>Permissions</summary>
    <div className="flex flex-col gap-3 py-3">
      {!admin && <form className={list} method="post" action="/organizations">
        {fields}
        {Object.entries(capabilities).map(([key, label]) =>
          <label key={key} className="flex items-start gap-2">
            <input type="checkbox" name="permission" value={key} className="mt-1 accent-(--mutiny-selection)"
              defaultChecked={can(member, key as keyof typeof capabilities)} />
            {label}
          </label>)}
        {can(member, "invite") && <p className={muted}>Removing invitation rights cancels this person’s pending invitations.</p>}
        <Button size="sm" type="submit">Save permissions</Button>
      </form>}
      {owner && <form method="post" action="/organizations" data-confirm={admin
        ? `Return ${member.name} to ordinary membership and cancel their pending invitations?`
        : `Allow ${member.name} to manage members, assign permissions and manage delegated shares?`}>
        {fields}
        {!admin && <input type="hidden" name="permission" value="admin" />}
        <Button type="submit" variant="outline" size="sm">{admin ? "Return to member" : "Make admin"}</Button>
      </form>}
    </div>
  </details>;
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
      <CardDescription>Everyone in the organization gets access, including future members. You keep ownership. Other shares stay in place. After sharing, you can delegate changes to this organization’s owner, admins and sharing delegates.</CardDescription>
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
          {g.grant && g.role && g.delegation !== undefined && (g.delegation || confirmed) && <form method="post" action={`/models/${model}/organizations`}
            data-confirm={g.delegation ? "End delegation? Current access stays in place." :
              `Let the owner, admins and sharing delegates of ${g.name} grant everyone edit access, limit access to viewing or stop this share?`}>
            <input type="hidden" name="team" value={g.id} />
            <input type="hidden" name="previous" value={g.grant} />
            <input type="hidden" name="id" value={g.delegation ?? ""} />
            <Button type="submit" variant="outline" name="action" value={g.delegation ? "revoke" : "delegate"}>
              {g.delegation ? "Revoke delegation" : "Delegate sharing"}
            </Button>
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
