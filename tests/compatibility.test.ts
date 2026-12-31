import { describe, expect, it, vi } from "vitest";
import { OpenTodoClient } from "../src/api/client";
import { currentApi, taskState, testClient } from "./server";

const serverUrl = "https://todo.example.com/base";
const apiToken = "otw_limited";
const openApiUrl = serverUrl + "/api/v1/openapi.json";
const hint = /update your opentodo server/i;

describe("OpenTodo server requirements", () => {
  it("checks once across parallel calls and accepts a development build with the required API", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (url) =>
      Response.json(
        url === openApiUrl
          ? { ...currentApi, info: { version: "dev" } }
          : {
              tasks: [],
              task_state: {},
              workspaces: [],
              encryption: { enabled: false },
            },
      ),
    );
    const client = new OpenTodoClient({ serverUrl, apiToken, fetchImpl });
    await Promise.all([
      client.getMe(),
      client.listTasks(),
      client.listWorkspaces(),
    ]);
    await client.listTasks();
    expect(
      fetchImpl.mock.calls.filter(([url]) => url === openApiUrl),
    ).toHaveLength(1);
    expect(fetchImpl).toHaveBeenNthCalledWith(
      1,
      openApiUrl,
      expect.objectContaining({ method: "GET", redirect: "manual" }),
    );
  });

  it.each([
    ["no note list", { "/api/v1/notes": { post: {} } }],
    ["no note create", { "/api/v1/notes": { get: {} } }],
    ["no note append", { "/api/v1/notes/{id}/append": {} }],
    ["no append id", { "/api/v1/notes/{id}/append": { post: {} } }],
    ["no daily note", { "/api/v1/daily-notes/{day}": {} }],
    [
      "no daily date",
      { "/api/v1/daily-notes/{day}": { put: { parameters: [] } } },
    ],
    ["no timer start", { "/api/v1/time-entries": { get: {} } }],
    ["no timer patch", { "/api/v1/time-entries/{id}": {} }],
    ["no running entry", { "/api/v1/time-entries/running": {} }],
    ["no query", { "/api/v1/tasks/query": {} }],
    ["no saved lists", { "/api/v1/views/{id}/tasks": {} }],
    [
      "no task state",
      { "/api/v1/tasks": { get: { parameters: [{ name: "workspace_id" }] } } },
    ],
    [
      "no workspace filter",
      { "/api/v1/tasks": { get: { parameters: [{ name: "include_state" }] } } },
    ],
  ] as const)(
    "shows an upgrade hint before any read or write with %s",
    async (_, missing) => {
      const fetchImpl = vi.fn().mockResolvedValueOnce(
        Response.json({
          info: { version: "99.0.0" },
          paths: { ...currentApi.paths, ...missing },
        }),
      );
      const client = new OpenTodoClient({ serverUrl, apiToken, fetchImpl });
      const results = await Promise.allSettled([
        client.listTasks(),
        client.createTask({ title: "Do not write" }),
      ]);
      for (const result of results) {
        expect(result).toMatchObject({
          status: "rejected",
          reason: { message: expect.stringMatching(hint) },
        });
      }
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(fetchImpl.mock.calls[0][0]).toBe(openApiUrl);
    },
  );

  it("requires a real encryption flag and allows a retry after upgrade", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(
        Response.json({ encryption: { enabled: "false" } }),
      )
      .mockResolvedValueOnce(Response.json({ encryption: { enabled: false } }));
    const client = testClient({ serverUrl, apiToken, fetchImpl });
    await expect(client.getMe()).rejects.toThrow(hint);
    await expect(client.getMe()).rejects.toThrow(hint);
    await expect(client.getMe()).resolves.toEqual({
      encryption: { enabled: false },
    });
  });

  it("keeps a non-API page distinct from an older OpenTodo server", async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(
      new Response("<html>Login</html>", {
        headers: { "Content-Type": "text/html" },
      }),
    );
    const client = new OpenTodoClient({ serverUrl, apiToken, fetchImpl });
    await expect(client.listTasks()).rejects.toThrow(/server URL/i);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("distinguishes a missing API route from a missing view", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json(
          {
            error: {
              code: "not_found",
              message: "unknown API route: /api/v1/views/one/tasks",
            },
          },
          { status: 404 },
        ),
      )
      .mockResolvedValueOnce(
        Response.json(
          { error: { code: "not_found", message: "not found" } },
          { status: 404 },
        ),
      );
    const client = testClient({ serverUrl, apiToken, fetchImpl });
    await expect(client.listViewTasks("one")).rejects.toThrow(hint);
    await expect(client.listViewTasks("two")).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    });
  });

  it("does not substitute the local date when the server omits its logical habit day", async () => {
    const client = testClient({
      serverUrl,
      apiToken,
      fetchImpl: async () => Response.json({ habits: [] }),
    });
    await expect(client.listHabits()).rejects.toThrow(hint);
  });

  it.each([
    { warnings: "Unknown label" },
    { warnings: [null] },
    { warnings: [42] },
  ])(
    "rejects malformed saved and live filter warnings (%j) and accepts a retry",
    async ({ warnings }) => {
      const fetchImpl = vi
        .fn()
        .mockResolvedValueOnce(Response.json({ tasks: [], warnings }))
        .mockResolvedValueOnce(Response.json({ tasks: [], warnings }))
        .mockResolvedValueOnce(
          Response.json({ tasks: [], warnings: ["Unknown label"] }),
        );
      const client = testClient({ serverUrl, apiToken, fetchImpl });
      vi.spyOn(client, "getMe").mockResolvedValue({
        encryption: { enabled: false },
      });
      await expect(client.listViewTasks("saved")).rejects.toThrow(hint);
      await expect(client.queryTasks("@missing", "work")).rejects.toThrow(hint);
      await expect(client.queryTasks("@missing", "work")).resolves.toEqual({
        tasks: [],
        warnings: ["Unknown label"],
      });
    },
  );

  it("checks again after an upgrade and never caches a failed check", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ error: { code: "not_found" } }, { status: 404 }),
      )
      .mockResolvedValueOnce(Response.json(currentApi))
      .mockResolvedValueOnce(Response.json({ tasks: [], task_state: {} }));
    const client = new OpenTodoClient({ serverUrl, apiToken, fetchImpl });
    await expect(client.listTasks()).rejects.toThrow(hint);
    await expect(client.listTasks()).resolves.toEqual([]);
  });

  it("preserves authentication, redirect and connection errors during discovery", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ error: { code: "unauthorized" } }, { status: 401 }),
      )
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { location: "https://another.invalid" },
        }),
      )
      .mockRejectedValueOnce(new Error("offline"));
    const client = new OpenTodoClient({ serverUrl, apiToken, fetchImpl });
    await expect(client.getMe()).rejects.toMatchObject({ status: 401 });
    await expect(client.getMe()).rejects.toMatchObject({
      code: "unexpected_redirect",
    });
    await expect(client.getMe()).rejects.toThrow("offline");
    expect(fetchImpl.mock.calls.every(([url]) => url === openApiUrl)).toBe(
      true,
    );
  });
});

