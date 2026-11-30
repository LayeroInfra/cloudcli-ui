import { randomUUID } from 'node:crypto';
import path from 'node:path';

import { getConnection } from '@/modules/database/connection.js';
import type { CreateProjectPathResult, ProjectRepositoryRow, ProjectVisibility } from '@/shared/types.js';
import { normalizeProjectPath } from '@/shared/utils.js';

function normalizeProjectDisplayName(projectPath: string, customProjectName: string | null): string {
    const trimmedCustomName = typeof customProjectName === 'string' ? customProjectName.trim() : '';
    if (trimmedCustomName.length > 0) {
        return trimmedCustomName;
    }

    const directoryName = path.basename(projectPath);
    return directoryName || projectPath;
}

const PROJECT_COLUMNS = 'project_id, project_path, custom_project_name, isStarred, isArchived, visibility, owner_user_id';

/**
 * SQL condition: the `projects` row (aliased `projects`, possibly NULL from a
 * LEFT JOIN) is visible to the user bound as its single parameter. A session
 * without a project stays visible. Used by the projects and sessions
 * repositories for every per-user listing.
 */
export const PROJECT_VISIBLE_TO_VIEWER_SQL =
    "(projects.project_id IS NULL OR projects.visibility <> 'private' OR projects.owner_user_id = ?)";

/**
 * SQL condition: the `sessions` row (joined to its `projects` row) is visible
 * to the user bound as BOTH of its two parameters — through its project, or
 * because the session was shared with them (phase 1.3). Used by the session
 * listings (recent, archived, pinned).
 */
export const SESSION_VISIBLE_TO_VIEWER_SQL = `(${PROJECT_VISIBLE_TO_VIEWER_SQL} OR EXISTS (
    SELECT 1 FROM session_shares WHERE session_shares.session_id = sessions.session_id AND session_shares.user_id = ?
))`;

/**
 * Picks the home project of a path: the earliest registered active project,
 * or, when every project of the path is archived, the earliest archived one.
 * Several projects can share a path; this is the one that owns sessions
 * found on disk without a project of their own.
 */
const HOME_PROJECT_SQL = `
    SELECT ${PROJECT_COLUMNS}
    FROM projects
    WHERE project_path = ?
    ORDER BY isArchived ASC, rowid ASC
    LIMIT 1
`;

