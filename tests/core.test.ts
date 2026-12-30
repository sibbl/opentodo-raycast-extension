import { taskState, testClient } from "./server";
import { describe, expect, it, vi } from "vitest";
import { normalizeServerUrl, OpenTodoClient } from "../src/api/client";
import { OpenTodoApiError } from "../src/api/errors";
import type {
  CustomFieldDef,
  Note,
  Project,
  RoutineRule,
  Task,
  Workspace,
} from "../src/api/types";
import {
  expandNoteTemplate,
  extractNoteLinks,
  findBacklinksForNote,
} from "../src/lib/notes";
import {
  isTaskBlocked,
  computeUrgencyScore,
  urgencyRamp,
} from "../src/lib/urgency";
import {
  WorkspacePartitioner,
  getWriteWorkspaceId,
  isWorkspaceFeatureEnabled,
  resolveDefaultWorkspace,
  sortWorkspaces,
} from "../src/lib/workspaces";

describe("OpenTodoClient", () => {
  it("normalizes server URLs and rejects invalid ones", () => {
    expect(normalizeServerUrl("https://todo.example.com///")).toBe(
      "https://todo.example.com",
    );
    expect(() => normalizeServerUrl("ftp://todo.example.com")).toThrow(
      OpenTodoApiError,
    );
    expect(() => normalizeServerUrl("")).toThrow(OpenTodoApiError);
  });

  it.each([
    "http://localhost:18787",
    "http://127.0.0.1:8080",
    "http://127.99.2.3/base",
    "http://[::1]:8000",
    "https://todo.example/base",
  ])("accepts HTTPS and HTTP loopback servers (%s)", (url) => {
    expect(normalizeServerUrl(url)).toBe(url);
  });

  it.each([
    "http://example.org",
    "http://192.168.1.1",
    "http://localhost.example",
    "http://127.0.0.1.example",
    "http://[::2]",
    "http://127.0.0.1@other.example",
    "https://user:secret@example.com",
    "https://example.com?token=secret",
    "http://0.0.0.0",
    "not a URL with secret",
  ])(
    "rejects unsafe URLs before discovery or sending a token (%s)",
    (serverUrl) => {
      const fetchImpl = vi.fn();
      const connect = () =>
        new OpenTodoClient({ serverUrl, apiToken: "secret", fetchImpl });
      expect(connect).toThrow(OpenTodoApiError);
      expect(connect).not.toThrow(/secret/);
      expect(fetchImpl).not.toHaveBeenCalled();
    },
  );

  it("requests only the canonical day and keeps one append ID across retries", async () => {
    const day = "2026-12-27";
    const note = { day, title: day, id: "n", description: "Template" };
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(note, { status: 201 }))
      .mockResolvedValueOnce(
        Response.json({}, { status: 503, headers: { "Retry-After": "0" } }),
      )
      .mockImplementationOnce(async (_, init) =>
        Response.json({ append_id: JSON.parse(String(init?.body)).id }),
      );
    const client = testClient({
      serverUrl: "https://todo.example.com",
      apiToken: "ot_test",
      fetchImpl,
    });
    await expect(client.getOrCreateDailyNote(day)).resolves.toEqual(note);
    await client.appendNote(note.id, "Text");
    expect(fetchImpl).toHaveBeenNthCalledWith(
      1,
      `https://todo.example.com/api/v1/daily-notes/${day}`,
      expect.objectContaining({
        method: "PUT",
        body: undefined,
        redirect: "manual",
        headers: expect.objectContaining({
          "Idempotency-Key": expect.any(String),
        }),
      }),
    );
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    const append = fetchImpl.mock.calls[1][1];
    expect(JSON.parse(String(append?.body))).toEqual({
      id: expect.any(String),
      text: "Text",
    });
    expect(fetchImpl.mock.calls[2][1]?.body).toBe(append?.body);
  });

  it("refuses HTTP redirects to protect Bearer tokens", async () => {
    const fakeFetch = vi.fn().mockResolvedValue(
      new Response(null, {
        status: 302,
        headers: { location: "https://evil.example/steal" },
      }),
    );
    const client = testClient({
      serverUrl: "https://todo.example.com",
      apiToken: "ot_secret",
      fetchImpl: fakeFetch,
    });

    await expect(client.getMe()).rejects.toMatchObject({
      code: "unexpected_redirect",
      status: 302,
    });
    expect(fakeFetch).toHaveBeenCalledWith(
      "https://todo.example.com/api/v1/me",
      expect.objectContaining({ redirect: "manual" }),
    );
  });

  it("parses structured OpenTodo API errors and detects workspace-scoped tokens", async () => {
    const fakeFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: {
            code: "token_restricted",
            message: "Workspace token cannot access this route",
          },
        }),
        { status: 403, headers: { "content-type": "application/json" } },
      ),
    );
    const client = testClient({
      serverUrl: "https://todo.example.com",
      apiToken: "otw_workspace_only",
      fetchImpl: fakeFetch,
    });

    expect(client.isWorkspaceScopedToken).toBe(true);
    try {
      await client.listObjectives();
      expect.fail("Should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(OpenTodoApiError);
      expect((err as OpenTodoApiError).isTokenRestricted()).toBe(true);
    }
  });

  it("retries idempotent POST on 429 and sends Idempotency-Key", async () => {
    const fakeFetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: { code: "rate_limited", message: "slow down" },
          }),
          {
            status: 429,
            headers: { "content-type": "application/json", "retry-after": "0" },
          },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: "t1", title: "Buy milk" }), {
          status: 201,
          headers: { "content-type": "application/json" },
        }),
      );

    const client = testClient({
      serverUrl: "https://todo.example.com",
      apiToken: "ot_test",
      fetchImpl: fakeFetch,
    });

    const created = await client.createTask({ title: "Buy milk" });
    expect(created.id).toBe("t1");
    expect(fakeFetch).toHaveBeenCalledTimes(2);
    const firstHeaders = fakeFetch.mock.calls[0][1].headers as Record<
      string,
      string
    >;
    const secondHeaders = fakeFetch.mock.calls[1][1].headers as Record<
      string,
      string
    >;
    expect(firstHeaders["Idempotency-Key"]).toBeTruthy();
    expect(firstHeaders["Idempotency-Key"]).toBe(
      secondHeaders["Idempotency-Key"],
    );
  });
});

