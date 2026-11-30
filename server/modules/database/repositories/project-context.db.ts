import { getConnection } from '@/modules/database/connection.js';

/** A project's shared context as stored, with who changed it last. */
export type ProjectContextRecord = {
  project_id: string;
  content: string;
  updated_by_user_id: number | null;
  updated_by_username: string | null;
  /** ISO-8601 UTC. */
  updated_at: string;
};

/**
 * Phase 1.5 project context. The projects module reads and saves it; the
 * websocket module reads it for every run it starts.
 */
export const projectContextDb = {
  get(projectId: string): ProjectContextRecord | null {
    const row = getConnection().prepare(`
      SELECT project_context.project_id, project_context.content, project_context.updated_by_user_id,
             users.username AS updated_by_username, project_context.updated_at
      FROM project_context
      LEFT JOIN users ON users.id = project_context.updated_by_user_id
      WHERE project_context.project_id = ?
    `).get(projectId) as ProjectContextRecord | undefined;
    return row ?? null;
  },

  /** Replaces the text; an empty one removes the row (no context). */
  save(projectId: string, content: string, userId: number | null): void {
    const db = getConnection();
    if (!content.trim()) {
      db.prepare('DELETE FROM project_context WHERE project_id = ?').run(projectId);
      return;
    }
    db.prepare(`
      INSERT INTO project_context (project_id, content, updated_by_user_id, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(project_id) DO UPDATE SET
        content = excluded.content,
        updated_by_user_id = excluded.updated_by_user_id,
        updated_at = excluded.updated_at
    `).run(projectId, content, userId, new Date().toISOString());
  },
};
