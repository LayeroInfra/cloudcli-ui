import fs from 'node:fs/promises';
import path from 'node:path';

import { projectsDb } from '@/modules/database/index.js';
import { canChangeProjectVisibility, canViewProject } from '@/modules/workspace-access/index.js';
import type { ProjectRepositoryRow, ProjectVisibility, WorkspacePathValidationResult } from '@/shared/types.js';
import { AppError, normalizeProjectPath, validateWorkspacePath } from '@/shared/utils.js';

type CreateProjectInput = {
  projectPath: string;
  customName?: string | null;
  /** The user adding the project becomes its owner. */
  ownerUserId?: number | null;
  /** 'private' needs an owner; defaults to 'common'. */
  visibility?: ProjectVisibility;
};

type CreateProjectDependencies = {
  validatePath: (projectPath: string) => Promise<WorkspacePathValidationResult>;
  ensureWorkspaceDirectory: (projectPath: string) => Promise<void>;
  persistProject: (
    projectPath: string,
    customName: string | null,
    access: { ownerUserId: number | null; visibility: ProjectVisibility },
  ) => ProjectRepositoryRow;
};

type ProjectApiView = {
  projectId: string;
  path: string;
  fullPath: string;
  displayName: string;
  customName: string | null;
  isArchived: boolean;
  isStarred: boolean;
  visibility: ProjectVisibility;
  ownerUserId: number | null;
  sessions: [];
  sessionMeta: {
    hasMore: false;
    total: 0;
  };
};

type CreateProjectServiceResult = {
  outcome: 'created';
  project: ProjectApiView;
};

const defaultDependencies: CreateProjectDependencies = {
  validatePath: validateWorkspacePath,
  ensureWorkspaceDirectory: async (projectPath: string): Promise<void> => {
    await fs.mkdir(projectPath, { recursive: true });
    const directoryStats = await fs.stat(projectPath);
    if (!directoryStats.isDirectory()) {
      throw new AppError('Path exists but is not a directory', {
        code: 'PROJECT_PATH_NOT_DIRECTORY',
        statusCode: 400,
      });
    }
  },
  persistProject: (projectPath, customName, access): ProjectRepositoryRow =>
    projectsDb.createProject(projectPath, customName, access),
};

function resolveDisplayName(customName: string | null | undefined, projectPath: string): string {
  const trimmedCustomName = typeof customName === 'string' ? customName.trim() : '';
  if (trimmedCustomName.length > 0) {
    return trimmedCustomName;
  }

  return path.basename(projectPath) || projectPath;
}

function mapProjectRowToApiView(projectRow: ProjectRepositoryRow): ProjectApiView {
  return {
    projectId: projectRow.project_id,
    path: projectRow.project_path,
    fullPath: projectRow.project_path,
    displayName: resolveDisplayName(projectRow.custom_project_name, projectRow.project_path),
    customName: projectRow.custom_project_name,
    isArchived: Boolean(projectRow.isArchived),
    isStarred: Boolean(projectRow.isStarred),
    visibility: projectRow.visibility,
    ownerUserId: projectRow.owner_user_id,
    sessions: [],
    sessionMeta: {
      hasMore: false,
      total: 0,
    },
  };
}

export async function createProject(
  input: CreateProjectInput,
  dependencies: CreateProjectDependencies = defaultDependencies,
): Promise<CreateProjectServiceResult> {
  const normalizedPath = normalizeProjectPath(input.projectPath || '');
  if (!normalizedPath) {
    throw new AppError('path is required', {
      code: 'PROJECT_PATH_REQUIRED',
      statusCode: 400,
    });
  }

  const pathValidation = await dependencies.validatePath(normalizedPath);
  if (!pathValidation.valid || !pathValidation.resolvedPath) {
    throw new AppError('Invalid project path', {
      code: 'INVALID_PROJECT_PATH',
      statusCode: 400,
      details: pathValidation.error ?? 'Path validation failed',
    });
  }

  const resolvedProjectPath = normalizeProjectPath(pathValidation.resolvedPath);
  await dependencies.ensureWorkspaceDirectory(resolvedProjectPath);

  const normalizedCustomName = resolveDisplayName(input.customName ?? null, resolvedProjectPath);
  // Always a new project, even over a directory other projects already use:
  // a project is a name and a chat list, not its directory. The new one starts
  // with no chats; existing chats of the directory stay in their projects.
  const ownerUserId = input.ownerUserId ?? null;
  if (input.visibility === 'private' && ownerUserId === null) {
    throw new AppError('A private project needs an owner', {
      code: 'PROJECT_PRIVATE_NEEDS_OWNER',
      statusCode: 400,
    });
  }
  const projectRow = dependencies.persistProject(resolvedProjectPath, normalizedCustomName, {
    ownerUserId,
    visibility: input.visibility ?? 'common',
  });

  return {
    outcome: 'created',
    project: mapProjectRowToApiView(projectRow),
  };
}

/**
 * Sets `projects.custom_project_name` for the given `projectId` (or clears it when empty).
 */
export function updateProjectDisplayName(projectId: string, newDisplayName: unknown): void {
  const trimmed = typeof newDisplayName === 'string' ? newDisplayName.trim() : '';
  projectsDb.updateCustomProjectNameById(projectId, trimmed.length > 0 ? trimmed : null);
}

/**
 * Makes a project common or private. Only its owner may: an ownerless
 * (historic) project stays common, and nobody can hide a project from the
 * people who were already working in it unless they added it.
 */
export function setProjectVisibility(projectId: string, userId: number, visibility: ProjectVisibility): ProjectApiView {
  const project = projectsDb.getProjectById(projectId);
  if (!project || !canViewProject(userId, project)) {
    throw new AppError(`Project "${projectId}" was not found.`, { code: 'PROJECT_NOT_FOUND', statusCode: 404 });
  }
  if (!canChangeProjectVisibility(userId, project)) {
    throw new AppError('Only the project owner can change who sees it', {
      code: 'PROJECT_VISIBILITY_FORBIDDEN',
      statusCode: 403,
    });
  }

  projectsDb.updateProjectVisibilityById(projectId, visibility);
  return mapProjectRowToApiView({ ...project, visibility });
}