describe("WorkspacePartitioner", () => {
  const workspaces: Workspace[] = [
    { id: "ws-personal", name: "Personal", default: true, features: {} },
    {
      id: "ws-work",
      name: "Work",
      default: false,
      features: { habits: false, notes: true },
    },
  ];

  const projects: Project[] = [
    { id: "p-home", name: "Home", workspace_id: null },
    { id: "p-work-root", name: "Engineering", workspace_id: "ws-work" },
    {
      id: "p-work-sub",
      name: "Backend",
      parent_id: "p-work-root",
      workspace_id: null,
    },
    {
      id: "p-foreign",
      name: "Friend Shared",
      workspace_id: "ws-unknown-foreign",
    },
  ];

  const tasks: Task[] = [
    {
      id: "t-inbox-personal",
      task_state: taskState("ws-personal"),
      title: "Personal inbox",
      workspace_id: null,
    },
    {
      id: "t-inbox-work",
      task_state: taskState("ws-work"),
      title: "Work inbox",
      workspace_id: "ws-work",
    },
    {
      id: "t-work-sub",
      task_state: taskState("ws-work"),
      title: "Fix API",
      project_id: "p-work-sub",
    },
    {
      id: "t-work-child",
      task_state: taskState("ws-work"),
      title: "Write tests",
      parent_id: "t-work-sub",
    },
    {
      id: "t-foreign",
      task_state: taskState("ws-personal"),
      title: "Help friend",
      project_id: "p-foreign",
    },
  ];

  const partitioner = new WorkspacePartitioner(workspaces, projects, tasks);

  it("partitions projects, sub-projects, tasks, subtasks, and foreign shared projects accurately", () => {
    expect(partitioner.getProjectWorkspaceId("p-home")).toBe("ws-personal");
    expect(partitioner.getProjectWorkspaceId("p-work-root")).toBe("ws-work");
    // Sub-project follows root ancestor workspace
    expect(partitioner.getProjectWorkspaceId("p-work-sub")).toBe("ws-work");
    // Foreign shared project maps to default workspace
    expect(partitioner.getProjectWorkspaceId("p-foreign")).toBe("ws-personal");

    expect(partitioner.getTaskWorkspaceId("t-inbox-personal")).toBe(
      "ws-personal",
    );
    expect(partitioner.getTaskWorkspaceId("t-inbox-work")).toBe("ws-work");
    expect(partitioner.getTaskWorkspaceId("t-work-sub")).toBe("ws-work");
    expect(partitioner.getTaskWorkspaceId("t-work-child")).toBe("ws-work");
    expect(partitioner.getTaskWorkspaceId("t-foreign")).toBe("ws-personal");
  });

  it("sorts default workspace first and resolves default regardless of API order", () => {
    const unordered: Workspace[] = [
      { id: "ws-z", name: "Zeta", default: false },
      { id: "ws-a", name: "Alpha", default: false },
      { id: "ws-def", name: "Personal", default: true },
    ];
    expect(resolveDefaultWorkspace(unordered)?.id).toBe("ws-def");
    expect(sortWorkspaces(unordered).map((w) => w.id)).toEqual([
      "ws-def",
      "ws-a",
      "ws-z",
    ]);
  });

  it("respects workspace feature toggles and write workspace IDs", () => {
    expect(isWorkspaceFeatureEnabled(workspaces[0], "habits")).toBe(true);
    expect(isWorkspaceFeatureEnabled(workspaces[1], "habits")).toBe(false);
    expect(isWorkspaceFeatureEnabled(workspaces[1], "notes")).toBe(true);
    expect(isWorkspaceFeatureEnabled(workspaces[1], "time-tracking")).toBe(
      true,
    );

    expect(
      getWriteWorkspaceId(workspaces[0], { isScopedToken: false }),
    ).toBeUndefined();
    expect(getWriteWorkspaceId(workspaces[0], { isScopedToken: true })).toBe(
      "ws-personal",
    );
    expect(getWriteWorkspaceId(workspaces[1], { isScopedToken: false })).toBe(
      "ws-work",
    );
  });

  it("scopes custom fields across project inheritance, workspace, and global '*'", () => {
    const fields: CustomFieldDef[] = [
      { id: "f-global", name: "Quarter", type: "text", workspace_id: "*" },
      {
        id: "f-ws-work",
        name: "Client",
        type: "text",
        workspace_id: "ws-work",
      },
      {
        id: "f-proj-root",
        name: "Severity",
        type: "choice",
        project_id: "p-work-root",
      },
      { id: "f-proj-home", name: "Room", type: "text", project_id: "p-home" },
    ];

    const workSubFields = partitioner
      .getCustomFieldsForTask(tasks[2], fields)
      .map((f) => f.id);
    expect(workSubFields).toEqual(["f-global", "f-ws-work", "f-proj-root"]);

    const personalInboxFields = partitioner
      .getCustomFieldsForTask(tasks[0], fields)
      .map((f) => f.id);
    expect(personalInboxFields).toEqual(["f-global"]);
  });

  it("scopes routines properly (null workspace_id matches every workspace)", () => {
    const rules: RoutineRule[] = [
      { id: "r-global", name: "Global", workspace_id: null },
      { id: "r-work", name: "Work only", workspace_id: "ws-work" },
      { id: "r-proj", name: "Backend only", project_id: "p-work-sub" },
    ];
    expect(
      partitioner.filterRules(rules, "ws-personal").map((r) => r.id),
    ).toEqual(["r-global"]);
    expect(partitioner.filterRules(rules, "ws-work").map((r) => r.id)).toEqual([
      "r-global",
      "r-work",
      "r-proj",
    ]);
  });
});

