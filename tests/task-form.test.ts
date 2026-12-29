import { beforeEach, describe, expect, it, vi } from "vitest";
import { TaskForm } from "../src/components/TaskForm";
import { WorkspacePartitioner } from "../src/lib/workspaces";

const { client, showToast, pop } = vi.hoisted(() => ({
  client: {
    createTask: vi.fn(),
    updateTask: vi.fn(),
    isWorkspaceScopedToken: true,
  },
  showToast: vi.fn(),
  pop: vi.fn(),
}));

vi.mock("../src/api/instance", () => ({ getOpenTodoClient: () => client }));
vi.mock("@raycast/utils", () => ({ showFailureToast: vi.fn() }));
vi.mock("@raycast/api", () => ({
  Action: { SubmitForm: "SubmitForm" },
  ActionPanel: "ActionPanel",
  Form: { Dropdown: { Item: "Item" }, DatePicker: { Type: { Date: "date" } } },
  Icon: {},
  Toast: { Style: { Failure: "failure", Success: "success" } },
  showToast,
  useNavigation: () => ({ pop }),
}));
vi.mock("react", () => ({
  useState: (value: unknown) => [value, vi.fn()],
  useRef: (value: unknown) => ({ current: value }),
  useMemo: (fn: () => unknown) => fn(),
  useEffect: vi.fn(),
}));

const workspaces = [
  { id: "home", name: "Home", default: true },
  { id: "work", name: "Work" },
];

function submit(overrides: Partial<Parameters<typeof TaskForm>[0]> = {}) {
  const form = TaskForm({
    mode: "create",
    initialTitle: "Draft",
    activeWorkspaceId: "work",
    workspaces,
    labels: [],
    sections: [],
    projects: [],
    partitioner: new WorkspacePartitioner(
      overrides.workspaces ?? workspaces,
      [],
      [],
    ),
    ...overrides,
  });
  const actions = form.props.actions.props.children;
  const submitAction = Array.isArray(actions) ? actions[0] : actions;
  return submitAction.props.onSubmit() as Promise<void>;
}

describe("task form placement", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    client.createTask.mockResolvedValue({ id: "one", title: "Draft" });
    client.updateTask.mockResolvedValue({ id: "one", title: "Draft" });
  });

  it("keeps the form open without writing to a fallback while the selection is pending", async () => {
    await submit({ activeWorkspaceId: "home", isLoadingMetadata: true });
    expect(client.createTask).not.toHaveBeenCalled();
    expect(pop).not.toHaveBeenCalled();
    await submit();
    expect(client.createTask).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Draft", workspace_id: "work" }),
      expect.anything(),
    );
    expect(pop).toHaveBeenCalledOnce();
  });

  it("does not submit after a failed workspace load or for an unavailable project", async () => {
    await submit({ workspaces: [], metadataError: new Error("Offline") });
    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({ message: "Offline" }),
    );
    await submit({ initialProjectId: "unavailable" });
    expect(client.createTask).not.toHaveBeenCalled();
    expect(pop).not.toHaveBeenCalled();
  });

  it("still permits edits of saved results with unknown placement", async () => {
    await submit({ mode: "edit", task: { id: "one", title: "Draft" } });
    expect(client.updateTask).toHaveBeenCalledOnce();
    const patch = client.updateTask.mock.calls[0][1];
    expect(patch).not.toHaveProperty("workspace_id");
    expect(patch).not.toHaveProperty("project_id");
  });
});
