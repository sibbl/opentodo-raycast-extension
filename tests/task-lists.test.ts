import { describe, expect, it, vi } from "vitest";
import { OpenTodoClient, connectionScope } from "../src/api/client";
import { computeTaskAvailability, isTaskAvailable } from "../src/lib/urgency";
import { ALL_WORKSPACES_ID, WorkspacePartitioner } from "../src/lib/workspaces";
import { loadTaskLists, taskListKey } from "../src/lib/task-lists";

const serverUrl = "https://todo.example.com/base";
const apiToken = "otw_abcdefgh12345";

describe("OpenTodo connection isolation", () => {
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

  it("handles restricted account preferences without hiding authentication errors", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ error: { code: "token_restricted" } }, { status: 403 }),
      )
      .mockResolvedValueOnce(
        Response.json({ error: { code: "unauthorized" } }, { status: 401 }),
      );
    const client = new OpenTodoClient({ serverUrl, apiToken, fetchImpl });
    await expect(client.getMe()).resolves.toBeNull();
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
    const client = new OpenTodoClient({ serverUrl, apiToken, fetchImpl });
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
    const client = new OpenTodoClient({ serverUrl, apiToken, fetchImpl });
    const result = await loadTaskLists(client, ["old"]);
    expect(result.old.error).toMatch(/filtered task list/);
  });

  it("makes no requests without a list view", async () => {
    const fetchImpl = vi.fn();
    const client = new OpenTodoClient({ serverUrl, apiToken, fetchImpl });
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
    const client = new OpenTodoClient({ serverUrl, apiToken, fetchImpl });
    const views = await loadTaskLists(client, [
      "limited",
      "encrypted",
      "old",
      "empty",
    ]);
    expect(views.limited.error).toMatch(/workspace/i);
    expect(views.encrypted.error).toMatch(/encrypt/i);
    expect(views.old.error).toBeTruthy();
    expect(views.empty).toEqual({ tasks: [], warnings: [] });
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });
});

describe("unsaved task queries", () => {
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
    const client = new OpenTodoClient({ serverUrl, apiToken, fetchImpl });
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
    const client = new OpenTodoClient({ serverUrl, apiToken, fetchImpl });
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
    [405, "method_not_allowed", /update opentodo/i],
    [409, "encryption_enabled", /encrypt/i],
  ] as const)(
    "distinguishes HTTP %i from a valid empty result",
    async (status, code, message) => {
      const fetchImpl = vi
        .fn()
        .mockResolvedValueOnce(
          Response.json(
            { error: { code, message: "Invalid syntax" } },
            { status },
          ),
        )
        .mockResolvedValueOnce(Response.json({ tasks: [{ id: "a" }] }));
      const client = new OpenTodoClient({ serverUrl, apiToken, fetchImpl });
      const request = { query: "(", workspaceId: "work" };
      const result = await loadTaskLists(client, [request, "saved"]);
      expect(result[taskListKey(request)].error).toMatch(message);
      expect(result.saved.tasks).toEqual([{ id: "a" }]);
    },
  );
});

describe("effective workspace and availability", () => {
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
    const client = new OpenTodoClient({ serverUrl, apiToken, fetchImpl });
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
    const state = computeTaskAvailability(tasks, [], []);
    expect(isTaskAvailable(tasks[0], state, "2030-01-01")).toBe(true);
    expect(state.blocksCountById.get("first")).toBe(2);
    expect(state.waitingInSequenceIds.has("second")).toBe(true);
    expect(state.blockedByDepIds.has("blocked")).toBe(true);
    expect(isTaskAvailable(tasks[1], state)).toBe(false);
    const legacy = await client.listTasks();
    expect(legacy).toEqual(rows);
    expect(
      isTaskAvailable(
        legacy[0],
        computeTaskAvailability(legacy, [], []),
        "2030-01-01",
      ),
    ).toBe(false);
  });
});
