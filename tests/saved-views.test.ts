import { describe, expect, it, vi } from "vitest";
import { OpenTodoClient, connectionScope } from "../src/api/client";
import { loadSavedViews } from "../src/lib/saved-views";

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
    const result = await loadSavedViews(client, ["a/b", "a/b"]);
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
    const result = await loadSavedViews(client, ["old"]);
    expect(result.old.error).toMatch(/saved task list/);
  });

  it("makes no requests without a list view", async () => {
    const fetchImpl = vi.fn();
    const client = new OpenTodoClient({ serverUrl, apiToken, fetchImpl });
    expect(await loadSavedViews(client, [])).toEqual({});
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
    const views = await loadSavedViews(client, [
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
