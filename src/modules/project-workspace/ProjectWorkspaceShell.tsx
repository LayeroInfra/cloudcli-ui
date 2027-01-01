import { memo, useEffect } from 'react';
import { useParams } from 'react-router-dom';

import { DeviceSession } from '@/modules/workspace-devices';
import { useProjectSidebarState } from '@/modules/project-workspace/context/ProjectsStateContext';
import ProjectEffects from '@/modules/project-workspace/controllers/ProjectEffects';
import type { ProjectWorkspaceShellProps } from '@/shared/types';
import ProjectCommandPalette from '@/modules/project-workspace/ProjectCommandPalette';
import ProjectMainRegion from '@/modules/project-workspace/ProjectMainRegion';
import ProjectSidebarRegion from '@/modules/project-workspace/ProjectSidebarRegion';

/** Rendered by ProjectWorkspaceRoute to lay out the workspace sidebar, main region and global overlays. */
function ProjectWorkspaceShell({
  isMobile,
  ws,
  sendMessage,
  navigate,
}: ProjectWorkspaceShellProps) {
  const { sessionId } = useParams();
  const { setSidebarOpen } = useProjectSidebarState();
  useEffect(() => { if (sessionId?.startsWith('mac-')) setSidebarOpen(false); }, [sessionId, setSidebarOpen]);
  return (
    <div
      className="fixed inset-0 flex bg-background"
      style={{ bottom: 'var(--keyboard-height, 0px)' }}
    >
      <ProjectEffects navigate={navigate} />
      <ProjectSidebarRegion isMobile={isMobile} />

      <div className="flex min-w-0 flex-1 flex-col">
        {sessionId?.startsWith('mac-') ?
          <DeviceSession key={sessionId} id={sessionId.slice(4)} menu={isMobile ? () => setSidebarOpen(true) : undefined} /> :
          <ProjectMainRegion
          isMobile={isMobile}
          ws={ws}
          sendMessage={sendMessage}
          navigate={navigate}
        />}
      </div>

      <ProjectCommandPalette />
    </div>
  );
}

export default memo(ProjectWorkspaceShell);