describe("Urgency Score & Sequential Availability", () => {
  it("computes proximity ramp and urgency breakdown accurately", () => {
    expect(urgencyRamp(-7)).toBe(1);
    expect(urgencyRamp(14)).toBe(0.2);
    expect(urgencyRamp(0)).toBeCloseTo(0.2 + (0.8 * 14) / 21, 5);

    const tasks: Task[] = [
      {
        id: "t1",
        task_state: taskState("home", { blocks: 1 }),
        title: "Step 1",
        project_id: "p-seq",
        position: 1,
        priority: 1,
        due: { date: "2026-12-06" },
      },
      {
        id: "t2",
        task_state: taskState("home", {
          available: false,
          waiting_in_sequence: true,
        }),
        title: "Step 2",
        project_id: "p-seq",
        position: 2,
        priority: 2,
      },
      {
        id: "t3",
        title: "Blocked",
        task_state: taskState("home", { available: false, blocked: true }),
      },
    ];

    expect(isTaskBlocked(tasks[0])).toBe(false);
    expect(isTaskBlocked(tasks[1])).toBe(true);
    expect(isTaskBlocked(tasks[2])).toBe(true);

    const scoreT1 = computeUrgencyScore(tasks[0], {
      today: "2026-12-06",
      runningTimerTaskId: "t1",
    });
    // Due today (~8.80) + P1 (6) + blocks (8) + timer (4) = 26.8
    expect(scoreT1?.score).toBe(26.8);

    const scoreT3 = computeUrgencyScore(tasks[2], {
      today: "2026-12-06",
    });
    expect(scoreT3?.score).toBe(-5);
  });
});

