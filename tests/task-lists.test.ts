import { testClient } from "./server";
import { describe, expect, it, vi } from "vitest";
import { connectionScope } from "../src/api/client";
import { isTaskAvailable, isTaskBlocked } from "../src/lib/urgency";
import {
  ALL_WORKSPACES_ID,
  resolveCommandWorkspace,
  resolveWorkspaceSelection,
  WorkspacePartitioner,
} from "../src/lib/workspaces";
import {
  projectListTasks,
  loadTaskLists,
  taskListKey,
} from "../src/lib/task-lists";

const serverUrl = "https://todo.example.com/base";
const apiToken = "otw_abcdefgh12345";

describe("OpenTodo connection isolation", () => {
  it("uses explicit, stored, preferred and default workspaces in order for quick commands and tools", () => {
    const home = { id: "home", name: "Home", default: true };
    const work = { id: "work", name: "Work" };
    const list = [home, work];
    const selection = { id: "home", preferred: "Work" };
    expect(resolveCommandWorkspace(list, selection, " WORK ")).toBe(work);
    expect(resolveCommandWorkspace(list, selection)).toBe(home);
    expect(
      resolveCommandWorkspace(list, { ...selection, id: ALL_WORKSPACES_ID }),
    ).toBe(work);
    expect(resolveCommandWorkspace(list, {})).toBe(home);
    expect(() => resolveCommandWorkspace(list, selection, "Wrok")).toThrow(
      /not found/,
    );
    expect(() => resolveCommandWorkspace([], {})).toThrow(/no workspace/i);
  });

  it("resolves IDs before names and rejects ambiguous or stale write destinations", () => {
    const home = { id: "default", name: "work", default: true };
    const exact = { id: "work", name: "Team" };
    const duplicate = { id: "other", name: " TEAM " };
    const list = [home, exact, duplicate];
    expect(resolveCommandWorkspace(list, {}, " work ")).toBe(exact);
    expect(() => resolveCommandWorkspace(list, {}, "team")).toThrow(
      /ambiguous.*workspace ID/,
    );
    expect(() => resolveCommandWorkspace(list, { preferred: "Team" })).toThrow(
      /ambiguous/,
    );
    expect(() => resolveCommandWorkspace(list, { id: "Team" })).toThrow(
      /unavailable/,
    );
    expect(() =>
      resolveCommandWorkspace(list, { preferred: "removed" }),
    ).toThrow(/not found/);
    expect(
      resolveWorkspaceSelection(list, { preferred: "team" }).activeWorkspace,
    ).toBe(home);
    expect(
      resolveCommandWorkspace(list, { id: "other", preferred: "team" }),
    ).toBe(duplicate);
  });

  it("uses a stable digest of the server and entire token, even with matching prefixes", () => {
    const key = connectionScope({ serverUrl, apiToken });
    expect(key).toMatch(/^[a-f0-9]{64}$/);
    expect(
      connectionScope({
        serverUrl: serverUrl + "/",
        apiToken: "  " + apiToken,
      }),
    ).toBe(key);
    expect(connectionScope({ serverUrl, apiToken: apiToken + "6" })).not.toBe(
      key,
    );
    expect(connectionScope({ serverUrl: serverUrl + "2", apiToken })).not.toBe(
      key,
    );
  });

  it("reads scoped preferences and surfaces access errors", async () => {
    const prefs = {
      user: { id: "u" },
      day_parts: true,
      encryption: { enabled: false },
    };
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(Response.json(prefs))
      .mockResolvedValueOnce(
        Response.json({ error: { code: "token_restricted" } }, { status: 403 }),
      )
      .mockResolvedValueOnce(
        Response.json({ error: { code: "unauthorized" } }, { status: 401 }),
      );
    const client = testClient({ serverUrl, apiToken, fetchImpl });
    await expect(client.getMe()).resolves.toEqual(prefs);
    await expect(client.getMe()).rejects.toMatchObject({
      status: 403,
      code: "token_restricted",
    });
    await expect(client.getMe()).rejects.toMatchObject({ status: 401 });
  });
});

