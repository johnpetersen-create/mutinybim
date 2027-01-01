/** @jsxRuntime automatic */
import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Field, Input, Label, NativeSelect, Textarea } from "@permitzip/bim-ui";
import { Check, Minus } from "lucide-react";
import type { Directory, Organization } from "./organizations";
import { assignableRole, can, canAssign, canRemove, capabilities, defaultPolicy, roleOf, version } from "./organization-permissions";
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
      {i.owner} is the primary owner. Members see your name. You get access to models shared with everyone.
    </NoticeRow>
  ))}</>;
}

export function Organizations({ directory, actor, confirmed, mail, inventory = [], recoveries = [] }: {
  recoveries?: readonly import("./company-recovery").CompanyRecovery[];
  inventory?: Awaited<ReturnType<typeof import("./company-access").companyInventory>>;
  directory: Directory; actor: string; confirmed: boolean; mail: boolean;
}) {
  return <>
    <div className="flex flex-col gap-2">
      <h1 className="text-2xl font-semibold">Organizations</h1>
      <p>With one organization, <a className="underline" href="/models#new-model">New model</a> defaults to that company. With several, choose an owner each time. Choose Personal for private work.</p>
    </div>
    <OrganizationInvites inbox={directory.inbox} />
    {!confirmed && <NoticeRow>Confirm your email in <a className="underline" href="/settings">Settings</a> to create an organization, accept invitations or share models.</NoticeRow>}
    {directory.groups.map((g) => {
      const recovery = recoveries.filter(r => r.organization === g.id);
      const models = inventory.filter(m => m.organization === g.id);
      const delegated = directory.delegated.filter((d) => d.team === g.id);
      const pending = directory.pending.filter((i) => i.team === g.id);
      const members = directory.members.filter((m) => m.team === g.id);
      return <Card key={g.id} id={`org-${g.id}`}>
        <CardHeader>
          <CardTitle className="[overflow-wrap:anywhere]">{g.name}</CardTitle>
          <CardDescription>{count(g)} · You’re {g.role === "owner" ? "an owner" : can(g, "admin") ? "an admin" : g.role === "manager" ? "a manager" : "a member"}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-5">
          {g.primaryOwnerId && <OwnerSettings group={g} confirmed={confirmed} />}
          <section className={list}>
            <h2 className="font-semibold">Company models ({models.length})</h2>
            <p className={muted}>Members can edit. Owners and admins manage access. Sharing a personal model with this company does not transfer ownership. Its owner can move it from Share after granting the company edit access.</p>
            {models.map(m => <div className={row} key={m.modelId}>
              <a className="underline [overflow-wrap:anywhere]" href={`/m/${m.modelId}`}>{m.name}</a>
              <Button asChild variant="outline" size="sm"><a href={`/models/${m.modelId}/share`}>{m.canManage ? "Manage access" : "Share"}</a></Button>
            </div>)}
          </section>
          {recovery.length > 0 && <section className={list}>
            <h2 className="font-semibold">Company recovery ({recovery.length})</h2>
            <p className={muted}>{g.ownerRecovery
              ? "Eligible owners can bring legacy projects into the company directly. Open a project to check its history and record the reason."
              : "Two owners can confirm company ownership of eligible legacy projects shared for editing at creation."}</p>
            {recovery.map(r => <div className={row} key={r.modelId}>
              <span className="[overflow-wrap:anywhere]">{r.name} · {r.state}</span>
              <Button asChild variant="outline" size="sm"><a href={`/models/${r.modelId}/share#recovery`}>
                {r.canRecover ? "Recover project" : r.canDecide ? "Review recovery" : r.canRequest ? "Start recovery" : "View recovery"}
              </a></Button>
            </div>)}
          </section>}
          {can(g, "admin") && <Button asChild variant="outline" size="sm"><a href={`/meet/settings?team=${g.id}`}>Meeting defaults and branding</a></Button>}
          {g.policy !== undefined && <RoleSettings group={g} confirmed={confirmed} hybrid={members.some(legacyPublisher)} />}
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
            {members.map((m) => <div key={m.id} className={memberRow}>
              <span className="pt-1 [overflow-wrap:anywhere]">{m.name}{actor === m.id && " (you)"}{" "}
                <Badge variant="secondary">{g.primaryOwnerId === m.id ? "Primary owner" : roleOf(m)}</Badge>
                {legacyPublisher(m) && <span className={muted}> · Can also publish showcases as a manager</span>}
                {m.rights.map((right) => right !== "admin" && <span key={right} className={muted}> · {capabilities[right]}</span>)}
              </span>
              {m.role !== "owner" && (actor === m.id || canRemove(g, m) || (confirmed && canAssign(g, m))) &&
                <div className={memberRow}>
                  {confirmed && actor !== m.id && canAssign(g, m) && (g.delegation !== undefined
                    ? <Permissions member={m} owner={g.role === "owner"} />
                    : <form method="post" action="/organizations">
                      <MemberFields member={m} />
                      <Button type="submit" variant="outline" size="sm" name="action" value={m.role === "member" ? "promote" : "demote"}>
                        {m.role === "member" ? "Make manager" : "Make member"}
                      </Button>
                    </form>)}
                  {(actor === m.id || canRemove(g, m)) && <form method="post" action="/organizations" data-confirm={`Remove ${m.name} from ${g.name}? Access through this organization ends. Personal shares and ownership stay in place.`}>
                    <MemberFields member={m} />
                    <input type="hidden" name="action" value="remove" />
                    <Button type="submit" variant="ghost" size="sm">{actor === m.id ? "Leave organization" : "Remove"}</Button>
                  </form>}
                </div>}
            </div>)}
            {g.policy === undefined && <p className={muted}>Managers invite people and remove ordinary members. {g.delegation !== undefined &&
              "Admins can also assign individual permissions and manage delegated shares. Only owners can appoint or remove admins."}</p>}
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

type Member = Directory["members"][number];
const roles = assignableRole.options;
const names = { owner: "Owner", admin: "Admin", manager: "Manager", member: "Member" };
const extras = ["invite", "remove", "share"] as const;

const explanations = {
  invite: "Losing this permission cancels pending invitations sent by that person.",
  remove: "Only owners can remove admins. Only owners or admins can remove managers or people with extra permissions.",
  share: "Change or stop access to models whose owners delegated sharing.",
  publish: "Publish models you own and have shared with this company. Turning this off hides existing company showcases. Restoring it can make them public again.",
  covers: "Change the cover image on publicly listed company showcases, even with view-only access to the shared model. This does not grant editing, publishing or withdrawal rights.",
};

function legacyPublisher(member: Member) {
  return member.policy === null && member.role === "manager" && roleOf(member) === "admin";
}

function OwnerSettings({ group: g, confirmed }: { group: Organization; confirmed: boolean }) {
  const editable = confirmed && g.role === "owner" && g.settingsVersion && g.owners?.some(o => o.id === g.primaryOwnerId);
  return <section className={list} aria-labelledby={`owners-${g.id}`}>
    <div className={row}>
      <h2 id={`owners-${g.id}`} className="font-semibold">Organization owners</h2>
      {editable && <Badge variant="outline">{g.ownerRecovery ? "Direct recovery enabled" : "Two-owner recovery"}</Badge>}
    </div>
    <p className={muted}><bdi>{g.primaryOwner}</bdi> is the primary owner shown on invitations.
      All owners have the same organization permissions. Changing the primary owner keeps projects and storage in place.</p>
    {editable && <form method="post" action="/organizations" className={list}
      data-confirm={`Update owner settings for ${g.name}? The recovery policy applies to every eligible owner. This does not transfer any project.`}>
      <input type="hidden" name="action" value="ownerSettings" />
      <input type="hidden" name="organization" value={g.id} />
      <input type="hidden" name="previousVersion" value={g.settingsVersion ?? ""} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field>
          <Label htmlFor={`primary-${g.id}`}>Primary owner</Label>
          <NativeSelect id={`primary-${g.id}`} name="primaryOwnerId" defaultValue={g.primaryOwnerId ?? undefined} data-confirm-label="Primary owner">
            {g.owners?.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
          </NativeSelect>
        </Field>
        {g.ownerRecoveryAvailable ? <Field>
          <Label htmlFor={`policy-${g.id}`}>Legacy project recovery</Label>
          <NativeSelect id={`policy-${g.id}`} name="ownerRecovery" defaultValue={String(!!g.ownerRecovery)} data-confirm-label="Recovery">
            <option value="false">Require two owners</option>
            <option value="true">Allow one eligible owner</option>
          </NativeSelect>
        </Field> : <input type="hidden" name="ownerRecovery" value="false" />}
      </div>
      {g.ownerRecoveryAvailable && <p className={muted}>Direct recovery lets one owner transfer qualifying company work with a recorded reason.
        Private projects and later shares remain excluded.</p>}
      <div><Button variant="outline" size="sm" type="submit">Save owner settings</Button></div>
    </form>}
  </section>;
}

function RoleSettings({ group, confirmed, hybrid }: { group: Organization; confirmed: boolean; hybrid: boolean }) {
  const editable = group.role === "owner" && confirmed;
  const policy = group.policy ?? defaultPolicy;
  const columns = ["owner", ...roles] as const;
  const rows = Object.keys(capabilities) as (keyof typeof capabilities)[];
  const content = <>
    <div className={row}>
      <h3 className="font-semibold">Roles and permissions</h3>
      {!editable && <Badge variant="secondary">{group.role === "owner" ? "Confirm your email to edit" : "Only owners can edit"}</Badge>}
    </div>
    <div className="overflow-hidden rounded-(--mutiny-radius) border border-(--mutiny-border)">
      <table aria-label={`Permissions by role in ${group.name}`} className="w-full text-sm">
        <thead className="hidden bg-(--mutiny-subtle) sm:table-header-group">
          <tr>
            <th scope="col" className="px-3 py-2 text-left font-medium">Permission</th>
            {columns.map((role) => <th key={role} scope="col" className="w-20 px-1 py-2 font-medium">{names[role]}</th>)}
          </tr>
        </thead>
        <tbody>{rows.map((task) => (
          <tr key={task} className="grid grid-cols-4 border-(--mutiny-border) not-first:border-t sm:table-row">
            <th scope="row" className="col-span-4 bg-(--mutiny-subtle) px-3 py-2 text-left font-medium sm:bg-transparent">
              {capabilities[task]}
              <span className="mt-0.5 block text-xs font-normal text-(--mutiny-muted)">{explanations[task]}</span>
            </th>
            {columns.map((role) => {
              const enabled = role === "owner" || policy[role].includes(task);
              const label = names[role] + " · " + capabilities[task];
              return <td key={role}>
                <Label className="flex min-h-11 flex-col items-center justify-center gap-1 py-2 text-xs">
                  <span className="sm:hidden">{names[role]}</span>
                  {editable && role !== "owner"
                    ? <input type="checkbox" aria-label={label} name={role} value={task} defaultChecked={enabled}
                        className="size-4 cursor-pointer accent-(--mutiny-selection)" />
                    : <>
                      {enabled ? <Check className="size-4" aria-hidden /> : <Minus className="size-4 text-(--mutiny-muted)" aria-hidden />}
                      <span className="sr-only">{enabled ? "Allowed" : "Off"}</span>
                    </>}
                </Label>
              </td>;
            })}
          </tr>
        ))}</tbody>
      </table>
    </div>
    <p className={muted}>Only owners can edit this table and appoint admins. All members can add new library items. Owners and admins can update existing items, assign other roles and grant extra permissions. Individual grants stay in place when roles change here.</p>
    {hybrid && <NoticeRow>Some admins can also publish as managers. Saving these settings replaces that exception. Check “Publish” for admins to keep their showcases visible.</NoticeRow>}
  </>;
  if (!editable) return <div className={list}>{content}</div>;
  return <form method="post" action="/organizations" className={list} aria-label={`Roles and permissions for ${group.name}`}
    data-confirm={`Apply these permissions to everyone in ${group.name}, including future members? Existing showcases and invitations may be affected.`}>
    <input type="hidden" name="action" value="roles" />
    <input type="hidden" name="team" value={group.id} />
    <input type="hidden" name="previous" value={JSON.stringify(group.policy)} />
    {roles.map((role) => <input key={role} type="hidden" name="includedRole" value={role} />)}
    {rows.map((task) => <input key={task} type="hidden" name="includedCapability" value={task} />)}
    {content}
    <div><Button type="submit">Save role permissions</Button></div>
  </form>;
}

function Permissions({ member, owner }: { member: Member; owner: boolean }) {
  const admin = can(member, "admin");
  const modern = member.policy !== undefined;
  const fields = <>
    <MemberFields member={member} />
    {modern && <input type="hidden" name="policy" value={JSON.stringify(member.policy)} />}
    <input type="hidden" name="previous" value={version(member)} />
  </>;
  return <details className="min-w-0 max-w-xs text-sm [overflow-wrap:anywhere]">
    <summary className="cursor-pointer py-1 underline" aria-label={`Permissions for ${member.name}`}>Permissions</summary>
    <div className="flex flex-col gap-3 py-3">
      {modern && <form className={list} method="post" action="/organizations"
        data-confirm={`Apply this role to ${member.name}? This clears individual permissions and may affect invitations and published showcases.`}>
        {fields}
        <input type="hidden" name="action" value="assignRole" />
        <Label>Role for {member.name}
          <NativeSelect name="role" defaultValue={roleOf(member) ?? "member"} data-confirm-label="Role">
            {roles.map((role) => (role !== "admin" || owner) && <option value={role} key={role}>{names[role]}</option>)}
          </NativeSelect>
        </Label>
        <Button size="sm" type="submit">Apply role</Button>
      </form>}
      {!admin && (!modern || member.role === "member") && <form className={list} method="post" action="/organizations">
        {fields}
        <input type="hidden" name="action" value="permissions" />
        {modern && <p className={muted}>Extra permissions for {member.name} stay in place until you remove them or apply a role.</p>}
        {extras.map((key) =>
          <Label key={key} className="flex items-start gap-2">
            <input type="checkbox" name="permission" value={key} className="mt-1 accent-(--mutiny-selection)"
              defaultChecked={modern ? member.rights.includes(key) : can(member, key)} />
            {capabilities[key]}
          </Label>)}
        {can(member, "invite") && <p className={muted}>Losing invitation access cancels this person’s pending invitations.</p>}
        <Button size="sm" type="submit" variant="outline">{modern ? "Save extra permissions" : "Save permissions"}</Button>
      </form>}
      {!modern && owner && <form method="post" action="/organizations" data-confirm={admin
        ? `Return ${member.name} to ordinary membership and cancel their pending invitations?`
        : `Allow ${member.name} to manage members, assign permissions and manage delegated shares?`}>
        {fields}
        <input type="hidden" name="action" value="permissions" />
        {!admin && <input type="hidden" name="permission" value="admin" />}
        <Button type="submit" variant="outline" size="sm">{admin ? "Return to member" : "Make admin"}</Button>
      </form>}
    </div>
  </details>;
}

function MemberFields({ member }: { member: Member }) {
  return <>
    <input type="hidden" name="team" value={member.team} />
    <input type="hidden" name="person" value={member.id} />
    <input type="hidden" name="since" value={member.since} />
  </>;
}

export function NewModelAudience({ groups }: Pick<Directory, "groups">) {
  const choices = groups.filter(g => g.role);
  if (!choices.length) return <input type="hidden" name="audience" value="" />;
  const single = choices.length === 1 ? choices[0] : undefined;
  return <Field>
    <Label htmlFor="new-audience">Model owner</Label>
    <NativeSelect id="new-audience" name="audience" defaultValue={single ? `company:${single.id}` : "choose"} required>
      {!single && <option disabled value="choose">Choose a company or personal account</option>}
      {choices.map(g => <option key={g.id} value={`company:${g.id}`}>{g.name} · Company</option>)}
      <option value="personal">Personal · Only me</option>
    </NativeSelect>
    <p className={muted}>Company members can edit. Company owners and admins control sharing.</p>
  </Field>;
}

export function OrganizationShares({ groups, model, confirmed }: Pick<Directory, "groups"> & { model: string; confirmed: boolean }) {
  return <Card>
    <CardHeader>
      <CardTitle>Share with an organization</CardTitle>
      <CardDescription>Everyone in the organization gets access, including future members. You keep ownership. Other shares stay in place. Delegating lets people with sharing permission change this access.</CardDescription>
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
              `Let people with sharing permission in ${g.name} grant everyone edit access, limit access to viewing or stop this share?`}>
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
