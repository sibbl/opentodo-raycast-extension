import { expect, it, vi } from "vitest";
import { ServerUpdateRequiredError } from "../src/api/errors";
import { taskState } from "./server";
import { WorkspacePartitioner } from "../src/lib/workspaces";
import TimeTrackerCommand from "../src/time-tracker";

const workspaces = [
  { id: "home", name: "Home", default: true },
  { id: "work", name: "Work" },
];
const tasks = workspaces.map(({ id }) => ({
  id,
  title: id,
  task_state: taskState(id),
}));
const startedAt = Date.now() - 300000;
const entries = tasks.map(({ id }) => ({
  id,
  taskId: id,
  taskTitle: id + " entry",
  startedAt,
  endedAt: Date.now(),
  minutes: 5,
}));
const runningEntry = {
  ...entries[0],
  taskTitle: "private timer",
  endedAt: null,
};
const partitioner = new WorkspacePartitioner(workspaces, [], tasks);
const data = { workspaces, tasks, runningEntry };
const state = { isLoaded: false, activeWorkspace: workspaces[1] };
const core = vi.fn();
const pages = { entries, scope: "server-token" };
let pageError: Error | undefined;
vi.mock("@raycast/api", () => ({
  List: { Dropdown: { Item: "Item" } },
  Action: { Style: {} },
  ActionPanel: {},
  Icon: {},
  Color: {},
  Keyboard: { Shortcut: { Common: {} } },
}));
vi.mock("@raycast/utils", () => ({
  useCachedPromise: () => ({ data: pages, error: pageError }),
}));
vi.mock("react", () => ({
  useState: (initial: unknown) => [initial, vi.fn()],
  useMemo: (fn: () => unknown) => fn(),
}));
vi.mock("../src/api/instance", () => ({
  getExtensionPreferences: () => ({ serverUrl: "https://example.org" }),
}));
vi.mock("../src/lib/ui", () => ({ shortcutLabels: {} }));
vi.mock("../src/lib/cache", () => ({ scopePrefix: () => "server-token" }));
vi.mock("../src/hooks/useWorkspace", () => ({
  useWorkspaceSelection: () => ({
    selection: { id: "work" },
    resolve: () => state,
  }),
}));
vi.mock("../src/hooks/useOpenTodoData", () => ({
  useOpenTodoData: (options: unknown) => core(options),
}));
vi.mock("../src/components/OpenTodoErrorView", () => ({
  OpenTodoErrorView: "ErrorView",
}));
vi.mock("../src/components/WorkspaceFeatureDisabledView", () => ({}));
vi.mock("../src/components/WorkspaceSwitcherAction", () => ({
  WorkspaceSwitcherAction: "WorkspaceSwitcher",
}));

it("shows only the selected workspace's totals once selection and tasks are available", () => {
  core.mockReturnValue({ data, partitioner });
  expect(TimeTrackerCommand().props.children).toBeNull();
  state.isLoaded = true;
  core.mockReturnValue({ partitioner: null });
  expect(TimeTrackerCommand().props.children).toBeNull();
  core.mockReturnValue({ data, partitioner });
  const result = JSON.stringify(TimeTrackerCommand().props.children);
  expect(core).toHaveBeenCalledWith({ workspace: { id: "work" } });
  expect(result).toContain("work entry");
  expect(result).toContain("Total: 5m");
  expect(result).not.toContain("home entry");
  expect(result).not.toContain("private timer");
  pages.scope = "old-connection";
  expect(JSON.stringify(TimeTrackerCommand().props.children)).not.toContain(
    "work entry",
  );
});

it("surfaces the update prompt if a new page is malformed despite cached totals", () => {
  core.mockReturnValue({ data, partitioner });
  state.isLoaded = true;
  pages.scope = "server-token";
  pageError = new ServerUpdateRequiredError();
  const view = TimeTrackerCommand().props.children;
  expect(view.type).toBe("ErrorView");
  expect(view.props.error).toBe(pageError);
  pageError = undefined;
});