describe("server-evaluated saved views", () => {
  it("requests only selected views once, preserving server membership, ordering and warnings", async () => {
    const tasks = [
      { id: "z", title: "Done", completed_at: 123, workspace_id: "work" },
      { id: "a", title: "Open", workspace_id: "personal" },
    ];
    const warnings = ["Unknown label"];
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(Response.json({ tasks, warnings }));
    const client = testClient({ serverUrl, apiToken, fetchImpl });
    const result = await loadTaskLists(client, ["a/b", "a/b"]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledWith(
      serverUrl + "/api/v1/views/a%2Fb/tasks",
      expect.objectContaining({ method: "GET", redirect: "manual" }),
    );
    expect(result["a/b"]).toEqual({ tasks, warnings });
  });

  it("shows a clear error for servers returning a web page at an unsupported API route", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(new Response("<html>OpenTodo</html>"));
    const client = testClient({ serverUrl, apiToken, fetchImpl });
    const result = await loadTaskLists(client, ["old"]);
    expect(result.old.error).toMatch(/update your opentodo server/i);
  });

  it("makes no requests without a list view", async () => {
    const fetchImpl = vi.fn();
    const client = testClient({ serverUrl, apiToken, fetchImpl });
    expect(await loadTaskLists(client, [])).toEqual({});
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("keeps unavailable views separate from empty lists and successful siblings", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ error: { code: "token_restricted" } }, { status: 403 }),
      )
      .mockResolvedValueOnce(
        Response.json(
          { error: { code: "encryption_enabled" } },
          { status: 409 },
        ),
      )
      .mockResolvedValueOnce(
        Response.json({ error: { code: "not_found" } }, { status: 404 }),
      )
      .mockResolvedValueOnce(Response.json({ tasks: [], warnings: null }));
    const client = testClient({ serverUrl, apiToken, fetchImpl });
    const views = await loadTaskLists(client, [
      "limited",
      "encrypted",
      "old",
      "empty",
    ]);
    expect(views.limited.error).toMatch(/workspace/i);
    expect(views.encrypted.error).toMatch(/encrypt/i);
    expect(views.old.error).toMatch(/deleted or is unavailable/i);
    expect(views.empty).toEqual({ tasks: [], warnings: [] });
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });
});

describe("unsaved task queries", () => {
  function queryClient(fetchImpl: typeof fetch) {
    const client = testClient({ serverUrl, apiToken, fetchImpl });
    vi.spyOn(client, "getMe").mockResolvedValue({
      encryption: { enabled: false },
    });
    return client;
  }

  it("checks the account again before each filter, even after a successful query", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ encryption: { enabled: false } }))
      .mockResolvedValueOnce(Response.json({ tasks: [] }))
      .mockResolvedValueOnce(Response.json({ encryption: { enabled: true } }))
      .mockResolvedValueOnce(Response.json({}));
    const client = testClient({ serverUrl, apiToken, fetchImpl });
    await client.queryTasks("p1", "work");
    await expect(client.queryTasks("@secret", "work")).rejects.toThrow(
      /encrypt/i,
    );
    await expect(client.queryTasks("@secret", "work")).rejects.toThrow(
      /update/i,
    );
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
      serverUrl + "/api/v1/me",
      serverUrl + "/api/v1/tasks/query",
      serverUrl + "/api/v1/me",
      serverUrl + "/api/v1/me",
    ]);
    expect(JSON.stringify(fetchImpl.mock.calls)).not.toContain("secret");
  });

  it("keeps live results while typing only within the same connection and workspace", async () => {
    const current = {
      query: "p1",
      workspaceId: "work",
      liveSearchScope: "account-a",
    };
    const next = { ...current, query: "p1 & available" };
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ tasks: [{ id: "old" }] }))
      .mockResolvedValueOnce(Response.json({ tasks: [{ id: "new" }] }));
    const client = queryClient(fetchImpl);
    const previous = await loadTaskLists(client, [current]);
    expect(previous[taskListKey(next)].tasks[0].id).toBe("old");
    expect(
      previous[taskListKey({ ...next, workspaceId: "home" })],
    ).toBeUndefined();
    expect(
      previous[taskListKey({ ...next, liveSearchScope: "account-b" })],
    ).toBeUndefined();
    expect(
      previous[taskListKey({ query: "p1", workspaceId: "work" })],
    ).toBeUndefined();
    const refreshed = await loadTaskLists(client, [next]);
    expect(refreshed[taskListKey(next)].tasks[0].id).toBe("new");
    expect(JSON.parse(fetchImpl.mock.calls[1][1].body)).toEqual({
      query: next.query,
      workspace_id: "work",
    });
  });

  it("keeps the query out of URLs, deduplicates per workspace and preserves server order", async () => {
    const query = "Cost != 100 & @büro";
    const work = { query, workspaceId: "work" };
    const all = { query, workspaceId: ALL_WORKSPACES_ID };
    const tasks = [{ id: "z" }, { id: "a" }];
    const warnings = ["Unknown field"];
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ tasks, warnings }))
      .mockResolvedValueOnce(Response.json({ tasks: [] }));
    const client = queryClient(fetchImpl);
    const result = await loadTaskLists(client, [work, { ...work }, all]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    for (const [url, options] of fetchImpl.mock.calls) {
      expect(url).toBe(serverUrl + "/api/v1/tasks/query");
      expect(options).toMatchObject({ method: "POST", redirect: "manual" });
    }
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toEqual({
      query,
      workspace_id: "work",
    });
    expect(JSON.parse(fetchImpl.mock.calls[1][1].body)).toEqual({ query });
    expect(result[taskListKey(work)]).toEqual({ tasks, warnings });
    expect(result[taskListKey(all)]).toEqual({ tasks: [], warnings: [] });
    await expect(client.queryTasks(query, "")).rejects.toThrow(/workspace/);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it.each([
    [400, "invalid_input", /syntax/],
    [403, "token_restricted", /workspace/i],
    [405, "method_not_allowed", /update your opentodo server/i],
    [409, "encryption_enabled", /encrypt/i],
  ] as const)(
    "distinguishes HTTP %i from a valid empty result",
    async (status, code, message) => {
      const client = queryClient(async (url) =>
        String(url).endsWith("/tasks/query")
          ? Response.json(
              { error: { code, message: "Invalid syntax" } },
              { status },
            )
          : Response.json({ tasks: [{ id: "a" }] }),
      );
      const request = { query: "(", workspaceId: "work" };
      const result = await loadTaskLists(client, [request, "saved"]);
      expect(result[taskListKey(request)].error).toMatch(message);
      expect(result.saved.tasks).toEqual([{ id: "a" }]);
    },
  );
});

