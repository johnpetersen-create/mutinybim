import { z } from "zod";

// Publishing and managing public covers are separate role permissions.
// Neither can be conferred by a combination of per-person grants.
export const capabilities = {
  invite: "Invite people and cancel invitations",
  remove: "Remove members",
  share: "Manage delegated model shares",
  publish: "Publish showcases for the organization",
  covers: "Manage covers for published company showcases",
} as const;
export const assignableRole = z.enum(["admin", "manager", "member"]);
const tasks = z.array(z.enum(["invite", "remove", "share", "publish", "covers"])).refine(items => new Set(items).size === items.length);
export const rolePolicy = z.strictObject({ admin: tasks, manager: tasks, member: tasks });
export type RolePolicy = z.infer<typeof rolePolicy>;
export const defaultPolicy: RolePolicy = {
  admin: ["invite", "remove", "share"], manager: ["invite", "remove", "publish"], member: [],
};
export const permissions = z.array(z.enum(["admin", "invite", "remove", "share"])).refine((items) =>
  new Set(items).size === items.length && (!items.includes("admin") || items.length === 1));
export const authority = z.object({
  role: z.enum(["owner", "manager", "member"]).nullable(),
  rights: z.string().transform((s) => s ? s.split(",") : []).pipe(permissions).default([]),
  // Undefined on a pre-migration server. Null uses the historical defaults.
  policy: rolePolicy.nullable().optional(),
});
type Authority = z.infer<typeof authority>;
export function roleOf(actor: Authority) {
  if (!actor.role || actor.role === "owner") return actor.role;
  return actor.rights.includes("admin") ? "admin" : actor.role;
}
export function can(actor: Authority, task: keyof typeof capabilities | "admin"): boolean {
  const role = roleOf(actor);
  if (!role) return false;
  if (role === "owner") return true;
  if (task === "admin") return role === "admin";
  if (task === "covers") return actor.policy?.[role].includes(task) ?? false;
  if (task !== "publish" && actor.rights.includes(task)) return true;
  // A pre-existing manager with a separate admin grant keeps publishing
  // until the owner explicitly chooses a policy for the organization.
  if (!actor.policy && task === "publish") return actor.role === "manager";
  return (actor.policy ?? defaultPolicy)[role].includes(task);
}
export function canAssign(actor: Authority, target: Authority): boolean {
  return !!target.role && target.role !== "owner" && (actor.role === "owner" || (can(actor, "admin") && !can(target, "admin")));
}
export function canRemove(actor: Authority, target: Authority): boolean {
  return can(actor, "remove") && (canAssign(actor, target) || (target.role === "member" && !target.rights.length));
}
export function version(member: Authority): string {
  return member.role + ":" + member.rights.join(",");
}
