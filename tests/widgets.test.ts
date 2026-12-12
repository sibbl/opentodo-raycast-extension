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
  title: "A",
  project_id: "studio",
  due: { date: today },
};
const tasks: Task[] = [
  task,
  { ...task, id: "b", project_id: "child", due: { date: tomorrow } },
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
    expect(ids(widgetTasks(tasks, "upcoming", today))).toEqual(["b", "d"]);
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
  it("prefers the current timer over a pin and hides unavailable focus tasks", () => {
    const running = { id: "t", taskId: "a", startedAt: 1, endedAt: null };
    expect(widgetFocus(partitioner, tasks, running, "c")?.task.id).toBe("a");
    expect(widgetFocus(partitioner, tasks, null, "c")?.task.id).toBe("c");
    for (const id of ["b", "done", "deleted", "unknown"])
      expect(widgetFocus(partitioner, tasks, null, id)).toBeUndefined();
  });
});
