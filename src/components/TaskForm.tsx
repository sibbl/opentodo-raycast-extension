import {
  Action,
  ActionPanel,
  Form,
  Icon,
  showToast,
  Toast,
  useNavigation,
} from "@raycast/api";
import { format } from "date-fns";
import { useMemo, useState } from "react";
import { formatErrorMessage } from "../api/errors";
import { getOpenTodoClient } from "../api/instance";
import type {
  DayPart,
  EnergyLevel,
  Label,
  Project,
  Section,
  Task,
  TaskCreateInput,
  TaskPatchInput,
  TaskPriority,
  Workspace,
} from "../api/types";
import {
  getCurrentMonthSector,
  getCurrentQuarterSector,
  getCurrentWeekSector,
  getNextMonthSector,
  getNextWeekSector,
} from "../lib/dates";
import { safeText } from "../lib/e2ee";
import { WorkspacePartitioner, getWriteWorkspaceId } from "../lib/workspaces";

interface TaskFormProps {
  mode: "create" | "edit";
  task?: Task;
  initialTitle?: string;
  initialProjectId?: string | null;
  initialParentId?: string | null;
  workspaces: Workspace[];
  activeWorkspaceId: string;
  projects: Project[];
  sections: Section[];
  labels: Label[];
  partitioner: WorkspacePartitioner;
  onSaved: (task: Task) => Promise<void>;
}

