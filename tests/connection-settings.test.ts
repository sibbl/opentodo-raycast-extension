import { beforeEach, describe, expect, it, vi } from "vitest";
import { getOpenTodoClient } from "../src/api/instance";
import {
  cacheCreatedNote,
  readCachedSnapshot,
  snapshotScope,
  writeCachedSnapshot,
  type OpenTodoCoreSnapshot,
} from "../src/lib/cache";
import {
  addMenuBarSection,
  getDefaultMenuBarConfig,
} from "../src/lib/menu-bar-config";
import { ALL_WORKSPACES_ID } from "../src/lib/workspaces";
import {
  clearCompletedFocus,
  getFocusedTaskId,
  getStoredWorkspaceId,
  setFocusedTaskId,
  setStoredWorkspaceId,
  useFocusedTaskId,
  useWorkspaceSelection,
} from "../src/hooks/useWorkspace";
import {
  loadMenuBarConfig,
  readCachedMenuBarConfig,
  saveMenuBarConfig,
  useMenuBarConfig,
} from "../src/hooks/useMenuBarConfig";

const { cache, storage, prefs, usePromise } = vi.hoisted(() => ({
  cache: new Map<string, string>(),
  storage: new Map<string, string>(),
  prefs: { serverUrl: "", apiToken: "" },
  usePromise: vi.fn(),
}));

vi.mock("@raycast/api", () => ({
  getPreferenceValues: () => prefs,
  Cache: class {
    get(key: string) {
      return cache.get(key);
    }
    set(key: string, value: string) {
      cache.set(key, value);
    }
    remove(key: string) {
      cache.delete(key);
    }
  },
  LocalStorage: {
    getItem: async (key: string) => storage.get(key),
    setItem: async (key: string, value: string) => {
      storage.set(key, value);
    },
    removeItem: async (key: string) => {
      storage.delete(key);
    },
  },
}));
vi.mock("@raycast/utils", () => ({ usePromise }));
vi.mock("react", () => ({
  useMemo: (fn: () => unknown) => fn(),
  useCallback: (fn: unknown) => fn,
}));

const original = {
  serverUrl: "https://one.example",
  apiToken: "otw_sameprefix_one",
};
const config = addMenuBarSection(getDefaultMenuBarConfig(), {
  id: "custom",
  title: "Work",
  type: "custom-filter",
  query: "@confidential",
});

describe("connection-specific settings", () => {
  beforeEach(() => {
    cache.clear();
    storage.clear();
    Object.assign(prefs, original);
  });

  it.each([
    { serverUrl: "https://two.example" },
    { apiToken: "otw_sameprefix_two" },
  ])(
    "keeps menu filters, active workspace and focus pin isolated on a switch to %o",
    async (change) => {
      await saveMenuBarConfig(config);
      await setStoredWorkspaceId(ALL_WORKSPACES_ID);
      await setFocusedTaskId("private-task");
      expect(readCachedMenuBarConfig()).toEqual(config);

      Object.assign(prefs, change);
      expect(readCachedMenuBarConfig()).toEqual(getDefaultMenuBarConfig());
      expect(await loadMenuBarConfig()).toEqual(getDefaultMenuBarConfig());
      expect(await getStoredWorkspaceId()).toBeUndefined();
      expect(await getFocusedTaskId()).toBeUndefined();
      await setFocusedTaskId("other-task");
      await setFocusedTaskId(null);
      await setStoredWorkspaceId("other-workspace");

      cache.clear();
      Object.assign(prefs, original);
      expect(await loadMenuBarConfig()).toEqual(config);
      expect(await getStoredWorkspaceId()).toBe(ALL_WORKSPACES_ID);
      expect(await getFocusedTaskId()).toBe("private-task");
      for (const key of [...cache.keys(), ...storage.keys()]) {
        expect(key).not.toContain("otw_");
        expect(key).not.toContain("example");
      }
    },
  );

  it("does not adopt old settings whose original connection is unknown", async () => {
    storage.set("opentodo:menu-bar-config-v1", JSON.stringify(config));
    storage.set("opentodo:active-workspace-id", ALL_WORKSPACES_ID);
    cache.set("focused-task-id", "unscoped-task");
    expect(await loadMenuBarConfig()).toEqual(getDefaultMenuBarConfig());
    expect(await getStoredWorkspaceId()).toBeUndefined();
    expect(await getFocusedTaskId()).toBeUndefined();
  });

  it("keeps a pending read bound to the connection that started it", async () => {
    await saveMenuBarConfig(config);
    await setStoredWorkspaceId("work");
    cache.clear();
    const loading = Promise.all([loadMenuBarConfig(), getStoredWorkspaceId()]);
    prefs.serverUrl = "https://two.example";
    expect(await loading).toEqual([config, "work"]);
    expect(readCachedMenuBarConfig()).toEqual(getDefaultMenuBarConfig());
    expect(await getStoredWorkspaceId()).toBeUndefined();
  });

  it("ignores a previous render's values while loading another connection", () => {
    const scope = getOpenTodoClient().scope;
    prefs.serverUrl = "https://two.example";
    usePromise.mockReturnValue({
      data: { scope, config, id: ALL_WORKSPACES_ID },
      isLoading: true,
    });
    expect(useMenuBarConfig().config).toEqual(getDefaultMenuBarConfig());
    expect(useFocusedTaskId().focusedTaskId).toBeUndefined();
    const workspace = useWorkspaceSelection({ allowAll: true });
    expect(workspace.isLoaded).toBe(false);
    expect(workspace.selection.id).toBeUndefined();
  });

  it("only clears the pin on the connection that completed the task", async () => {
    const first = getOpenTodoClient();
    await setFocusedTaskId("one");
    prefs.apiToken = "otw_sameprefix_two";
    await setFocusedTaskId("one");
    expect(await clearCompletedFocus("one", first.scope)).toBe(true);
    expect(await getFocusedTaskId()).toBe("one");
    expect(await getFocusedTaskId(first.scope)).toBeUndefined();
    await setFocusedTaskId("two");
    expect(await clearCompletedFocus("one")).toBe(false);
    expect(await getFocusedTaskId()).toBe("two");
  });

  it("hydrates both note snapshots on the original connection after a switch", () => {
    const snapshot: OpenTodoCoreSnapshot = {
      me: null,
      workspaces: [],
      projects: [],
      sections: [],
      labels: [],
      tasks: [],
      views: [],
      fields: [],
      notes: [],
      runningEntry: null,
    };
    const selection = { id: "work" };
    const first = getOpenTodoClient().scope;
    prefs.apiToken = "otw_sameprefix_two";
    const second = getOpenTodoClient().scope;
    for (const scope of [first, second]) {
      writeCachedSnapshot(snapshot, false, scope);
      writeCachedSnapshot(
        snapshot,
        false,
        scope,
        snapshotScope(scope, selection),
      );
    }
    const note = { id: "one", title: "Work note" };
    cacheCreatedNote(note, first, selection);
    for (const scope of [first, snapshotScope(first, selection)]) {
      expect(readCachedSnapshot(false, scope)?.notes).toEqual([note]);
    }
    for (const scope of [second, snapshotScope(second, selection)]) {
      expect(readCachedSnapshot(false, scope)?.notes).toEqual([]);
    }
  });
});
