import { useCallback, useEffect, useState } from 'react';
import { Loader2, X } from 'lucide-react';
import type { TFunction } from 'i18next';

import { api } from '@/shared/api';
import { Button, Dialog, DialogContent, DialogTitle } from '@/shared/ui';

type SessionSharesView = {
  sessionId: string;
  canManage: boolean;
  visibleToEveryone: boolean;
  users: Array<{ userId: number; username: string; shared: boolean }>;
};

type ShareSessionDialogProps = {
  sessionId: string;
  sessionName: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  t: TFunction;
};

async function readView(response: Response): Promise<SessionSharesView | null> {
  if (!response.ok) return null;
  const body = (await response.json()) as { data?: SessionSharesView };
  return body.data ?? null;
}

/**
 * Rendered by SessionOptions: shares one chat with chosen Workspace users
 * (phase 1.3). A shared user sees and works in this chat only, not in the rest
 * of its project. Only someone who sees the whole project changes the list;
 * the server enforces that too.
 */
export default function ShareSessionDialog({ sessionId, sessionName, open, onOpenChange, t }: ShareSessionDialogProps) {
  const [view, setView] = useState<SessionSharesView | null>(null);
  const [error, setError] = useState(false);
  const [pendingUserId, setPendingUserId] = useState<number | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setView(null);
    setError(false);
    void api.sessionShares(sessionId)
      .then(readView)
      .then((next) => {
        if (cancelled) return;
        if (next) setView(next);
        else setError(true);
      })
      .catch(() => { if (!cancelled) setError(true); });
    return () => { cancelled = true; };
  }, [open, sessionId]);

  const toggle = useCallback(async (userId: number, shared: boolean) => {
    setPendingUserId(userId);
    setError(false);
    try {
      const next = await readView(await api.setSessionShared(sessionId, userId, shared));
      if (next) setView(next);
      else setError(true);
    } catch {
      setError(true);
    } finally {
      setPendingUserId(null);
    }
  }, [sessionId]);

  const title = t('sessions.share.title', 'Share chat');

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent wrapperClassName="z-[10000]" className="w-[calc(100vw-2rem)] max-w-sm p-0">
        <DialogTitle>{title}</DialogTitle>
        <div className="flex items-start gap-3 border-b border-border/60 px-4 py-3">
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium text-foreground">{title}</div>
            <div className="mt-0.5 truncate text-xs text-muted-foreground" title={sessionName}>{sessionName}</div>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 w-7 p-0 text-muted-foreground"
            aria-label={t('tooltips.cancel', 'Close')}
            onClick={() => onOpenChange(false)}
          >
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="max-h-80 overflow-y-auto px-4 py-3 text-sm">
          {!view && !error && <Loader2 className="mx-auto h-4 w-4 animate-spin text-muted-foreground" />}
          {error && <p className="text-red-600 dark:text-red-400">{t('sessions.share.error', 'Could not load or change who has this chat.')}</p>}
          {view && (
            <>
              <p className="mb-3 text-xs text-muted-foreground">
                {view.visibleToEveryone
                  ? t('sessions.share.common', 'This project is common: everyone already sees this chat.')
                  : t('sessions.share.private', 'People you add see and work in this chat only, not the rest of the project.')}
              </p>
              {view.users.length === 0 && (
                <p className="text-xs text-muted-foreground">{t('sessions.share.noUsers', 'There is nobody else in this Workspace yet.')}</p>
              )}
              <ul className="space-y-1">
                {view.users.map((user) => (
                  <li key={user.userId}>
                    <label className="flex min-h-9 items-center gap-2 rounded-md px-1 hover:bg-muted/50">
                      <input
                        type="checkbox"
                        checked={user.shared}
                        disabled={!view.canManage || pendingUserId !== null}
                        onChange={(event) => void toggle(user.userId, event.target.checked)}
                      />
                      <span className="flex-1 truncate">{user.username}</span>
                      {pendingUserId === user.userId && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}
                    </label>
                  </li>
                ))}
              </ul>
              {!view.canManage && (
                <p className="mt-3 text-xs text-muted-foreground">
                  {t('sessions.share.readOnly', 'This chat was shared with you; only someone who sees its project changes who has it.')}
                </p>
              )}
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