import {
  formatDeadlineCountdown,
  formatDurationMinutes,
  getEffectiveDayPart,
  isSectorCarriedOver,
  isTaskInToday,
  isTaskOverdue,
} from "../src/lib/dates";
import { executeQuickAdd } from "../src/lib/quick-add";
import {
  addMenuBarSection,
  getDefaultMenuBarConfig,
  moveMenuBarSection,
  removeMenuBarSection,
  selectPrimaryMenuBarView,
  setMenuBarCountSection,
  toggleMenuBarSection,
} from "../src/lib/menu-bar-config";

describe("Notes helpers", () => {
  it("extracts links, finds backlinks, and expands template placeholders", () => {
    const notes: Note[] = [
      {
        id: "n1",
        title: "Architecture",
        description: "See [API](?note=n2) and [Task](?task=t1)",
      },
      { id: "n2", title: "API", description: "Specs" },
    ];
    expect(extractNoteLinks(notes[0].description)).toEqual([
      { kind: "note", id: "n2", label: "API" },
      { kind: "task", id: "t1", label: "Task" },
    ]);
    expect(findBacklinksForNote("n2", notes, [], [])).toEqual([
      { sourceKind: "note", sourceId: "n1", sourceTitle: "Architecture" },
    ]);

    const expanded = expandNoteTemplate(
      "# {{title}} — {{date}} ({{weekday}})",
      "Standup",
      new Date("2026-12-06T09:30:00"),
    );
    expect(expanded).toBe("# Standup — 2026-12-06 (Sunday)");
  });
});

