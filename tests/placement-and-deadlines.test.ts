import { describe, expect, it, vi } from "vitest";
import { taskPlacementPatch } from "../src/lib/workspaces";
import { testClient } from "./server";

describe("placement on task edits", () => {
  const home = { id: "home", name: "Personal", default: true };
  const work = { id: "work", name: "Work" };
  const task = { id: "one", title: "Original", workspace_id: "work" };
  const placement = {
    originalWorkspaceId: "work",
    workspace: work,
    projectId: "",
    sectionId: "",
    isScopedToken: false,
  };

  it("omits placement on a title edit while a saved result is newer than its state", () => {
    expect(
      taskPlacementPatch(task, {
        ...placement,
        originalWorkspaceId: "",
        workspace: undefined,
      }),
    ).toEqual({});
    expect(
      taskPlacementPatch(task, {
        ...placement,
        originalWorkspaceId: "",
        workspace: home,
      }),
    ).toEqual({});
  });

  it("preserves the inherited workspace and project and section on ordinary edits", () => {
    expect(taskPlacementPatch(task, placement)).toEqual({});
    expect(
      taskPlacementPatch(
        { ...task, project_id: "p", section_id: "s" },
        { ...placement, projectId: "p", sectionId: "s" },
      ),
    ).toEqual({});
  });

  it("sends explicit moves, including a scoped token's default Inbox", () => {
    expect(
      taskPlacementPatch(task, { ...placement, workspace: home }),
    ).toMatchObject({ workspace_id: null, project_id: null });
    expect(
      taskPlacementPatch(task, {
        ...placement,
        workspace: home,
        isScopedToken: true,
      }),
    ).toMatchObject({ workspace_id: "home", project_id: null });
    expect(
      taskPlacementPatch(task, { ...placement, projectId: "p" }),
    ).toMatchObject({ workspace_id: null, project_id: "p" });
    expect(
      taskPlacementPatch(
        { ...task, project_id: "p", section_id: "s" },
        { ...placement, projectId: "p" },
      ),
    ).toEqual({ section_id: null });
  });
});

describe("widget refresh deadline", () => {
  const config = {
    serverUrl: "https://todo.example.com",
    apiToken: "otw_short",
  };
  it("shares the same deadline across metadata and a following scoped task read", async () => {
    const signal = AbortSignal.timeout(24000);
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      Response.json({
        encryption: { enabled: false },
        workspaces: [],
        projects: [],
        tasks: [],
        task_state: {},
      }),
    );
    const client = testClient({ ...config, fetchImpl });
    await Promise.all([
      client.getMe(signal),
      client.listWorkspaces(signal),
      client.listProjects(undefined, signal),
    ]);
    await client.listTasks({ workspace_id: "work" }, signal);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    expect(
      fetchImpl.mock.calls
        .map(([, init]) => init?.signal)
        .every((s) => s === signal),
    ).toBe(true);
  });

  it("cancels the retry delay without starting a second fetch after expiry", async () => {
    const abort = new AbortController();
    const fetchImpl = vi.fn(async () => {
      abort.abort();
      return new Response(null, {
        status: 429,
        headers: { "Retry-After": "0" },
      });
    });
    const client = testClient({ ...config, fetchImpl });
    await expect(client.listTasks({}, abort.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
