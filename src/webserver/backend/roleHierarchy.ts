import {
  EMPTY_PERMISSIONS,
  mergePermissionSets,
  resolveAllScopes,
  resolveScope,
  type PermissionSet,
} from './permissions';
import { type Scope } from './scopes';
import { getContextDeps } from './trpc';
import type { IStoreRole, IStoreUser } from './types';

export function getActorHighestOrder(
  actor: IStoreUser,
  actorRoles: IStoreRole[],
  scope: Scope,
  allRolePermissions?: PermissionSet[],
): number {
  let highest = -1;
  for (const role of actorRoles) {
    const perms = role.permissions;
    const resolved = resolveAllScopes(perms, []);
    if (resolved[scope]) {
      highest = Math.max(highest, role.order);
    }
  }
  if (highest < 0) {
    const userPerms = actor.permissions ?? EMPTY_PERMISSIONS;
    if (resolveScope(userPerms, allRolePermissions ?? [], scope))
      return Infinity;
  }
  return highest;
}

/**
 * The parts of a role the hierarchy check reads. Role creation has no stored
 * role to compare against, so only the order it would be created at is
 * required.
 */
export type HierarchyRole = { order: number; name?: string };

export function canManageRole(
  actorOrder: number,
  targetRole: HierarchyRole,
): boolean {
  return actorOrder > targetRole.order;
}

export function actorHasAllPermissions(
  actorEffective: PermissionSet,
  granting: PermissionSet,
): boolean {
  const actorScopes = resolveAllScopes(actorEffective, []);
  const grantingScopes = resolveAllScopes(granting, []);
  for (const [scope, granted] of Object.entries(grantingScopes)) {
    if (granted && !actorScopes[scope as Scope]) return false;
  }
  return true;
}

export function checkPermissionEscalation(
  actor: IStoreUser,
  actorRolePermissions: PermissionSet[],
  proposed: PermissionSet,
): string | null {
  if (actor.isOwner) return null;
  const effective = getActorEffectivePermissions(actor, actorRolePermissions);
  const myScopes = resolveAllScopes(effective, []);
  const grantedScopes = resolveAllScopes(proposed, []);
  for (const [scope, granted] of Object.entries(grantedScopes)) {
    if (granted && !myScopes[scope as Scope])
      return `cannot grant permission you do not have: ${scope}`;
  }
  return null;
}

export function checkPermissionRevocation(
  current: PermissionSet,
  proposed: PermissionSet,
): string | null {
  const currentScopes = resolveAllScopes(current, []);
  const proposedScopes = resolveAllScopes(proposed, []);
  for (const [scope, granted] of Object.entries(currentScopes)) {
    if (granted && !proposedScopes[scope as Scope])
      return `cannot revoke permission: ${scope}`;
  }
  return null;
}

export function getGrantablePermissions(
  actorRoles: IStoreRole[],
  minOrder?: number,
): PermissionSet {
  const qualifying =
    minOrder !== undefined
      ? actorRoles.filter(r => r.order > minOrder)
      : actorRoles;
  if (qualifying.length === 0) return EMPTY_PERMISSIONS;
  return mergePermissionSets(...qualifying.map(r => r.permissions));
}

export function getActorEffectivePermissions(
  user: IStoreUser,
  rolePermissions: PermissionSet[],
): PermissionSet {
  return mergePermissionSets(
    user.permissions ?? EMPTY_PERMISSIONS,
    ...rolePermissions,
  );
}

export function validateHierarchy(
  actor: IStoreUser,
  actorRoles: IStoreRole[],
  targetRole: HierarchyRole,
  requiredScope: Scope,
  allRolePermissions?: PermissionSet[],
): string | null {
  if (actor.isOwner) return null;
  const order = getActorHighestOrder(
    actor,
    actorRoles,
    requiredScope,
    allRolePermissions,
  );
  if (order < 0) return `missing permission: ${requiredScope}`;
  if (!canManageRole(order, targetRole))
    return `cannot manage role "${targetRole.name}" (order ${targetRole.order}) from order ${order}`;
  return null;
}

/**
 * Whether a user may act on another one's account. The actor needs a higher
 * role than the target, and every permission the target has: whoever can set a
 * user's password can sign in as them, and roles don't show what was granted
 * to a user directly.
 */
export async function checkUserHierarchy(
  actor: IStoreUser,
  target: IStoreUser,
): Promise<string | null> {
  if (actor.isOwner) return null;
  if (target.isOwner) return 'cannot modify the owner';
  const { database } = getContextDeps();
  const targetRoles = await database.getUserAssignedRoles(target);
  if (targetRoles.length > 0) {
    const targetMaxOrder = Math.max(...targetRoles.map(r => r.order));
    const actorRoles = await database.getUserAssignedRoles(actor);
    const actorMaxOrder = Math.max(0, ...actorRoles.map(r => r.order));
    if (actorMaxOrder <= targetMaxOrder)
      return 'cannot modify a user with equal or higher role';
  }

  const effective = async (user: IStoreUser) =>
    getActorEffectivePermissions(
      user,
      await database.getUserRolePermissions(user),
    );
  if (!actorHasAllPermissions(await effective(actor), await effective(target)))
    return 'cannot modify a user with permissions you do not have';
  return null;
}

export async function checkRoleHierarchy(
  user: IStoreUser,
  role: HierarchyRole,
  scope: Scope,
): Promise<string | null> {
  if (user.isOwner) return null;
  const { database } = getContextDeps();
  const actorRoles = await database.getUserAssignedRoles(user);
  const rolePerms = await database.getUserRolePermissions(user);
  return validateHierarchy(user, actorRoles, role, scope, rolePerms);
}
