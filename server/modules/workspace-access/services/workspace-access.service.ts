import { projectsDb, sessionsDb } from '@/modules/database/index.js';
import type { ProjectRepositoryRow } from '@/shared/types.js';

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
type SessionLocation = { project_id: string | null; project_path: string | null };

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

/** Used by the websocket module before a chat frame touches a session, and for broadcasts. */
export function canViewSession(userId: number, session: SessionLocation): boolean {
  const project = projectsDb.getProjectForSession(session);
  return !project || canViewProject(userId, project);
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
