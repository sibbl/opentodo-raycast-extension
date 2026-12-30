import { expect, it, vi } from "vitest";
import { taskState } from "./server";
import { getLocalToday } from "../src/lib/dates";
import { WorkspacePartitioner } from "../src/lib/workspaces";
import Focus from "../src/widgets/focus";

const timer = {
  entry: null,
  block: {
    entryId: null,
    taskId: "paused",
    elapsedMs: 120000,
    durationMs: 1500000,
  },
  offset: 0,
  start: vi.fn(),
  resume: vi.fn(),
  finish: vi.fn(),
};
const tasks = ["paused", "other"].map((id) => ({
  id,
  title: id,
  project_id: id,
  task_state: taskState("home"),
  due: { date: getLocalToday() },
}));
const scope = { workspaceId: "home", projectId: "other" };
vi.mock("@raycast/api", () => ({
  Action: {},
  ActionPanel: { Submenu: "Submenu" },
  Icon: {},
  Color: {},
  Widget: { Timer: "Timer", EmptyState: "EmptyState" },
  getPreferenceValues: () => ({ suggest: true, duration: "25" }),
  openCommandPreferences: vi.fn(),
}));
vi.mock("react", () => ({
  useEffect: vi.fn(),
  useReducer: () => [0, vi.fn()],
}));
vi.mock("../src/hooks/useFocusTimer", () => ({ useFocusTimer: () => timer }));
vi.mock("../src/hooks/useWidgetData", () => ({
  useWidgetData: () => ({
    data: { tasks, projects: [] },
    scope,
    partitioner: new WorkspacePartitioner(
      [{ id: "home", name: "Home", default: true }],
      [],
      tasks,
    ),
  }),
}));

it("keeps the paused block when project filters change, without offering substitute starts", () => {
  const hidden = Focus();
  expect(hidden.props.children.props.title).toMatch(
    /paused task outside filter/i,
  );
  const actions = hidden.props.actions.props.children.flat().filter(Boolean);
  expect(
    actions.map((a: { props: { title: string } }) => a.props.title),
  ).toEqual([
    "Configure Focus",
    "Refresh Focus",
    "Finish Paused Focus",
    "Open Time Tracking",
  ]);
  expect(JSON.stringify(hidden.props)).not.toContain("other");
  scope.projectId = "paused";
  const restored = Focus();
  expect(restored.props.title).toBe("paused");
  expect(restored.props.actions.props.children[0].props.title).toBe(
    "Resume Focus",
  );
  restored.props.actions.props.children[0].props.onAction();
  expect(timer.resume).toHaveBeenCalledOnce();
  expect(timer.start).not.toHaveBeenCalled();
});
