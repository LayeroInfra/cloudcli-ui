export { initializeDatabase } from '@/modules/database/init-db.js';
export { closeConnection, getConnection, getDatabasePath } from '@/modules/database/connection.js';
export { apiKeysDb } from '@/modules/database/repositories/api-keys.js';
export { appConfigDb } from '@/modules/database/repositories/app-config.js';
export { credentialsDb } from '@/modules/database/repositories/credentials.js';
export { githubTokensDb } from '@/modules/database/repositories/github-tokens.js';
export { notificationChannelEndpointsDb } from '@/modules/database/repositories/notification-channel-endpoints.js';
export { notificationPreferencesDb } from '@/modules/database/repositories/notification-preferences.js';
// providerModelsDb: used by Providers to persist user-managed custom model rows.
export { providerModelsDb } from '@/modules/database/repositories/provider-models.js';
// projectsDb: used by Projects, Worktrees, Git, WebSocket, and notification modules to persist and resolve project records.
export { projectsDb } from '@/modules/database/repositories/projects.db.js';
export { pushSubscriptionsDb } from '@/modules/database/repositories/push-subscriptions.js';
export { scanStateDb } from '@/modules/database/repositories/scan-state.db.js';
// sessionDraftsDb: used by User for drafts and Scheduled Messages for server-owned queued turns.
export { sessionDraftsDb } from '@/modules/database/repositories/session-drafts.db.js';
export type {
  QueuedSessionMessageRecord,
  SessionDraftRecord,
} from '@/modules/database/repositories/session-drafts.db.js';
export { sessionsDb } from '@/modules/database/repositories/sessions.db.js';
export { sessionPinsDb } from '@/modules/database/repositories/session-pins.db.js';
// sessionSharesDb: used by the workspace-access module to share single chats (phase 1.3).
export { sessionSharesDb } from '@/modules/database/repositories/session-shares.db.js';
// sessionTurnsDb: written by the websocket run registry, read by providers to attribute user messages (phase 1.4).
export { sessionTurnsDb } from '@/modules/database/repositories/session-turns.db.js';
export type { SessionTurnRecord, SessionTurnReplyRecord } from '@/modules/database/repositories/session-turns.db.js';
// projectContextDb: the projects module edits a project's shared context; the websocket module gives it to every run (phase 1.5).
export { projectContextDb } from '@/modules/database/repositories/project-context.db.js';
export type { ProjectContextRecord } from '@/modules/database/repositories/project-context.db.js';
// providerTranscriptsDb: the workspace-vault module's copy of every provider transcript (phase 1.6).
export { providerTranscriptsDb } from '@/modules/database/repositories/provider-transcripts.db.js';
export type { ProviderTranscriptRecord } from '@/modules/database/repositories/provider-transcripts.db.js';
export { userDb } from '@/modules/database/repositories/users.js';
// userPreferencesDb: used by the User module to persist the settings that used to live in browser localStorage.
export { userPreferencesDb } from '@/modules/database/repositories/user-preferences.db.js';
export { vapidKeysDb } from '@/modules/database/repositories/vapid-keys.js';
export { scheduledMessagesDb } from './repositories/scheduled-messages.db.js';
export type { ScheduledMessageRow, ScheduledMessageStatus } from './repositories/scheduled-messages.db.js';
