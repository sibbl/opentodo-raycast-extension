import { taskState, testClient } from "./server";
import { describe, expect, it, vi } from "vitest";
import type { Task, TimeEntry } from "../src/api/types";
import {
  activeBlock,
  blockEnd,
  finishStretch,
  focusChoices,
} from "../src/lib/focus";
import { WorkspacePartitioner, ALL_WORKSPACES_ID } from "../src/lib/workspaces";

const today = "2026-12-12";
const first: Task = {
  id: "first",
  task_state: taskState("a"),
  title: "A",
  due: { date: today },
  priority: 1,
  project_id: "home",
};
const tasks: Task[] = [
  {
    ...first,
    id: "blocked",
    task_state: taskState("a", { available: false, blocked: true }),
  },
  { ...first, id: "closed", completed_at: 123 },
  { ...first, id: "habit", habit: true },
  { ...first, id: "disabled", project_id: "work", task_state: taskState("w") },
  { ...first, id: "hidden", project_id: "archived" },
  {
    ...first,
    id: "later",
    task_state: taskState("a", { available: false }),
    start: "2026-12-13",
  },
  first,
  { ...first, id: "second", priority: 2 },
  { ...first, id: "undated", due: null },
];
const projects = [
  { id: "home", name: "Home" },
  { id: "work", name: "Work", workspace_id: "w" },
  { id: "archived", name: "History", archived: true },
];
const partitioner = new WorkspacePartitioner(
  [
    { id: "a", name: "Personal", default: true },
    { id: "w", name: "Work", features: { focus: false } },
  ],
  projects,
  tasks,
);
const scope = { workspaceId: ALL_WORKSPACES_ID };
const data = { tasks, projects };

describe("Focus launcher", () => {
  it("uses the pin, then today's focus list, then the best available task", () => {
    const focusList = { focus_date: today, focus: ["blocked", "second"] };
    expect(
      focusChoices(
        partitioner,
        { ...data, focusList, pinnedId: "undated" },
        scope,
        today,
        true,
      ).selected?.id,
    ).toBe("undated");
    expect(
      focusChoices(partitioner, { ...data, focusList }, scope, today, true)
        .selected?.id,
    ).toBe("second");
    expect(
      focusChoices(
        partitioner,
        {
          ...data,
          pinnedId: "blocked",
          focusList: { ...focusList, focus_date: "2026-12-11" },
        },
        scope,
        today,
        true,
      ).selected?.id,
    ).toBe("first");
  });
  it("keeps the picker scoped and lets users turn off suggestions", () => {
    const choices = focusChoices(partitioner, data, scope, today, false);
    expect(choices.selected).toBeUndefined();
    expect(choices.tasks.map((t) => t.id).sort()).toEqual([
      "blocked",
      "first",
      "later",
      "second",
      "undated",
    ]);
    expect(
      focusChoices(
        partitioner,
        { ...data, pinnedId: "first" },
        { workspaceId: "w" },
        today,
        true,
      ).tasks,
    ).toEqual([]);
    expect(
      focusChoices(
        partitioner,
        data,
        { ...scope, projectId: "work" },
        today,
        true,
      ).tasks,
    ).toEqual([]);
  });
  it("starts via the strict REST schema with an idempotency key", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(
        Response.json(
          { id: "timer", taskId: "a", startedAt: 1, endedAt: null },
          { status: 201 },
        ),
      );
    const client = testClient({
      serverUrl: "https://todo.example.com",
      apiToken: "ot_demo",
      fetchImpl,
    });
    await client.startTimer("a");
    const init = fetchImpl.mock.calls[0][1] as RequestInit;
    expect(JSON.parse(String(init.body))).toEqual({ taskId: "a" });
    expect(new Headers(init.headers).get("Idempotency-Key")).toBeTruthy();
  });

  it.each([429, 503])(
    "does not automatically retry timer starts on HTTP %i",
    async (status) => {
      const fetchImpl = vi
        .fn()
        .mockResolvedValueOnce(
          Response.json(
            { error: { code: "busy" } },
            { status, headers: { "Retry-After": "0" } },
          ),
        );
      const client = testClient({
        serverUrl: "https://todo.example.com",
        apiToken: "ot_demo",
        fetchImpl,
      });
      await expect(client.startTimer("a")).rejects.toMatchObject({ status });
      expect(fetchImpl).toHaveBeenCalledOnce();
    },
  );
});

describe("Focus timing", () => {
  const entry: TimeEntry = {
    id: "timer",
    taskId: "first",
    startedAt: 1000,
    endedAt: null,
  };
  const block = {
    entryId: entry.id,
    taskId: entry.taskId,
    durationMs: 25 * 60000,
    elapsedMs: 0,
  };
  it("only controls the correct entry and never takes over a native session", () => {
    expect(activeBlock(block, entry)).toEqual(block);
    expect(activeBlock(block, null)).toBeUndefined();
    expect(activeBlock(block, { ...entry, id: "another" })).toBeUndefined();
    expect(
      activeBlock(block, { ...entry, focus: { mode: "pomodoro" } }),
    ).toBeUndefined();
  });
  it("excludes breaks, caps work at the target, and permits extension", () => {
    const pause = finishStretch(block, entry, entry.startedAt + 5 * 60000);
    expect(pause.paused?.elapsedMs).toBe(5 * 60000);
    expect(activeBlock(pause.paused, null)).toEqual(pause.paused);
    const next = {
      ...entry,
      id: "next",
      startedAt: entry.startedAt + 10 * 60000,
    };
    const resumed = { ...pause.paused!, entryId: next.id };
    expect(blockEnd(resumed, next)).toBe(next.startedAt + 20 * 60000);
    expect(finishStretch(resumed, next, next.startedAt + 31 * 60000)).toEqual({
      endedAt: next.startedAt + 20 * 60000,
      paused: undefined,
    });
    expect(blockEnd({ ...resumed, durationMs: 30 * 60000 }, next)).toBe(
      next.startedAt + 25 * 60000,
    );
  });
  it("tracks open-ended time without a deadline", () => {
    const open = { ...block, durationMs: null };
    expect(blockEnd(open, entry)).toBeUndefined();
    expect(finishStretch(open, entry, 3601000).paused?.elapsedMs).toBe(3600000);
  });
});
