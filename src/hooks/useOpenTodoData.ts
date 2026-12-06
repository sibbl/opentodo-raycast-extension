import { showToast, Toast } from "@raycast/api";
import { useCachedPromise } from "@raycast/utils";
import { useMemo } from "react";
import { formatErrorMessage, isOpenTodoApiError } from "../api/errors";
import { getOpenTodoClient } from "../api/instance";
import type {
  CustomFieldDef,
  Label,
  MeResponse,
  Note,
  Project,
  SavedView,
  Section,
  Task,
  TimeEntry,
  Workspace,
} from "../api/types";
import { computeTaskAvailability, TaskAvailabilityMap } from "../lib/urgency";
import { WorkspacePartitioner } from "../lib/workspaces";

export interface OpenTodoCoreSnapshot {
  me: MeResponse | null;
  workspaces: Workspace[];
  projects: Project[];
  sections: Section[];
  labels: Label[];
  tasks: Task[];
  views: SavedView[];
  fields: CustomFieldDef[];
  notes: Note[];
  runningEntry: TimeEntry | null;
}

async function safeCall<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (
      isOpenTodoApiError(err) &&
      (err.isTokenRestricted() || err.isInsufficientScope() || err.isNotFound())
    ) {
      return fallback;
    }
    throw err;
  }
}

export async function fetchOpenTodoSnapshot(
  includeDeleted = false,
): Promise<OpenTodoCoreSnapshot> {
  const client = getOpenTodoClient();
  const [
    me,
    workspaces,
    projects,
    sections,
    labels,
    tasks,
    views,
    fields,
    notes,
    runningRes,
  ] = await Promise.all([
    client.getMe(),
    client.listWorkspaces(),
    client.listProjects({ include_deleted: includeDeleted || undefined }),
    client.listSections(),
    client.listLabels(),
    client.listTasks({ include_deleted: includeDeleted || undefined }),
    safeCall(() => client.listViews(), []),
    safeCall(() => client.listFields(), []),
    safeCall(
      () => client.listNotes({ include_deleted: includeDeleted || undefined }),
      [],
    ),
    safeCall(() => client.getRunningTimeEntry(), { entry: null }),
  ]);

  return {
    me,
    workspaces,
    projects,
    sections,
    labels,
    tasks,
    views,
    fields,
    notes,
    runningEntry: runningRes.entry ?? null,
  };
}

export function useOpenTodoData(options?: {
  includeDeleted?: boolean;
  silentError?: boolean;
}) {
  const includeDeleted = options?.includeDeleted ?? false;

  const { data, isLoading, error, revalidate, mutate } = useCachedPromise(
    async (withDeleted: boolean) => fetchOpenTodoSnapshot(withDeleted),
    [includeDeleted],
    {
      keepPreviousData: true,
      onError: (err) => {
        if (!options?.silentError) {
          showToast({
            style: Toast.Style.Failure,
            title: "Failed to sync with OpenTodo",
            message: formatErrorMessage(err),
          });
        }
      },
    },
  );

  const partitioner = useMemo(() => {
    if (!data) return null;
    return new WorkspacePartitioner(data.workspaces, data.projects, data.tasks);
  }, [data]);

  const availability: TaskAvailabilityMap | null = useMemo(() => {
    if (!data) return null;
    return computeTaskAvailability(data.tasks, data.projects, data.sections);
  }, [data]);

  return {
    data,
    isLoading,
    error,
    revalidate,
    mutate,
    partitioner,
    availability,
  };
}
