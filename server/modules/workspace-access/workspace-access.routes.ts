import express, { type Request } from 'express';

import { getSessionShares, setSessionShared } from '@/modules/workspace-access/services/workspace-access.service.js';
import { AppError, asyncHandler, createApiSuccessResponse } from '@/shared/utils.js';

function requireUserId(req: Request): number {
  const id = Number((req as Request & { user?: { id?: unknown } }).user?.id);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new AppError('Authentication is required.', { code: 'UNAUTHORIZED', statusCode: 401 });
  }
  return id;
}

function readTargetUserId(value: unknown): number {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new AppError('userId must be a positive integer', { code: 'INVALID_USER_ID', statusCode: 400 });
  }
  return id;
}

/**
 * Phase 1.3 session sharing, mounted by the app entry point at
 * /api/workspace/access behind authentication and the access guard (so a
 * session the caller cannot see is already a 404 before these run).
 */
export function createWorkspaceAccessRouter(): express.Router {
  const router = express.Router();

  router.get('/sessions/:sessionId/shares', asyncHandler(async (req, res) => {
    res.json(createApiSuccessResponse(getSessionShares(requireUserId(req), String(req.params.sessionId))));
  }));

  router.put('/sessions/:sessionId/shares/:userId', asyncHandler(async (req, res) => {
    const view = setSessionShared(requireUserId(req), String(req.params.sessionId), readTargetUserId(req.params.userId), true);
    res.json(createApiSuccessResponse(view));
  }));

  router.delete('/sessions/:sessionId/shares/:userId', asyncHandler(async (req, res) => {
    const view = setSessionShared(requireUserId(req), String(req.params.sessionId), readTargetUserId(req.params.userId), false);
    res.json(createApiSuccessResponse(view));
  }));

  return router;
}
