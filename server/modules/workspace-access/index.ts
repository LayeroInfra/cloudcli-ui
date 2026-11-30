// createWorkspaceAccessGuard: mounted by the app entry point on every
// authenticated API router, so no module answers for a project or session the
// user may not see (phase 1.2).
export { createWorkspaceAccessGuard } from './workspace-access.middleware.js';
// createWorkspaceAccessRouter: mounted by the app entry point at
// /api/workspace/access for sharing single chats (phase 1.3).
export { createWorkspaceAccessRouter } from './workspace-access.routes.js';
// canViewProject / canChangeProjectVisibility: used by the projects module to
// filter listings and to allow visibility changes. canViewSession and
// findProjectOfSessionId: used by the websocket module for chat frames and
// broadcasts. All one rule: common or owned projects, sessions inherit.
export {
  canChangeProjectVisibility,
  canViewProject,
  canViewSession,
  findProjectOfSessionId,
} from './services/workspace-access.service.js';
