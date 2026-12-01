import { sweepTranscripts } from '@/modules/workspace-vault/services/transcript-vault.service.js';

/** How often transcripts are checked for changes: a stat per file when nothing changed. */
const SWEEP_INTERVAL_MS = 60 * 1000;

let timer: NodeJS.Timeout | null = null;

function sweepQuietly(): void {
  void sweepTranscripts()
    .then(({ captured }) => {
      if (captured > 0) console.log(`[vault] Copied ${captured} changed transcript(s) into the Workspace database`);
    })
    .catch((error) => console.warn('[vault] Transcript sweep failed:', (error as Error).message));
}

/** Started by the app entry point once the server listens: one pass now, then every minute. */
export function startTranscriptVault(): void {
  if (timer) return;
  sweepQuietly();
  timer = setInterval(sweepQuietly, SWEEP_INTERVAL_MS);
  timer.unref();
}

/** Stopped by the app entry point on shutdown. */
export function stopTranscriptVault(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
