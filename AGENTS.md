# OpenTodo Raycast Extension — Agent Guide

TypeScript Raycast extension for self-hosted [OpenTodo](https://open-todo.app). Keep changes strictly typed, non-blocking, and workspace-isolated.

## Verification

Run before committing:

```bash
npm test && npm run typecheck && npm run build && npx eslint src tests
```

- `npm run fix-lint` runs Prettier + ESLint autofix. Ignore `ray lint`'s network check on `package.json` `author` when running offline/behind a corporate CA; `npx eslint src tests` and `npm run build` are authoritative locally.
- Reload local macOS Raycast with `npm run dev` (`ray develop`).
- Store screenshots: follow `.agents/skills/capture-screenshots/SKILL.md` (`npm run screenshots`) to regenerate deterministic `2000×1250` PNGs in `metadata/` via an isolated `opentodo-demo` copy.

## Architectural Invariants

- **Pure domain layer (`src/lib/*`)**: Keep `src/lib/*` free of `@raycast/api` imports (except `src/lib/cache.ts` and `src/lib/ui.ts`) so Vitest tests run directly in Node without Vite/Raycast runtime resolution errors. Put Raycast storage/hooks in `src/hooks/*`.
- **Non-blocking & optimistic UX**: Hydrate lists and forms synchronously from `src/lib/cache.ts` (`readCachedMetadata`, `readCachedSnapshot`), render forms immediately without full-screen loading gates, and apply mutations via `optimisticMutate` / `mutate(..., { optimisticUpdate, rollbackOnError: true })`.
- **Raycast Form dropdowns**: Derive default `workspaceId` synchronously during render (`userWorkspaceId ?? resolvedDefaultWsId`) and ignore mount-time no-op `onChange` calls; never initialize controlled dropdowns to `""` before async options arrive.
- **Raycast AI tool schemas (`src/tools/*`)**: Use `number` or string unions in tool input types — Raycast's schema extractor rejects numeric literal unions (e.g., `1 | 2 | 3 | 4`).
- **React types**: Keep `@types/react` pinned to match `@raycast/api`'s nested `@types/react` version to avoid duplicate `ReactNode` type conflicts.

## OpenTodo API & Workspace Rules

Reference wire types in `src/api/types.ts` and client rules in `src/api/client.ts`:

- **Server compatibility**: Target the current OpenTodo API. Add required operations and parameters to `src/api/compatibility.ts` and validate required response fields at the client boundary. Use `ServerUpdateRequiredError` and the shared update prompt for missing capabilities. Never retry a legacy route, infer a server version from a release string, or emulate a missing server feature. Preserve genuine authentication, permission, missing-resource and network errors. Test both supported and older servers, including a retry after upgrade.
- **Workspace partitioning**: Ask for `include_state=true` on task lists and pass `workspace_id` for single-workspace reads. Rely on `task_state` for effective workspace, availability, dependencies and sequence state. Use `GET /views/{id}/tasks` and `POST /tasks/query` for saved lists and live filters. Preserve the server’s membership, order and warnings. Partition aggregate and non-task collections via `WorkspacePartitioner`, sort workspaces via `sortWorkspaces()` and respect the eight feature flags (only explicit `false` disables a feature).
- **Scoped tokens (`otw_…`)**: Account-wide routes (including `/quick-add/parse`, `/habits`, `/objectives`, `/away`, `/activity`, `/export`) return `403 token_restricted` — handle gracefully via `OpenTodoApiError.isTokenRestricted()`.
- **HTTP security & strict decoding**: Keep `redirect: "manual"` on all requests (never leak Bearer tokens across redirects), send `Idempotency-Key` on creates, and send only mutable fields in `PATCH` (strict JSON decoding rejects unknown/read-only fields).
- **Field quirks**:
  - `priority` is inverted: `1` = P1 (highest), `4` = P4 (none/default).
  - `day_part` accepts `"morning" | "afternoon" | null`; evening is `evening: true` with `day_part: null` (never `day_part: "evening"`).
  - `GET /api/v1/me` exposes opt-in flags (`day_parts`, `energy_levels`, `time_sectors`, `keep_open_subtasks`). Workspace-scoped tokens receive a reduced response without `closed_list`.
  - Send `start_time: null` when clearing a date or setting `start` to `"someday"`. OpenTodo stores those fields independently.
  - Guard all user-entered display text with `safeText()` (`src/lib/e2ee.ts`) so `enc:v1:`/`enc:v2:` E2EE ciphertexts render as `[Encrypted]`.
