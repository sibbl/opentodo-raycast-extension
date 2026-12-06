# OpenTodo for Raycast

A full-featured, workspace-isolated TypeScript Raycast extension for **[OpenTodo](https://open-todo.app)** — the self-hosted, local-first task manager, note-taker, habit tracker, and time tracker.

## Setup

1. In your OpenTodo instance, open **Settings → Integrations → API tokens** and create a token:
   - Use a **`full`** scope Personal Access Token (`ot_…`) for complete access across workspaces, objectives, away mode, and routines.
   - Or use a **workspace-scoped token** (`otw_…`) if you want Raycast strictly restricted to chosen workspaces (the extension handles `403 token_restricted` gracefully).
2. Open any OpenTodo command in Raycast and fill in:
   - **OpenTodo Server URL**: Your final HTTPS origin (e.g. `https://todo.example.com`). Redirects are intentionally never followed when sending Bearer credentials.
   - **API Token**: Your `ot_…` or `otw_…` token.
   - **Default Workspace** *(optional)*: Workspace name or ID, or leave blank to remember your last switched workspace.

## Workspace Separation Architecture

OpenTodo's REST API returns all collections accessible to the token without a workspace header. This extension implements OpenTodo's exact client-side workspace partitioner (`src/lib/workspaces.ts`):

- **Strict isolation**: Projects (including sub-projects inheriting their root ancestor's workspace), Inbox tasks, Labels, Saved Views, Standalone/Daily Notes, Habits, Custom Fields (Project / Workspace / Global `*`), and Routines are cleanly partitioned per workspace.
- **Per-workspace feature toggles**: Respects all 8 OpenTodo workspace feature switches (`notes`, `calendar`, `habits`, `time-tracking`, `focus`, `routines`, `reviews`, `locations`) and allows owners/admins to toggle them right from **Switch Workspace**.
- **Instant switching everywhere**: Press `⌘⇧W` in any view (or open **Switch Workspace** / the **Menu Bar** submenu) to jump workspaces without leaking context.
- **All Workspaces mode**: Available specifically for **Today**, **Upcoming**, **Search**, and the **Menu Bar** — while strictly workspace-scoped views and writes stay anchored to a single workspace.
- **E2EE awareness**: Detects `enc:v1:` / `enc:v2:` ciphertexts on encrypted accounts and displays `[Encrypted]` safely instead of raw ciphertext.

## Commands (14)

| Command | Description |
|---|---|
| **My Tasks** | Today (Focus, Overdue, Day Parts, Blocked, Done Today, Capacity & Today Limit), Inbox, Upcoming, Anytime (Available), Time Sectors, Someday, Completed (+ Log a Win), Trash (+ Restore/Purge), Projects, Labels, Saved Views (evaluated live), Urgency Score sorting, Quicklinks |
| **Quick Add Task** | Native 10-language NLP (`POST /api/v1/quick-add/parse`): dates, times, `#project`, `@label` (auto-created in active workspace), `p1–p4`, `+estimate`, `spent/estimate`, `~energy`, recurrence, reminders, inline links, and `reuse: true` on reusable lists |
| **Create Task** | Rich form supporting all 4 OpenTodo temporal dimensions (`due`, hard `deadline`, `start`/`someday`, `sector`), day parts, energy, estimates, recurrence, labels, billable, and clipboard/selection title prefill |
| **Projects & Reusable Lists** | Nested projects, Flow Modes (`parallel`, `sequential`, `area`), Reusable Lists with batch auto-reopen, Sections, Project Notes, Archive |
| **Notes & Daily Note** | Standalone notes, Today's Daily Note (`⌘D`), Note Templates (`{{date}}`, `{{weekday}}`, `{{time}}`, `{{title}}`), Markdown preview, outgoing links & Backlinks, safe concurrent append (`⌘⇧A`), Convert Note to Task |
| **Quick Capture Note** | Instant note capture (`title = "daily"` appends directly to today's Daily Note) |
| **Habits** | Scheduled, Target (`N/week` or `N/month`), and Amount (`+step` / `set_amount`) habits; Done (`Enter`), Tiny version (`⌘T`), Skip (`⌘S`), Check-in notes & past-day fixes (`⌘L`), 28-day visual strip, Strength, Streaks, At-Risk badges, Graduate/Resume |
| **Time Tracking & Focus** | Running Timer / active Focus session (Pomodoro/Flowtime/Countdown), Start/Stop timer, Manual time entry, Daily totals |
| **Stop / Start Timer** | One-shortcut `no-view` command to stop the running timer immediately |
| **Objectives, Review & Away** | Quarterly & Weekly Objectives (5-open cap), Workspace Activity feed, Quick Stats, and Away Mode (vacation/sick skip + reminder pause) |
| **Routines & Automations** | Trigger workspace/global routines, dry-run tests, apply/dismiss AI Proposals, and Undo recent runs |
| **Search Everywhere** | Unified search across Tasks, Notes, Projects, Labels, Saved Views — plus a **Live OpenTodo Filter Query** mode (`p1 & !blocked & energy: deep`) |
| **Menu Bar Tasks & Timer** | Live running timer, pinned Focus task, Today tasks, pending Habits (Log Done / Tiny), and quick Workspace Switcher |
| **Switch Workspace** | Switch active workspace, inspect per-workspace stats & feature flags, toggle features, or create a new workspace |

## Raycast AI Tools (12)

Use `@opentodo` in Raycast AI with full workspace awareness:
`get-workspaces`, `get-tasks`, `create-task`, `update-task`, `complete-task`, `get-projects`, `get-notes`, `create-note`, `get-habits`, `log-habit`, `manage-timer`, `get-objectives`.

## Development

```bash
npm install
npm test        # Vitest unit tests (API client, workspace partitioner, urgency, filters, quick-add)
npm run typecheck
npm run build
npm run dev     # Register & run in local Raycast
```

## License & Brand Attribution

Extension code is MIT-licensed. The OpenTodo brand icons in `assets/` are from the [OpenTodo](https://github.com/OpenTodoApp/OpenTodo) project (AGPL-3.0).
