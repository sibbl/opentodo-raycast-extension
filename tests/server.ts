import { OpenTodoClient, type OpenTodoClientConfig } from "../src/api/client";
import type { TaskState } from "../src/api/types";

export const currentApi = {
  paths: {
    "/api/v1/tasks": {
      get: {
        parameters: [{ name: "workspace_id" }, { name: "include_state" }],
      },
    },
    "/api/v1/tasks/query": { post: {} },
    "/api/v1/views/{id}/tasks": { get: {} },
    "/api/v1/me": { get: {} },
    "/api/v1/notes": { get: {}, post: {} },
    "/api/v1/notes/{id}/append": { post: { parameters: [{ name: "id" }] } },
    "/api/v1/daily-notes/{day}": { put: { parameters: [{ name: "day" }] } },
    "/api/v1/tasks/{id}": { get: {} },
    "/api/v1/time-entries": { get: {}, post: {} },
    "/api/v1/time-entries/running": { get: {} },
    "/api/v1/time-entries/{id}": { patch: {} },
  },
};

export function testClient(
  config: OpenTodoClientConfig & { fetchImpl: typeof fetch },
) {
  return new OpenTodoClient({
    ...config,
    fetchImpl: async (url, init) =>
      String(url).endsWith("/api/v1/openapi.json")
        ? Response.json(currentApi)
        : config.fetchImpl(url, init),
  });
}

export function taskState(
  workspace_id: string,
  state: Partial<TaskState> = {},
): TaskState {
  return {
    workspace_id,
    available: true,
    blocked: false,
    waiting_in_sequence: false,
    blocks: 0,
    ...state,
  };
}