describe("Date, Sector, Day Part & Deadline helpers", () => {
  it("evaluates deadlines, day parts, today visibility, and carried-over sectors", () => {
    expect(formatDeadlineCountdown("2026-12-04", "2026-12-06")).toEqual({
      label: "2d over",
      severity: "overdue",
    });
    expect(formatDeadlineCountdown("2026-12-06", "2026-12-06")).toEqual({
      label: "Deadline today",
      severity: "today",
    });
    expect(formatDeadlineCountdown("2026-12-09", "2026-12-06")).toEqual({
      label: "3d left",
      severity: "soon",
    });

    expect(
      getEffectiveDayPart({
        id: "1",
        title: "A",
        evening: true,
        day_part: "morning",
      }),
    ).toBe("evening");
    expect(
      getEffectiveDayPart({
        id: "2",
        title: "B",
        due: { date: "2026-12-06", time: "09:30" },
      }),
    ).toBe("morning");
    expect(
      getEffectiveDayPart({
        id: "3",
        title: "C",
        due: { date: "2026-12-06", time: "14:00" },
      }),
    ).toBe("afternoon");
    expect(
      getEffectiveDayPart({
        id: "4",
        title: "D",
        due: { date: "2026-12-06", time: "19:00" },
      }),
    ).toBe("evening");

    const timed = {
      id: "timed",
      title: "Timed",
      start: "2026-12-06",
      start_time: "09:00",
    };
    expect(isTaskInToday(timed, "2026-12-06", "08:59")).toBe(false);
    expect(isTaskInToday(timed, "2026-12-06", "09:00")).toBe(true);
    expect(
      isTaskInToday(
        {
          id: "5",
          title: "Deferred",
          start: "2026-12-10",
          due: { date: "2026-12-06" },
        },
        "2026-12-06",
      ),
    ).toBe(false);
    expect(
      isTaskInToday(
        {
          id: "5b",
          title: "Future morning",
          due: { date: "2026-12-12" },
          day_part: "morning",
        },
        "2026-12-06",
      ),
    ).toBe(false);
    expect(
      isTaskInToday(
        {
          id: "5c",
          title: "Future evening",
          due: { date: "2026-12-12" },
          evening: true,
        },
        "2026-12-06",
      ),
    ).toBe(false);
    expect(
      isTaskInToday(
        { id: "5d", title: "Undated evening", evening: true },
        "2026-12-06",
      ),
    ).toBe(true);
    expect(
      isTaskInToday(
        { id: "6", title: "Deadline today", deadline: "2026-12-06" },
        "2026-12-06",
      ),
    ).toBe(true);
    expect(
      isTaskOverdue(
        { id: "7", title: "Late", due: { date: "2026-12-05" } },
        "2026-12-06",
      ),
    ).toBe(true);

    expect(
      isSectorCarriedOver("2025-W01", new Date("2026-12-06T12:00:00")),
    ).toBe(true);
    expect(
      isSectorCarriedOver("2027-Q1", new Date("2026-12-06T12:00:00")),
    ).toBe(false);
    expect(formatDurationMinutes(95)).toBe("1h 35m");
  });
});