describe("effective workspace and availability", () => {
  it.each([
    [{ id: "work" }, "work"],
    [{ id: "gone", preferred: "Work" }, "work"],
    [{ id: "gone", preferred: "missing" }, "home"],
    [{ id: ALL_WORKSPACES_ID, preferred: "Work" }, null],
  ] as const)(
    "sends the effective workspace for %j",
    async (selection, expected) => {
      const workspaces = [
        { id: "home", name: "Personal", default: true },
        { id: "work", name: "Work" },
      ];
      const { selectedId, activeWorkspace } = resolveWorkspaceSelection(
        workspaces,
        selection,
      );
      const fetchImpl = vi
        .fn()
        .mockResolvedValueOnce(Response.json({ tasks: [], task_state: {} }));
      const client = testClient({ serverUrl, apiToken, fetchImpl });
      await client.listTasks({
        workspace_id: selectedId,
        include_deleted: true,
      });
      const params = new URL(fetchImpl.mock.calls[0][0]).searchParams;
      expect(params.get("workspace_id")).toBe(expected);
      expect(params.get("include_state")).toBe("true");
      expect(params.get("include_deleted")).toBe("true");
      expect(activeWorkspace?.id).toBe(expected ?? "home");
    },
  );

  it("uses the server's inherited workspace, logical day and dependencies even for a subset", async () => {
    const rows = [
      {
        id: "first",
        title: "First",
        parent_id: "outside",
        start: "2030-01-02",
      },
      { id: "second", title: "Second" },
      { id: "blocked", title: "Blocked" },
    ];
    const ready = {
      workspace_id: "work",
      available: true,
      blocked: false,
      waiting_in_sequence: false,
      blocks: 0,
    };
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          tasks: rows,
          task_state: {
            first: { ...ready, blocks: 2 },
            second: { ...ready, available: false, waiting_in_sequence: true },
            blocked: { ...ready, available: false, blocked: true },
          },
        }),
      )
      .mockResolvedValueOnce(Response.json({ tasks: rows }));
    const client = testClient({ serverUrl, apiToken, fetchImpl });
    const tasks = await client.listTasks({ workspace_id: "work" });
    const url = new URL(fetchImpl.mock.calls[0][0]);
    expect(url.searchParams.get("include_state")).toBe("true");
    expect(url.searchParams.get("workspace_id")).toBe("work");
    const workspaces = [
      { id: "home", name: "Home", default: true },
      { id: "work", name: "Work" },
    ];
    const part = new WorkspacePartitioner(workspaces, [], tasks);
    expect(part.getTaskWorkspaceId(rows[0])).toBe("work");
    expect(part.filterTasks(tasks, "home")).toHaveLength(0);
    expect(isTaskAvailable(tasks[0])).toBe(true);
    expect(tasks[0].task_state.blocks).toBe(2);
    expect(isTaskBlocked(tasks[1])).toBe(true);
    expect(isTaskBlocked(tasks[2])).toBe(true);
    expect(isTaskAvailable(tasks[1])).toBe(false);
    expect(isTaskAvailable({ ...tasks[0], completed_at: 123 })).toBe(false);
    expect(
      part.getTaskWorkspaceId({
        id: "unpublished",
        title: "New",
        project_id: "home",
      }),
    ).toBe("");
    expect(isTaskAvailable({ id: "unpublished", title: "New" })).toBe(false);
    await expect(client.listTasks()).rejects.toThrow(
      /update your opentodo server/i,
    );
  });
});

it("keeps archived sections out of project lists without removing the tasks from other views", () => {
  const tasks = [
    { id: "a", title: "A", section_id: "old" },
    { id: "b", title: "B", section_id: "new" },
    { id: "c", title: "C" },
  ];
  const sections = [
    { id: "old", project_id: "p", name: "Old", archived_at: 1 },
    { id: "new", project_id: "p", name: "New" },
  ];
  expect(projectListTasks(tasks, sections)).toEqual(tasks.slice(1));
  expect(tasks).toHaveLength(3);
});

it.each([null, "someday"])(
  "clears start time when moving a start date to %s",
  async (start) => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(Response.json({ id: "a", title: "A" }));
    const client = testClient({ serverUrl, apiToken, fetchImpl });
    await client.updateTask("a", { start });
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toEqual({
      start,
      start_time: null,
    });
  },
);
