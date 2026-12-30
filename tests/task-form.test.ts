import { beforeEach, describe, expect, it, vi } from "vitest";
import { TaskForm } from "../src/components/TaskForm";
import { WorkspacePartitioner } from "../src/lib/workspaces";

const { client, showToast, pop } = vi.hoisted(() => ({
  client: {
    getMe: vi.fn(),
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
const hooks: unknown[] = [];
let index = 0;
vi.mock("react", () => ({
  useState: (value: unknown) => {
    const key = index++;
    if (!(key in hooks)) hooks[key] = value;
    return [
      hooks[key],
      (next: unknown) => {
        hooks[key] = next;
      },
    ];
  },
  useRef: (value: unknown) => (hooks[index++] ??= { current: value }),
  useMemo: (fn: () => unknown) => fn(),
  useEffect: (fn: () => void) => fn(),
}));

const workspaces = [
  { id: "home", name: "Home", default: true },
  { id: "work", name: "Work" },
];

function submit(
  overrides: Partial<Parameters<typeof TaskForm>[0]> = {},
  rerender = false,
) {
  if (!rerender) hooks.length = 0;
  index = 0;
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
    client.getMe.mockResolvedValue({ encryption: { enabled: false } });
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

  it.each(["enc:v1:secret", "enc:v2:secret"])(
    "omits encrypted fields on metadata-only edits (%s)",
    async (ciphertext) => {
      client.getMe.mockResolvedValue({ encryption: { enabled: true } });
      await submit({
        mode: "edit",
        task: {
          id: "one",
          title: ciphertext,
          description: ciphertext,
          priority: 2,
        },
      });
      expect(client.updateTask).toHaveBeenCalledOnce();
      const patch = client.updateTask.mock.calls[0][1];
      expect(patch.priority).toBe(2);
      expect(patch).not.toHaveProperty("title");
      expect(patch).not.toHaveProperty("description");
      expect(JSON.stringify(patch)).not.toContain("[Encrypted]");
    },
  );

  it("edits an untitled task without adding a title or using prefill", async () => {
    await submit({ mode: "edit", task: { id: "untitled", priority: 2 } });
    expect(client.updateTask).toHaveBeenCalledOnce();
    expect(client.updateTask.mock.calls[0][1].priority).toBe(2);
    expect(client.updateTask.mock.calls[0][1]).not.toHaveProperty("title");
    expect(client.getMe).not.toHaveBeenCalled();
  });

  it("does not reapply the initial clipboard title after submission and re-render", async () => {
    const props = { isRootCommand: true, initialTitle: "Clipboard" };
    await submit(props);
    await submit(props, true);
    await submit(props, true);
    expect(client.createTask).toHaveBeenCalledOnce();
    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Title is required" }),
    );
  });

  it("waits for a selection instead of writing to a fallback for an ambiguous preferred name", async () => {
    await submit({ requireWorkspaceChoice: true });
    expect(client.createTask).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Choose a workspace" }),
    );
  });

  it("still permits edits of saved results with unknown placement", async () => {
    await submit({ mode: "edit", task: { id: "one", title: "Draft" } });
    expect(client.updateTask).toHaveBeenCalledOnce();
    const patch = client.updateTask.mock.calls[0][1];
    expect(patch).not.toHaveProperty("workspace_id");
    expect(patch).not.toHaveProperty("project_id");
  });
});
