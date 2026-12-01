// agentMemoryRoutes: mounted by the app entry point at /api/workspace/memory,
// behind authentication, so the workspace UI can show Claude's auto-memory and
// edit the global CLAUDE.md every session loads.
export { default as agentMemoryRoutes } from './agent-memory.routes.js';
// agentMemoryService: the websocket module reads Claude's memory of a project
// directory (readMemoryProjection) to hand it, read-only, to other providers (phase 1.5b).
export { agentMemoryService } from './services/agent-memory.service.js';
