import type { NextFunction, Request, RequestHandler, Response } from 'express';

import { findHiddenResource } from '@/modules/workspace-access/services/workspace-access.service.js';
import { AppError } from '@/shared/utils.js';

// Project and session ids are UUIDs or provider ids such as `ses_…`; anything
// shorter or with a dot (file names, numbers, provider names) is skipped
// without a lookup.
const CANDIDATE_ID = /^[A-Za-z0-9_-]{8,128}$/;
const ID_FIELDS = ['projectId', 'sessionId'] as const;

function collectCandidateIds(req: Request): Set<string> {
  const ids = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value === 'string' && CANDIDATE_ID.test(value)) {
      ids.add(value);
    }
  };

  for (const segment of req.path.split('/')) {
    try {
      add(decodeURIComponent(segment));
    } catch {
      // A malformed escape is not an id; the route rejects the path itself.
    }
  }
  const query = req.query as Record<string, unknown>;
  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  for (const field of ID_FIELDS) {
    add(query[field]);
    add(body[field]);
  }
  return ids;
}

function readUserId(req: Request): number | null {
  const id = (req as Request & { user?: { id?: unknown } }).user?.id;
  if (typeof id === 'number') return id;
  if (typeof id === 'string' && /^\d+$/.test(id)) return Number(id);
  return null;
}

/**
 * Express guard for every authenticated API router, mounted by the app entry
 * point right after authentication and body parsing.
 *
 * Any project or session id the request names — a path segment, or a
 * `projectId`/`sessionId` query or body field — must be visible to the user;
 * otherwise the request ends with 404, the same answer as for an id that
 * does not exist, so a private project's existence is not revealed. Doing
 * this once here covers every module that takes a project or session id
 * (projects, files, git, taskmaster, worktrees, providers…), including ones
 * added later. Multipart bodies are parsed after the guard; their ids come in
 * the path.
 */
export function createWorkspaceAccessGuard(): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    const userId = readUserId(req);
    if (userId === null) {
      next();
      return;
    }

    const hidden = findHiddenResource(userId, collectCandidateIds(req));
    if (!hidden) {
      next();
      return;
    }

    next(new AppError(
      hidden.kind === 'project' ? `Project "${hidden.id}" was not found.` : `Session "${hidden.id}" was not found.`,
      {
        code: hidden.kind === 'project' ? 'PROJECT_NOT_FOUND' : 'SESSION_NOT_FOUND',
        statusCode: 404,
      },
    ));
  };
}
