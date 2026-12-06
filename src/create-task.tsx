import {
  Clipboard,
  Detail,
  getPreferenceValues,
  getSelectedText,
} from "@raycast/api";
import { useEffect, useState } from "react";
import { formatErrorMessage } from "./api/errors";
import { TaskForm } from "./components/TaskForm";
import { useOpenTodoData } from "./hooks/useOpenTodoData";
import { useActiveWorkspace } from "./hooks/useWorkspace";

interface CreateTaskPreferences {
  defaultTitle?: "none" | "clipboard" | "selection";
}

export default function CreateTaskCommand() {
  const cmdPrefs = getPreferenceValues<CreateTaskPreferences>();
  const { data, isLoading, error, revalidate, partitioner } = useOpenTodoData();
  const workspaces = data?.workspaces ?? [];
  const wsState = useActiveWorkspace(workspaces, { allowAll: false });
  const [initialTitle, setInitialTitle] = useState<string | null>(
    cmdPrefs.defaultTitle && cmdPrefs.defaultTitle !== "none" ? null : "",
  );

  useEffect(() => {
    let cancelled = false;
    async function loadInitialTitle() {
      if (!cmdPrefs.defaultTitle || cmdPrefs.defaultTitle === "none") {
        setInitialTitle("");
        return;
      }
      try {
        const text =
          cmdPrefs.defaultTitle === "selection"
            ? await getSelectedText()
            : await Clipboard.readText();
        if (!cancelled) {
          setInitialTitle(
            (text ?? "").trim().split("\n")[0]?.slice(0, 200) ?? "",
          );
        }
      } catch {
        if (!cancelled) setInitialTitle("");
      }
    }
    loadInitialTitle();
    return () => {
      cancelled = true;
    };
  }, [cmdPrefs.defaultTitle]);

  if (error && !data) {
    return (
      <Detail
        markdown={`# Could not connect to OpenTodo\n\n${formatErrorMessage(error)}`}
      />
    );
  }

  if (isLoading || !data || !partitioner || initialTitle === null) {
    return (
      <Detail isLoading markdown="Loading OpenTodo workspaces and projects…" />
    );
  }

  return (
    <TaskForm
      mode="create"
      initialTitle={initialTitle}
      workspaces={workspaces}
      activeWorkspaceId={
        wsState.activeWorkspace?.id ?? partitioner.defaultWorkspaceId
      }
      projects={data.projects}
      sections={data.sections}
      labels={data.labels}
      partitioner={partitioner}
      onSaved={async () => {
        await revalidate();
      }}
    />
  );
}
