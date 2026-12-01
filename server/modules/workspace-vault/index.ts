// Phase 1.6: one Workspace database holds every provider transcript, so a
// session can be continued after an account change or a move to another
// server. ensureSessionTranscripts: used by the websocket module before a run
// and by the providers module before reading a history or pruning a session.
// sweepTranscripts / start / stop: the app entry point keeps the copies fresh.
export { ensureSessionTranscripts, hasVaultedTranscript, sweepTranscripts } from './services/transcript-vault.service.js';
export { startTranscriptVault, stopTranscriptVault } from './services/transcript-vault-scheduler.service.js';
