import { projectsDb, sessionSharesDb, sessionsDb, userDb } from '@/modules/database/index.js';
import type { ProjectRepositoryRow } from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

/**
 * Phase 1 access rule of Workspace: a project is visible to a user when it is
 * common or the user owns it, and a session is visible when its project is.
 * Sharing a single session (1.3) will be the explicit exception on top.
 *
 * Every check that answers "may this user see X" goes through here, so the
 * rule lives in one place; the SQL form of the same rule for listings is
 * `PROJECT_VISIBLE_TO_VIEWER_SQL` in the database module.
 */

type ProjectAccessFields = Pick<ProjectRepositoryRow, 'visibility' | 'owner_user_id'>;
type SessionLocation = { session_id: string; project_id: string | null; project_path: string | null };

/**
 * Used by the projects module to filter and to guard project actions, and by
 * broadcasts. A connection whose user is unknown (null) sees common projects only.
 */
export function canViewProject(userId: number | null, project: ProjectAccessFields): boolean {
  return project.visibility !== 'private' || (userId !== null && project.owner_user_id === userId);
}

/** Only the owner changes who sees a project; an ownerless project stays common. */
export function canChangeProjectVisibility(userId: number, project: ProjectAccessFields): boolean {
  return project.owner_user_id !== null && project.owner_user_id === userId;
}

/**
 * Whether the user may see (and work in) a session: through its project, or
 * because it was shared with them (1.3). Used by the guard, the websocket
 * module before a chat frame touches a session, and the providers module's
 * running list and search.
 */
export function canViewSession(userId: number, session: SessionLocation): boolean {
  const project = projectsDb.getProjectForSession(session);
  return !project || canViewProject(userId, project) || sessionSharesDb.isSharedWith(session.session_id, userId);
}

/**
 * Who may share a session or stop sharing it: whoever sees its project. For a
 * private project that is the owner; a common project's chats are already
 * visible to everyone, so sharing one changes nothing but is not refused.
 */
function canManageSessionShares(userId: number, session: SessionLocation): boolean {
  const project = projectsDb.getProjectForSession(session);
  return !project || canViewProject(userId, project);
}

/** The share dialog's view: every other active user, and whether the chat is shared with each. */
export type SessionSharesView = {
  sessionId: string;
  /** False for a user who only has the chat through a share: they see who else has it, but cannot change it. */
  canManage: boolean;
  /** True when the chat's project is common: everyone already sees it. */
  visibleToEveryone: boolean;
  users: Array<{ userId: number; username: string; shared: boolean }>;
};

function requireSessionFor(userId: number, sessionId: string) {
  const session = sessionsDb.getSessionById(sessionId);
  if (!session || !canViewSession(userId, session)) {
    throw new AppError(`Session "${sessionId}" was not found.`, { code: 'SESSION_NOT_FOUND', statusCode: 404 });
  }
  return session;
}

/** Used by the workspace-access routes for the share dialog. */
export function getSessionShares(userId: number, sessionId: string): SessionSharesView {
  const session = requireSessionFor(userId, sessionId);
  const project = projectsDb.getProjectForSession(session);
  const sharedWith = new Set(sessionSharesDb.listForSession(sessionId).map((share) => share.user_id));
  return {
    sessionId,
    canManage: canManageSessionShares(userId, session),
    visibleToEveryone: !project || project.visibility !== 'private',
    users: userDb.listActiveUsers()
      .filter((user) => user.id !== userId && user.id !== project?.owner_user_id)
      .map((user) => ({ userId: user.id, username: user.username, shared: sharedWith.has(user.id) })),
  };
}

/** Used by the workspace-access routes: share a chat with one user, or stop. */
export function setSessionShared(userId: number, sessionId: string, targetUserId: number, shared: boolean): SessionSharesView {
  const session = requireSessionFor(userId, sessionId);
  if (!canManageSessionShares(userId, session)) {
    throw new AppError('Only someone who sees the whole project can share its chats', {
      code: 'SESSION_SHARE_FORBIDDEN',
      statusCode: 403,
    });
  }
  if (!userDb.getUserById(targetUserId)) {
    throw new AppError(`User "${targetUserId}" was not found.`, { code: 'USER_NOT_FOUND', statusCode: 404 });
  }

  if (shared) {
    sessionSharesDb.share(sessionId, targetUserId, userId);
  } else {
    sessionSharesDb.unshare(sessionId, targetUserId);
  }
  return getSessionShares(userId, sessionId);
}

/** The project a session id belongs to, for broadcast filtering; null when it has none. */
export function findProjectOfSessionId(sessionId: string): ProjectRepositoryRow | null {
  const session = sessionsDb.getSessionById(sessionId) ?? sessionsDb.getSessionByProviderSessionId(sessionId);
  return session ? projectsDb.getProjectForSession(session) : null;
}

export type HiddenResource = { kind: 'project' | 'session'; id: string };

/**
 * Of the given ids, returns the first that names a project or session the
 * user may not see, or null. Ids that name nothing are ignored: the route
 * answers for those itself (usually 404 too).
 */
export function findHiddenResource(userId: number, ids: Iterable<string>): HiddenResource | null {
  for (const id of ids) {
    const project = projectsDb.getProjectById(id);
    if (project) {
      if (!canViewProject(userId, project)) {
        return { kind: 'project', id };
      }
      continue;
    }

    const session = sessionsDb.getSessionById(id) ?? sessionsDb.getSessionByProviderSessionId(id);
    if (session && !canViewSession(userId, session)) {
      return { kind: 'session', id };
    }
  }
  return null;
}
