import { taskState } from "./server";
import { describe, expect, it } from "vitest";
import type { Task, Project, Workspace } from "../src/api/types";
import { WorkspacePartitioner, ALL_WORKSPACES_ID } from "../src/lib/workspaces";
import { widgetFocus, widgetScope, widgetTasks } from "../src/lib/widgets";

const workspaces: Workspace[] = [
  { id: "home", name: "Personal", default: true },
  { id: "work", name: "Work", features: { habits: false, focus: false } },
];
const projects: Project[] = [
  { id: "studio", name: "Studio", workspace_id: "home" },
  { id: "office", name: "Office", workspace_id: "work" },
  { id: "child", name: "Studio", parent_id: "office" },
];
const today = "2026-12-12";
const tomorrow = "2026-12-13";
const task: Task = {
  id: "a",
  task_state: taskState("home"),
  title: "A",
  project_id: "studio",
  due: { date: today },
};
const tasks: Task[] = [
  task,
  {
    ...task,
    id: "b",
    project_id: "child",
    task_state: taskState("work"),
    due: { date: tomorrow },
  },
  { ...task, id: "c", due: { date: "2026-12-11" } },
  { ...task, id: "d", due: null, deadline: tomorrow },
  { ...task, id: "e", due: null },
  { ...task, id: "f", due: null, start: tomorrow },
  { ...task, id: "deleted", deleted_at: 1 },
  { ...task, id: "done", completed_at: 1 },
  { ...task, id: "habit", habit: true },
];
const partitioner = new WorkspacePartitioner(workspaces, projects, tasks);
const ids = (rows: Task[]) => rows.map((t) => t.id);

describe("Root Search widgets", () => {
  it("limits the project lookup to its inherited workspace and rejects ambiguous or unknown filters", () => {
    expect(widgetScope(partitioner, projects, "home", {})).toEqual({
      workspaceId: "home",
    });
    expect(
      widgetScope(partitioner, projects, "home", { workspace: "*" }),
    ).toEqual({ workspaceId: ALL_WORKSPACES_ID });
    expect(
      widgetScope(partitioner, projects, "home", {
        workspace: "WORK",
        project: "studio",
      }),
    ).toEqual({ workspaceId: "work", projectId: "child" });
    for (const prefs of [
      { workspace: "missing" },
      { workspace: "*", project: "Studio" },
      { workspace: "home", project: "child" },
    ]) {
      expect(
        widgetScope(partitioner, projects, "home", prefs).error,
      ).toBeTruthy();
    }
  });
  it("keeps overdue tasks in Today, matches exact tomorrow dates, and includes undated tasks only in All", () => {
    expect(ids(widgetTasks(tasks, "today", today))).toEqual(["c", "a"]);
    expect(ids(widgetTasks(tasks, "tomorrow", today)).sort()).toEqual([
      "b",
      "d",
      "f",
    ]);
    expect(ids(widgetTasks(tasks, "upcoming", today))).toEqual(["b", "d", "f"]);
    expect(ids(widgetTasks(tasks, "all", today)).sort()).toEqual([
      "a",
      "b",
      "c",
      "d",
      "e",
      "f",
    ]);
    expect(ids(widgetTasks(tasks, "all", today, "child"))).toEqual(["b"]);
    expect(
      widgetTasks(
        Array.from({ length: 15 }, (_, i) => ({ ...task, id: String(i) })),
        "today",
        today,
      ),
    ).toHaveLength(12);
  });
  it("includes starts through the seventh day and excludes deferred and Someday tasks beyond the window", () => {
    const items = [
      { ...task, id: "last", due: null, start: "2026-12-19" },
      { ...task, id: "far", due: null, start: "2026-12-20" },
      { ...task, id: "someday", due: { date: tomorrow }, start: "someday" },
      { ...task, id: "tomorrow", due: { date: "2027-01-01" }, start: tomorrow },
      { ...task, id: "deferred", due: { date: tomorrow }, start: "2026-12-20" },
      { ...task, id: "today", due: null, start: today },
    ];
    expect(ids(widgetTasks(items, "upcoming", today)).sort()).toEqual([
      "last",
      "tomorrow",
    ]);
  });
  it("keeps running task titles and actions inside the selected workspace and project", () => {
    const running = { id: "t", taskId: "a", startedAt: 1, endedAt: null };
    expect(
      widgetFocus(partitioner, tasks, running, {
        workspaceId: "home",
        projectId: "studio",
      })?.id,
    ).toBe("a");
    expect(
      widgetFocus(partitioner, tasks, running, { workspaceId: "work" }),
    ).toBeUndefined();
    expect(
      widgetFocus(partitioner, tasks, running, {
        workspaceId: "home",
        projectId: "other",
      }),
    ).toBeUndefined();
    for (const taskId of ["done", "deleted", "unknown"])
      expect(
        widgetFocus(
          partitioner,
          tasks,
          { ...running, taskId },
          { workspaceId: "home" },
        ),
      ).toBeUndefined();
  });
});

describe("timer visibility", () => {
  const scope = { workspaceId: ALL_WORKSPACES_ID };
  const running = { id: "timer", taskId: "b", startedAt: 1, endedAt: null };
  it("keeps ordinary timers visible even when focus is disabled", () => {
    expect(widgetFocus(partitioner, tasks, running, scope)?.id).toBe("b");
    expect(
      widgetFocus(
        partitioner,
        tasks,
        {
          ...running,
          focus: { mode: "pomodoro" },
        },
        scope,
      ),
    ).toBeUndefined();
  });
  it("hides timers if time tracking is disabled", () => {
    const restricted = new WorkspacePartitioner(
      [{ id: "work", name: "Work", features: { "time-tracking": false } }],
      projects,
      tasks,
    );
    expect(widgetFocus(restricted, tasks, running, scope)).toBeUndefined();
  });
});