describe("Quick Add pipeline", () => {
  it("parses NLP, creates workspace-scoped missing labels, sets reuse=true on reusable projects, and logs spent time", async () => {
    const calls: Array<{
      url: string;
      method: string;
      body?: Record<string, unknown>;
    }> = [];
    const fakeFetch = vi
      .fn()
      .mockImplementation(async (url: string, init: RequestInit) => {
        const body = init.body
          ? (JSON.parse(String(init.body)) as Record<string, unknown>)
          : undefined;
        calls.push({ url, method: init.method ?? "GET", body });

        if (url.endsWith("/api/v1/quick-add/parse")) {
          return new Response(
            JSON.stringify({
              title: "Buy oat milk",
              fields: {
                project_id: "p-groceries",
                start: "2026-12-25",
                start_time: "09:00",
                priority: 2,
                labels: [{ name: "organic" }],
                spent_minutes: 10,
                links: ["https://example.com/milk"],
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url.endsWith("/api/v1/labels")) {
          return new Response(
            JSON.stringify({
              id: "l-new",
              name: "organic",
              workspace_id: "ws-home",
            }),
            {
              status: 201,
              headers: { "content-type": "application/json" },
            },
          );
        }
        if (url.includes("/api/v1/tasks?") || url.endsWith("/api/v1/tasks")) {
          return new Response(
            JSON.stringify({
              id: "t-reused",
              title: "Buy oat milk",
              reused: "reopened",
            }),
            {
              status: 200,
              headers: { "content-type": "application/json" },
            },
          );
        }
        if (url.endsWith("/api/v1/time-entries")) {
          return Response.json({ id: "logged", ...body }, { status: 201 });
        }
        return new Response(JSON.stringify({ id: "ok" }), {
          status: 201,
          headers: { "content-type": "application/json" },
        });
      });

    const client = testClient({
      serverUrl: "https://todo.example.com",
      apiToken: "ot_test",
      fetchImpl: fakeFetch,
    });

    const res = await executeQuickAdd(client, {
      line: "Buy oat milk #Groceries @organic p2 10m/30m https://example.com/milk",
      workspace: { id: "ws-home", name: "Home", default: false },
      workspaceProjects: [
        {
          id: "p-groceries",
          name: "Groceries",
          reusable: true,
          workspace_id: "ws-home",
        },
      ],
      workspaceLabels: [],
    });

    expect(res.task.reused).toBe("reopened");
    expect(res.createdLabels).toEqual(["organic"]);
    expect(res.loggedMinutes).toBe(10);
    expect(res.attachedLinks).toBe(1);

    const labelCall = calls.find((c) => c.url.endsWith("/api/v1/labels"));
    expect(labelCall?.body).toMatchObject({
      name: "organic",
      workspace_id: "ws-home",
    });

    const taskCall = calls.find((c) => c.url.includes("/api/v1/tasks"));
    expect(taskCall?.body).toMatchObject({
      title: "Buy oat milk",
      project_id: "p-groceries",
      start: "2026-12-25",
      start_time: "09:00",
      reuse: true,
      labels: ["l-new"],
    });
  });

  it("rejects a parsed project that belongs to a different workspace before creating labels or tasks", async () => {
    const calls: string[] = [];
    const fakeFetch = vi.fn().mockImplementation(async (url: string) => {
      calls.push(url);
      if (url.endsWith("/api/v1/quick-add/parse")) {
        return new Response(
          JSON.stringify({
            title: "File taxes",
            fields: {
              project_id: "p-work-only",
              labels: [{ name: "urgent" }],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("{}", { status: 200 });
    });

    const client = testClient({
      serverUrl: "https://todo.example.com",
      apiToken: "ot_test",
      fetchImpl: fakeFetch,
    });

    await expect(
      executeQuickAdd(client, {
        line: "File taxes #WorkOnly @urgent",
        workspace: { id: "ws-home", name: "Home", default: true },
        workspaceProjects: [
          { id: "p-home", name: "Home", workspace_id: "ws-home" },
        ],
        workspaceLabels: [],
      }),
    ).rejects.toThrow(/not in workspace "Home"/i);
    expect(calls).toHaveLength(1);
  });
});

describe("Menu Bar section configuration", () => {
  it("supports toggling, reordering, adding/removing custom project/view sections, and quick-switching primary view", () => {
    let cfg = getDefaultMenuBarConfig();
    expect(cfg.sections.find((s) => s.id === "today")?.enabled).toBe(true);
    expect(cfg.sections.find((s) => s.id === "inbox")?.enabled).toBe(false);

    // Toggle Inbox on and move it up above Today
    cfg = toggleMenuBarSection(cfg, "inbox");
    expect(cfg.sections.find((s) => s.id === "inbox")?.enabled).toBe(true);
    const todayIdxBefore = cfg.sections.findIndex((s) => s.id === "today");
    cfg = moveMenuBarSection(cfg, "inbox", "up");
    expect(cfg.sections.findIndex((s) => s.id === "inbox")).toBe(
      todayIdxBefore,
    );

    // Add a custom project section and make it the count source
    cfg = addMenuBarSection(cfg, {
      id: "project_p1",
      type: "project",
      title: "Groceries",
      targetId: "p1",
      limit: 12,
    });
    cfg = setMenuBarCountSection(cfg, "project_p1");
    expect(cfg.countSectionId).toBe("project_p1");
    expect(cfg.sections.some((s) => s.id === "project_p1" && s.enabled)).toBe(
      true,
    );

    // Quick-switch primary view to Inbox disables other task views but keeps habits & timer
    cfg = selectPrimaryMenuBarView(cfg, {
      id: "inbox",
      type: "inbox",
      title: "Inbox",
      builtin: true,
    });
    expect(cfg.countSectionId).toBe("inbox");
    expect(cfg.sections.find((s) => s.id === "inbox")?.enabled).toBe(true);
    expect(cfg.sections.find((s) => s.id === "today")?.enabled).toBe(false);
    expect(cfg.sections.find((s) => s.id === "project_p1")?.enabled).toBe(
      false,
    );
    expect(cfg.sections.find((s) => s.id === "habits")?.enabled).toBe(true);

    // Removing custom section works, built-in cannot be removed
    cfg = removeMenuBarSection(cfg, "project_p1");
    expect(cfg.sections.some((s) => s.id === "project_p1")).toBe(false);
    cfg = removeMenuBarSection(cfg, "today");
    expect(cfg.sections.some((s) => s.id === "today")).toBe(true);
  });
});