export const projectsDb = {
    /**
     * Makes sure a path has a home project and returns it.
     *
     * Used wherever the app learns about a directory without being told which
     * project it belongs to: sessions indexed from disk, external agent runs.
     * It never adds a second project to a path — `createProject` does that.
     * An active project wins (`active_conflict`); a path whose projects are all
     * archived gets its home project back (`reactivated_archived`).
     */
    createProjectPath(projectPath: string, customProjectName: string | null = null): CreateProjectPathResult {
        const db = getConnection();
        const normalizedProjectPath = normalizeProjectPath(projectPath);
        const home = db.prepare(HOME_PROJECT_SQL).get(normalizedProjectPath) as ProjectRepositoryRow | undefined;

        if (home && !home.isArchived) {
            return { outcome: 'active_conflict', project: home };
        }

        if (home) {
            db.prepare('UPDATE projects SET isArchived = 0 WHERE project_id = ?').run(home.project_id);
            return { outcome: 'reactivated_archived', project: { ...home, isArchived: 0 } };
        }

        return { outcome: 'created', project: projectsDb.createProject(normalizedProjectPath, customProjectName) };
    },

    /**
     * Inserts a new project for a path, whether or not the path already has
     * projects. Used by the projects module when a person adds a project: two
     * projects over one directory keep separate names and chat lists.
     */
    createProject(
        projectPath: string,
        customProjectName: string | null = null,
        options: { ownerUserId?: number | null; visibility?: ProjectVisibility } = {},
    ): ProjectRepositoryRow {
        const db = getConnection();
        const normalizedProjectPath = normalizeProjectPath(projectPath);
        const ownerUserId = options.ownerUserId ?? null;
        // Only an owned project can be private: nobody could ever see an ownerless private one.
        const visibility: ProjectVisibility = options.visibility === 'private' && ownerUserId !== null ? 'private' : 'common';
        return db.prepare(`
            INSERT INTO projects (project_id, project_path, custom_project_name, isStarred, isArchived, visibility, owner_user_id)
            VALUES (?, ?, ?, 0, 0, ?, ?)
            RETURNING ${PROJECT_COLUMNS}
        `).get(
            randomUUID(),
            normalizedProjectPath,
            normalizeProjectDisplayName(normalizedProjectPath, customProjectName),
            visibility,
            ownerUserId,
        ) as ProjectRepositoryRow;
    },

    /** Sets a project's visibility. The projects module checks ownership before calling it. */
    updateProjectVisibilityById(projectId: string, visibility: ProjectVisibility): void {
        getConnection().prepare('UPDATE projects SET visibility = ? WHERE project_id = ?').run(visibility, projectId);
    },

    /** The home project of a path (see `HOME_PROJECT_SQL`), or null when the path has none. */
    getProjectPath(projectPath: string): ProjectRepositoryRow | null {
        const db = getConnection();
        const row = db.prepare(HOME_PROJECT_SQL).get(normalizeProjectPath(projectPath)) as ProjectRepositoryRow | undefined;
        return row ?? null;
    },

    /**
     * The project a session belongs to: its own `project_id`, or, for a row
     * that has none, the home project of its path. Used by the providers and
     * websocket modules wherever a session is shown with its project, so a
     * chat is always reported under the project that lists it.
     */
    getProjectForSession(session: { project_id?: string | null; project_path: string | null }): ProjectRepositoryRow | null {
        if (session.project_id) {
            const own = projectsDb.getProjectById(session.project_id);
            if (own) {
                return own;
            }
        }
        return session.project_path?.trim() ? projectsDb.getProjectPath(session.project_path) : null;
    },

    getProjectById(projectId: string): ProjectRepositoryRow | null {
        const db = getConnection();
        const row = db.prepare(`
            SELECT ${PROJECT_COLUMNS}
            FROM projects
            WHERE project_id = ?
        `).get(projectId) as ProjectRepositoryRow | undefined;

        return row ?? null;
    },

    /**
     * Resolve the absolute project directory from a database project_id.
     *
     * This is the canonical lookup used after the projectName → projectId migration:
     * API routes receive the DB-assigned `projectId` and must resolve the real folder
     * path through this helper before touching the filesystem. Returns `null` when the
     * project row does not exist so callers can respond with a 404.
     */
    getProjectPathById(projectId: string): string | null {
        const db = getConnection();
        const row = db.prepare(`
            SELECT project_path
            FROM projects
            WHERE project_id = ?
        `).get(projectId) as Pick<ProjectRepositoryRow, 'project_path'> | undefined;

        return row?.project_path ?? null;
    },

    /**
     * Active projects. With `viewerUserId`, only those that user may see;
     * without it every project (internal callers and tests).
     */
    getProjectPaths(viewerUserId?: number): ProjectRepositoryRow[] {
        const db = getConnection();
        const filtered = viewerUserId !== undefined;
        return db.prepare(`
            SELECT ${PROJECT_COLUMNS}
            FROM projects
            WHERE isArchived = 0 ${filtered ? `AND ${PROJECT_VISIBLE_TO_VIEWER_SQL}` : ''}
            ORDER BY rowid
        `).all(...(filtered ? [viewerUserId] : [])) as ProjectRepositoryRow[];
    },

    /**
     * Archived rows are queried separately so archive-focused UIs can present
     * hidden workspaces without reintroducing them into the active sidebar list.
     */
    getArchivedProjectPaths(viewerUserId?: number): ProjectRepositoryRow[] {
        const db = getConnection();
        const filtered = viewerUserId !== undefined;
        return db.prepare(`
            SELECT ${PROJECT_COLUMNS}
            FROM projects
            WHERE isArchived = 1 ${filtered ? `AND ${PROJECT_VISIBLE_TO_VIEWER_SQL}` : ''}
            ORDER BY rowid
        `).all(...(filtered ? [viewerUserId] : [])) as ProjectRepositoryRow[];
    },

    /** Renames the home project of a path, registering one if the path has none. Test setup uses it. */
    updateCustomProjectName(projectPath: string, customProjectName: string | null): void {
        const project = projectsDb.createProjectPath(projectPath).project;
        if (project) {
            projectsDb.updateCustomProjectNameById(project.project_id, customProjectName);
        }
    },

    updateCustomProjectNameById(projectId: string, customProjectName: string | null): void {
        const db = getConnection();
        db.prepare(`
            UPDATE projects
            SET custom_project_name = ?
            WHERE project_id = ?
        `).run(customProjectName, projectId);
    },

    updateProjectIsStarredById(projectId: string, isStarred: boolean): void {
        const db = getConnection();
        db.prepare(`
            UPDATE projects
            SET isStarred = ?
            WHERE project_id = ?
        `).run(isStarred ? 1 : 0, projectId);
    },

    updateProjectIsArchived(projectPath: string, isArchived: boolean): void {
        const db = getConnection();
        const normalizedProjectPath = normalizeProjectPath(projectPath);
        db.prepare(`
            UPDATE projects
            SET isArchived = ?
            WHERE project_path = ?
        `).run(isArchived ? 1 : 0, normalizedProjectPath);
    },

    updateProjectIsArchivedById(projectId: string, isArchived: boolean): void {
        const db = getConnection();
        db.prepare(`
            UPDATE projects
            SET isArchived = ?
            WHERE project_id = ?
        `).run(isArchived ? 1 : 0, projectId);
    },

    deleteProjectById(projectId: string): void {
        const db = getConnection();
        db.prepare(`
            DELETE FROM projects
            WHERE project_id = ?
        `).run(projectId);
    },
};