export function TaskForm({
  mode,
  task,
  initialTitle = "",
  initialProjectId,
  initialParentId,
  workspaces,
  activeWorkspaceId,
  projects,
  sections,
  labels,
  partitioner,
  onSaved,
}: TaskFormProps) {
  const { pop } = useNavigation();

  const initialWsId = useMemo(() => {
    if (task) return partitioner.getTaskWorkspaceId(task);
    if (initialProjectId)
      return partitioner.getProjectWorkspaceId(initialProjectId);
    const match = workspaces.find((w) => w.id === activeWorkspaceId);
    return match?.id ?? partitioner.defaultWorkspaceId;
  }, [task, initialProjectId, workspaces, activeWorkspaceId, partitioner]);

  const [workspaceId, setWorkspaceId] = useState<string>(initialWsId);
  const [title, setTitle] = useState<string>(
    task ? safeText(task.title) : initialTitle,
  );
  const [description, setDescription] = useState<string>(
    task ? safeText(task.description) : "",
  );
  const [projectId, setProjectId] = useState<string>(
    task?.project_id ?? initialProjectId ?? "",
  );
  const [sectionId, setSectionId] = useState<string>(task?.section_id ?? "");
  const [priority, setPriority] = useState<string>(String(task?.priority ?? 4));
  const [dueDate, setDueDate] = useState<Date | null>(
    task?.due?.date ? new Date(`${task.due.date}T12:00:00`) : null,
  );
  const [dueTime, setDueTime] = useState<string>(task?.due?.time ?? "");
  const [deadlineDate, setDeadlineDate] = useState<Date | null>(
    task?.deadline ? new Date(`${task.deadline}T12:00:00`) : null,
  );
  const [startMode, setStartMode] = useState<string>(
    task?.start === "someday" ? "someday" : task?.start ? "date" : "none",
  );
  const [startDate, setStartDate] = useState<Date | null>(
    task?.start && task.start !== "someday"
      ? new Date(`${task.start}T12:00:00`)
      : null,
  );
  const [dayPart, setDayPart] = useState<string>(
    task?.evening ? "evening" : task?.day_part ? task.day_part : "",
  );
  const [energy, setEnergy] = useState<string>(task?.energy ?? "");
  const [sector, setSector] = useState<string>(task?.sector ?? "");
  const [estimateMinutes, setEstimateMinutes] = useState<string>(
    task?.estimate_minutes ? String(task.estimate_minutes) : "",
  );
  const [recurrence, setRecurrence] = useState<string>(task?.recurrence ?? "");
  const [selectedLabels, setSelectedLabels] = useState<string[]>(
    task?.labels ?? [],
  );
  const [billable, setBillable] = useState<boolean>(Boolean(task?.billable));
  const [isSubmitting, setIsSubmitting] = useState(false);

  const wsProjects = useMemo(
    () =>
      partitioner
        .filterProjects(projects, workspaceId)
        .filter((p) => !p.deleted_at && !p.archived)
        .sort((a, b) => safeText(a.name).localeCompare(safeText(b.name))),
    [partitioner, projects, workspaceId],
  );

  const projectSections = useMemo(
    () =>
      projectId
        ? sections
            .filter((s) => s.project_id === projectId && !s.deleted_at)
            .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
        : [],
    [sections, projectId],
  );

  const wsLabels = useMemo(
    () =>
      partitioner
        .filterLabels(labels, workspaceId)
        .filter((l) => !l.deleted_at)
        .sort((a, b) => safeText(a.name).localeCompare(safeText(b.name))),
    [partitioner, labels, workspaceId],
  );

  const sectorOptions = useMemo(
    () => [
      { value: "", title: "None" },
      {
        value: getCurrentWeekSector(),
        title: `This Week (${getCurrentWeekSector()})`,
      },
      {
        value: getNextWeekSector(),
        title: `Next Week (${getNextWeekSector()})`,
      },
      {
        value: getCurrentMonthSector(),
        title: `This Month (${getCurrentMonthSector()})`,
      },
      {
        value: getNextMonthSector(),
        title: `Next Month (${getNextMonthSector()})`,
      },
      {
        value: getCurrentQuarterSector(),
        title: `This Quarter (${getCurrentQuarterSector()})`,
      },
    ],
    [],
  );

  function handleWorkspaceChange(nextWsId: string) {
    setWorkspaceId(nextWsId);
    setProjectId("");
    setSectionId("");
    setSelectedLabels([]);
  }

  function handleProjectChange(nextProjectId: string) {
    setProjectId(nextProjectId);
    setSectionId("");
  }

  async function handleSubmit() {
    if (!title.trim()) {
      await showToast({
        style: Toast.Style.Failure,
        title: "Title is required",
      });
      return;
    }

    const trimmedTime = dueTime.trim();
    if (trimmedTime && !/^\d{2}:\d{2}$/.test(trimmedTime)) {
      await showToast({
        style: Toast.Style.Failure,
        title: "Invalid time format",
        message: "Use 24-hour HH:MM (e.g. 14:30)",
      });
      return;
    }

    const parsedEstimate = estimateMinutes.trim()
      ? Number(estimateMinutes.trim())
      : null;
    if (
      parsedEstimate !== null &&
      (!Number.isFinite(parsedEstimate) ||
        parsedEstimate < 1 ||
        parsedEstimate > 10080)
    ) {
      await showToast({
        style: Toast.Style.Failure,
        title: "Invalid estimate",
        message: "Estimate must be between 1 and 10080 minutes",
      });
      return;
    }

    const client = getOpenTodoClient();
    const targetWs = workspaces.find((w) => w.id === workspaceId);
    const writeWsId = getWriteWorkspaceId(targetWs, {
      isScopedToken: client.isWorkspaceScopedToken,
    });
    const targetProject = projectId
      ? wsProjects.find((p) => p.id === projectId)
      : undefined;

    const due = dueDate
      ? {
          date: format(dueDate, "yyyy-MM-dd"),
          ...(trimmedTime ? { time: trimmedTime } : {}),
        }
      : null;

    const deadline = deadlineDate ? format(deadlineDate, "yyyy-MM-dd") : null;
    const start =
      startMode === "someday"
        ? "someday"
        : startMode === "date" && startDate
          ? format(startDate, "yyyy-MM-dd")
          : null;

    // OpenTodo API rule: evening is boolean & mutually exclusive with day_part ("morning" | "afternoon" | null)
    const evening = dayPart === "evening";
    const resolvedDayPart: DayPart | null =
      dayPart === "morning" || dayPart === "afternoon" ? dayPart : null;

    setIsSubmitting(true);
    try {
      if (mode === "create") {
        const payload: TaskCreateInput = {
          title: title.trim(),
          priority: Number(priority) as TaskPriority,
          ...(description.trim() ? { description: description.trim() } : {}),
          ...(projectId
            ? { project_id: projectId }
            : writeWsId
              ? { workspace_id: writeWsId }
              : {}),
          ...(sectionId ? { section_id: sectionId } : {}),
          ...(initialParentId ? { parent_id: initialParentId } : {}),
          ...(due ? { due } : {}),
          ...(deadline ? { deadline } : {}),
          ...(start ? { start } : {}),
          ...(evening
            ? { evening: true }
            : resolvedDayPart
              ? { day_part: resolvedDayPart }
              : {}),
          ...(energy ? { energy: energy as EnergyLevel } : {}),
          ...(sector ? { sector } : {}),
          ...(parsedEstimate
            ? { estimate_minutes: Math.round(parsedEstimate) }
            : {}),
          ...(recurrence.trim() ? { recurrence: recurrence.trim() } : {}),
          ...(selectedLabels.length > 0 ? { labels: selectedLabels } : {}),
          ...(billable ? { billable: true } : {}),
          ...(targetProject?.reusable ? { reuse: true } : {}),
        };

        const created = await client.createTask(payload, {
          defaultReminder: Boolean(due),
        });
        const msg =
          created.reused === "reopened"
            ? "Reopened existing item on reusable list"
            : created.reused === "open"
              ? "Item was already open on reusable list"
              : targetWs
                ? `Added in ${targetWs.name}`
                : undefined;

        await showToast({
          style: Toast.Style.Success,
          title: created.reused ? "Reusable List Updated" : "Task Created",
          message: msg,
        });
        await onSaved(created);
        pop();
      } else if (task) {
        const patch: TaskPatchInput = {
          title: title.trim(),
          description: description,
          project_id: projectId || null,
          section_id: sectionId || null,
          workspace_id: projectId ? null : (writeWsId ?? null),
          priority: Number(priority) as TaskPriority,
          due,
          deadline,
          start,
          evening,
          day_part: resolvedDayPart,
          energy: (energy || null) as EnergyLevel | null,
          sector: sector || null,
          estimate_minutes: parsedEstimate ? Math.round(parsedEstimate) : null,
          recurrence: recurrence.trim() || null,
          labels: selectedLabels,
          billable,
        };

        const updated = await client.updateTask(task.id, patch, {
          ifMatch: task.body_version ?? undefined,
        });
        await showToast({ style: Toast.Style.Success, title: "Task Updated" });
        await onSaved(updated);
        pop();
      }
    } catch (err) {
      await showToast({
        style: Toast.Style.Failure,
        title:
          mode === "create" ? "Failed to create task" : "Failed to update task",
        message: formatErrorMessage(err),
      });
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <Form
      isLoading={isSubmitting}
      navigationTitle={
        mode === "create"
          ? initialParentId
            ? "Add Subtask"
            : "Create Task"
          : "Edit Task"
      }
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title={mode === "create" ? "Create Task" : "Save Changes"}
            icon={mode === "create" ? Icon.Plus : Icon.Check}
            onSubmit={handleSubmit}
          />
        </ActionPanel>
      }
    >
      <Form.TextField
        id="title"
        title="Title"
        placeholder="What needs to be done?"
        value={title}
        onChange={setTitle}
        autoFocus
      />
      <Form.TextArea
        id="description"
        title="Notes (Markdown)"
        placeholder="Optional Markdown notes or [[links]]…"
        value={description}
        onChange={setDescription}
      />

      <Form.Separator />

      {!initialParentId && workspaces.length > 1 && (
        <Form.Dropdown
          id="workspace"
          title="Workspace"
          value={workspaceId}
          onChange={handleWorkspaceChange}
        >
          {workspaces.map((w) => (
            <Form.Dropdown.Item
              key={w.id}
              value={w.id}
              title={w.default ? `${w.name} (Default)` : w.name}
            />
          ))}
        </Form.Dropdown>
      )}

      {!initialParentId && (
        <Form.Dropdown
          id="project"
          title="Project"
          value={projectId}
          onChange={handleProjectChange}
        >
          <Form.Dropdown.Item value="" title="Inbox" icon={Icon.Tray} />
          {wsProjects.map((p) => (
            <Form.Dropdown.Item
              key={p.id}
              value={p.id}
              title={
                p.reusable ? `${safeText(p.name)} (Reusable)` : safeText(p.name)
              }
            />
          ))}
        </Form.Dropdown>
      )}

      {projectSections.length > 0 && (
        <Form.Dropdown
          id="section"
          title="Section"
          value={sectionId}
          onChange={setSectionId}
        >
          <Form.Dropdown.Item value="" title="No Section" />
          {projectSections.map((s) => (
            <Form.Dropdown.Item
              key={s.id}
              value={s.id}
              title={safeText(s.name)}
            />
          ))}
        </Form.Dropdown>
      )}

      <Form.TagPicker
        id="labels"
        title="Labels"
        value={selectedLabels}
        onChange={setSelectedLabels}
      >
        {wsLabels.map((l) => (
          <Form.TagPicker.Item
            key={l.id}
            value={l.id}
            title={safeText(l.name)}
          />
        ))}
      </Form.TagPicker>

      <Form.Separator />

      <Form.Dropdown
        id="priority"
        title="Priority"
        value={priority}
        onChange={setPriority}
      >
        <Form.Dropdown.Item value="1" title="P1 — Highest" />
        <Form.Dropdown.Item value="2" title="P2 — High" />
        <Form.Dropdown.Item value="3" title="P3 — Medium" />
        <Form.Dropdown.Item value="4" title="P4 — None (Default)" />
      </Form.Dropdown>

      <Form.DatePicker
        id="dueDate"
        title="Do-On Date (Due)"
        type={Form.DatePicker.Type.Date}
        value={dueDate}
        onChange={setDueDate}
      />
      <Form.TextField
        id="dueTime"
        title="Due Time (24h)"
        placeholder="HH:MM (optional, e.g. 14:30)"
        value={dueTime}
        onChange={setDueTime}
      />
      <Form.DatePicker
        id="deadlineDate"
        title="Hard Deadline"
        type={Form.DatePicker.Type.Date}
        value={deadlineDate}
        onChange={setDeadlineDate}
      />

      <Form.Dropdown
        id="startMode"
        title="Start / Defer"
        value={startMode}
        onChange={setStartMode}
      >
        <Form.Dropdown.Item value="none" title="Active Now" />
        <Form.Dropdown.Item value="date" title="Defer Until Start Date" />
        <Form.Dropdown.Item value="someday" title="Park in Someday" />
      </Form.Dropdown>

      {startMode === "date" && (
        <Form.DatePicker
          id="startDate"
          title="Start Date"
          type={Form.DatePicker.Type.Date}
          value={startDate}
          onChange={setStartDate}
        />
      )}

      <Form.Dropdown
        id="dayPart"
        title="Day Part"
        value={dayPart}
        onChange={setDayPart}
      >
        <Form.Dropdown.Item value="" title="Any Time of Day" />
        <Form.Dropdown.Item value="morning" title="Morning" />
        <Form.Dropdown.Item value="afternoon" title="Afternoon" />
        <Form.Dropdown.Item value="evening" title="This Evening" />
      </Form.Dropdown>

      <Form.Dropdown
        id="sector"
        title="Time Sector"
        value={sector}
        onChange={setSector}
      >
        {sectorOptions.map((opt) => (
          <Form.Dropdown.Item
            key={opt.value}
            value={opt.value}
            title={opt.title}
          />
        ))}
        {sector && !sectorOptions.some((o) => o.value === sector) && (
          <Form.Dropdown.Item value={sector} title={sector} />
        )}
      </Form.Dropdown>

      <Form.Separator />

      <Form.Dropdown
        id="energy"
        title="Energy Level"
        value={energy}
        onChange={setEnergy}
      >
        <Form.Dropdown.Item value="" title="None" />
        <Form.Dropdown.Item value="deep" title="Deep Focus" />
        <Form.Dropdown.Item value="medium" title="Medium Energy" />
        <Form.Dropdown.Item value="low" title="Low Energy" />
      </Form.Dropdown>

      <Form.TextField
        id="estimate"
        title="Estimate (minutes)"
        placeholder="e.g. 30, 90"
        value={estimateMinutes}
        onChange={setEstimateMinutes}
      />

      <Form.TextField
        id="recurrence"
        title="Recurrence Rule"
        placeholder="e.g. every weekday, every 2 weeks, every month after completion"
        value={recurrence}
        onChange={setRecurrence}
      />

      <Form.Checkbox
        id="billable"
        label="Billable task"
        value={billable}
        onChange={setBillable}
      />
    </Form>
  );
}