describe("task state is required", () => {
  it.each([
    ["an empty list without state", { tasks: [] }],
    ["a missing map", { tasks: [{ id: "a" }] }],
    ["an array", { tasks: [], task_state: [] }],
    [
      "a missing entry",
      {
        tasks: [{ id: "a" }, { id: "b" }],
        task_state: { a: taskState("home") },
      },
    ],
    [
      "a partial entry",
      { tasks: [{ id: "a" }], task_state: { a: { workspace_id: "home" } } },
    ],
    [
      "a task in a different workspace",
      { tasks: [{ id: "a" }], task_state: { a: taskState("other") } },
    ],
  ] as const)(
    "rejects %s instead of guessing placement or availability",
    async (_, body) => {
      const client = testClient({
        serverUrl,
        apiToken,
        fetchImpl: async () => Response.json(body),
      });
      await expect(client.listTasks({ workspace_id: "home" })).rejects.toThrow(
        hint,
      );
    },
  );
});

it.each([
  {},
  { id: "one", title: false },
  { id: "other", title: "Different task" },
  { id: "one", title: "Task", description: 1 },
])("requires an identifiable task before editing (%j)", async (response) => {
  const fetchImpl = vi.fn().mockResolvedValue(Response.json(response));
  await expect(
    testClient({ serverUrl, apiToken, fetchImpl }).getTask("one"),
  ).rejects.toThrow(hint);
});

it("accepts untitled notes and tasks without inserting a display title into the API data", async () => {
  const notes = [
    { id: "a" },
    { id: "b", title: "" },
    { id: "c", description: "Body" },
  ];
  const task = { id: "one", description: "Details" };
  const daily = { id: "today", day: "2026-12-27" };
  const fetchImpl = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ notes }))
    .mockResolvedValueOnce(Response.json(task))
    .mockResolvedValueOnce(Response.json(daily));
  const client = testClient({ serverUrl, apiToken: "ot_test", fetchImpl });
  await expect(client.listNotes()).resolves.toStrictEqual(notes);
  await expect(client.getTask(task.id)).resolves.toStrictEqual(task);
  await expect(client.getOrCreateDailyNote(daily.day)).resolves.toStrictEqual(
    daily,
  );
});

describe("daily note responses", () => {
  const day = "2026-12-27";
  const note = { id: "n", title: day, day };
  it.each([
    { ...note, day: "2026-12-28" },
    { ...note, deleted_at: 5 },
    { ...note, id: "" },
    { ...note, description: 5 },
    { ...note, title: 5 },
    { ...note, workspace_id: false },
    { ...note, project_id: ["foreign"] },
  ])("rejects a mismatched or malformed daily note (%j)", async (response) => {
    const client = testClient({
      serverUrl,
      apiToken,
      fetchImpl: async () => Response.json(response),
    });
    await expect(client.getOrCreateDailyNote(day)).rejects.toThrow(hint);
  });

  it("does not mistake an incomplete list for a missing daily note or an unconfirmed append for success", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(Response.json({ notes: [{ day }] }))
      .mockResolvedValueOnce(Response.json({ append_id: "another" }));
    const client = testClient({ serverUrl, apiToken, fetchImpl });
    await expect(client.listNotes()).rejects.toThrow(hint);
    await expect(client.listNotes()).rejects.toThrow(hint);
    await expect(client.appendNote("n", "Text")).rejects.toThrow(hint);
  });
});
