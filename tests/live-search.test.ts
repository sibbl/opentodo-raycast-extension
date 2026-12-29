import { expect, it, vi } from "vitest";
import type { Task } from "../src/api/types";
import { taskListKey, type TaskListRequest } from "../src/lib/task-lists";
import SearchCommand from "../src/search";

const tasks = Array.from({ length: 106 }, (_, i) => ({
  id: String(106 - i),
  title: `Match ${i}`,
}));

vi.mock("react", () => ({
  useMemo: (fn: () => unknown) => fn(),
  useState: (initial: string) => [
    initial === "all" ? "filter" : "available",
    vi.fn(),
  ],
}));
vi.mock("@raycast/api", () => ({
  Icon: {},
  List: { Dropdown: { Item: "Item" }, Section: "Section" },
}));
vi.mock("../src/api/instance", () => ({ getExtensionPreferences: () => ({}) }));
vi.mock("../src/lib/ui", () => ({ shortcutLabels: {} }));
vi.mock("../src/lib/cache", () => ({ scopePrefix: () => "connection" }));
vi.mock("../src/components/TaskListItem", () => ({
  TaskListItem: "TaskListItem",
}));
vi.mock("../src/components/WorkspaceSwitcherAction", () => ({}));
vi.mock("../src/components/OpenTodoErrorView", () => ({}));
vi.mock("../src/hooks/useWorkspace", () => ({
  useWorkspaceSelection: () => ({
    selection: { id: "work" },
    resolve: () => ({ selectedId: "work", isLoaded: true }),
  }),
}));
vi.mock("../src/hooks/useOpenTodoData", () => ({
  useOpenTodoData: () => ({ data: { tasks: [] }, partitioner: {} }),
}));
vi.mock("../src/hooks/useTaskLists", () => ({
  useTaskLists: (_core: unknown, [request]: TaskListRequest[]) => ({
    views: { [taskListKey(request)]: { tasks, warnings: ["Unknown label"] } },
  }),
}));

it("shows all live query matches in server order with the full count and warnings", () => {
  const list = SearchCommand();
  const section = list.props.children.props.children[0];
  expect(section.props.title).toBe("Filter Matches (106)");
  expect(section.props.subtitle).toBe("Unknown label");
  expect(
    section.props.children.map(
      (row: { props: { task: Task } }) => row.props.task.id,
    ),
  ).toEqual(tasks.map((task) => task.id));
});
