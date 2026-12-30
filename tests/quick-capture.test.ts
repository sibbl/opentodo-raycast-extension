import { beforeEach, describe, expect, it, vi } from "vitest";
import { LaunchType } from "@raycast/api";
import quickAdd from "../src/quick-add";
import quickNote from "../src/quick-note";

const { client, fresh, toast } = vi.hoisted(() => ({
  client: {
    scope: "server-token",
    parseQuickAdd: vi.fn(),
    createTask: vi.fn(),
    createNote: vi.fn(),
  },
  fresh: vi.fn(),
  toast: { title: "", message: "" },
}));
vi.mock("@raycast/api", () => ({
  LaunchType: { UserInitiated: "userInitiated" },
  getPreferenceValues: () => ({}),
  showToast: async () => toast,
  Toast: { Style: {} },
  Keyboard: { Shortcut: { Common: {} } },
}));
vi.mock("../src/api/instance", () => ({
  getOpenTodoClient: () => client,
  getExtensionPreferences: () => ({ serverUrl: "https://example.org" }),
}));
vi.mock("../src/lib/ui", () => ({ commandShortcut: vi.fn() }));
vi.mock("../src/hooks/useWorkspace", () => ({
  getStoredWorkspaceId: async () => "old",
}));
vi.mock("../src/hooks/useWorkspaceMetadata", () => ({
  fetchWorkspaceMetadata: fresh,
}));
vi.mock("../src/lib/cache", () => ({
  readCachedMetadata: () => ({ workspaces: [{ id: "old", name: "Team" }] }),
  cacheCreatedNote: vi.fn(),
}));

const metadata = {
  me: { encryption: { enabled: false } },
  workspaces: [
    { id: "old", name: "Personal", default: true },
    { id: "new", name: "Team" },
  ],
  projects: [],
  labels: [],
};
async function capture(workspace: string) {
  const launchType = LaunchType.UserInitiated;
  await quickAdd({
    launchType,
    arguments: { text: "Task", description: "", workspace },
  });
  await quickNote({
    launchType,
    arguments: { title: "Note", body: "Text", workspace },
  });
}

describe("quick capture", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    client.parseQuickAdd.mockResolvedValue({ title: "Task", fields: {} });
    client.createTask.mockResolvedValue({ id: "t", title: "Task" });
    client.createNote.mockResolvedValue({ id: "n", title: "Note" });
    fresh.mockResolvedValue(metadata);
  });
  it("resolves renamed workspaces from fresh scoped metadata before both writes", async () => {
    await capture("Team");
    expect(fresh).toHaveBeenCalledTimes(2);
    expect(fresh).toHaveBeenCalledWith(client.scope);
    expect(client.createTask).toHaveBeenCalledWith(
      expect.objectContaining({ workspace_id: "new" }),
      expect.anything(),
    );
    expect(client.createNote).toHaveBeenCalledWith(
      expect.objectContaining({ workspace_id: "new" }),
    );
  });
  it("does not use a removed workspace or fall back when refresh fails", async () => {
    fresh.mockResolvedValue({
      ...metadata,
      workspaces: [metadata.workspaces[1]],
    });
    await capture("");
    expect(toast.message).toMatch(/unavailable/i);
    fresh.mockRejectedValue(new Error("offline"));
    await capture("Team");
    expect(toast.message).toMatch(/offline/i);
    expect(client.parseQuickAdd).not.toHaveBeenCalled();
    expect(client.createNote).not.toHaveBeenCalled();
  });
  it("checks encryption before sending any text, including to the parser", async () => {
    fresh.mockResolvedValue({
      ...metadata,
      me: { encryption: { enabled: true } },
    });
    await capture("Team");
    expect(toast.message).toMatch(/encrypt/i);
    expect(client.parseQuickAdd).not.toHaveBeenCalled();
    expect(client.createNote).not.toHaveBeenCalled();
  });
});

it("respects a workspace that has turned Notes off", async () => {
  client.createNote.mockClear();
  fresh.mockResolvedValue({
    ...metadata,
    workspaces: [{ id: "old", name: "Team", features: { notes: false } }],
  });
  await quickNote({
    launchType: LaunchType.UserInitiated,
    arguments: { title: "Note", body: "", workspace: "Team" },
  });
  expect(toast.message).toMatch(/notes are disabled/i);
  expect(client.createNote).not.toHaveBeenCalled();
});
