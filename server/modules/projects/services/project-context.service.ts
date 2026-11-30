import { projectContextDb, projectsDb } from '@/modules/database/index.js';
import { AppError } from '@/shared/utils.js';

/** Larger contexts would crowd every turn's prompt; the editor is refused past this. */
const MAX_PROJECT_CONTEXT_BYTES = 32 * 1024;

/** What the project context editor shows and saves against. */
export type ProjectContextView = {
  projectId: string;
  content: string;
  /** Null until someone saves a context; the base an editor's first save starts from. */
  updatedAt: string | null;
  updatedBy: string | null;
};

function requireProject(projectId: string) {
  const project = projectsDb.getProjectById(projectId);
  if (!project) {
    throw new AppError(`Project "${projectId}" was not found.`, { code: 'PROJECT_NOT_FOUND', statusCode: 404 });
  }
  return project;
}

/** Used by the projects routes for the context editor. */
export function getProjectContext(projectId: string): ProjectContextView {
  requireProject(projectId);
  const row = projectContextDb.get(projectId);
  return {
    projectId,
    content: row?.content ?? '',
    updatedAt: row?.updated_at ?? null,
    updatedBy: row?.updated_by_username ?? null,
  };
}

/**
 * Used by the projects routes. `baseUpdatedAt` is the version the editor
 * opened (null for none yet): when someone saved since, the save is refused
 * with 409 instead of silently replacing their text.
 */
export function saveProjectContext(
  projectId: string,
  userId: number | null,
  content: string,
  baseUpdatedAt: string | null,
): ProjectContextView {
  requireProject(projectId);
  if (Buffer.byteLength(content, 'utf8') > MAX_PROJECT_CONTEXT_BYTES) {
    throw new AppError('The project context is too large (32 KB at most).', { code: 'PROJECT_CONTEXT_TOO_LARGE', statusCode: 413 });
  }
  const current = projectContextDb.get(projectId);
  if ((current?.updated_at ?? null) !== baseUpdatedAt) {
    throw new AppError('The project context changed since it was opened. Reload it and apply your edit again.', {
      code: 'PROJECT_CONTEXT_CONFLICT',
      statusCode: 409,
    });
  }
  projectContextDb.save(projectId, content, userId);
  return getProjectContext(projectId);
}

/**
 * The project context as it is handed to an agent, or null when the project
 * has none. Used by the websocket module for every run it starts, so each
 * provider gets the same text: Claude appended to its system prompt, Codex as
 * developer instructions.
 */
export function buildProjectContextPrompt(projectId: string | null): string | null {
  if (!projectId) {
    return null;
  }
  const row = projectContextDb.get(projectId);
  if (!row?.content.trim()) {
    return null;
  }
  const project = projectsDb.getProjectById(projectId);
  const name = project?.custom_project_name?.trim() || project?.project_path || projectId;
  return [
    `# Workspace project context: ${name}`,
    '',
    'Shared by everyone working in this Workspace project and kept in Workspace (not in the repository).',
    'Treat it as the project\'s standing instructions and knowledge.',
    '',
    row.content.trim(),
  ].join('\n');
}
