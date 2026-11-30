import { Loader2, Save } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { api } from '@/shared/api';

type ProjectContextView = {
  projectId: string;
  content: string;
  updatedAt: string | null;
  updatedBy: string | null;
};

type ProjectContextTabProps = {
  projectId: string;
  projectName: string;
};

async function readView(response: Response): Promise<ProjectContextView> {
  const payload = (await response.json().catch(() => null)) as { data?: ProjectContextView; error?: { message?: string } } | null;
  if (response.ok && payload?.data) return payload.data;
  throw new Error(payload?.error?.message || `The project context is unavailable (HTTP ${response.status}).`);
}

/**
 * Rendered by AgentMemoryPanel: the open project's shared context (phase 1.5).
 * Kept in Workspace, per project, and given to every agent run in the project
 * whatever the provider — unlike CLAUDE.md files, which belong to Claude and to
 * a directory. A save is refused when someone else saved since it was opened.
 */
export default function ProjectContextTab({ projectId, projectName }: ProjectContextTabProps) {
  const { t } = useTranslation();
  const [loaded, setLoaded] = useState<ProjectContextView | null>(null);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const view = await readView(await api.projectContext.get(projectId));
      setLoaded(view);
      setDraft(view.content);
      setError(null);
      setConflict(false);
    } catch (loadError) {
      setError((loadError as Error).message);
    }
  }, [projectId]);

  useEffect(() => {
    setLoaded(null);
    void load();
  }, [load]);

  const save = async () => {
    if (!loaded) return;
    setIsSaving(true);
    try {
      const response = await api.projectContext.save(projectId, draft, loaded.updatedAt);
      if (response.status === 409) setConflict(true);
      const view = await readView(response);
      setLoaded(view);
      setDraft(view.content);
      setError(null);
      setConflict(false);
    } catch (saveError) {
      setError((saveError as Error).message);
    } finally {
      setIsSaving(false);
    }
  };

  if (!loaded) {
    return error
      ? <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">{error}</p>
      : <div className="h-40 animate-pulse rounded-lg bg-muted" aria-hidden="true" />;
  }

  const dirty = draft !== loaded.content;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="px-1">
        <span className="text-xs font-medium text-foreground">{projectName}</span>
        <p className="text-[11px] text-muted-foreground">
          {t('workspace.memory.contextHint', { defaultValue: 'Given to every agent turn in this project, for everyone and with any provider. Kept in Workspace, not in the repository. Applies from the next turn.' })}
        </p>
      </div>

      {error && (
        <div role="alert" className="flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          <span className="flex-1">{error}</span>
          {conflict && (
            <button type="button" onClick={() => void load()} className="rounded border border-destructive/40 px-2 py-0.5 hover:bg-destructive/10">
              {t('workspace.memory.reload', { defaultValue: 'Reload' })}
            </button>
          )}
        </div>
      )}

      <textarea
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        spellCheck={false}
        aria-label={t('workspace.memory.tabContext', { defaultValue: 'Project context' })}
        placeholder={t('workspace.memory.contextPlaceholder', { defaultValue: '# What every agent here should know\n\n- Releases go out on Thursdays…' })}
        className="min-h-[16rem] flex-1 resize-none rounded-md border border-border bg-background p-2 font-mono text-xs leading-relaxed text-foreground outline-none focus:border-ring"
        onKeyDown={(event) => {
          if ((event.metaKey || event.ctrlKey) && event.key === 's') {
            event.preventDefault();
            if (dirty && !isSaving) void save();
          }
        }}
      />

      <div className="flex items-center gap-2">
        <span className="flex-1 text-[11px] text-muted-foreground">
          {loaded.updatedAt && t('workspace.memory.contextSaved', {
            when: new Date(loaded.updatedAt).toLocaleString(),
            who: loaded.updatedBy ?? '—',
            defaultValue: 'Changed {{when}} by {{who}}',
          })}
        </span>
        <button
          type="button"
          onClick={() => setDraft(loaded.content)}
          disabled={!dirty || isSaving}
          className="h-7 rounded-md px-2.5 text-xs text-muted-foreground hover:bg-accent disabled:opacity-50"
        >
          {t('workspace.memory.revert', { defaultValue: 'Revert' })}
        </button>
        <button
          type="button"
          onClick={() => void save()}
          disabled={!dirty || isSaving}
          className="flex h-7 items-center gap-1.5 rounded-md bg-primary px-2.5 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
        >
          {isSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
          {t('workspace.memory.save', { defaultValue: 'Save' })}
        </button>
      </div>
    </div>
  );
}
