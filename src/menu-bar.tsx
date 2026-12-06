import {
  getPreferenceValues,
  Icon,
  launchCommand,
  LaunchType,
  MenuBarExtra,
  open,
  openCommandPreferences,
  showHUD,
} from "@raycast/api";
import { useCachedPromise } from "@raycast/utils";
import { useEffect, useMemo, useState } from "react";
import { getExtensionPreferences, getOpenTodoClient } from "./api/instance";
import type { HabitSummary, Task } from "./api/types";
import { useOpenTodoData } from "./hooks/useOpenTodoData";
import {
  getFocusedTaskId,
  setFocusedTaskId,
  useActiveWorkspace,
} from "./hooks/useWorkspace";
import {
  formatElapsedMs,
  getLocalTimeZone,
  getLocalToday,
  isTaskInToday,
  isTaskOverdue,
} from "./lib/dates";
import { safeText } from "./lib/e2ee";
import { getFocusWebUrl, getTaskWebUrl } from "./lib/urls";
import { ALL_WORKSPACES_ID, isWorkspaceFeatureEnabled } from "./lib/workspaces";

interface MenuBarPreferences {
  hideCount?: boolean;
  showHabits?: boolean;
  maxTaskWidth?: string;
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(1, max - 1))}…`;
}

export default function MenuBarCommand() {
  const cmdPrefs = getPreferenceValues<MenuBarPreferences>();
  const extPrefs = getExtensionPreferences();
  const maxWidth = Math.max(15, Number(cmdPrefs.maxTaskWidth) || 38);
  const today = getLocalToday();
  const tz = getLocalTimeZone();

  const { data, isLoading, revalidate, partitioner } = useOpenTodoData({
    silentError: true,
  });
  const { data: habits = [], revalidate: revalidateHabits } = useCachedPromise(
    async (zone: string) =>
      getOpenTodoClient()
        .listHabits({ timezone: zone })
        .catch(() => [] as HabitSummary[]),
    [tz],
    { keepPreviousData: true },
  );

  const workspaces = data?.workspaces ?? [];
  const wsState = useActiveWorkspace(workspaces, { allowAll: true });
  const [focusedTaskId, setFocusedId] = useState<string | undefined>(undefined);

  useEffect(() => {
    getFocusedTaskId().then(setFocusedId);
  }, []);

  const scopedTasks = useMemo(() => {
    if (!data || !partitioner) return [];
    return partitioner
      .filterTasks(data.tasks, wsState.selectedId)
      .filter(
        (t) =>
          !t.deleted_at &&
          !t.completed_at &&
          !t.habit &&
          isTaskInToday(t, today),
      )
      .sort((a, b) => {
        const oa = isTaskOverdue(a, today) ? 0 : 1;
        const ob = isTaskOverdue(b, today) ? 0 : 1;
        return oa - ob || (a.priority ?? 4) - (b.priority ?? 4);
      });
  }, [data, partitioner, wsState.selectedId, today]);

  const pendingHabits = useMemo(() => {
    if (!cmdPrefs.showHabits || !partitioner) return [];
    const strictWs = wsState.activeWorkspace;
    if (strictWs && !isWorkspaceFeatureEnabled(strictWs, "habits")) return [];
    return partitioner
      .filterHabits(
        habits,
        wsState.isAllWorkspaces ? ALL_WORKSPACES_ID : (strictWs?.id ?? ""),
      )
      .filter((h) => !h.graduated_at && (h.pending || h.overdue));
  }, [
    cmdPrefs.showHabits,
    partitioner,
    habits,
    wsState.activeWorkspace,
    wsState.isAllWorkspaces,
  ]);

  const running = data?.runningEntry ?? null;
  const focusedTask = useMemo(
    () =>
      focusedTaskId
        ? data?.tasks.find(
            (t) => t.id === focusedTaskId && !t.completed_at && !t.deleted_at,
          )
        : undefined,
    [focusedTaskId, data?.tasks],
  );

  const menuTitle = useMemo(() => {
    if (running) {
      const elapsed = formatElapsedMs(Date.now() - running.startedAt);
      return `⏱ ${elapsed} · ${truncate(safeText(running.taskTitle, "Timer"), 22)}`;
    }
    if (focusedTask) {
      return `★ ${truncate(safeText(focusedTask.title), maxWidth)}`;
    }
    if (cmdPrefs.hideCount) return "";
    return scopedTasks.length > 0 ? String(scopedTasks.length) : "🎉";
  }, [running, focusedTask, cmdPrefs.hideCount, scopedTasks.length, maxWidth]);

  async function completeTask(task: Task) {
    await getOpenTodoClient().updateTask(task.id, { completed_at: Date.now() });
    if (focusedTaskId === task.id) {
      await setFocusedTaskId(null);
      setFocusedId(undefined);
    }
    await showHUD(`Completed: ${safeText(task.title)}`);
    await revalidate();
  }

  return (
    <MenuBarExtra
      isLoading={isLoading}
      icon={{
        source: { light: "menubar-light.png", dark: "menubar-dark.png" },
      }}
      title={menuTitle}
      tooltip={`OpenTodo · ${wsState.isAllWorkspaces ? "All Workspaces" : (wsState.activeWorkspace?.name ?? "")}`}
    >
      {running && (
        <MenuBarExtra.Section title="Running Timer">
          <MenuBarExtra.Item
            title={`Stop: ${truncate(safeText(running.taskTitle, "Timer"), maxWidth)}`}
            subtitle={formatElapsedMs(Date.now() - running.startedAt)}
            icon={Icon.Stop}
            onAction={async () => {
              await getOpenTodoClient().stopTimer();
              await showHUD("OpenTodo timer stopped");
              await revalidate();
            }}
          />
          <MenuBarExtra.Item
            title="Open Focus Mode"
            icon={Icon.Clock}
            onAction={() =>
              open(getFocusWebUrl(extPrefs.serverUrl, running.taskId))
            }
          />
        </MenuBarExtra.Section>
      )}

      {focusedTask && (
        <MenuBarExtra.Section title="Pinned Focus Task">
          <MenuBarExtra.Item
            title={truncate(safeText(focusedTask.title), maxWidth)}
            icon={Icon.Star}
            onAction={() =>
              open(getTaskWebUrl(extPrefs.serverUrl, focusedTask.id))
            }
          />
          <MenuBarExtra.Item
            title="Complete Focused Task"
            icon={Icon.CheckCircle}
            onAction={() => completeTask(focusedTask)}
          />
          <MenuBarExtra.Item
            title="Unpin Focus Task"
            icon={Icon.StarDisabled}
            onAction={async () => {
              await setFocusedTaskId(null);
              setFocusedId(undefined);
            }}
          />
        </MenuBarExtra.Section>
      )}

      <MenuBarExtra.Section
        title={`Today · ${wsState.isAllWorkspaces ? "All Workspaces" : (wsState.activeWorkspace?.name ?? "OpenTodo")}`}
      >
        {scopedTasks.length === 0 ? (
          <MenuBarExtra.Item title="All caught up for today! 🎉" />
        ) : (
          scopedTasks.slice(0, 12).map((task) => {
            const overdue = isTaskOverdue(task, today);
            return (
              <MenuBarExtra.Submenu
                key={task.id}
                title={truncate(safeText(task.title), maxWidth)}
                icon={overdue ? Icon.ExclamationMark : Icon.Circle}
              >
                <MenuBarExtra.Item
                  title="Complete Task"
                  icon={Icon.CheckCircle}
                  onAction={() => completeTask(task)}
                />
                <MenuBarExtra.Item
                  title="Start Timer"
                  icon={Icon.Play}
                  onAction={async () => {
                    await getOpenTodoClient().startTimer(task.id);
                    await showHUD(`Tracking: ${safeText(task.title)}`);
                    await revalidate();
                  }}
                />
                <MenuBarExtra.Item
                  title="Pin as Focus Task"
                  icon={Icon.Star}
                  onAction={async () => {
                    await setFocusedTaskId(task.id);
                    setFocusedId(task.id);
                    await showHUD(`Focused: ${safeText(task.title)}`);
                  }}
                />
                <MenuBarExtra.Item
                  title="Open in OpenTodo Web"
                  icon={Icon.Globe}
                  onAction={() =>
                    open(getTaskWebUrl(extPrefs.serverUrl, task.id))
                  }
                />
              </MenuBarExtra.Submenu>
            );
          })
        )}
      </MenuBarExtra.Section>

      {pendingHabits.length > 0 && (
        <MenuBarExtra.Section
          title={`Pending Habits (${pendingHabits.length})`}
        >
          {pendingHabits.slice(0, 8).map((habit) => (
            <MenuBarExtra.Submenu
              key={habit.id}
              title={truncate(safeText(habit.untrusted_text.title), maxWidth)}
              icon={Icon.Repeat}
            >
              <MenuBarExtra.Item
                title="Log Done"
                icon={Icon.CheckCircle}
                onAction={async () => {
                  await getOpenTodoClient().logHabit(habit.id, {
                    state: "done",
                    timezone: tz,
                  });
                  await showHUD(
                    `Habit done: ${safeText(habit.untrusted_text.title)}`,
                  );
                  await revalidateHabits();
                }}
              />
              <MenuBarExtra.Item
                title={
                  habit.untrusted_text.tiny
                    ? `Log Tiny (${safeText(habit.untrusted_text.tiny)})`
                    : "Log Tiny Version"
                }
                icon={Icon.CircleProgress50}
                onAction={async () => {
                  await getOpenTodoClient().logHabit(habit.id, {
                    state: "tiny",
                    timezone: tz,
                  });
                  await showHUD(
                    `Tiny habit logged: ${safeText(habit.untrusted_text.title)}`,
                  );
                  await revalidateHabits();
                }}
              />
            </MenuBarExtra.Submenu>
          ))}
        </MenuBarExtra.Section>
      )}

      {workspaces.length > 1 && (
        <MenuBarExtra.Section title="Workspace">
          <MenuBarExtra.Submenu
            title={`Switch Workspace (${wsState.isAllWorkspaces ? "All" : (wsState.activeWorkspace?.name ?? "")})`}
            icon={Icon.Switch}
          >
            <MenuBarExtra.Item
              title="All Workspaces"
              icon={wsState.isAllWorkspaces ? Icon.CheckCircle : Icon.Globe}
              onAction={() => wsState.setActiveWorkspace(ALL_WORKSPACES_ID)}
            />
            {workspaces.map((ws) => (
              <MenuBarExtra.Item
                key={ws.id}
                title={ws.name}
                icon={
                  !wsState.isAllWorkspaces && wsState.selectedId === ws.id
                    ? Icon.CheckCircle
                    : Icon.Building
                }
                onAction={() => wsState.setActiveWorkspace(ws.id)}
              />
            ))}
          </MenuBarExtra.Submenu>
        </MenuBarExtra.Section>
      )}

      <MenuBarExtra.Section title="Open Commands">
        <MenuBarExtra.Item
          title="My Tasks"
          icon={Icon.Calendar}
          onAction={() =>
            launchCommand({ name: "my-tasks", type: LaunchType.UserInitiated })
          }
        />
        <MenuBarExtra.Item
          title="Create Task"
          icon={Icon.Plus}
          onAction={() =>
            launchCommand({
              name: "create-task",
              type: LaunchType.UserInitiated,
            })
          }
        />
        <MenuBarExtra.Item
          title="Notes & Daily Note"
          icon={Icon.Document}
          onAction={() =>
            launchCommand({ name: "notes", type: LaunchType.UserInitiated })
          }
        />
        <MenuBarExtra.Item
          title="Habits"
          icon={Icon.Repeat}
          onAction={() =>
            launchCommand({ name: "habits", type: LaunchType.UserInitiated })
          }
        />
        <MenuBarExtra.Item
          title="Time Tracking & Focus"
          icon={Icon.Stopwatch}
          onAction={() =>
            launchCommand({
              name: "time-tracker",
              type: LaunchType.UserInitiated,
            })
          }
        />
        <MenuBarExtra.Item
          title="Configure Menu Bar"
          icon={Icon.Gear}
          onAction={openCommandPreferences}
        />
      </MenuBarExtra.Section>
    </MenuBarExtra>
  );
}
