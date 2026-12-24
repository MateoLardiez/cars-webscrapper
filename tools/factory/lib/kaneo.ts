/** REST client of Kaneo: tasks, labels, comments, statuses and pull request links. */
import {
  AGENT_LABEL,
  HUMAN_LABEL,
  PRIORITY_ORDER,
  type Block,
  type Priority,
  type Task,
} from "./select.ts";
import { isRecord } from "./json.ts";

export const KANEO_URL = process.env.KANEO_URL ?? "http://localhost:5173";
export const PROJECT_ID = process.env.KANEO_PROJECT_ID ?? "zqkq7jtldcvxardzfsdyka33";

interface TasksPage {
  tasks: Task[];
  totalPages: number;
  relatedTotalPages: number;
}

// ---------- response parsing (the API returns unknown JSON, so we narrow it by hand) ----------

function isPriority(value: unknown): value is Priority {
  return typeof value === "string" && (PRIORITY_ORDER as readonly string[]).includes(value);
}

function parseTask(raw: unknown): Task {
  if (
    !isRecord(raw) ||
    typeof raw.id !== "string" ||
    typeof raw.number !== "number" ||
    typeof raw.title !== "string" ||
    typeof raw.status !== "string" ||
    !Array.isArray(raw.labels)
  ) {
    throw new Error(`Unexpected task shape: ${JSON.stringify(raw).slice(0, 200)}`);
  }
  const parsedLabels = raw.labels.flatMap((label: unknown) =>
    isRecord(label) && typeof label.name === "string" && typeof label.id === "string"
      ? [{ id: label.id, name: label.name }]
      : [],
  );
  return {
    id: raw.id,
    number: raw.number,
    title: raw.title,
    status: raw.status,
    priority: isPriority(raw.priority) ? raw.priority : "no-priority",
    labels: parsedLabels.map((label) => label.name),
    agentLabelId: parsedLabels.find((label) => label.name === AGENT_LABEL)?.id ?? null,
    humanLabelId: parsedLabels.find((label) => label.name === HUMAN_LABEL)?.id ?? null,
  };
}

function parseTasksPage(body: unknown): TasksPage {
  if (!isRecord(body) || !isRecord(body.data) || !Array.isArray(body.data.columns)) {
    throw new Error("Unexpected response: missing data.columns");
  }
  const tasks: Task[] = [];
  for (const column of body.data.columns) {
    if (!isRecord(column) || !Array.isArray(column.tasks)) {
      throw new Error("Unexpected response: column without tasks");
    }
    tasks.push(...column.tasks.map(parseTask));
  }
  const pagination = isRecord(body.pagination) ? body.pagination : {};
  return {
    tasks,
    totalPages: typeof pagination.totalPages === "number" ? pagination.totalPages : 1,
    relatedTotalPages:
      typeof pagination.relatedTotalPages === "number" ? pagination.relatedTotalPages : 1,
  };
}

/** Keeps only `blocks` relations. Kaneo stores them as "source blocks target". */
function parseBlocks(body: unknown): Block[] {
  if (!Array.isArray(body)) throw new Error("Unexpected response: relations is not an array");
  return body.flatMap((raw: unknown) => {
    if (
      !isRecord(raw) ||
      typeof raw.sourceTaskId !== "string" ||
      typeof raw.targetTaskId !== "string" ||
      typeof raw.relationType !== "string"
    ) {
      throw new Error(`Unexpected relation shape: ${JSON.stringify(raw).slice(0, 200)}`);
    }
    return raw.relationType === "blocks"
      ? [{ blockerId: raw.sourceTaskId, blockedId: raw.targetTaskId }]
      : [];
  });
}

// ---------- Kaneo API ----------

/** The env var exists for the tests, which cannot wait 30 seconds. */
function timeoutMs(): number {
  return Number(process.env.FACTORY_KANEO_TIMEOUT_MS) || 30 * 1000;
}

/**
 * One request to Kaneo, with a limit that covers the whole exchange: the headers and the body that
 * `read` takes from the response. A Kaneo that does not answer must not block the poll, and the error
 * names the request, so the log says what did not answer.
 */
async function requestWithTimeout<T>(url: string, init: RequestInit, read: (response: Response) => Promise<T>): Promise<T> {
  const limit = timeoutMs();
  const signal = AbortSignal.timeout(limit);
  try {
    return await read(await fetch(url, { ...init, signal }));
  } catch (error) {
    if (signal.aborted) {
      throw new Error(`${init.method ?? "GET"} ${url} no respondió en ${limit / 1000} s`, { cause: error });
    }
    throw error;
  }
}

async function getJson(apiKey: string, path: string): Promise<unknown> {
  const url = `${KANEO_URL}/api${path}`;
  return requestWithTimeout(url, { headers: { Authorization: `Bearer ${apiKey}` } }, async (response): Promise<unknown> => {
    if (!response.ok) {
      throw new Error(`GET ${url} failed: HTTP ${response.status}`);
    }
    return response.json();
  });
}

async function send(
  apiKey: string,
  method: "POST" | "PUT" | "DELETE",
  path: string,
  body?: Record<string, string>,
): Promise<void> {
  const url = `${KANEO_URL}/api${path}`;
  const init: RequestInit = {
    method,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  };
  await requestWithTimeout(url, init, async (response): Promise<void> => {
    if (!response.ok) {
      throw new Error(`${method} ${url} failed: HTTP ${response.status} ${await response.text()}`);
    }
  });
}

export async function fetchTaskStatus(apiKey: string, taskId: string): Promise<string> {
  const body = await getJson(apiKey, `/task/${taskId}`);
  if (!isRecord(body) || typeof body.status !== "string") {
    throw new Error(`Unexpected response for task ${taskId}: missing status`);
  }
  return body.status;
}

/** The task's pull requests, from the links the dispatcher stores in Kaneo. */
export async function fetchPrLinks(apiKey: string, taskId: string): Promise<string[]> {
  const body = await getJson(apiKey, `/external-link/task/${taskId}`);
  if (!Array.isArray(body)) return [];
  return body.flatMap((raw: unknown) =>
    isRecord(raw) && raw.resourceType === "pull_request" && typeof raw.url === "string" ? [raw.url] : [],
  );
}

/** Stores a pull request as an external link of the task. */
export async function linkPullRequest(apiKey: string, task: Task, url: string, title: string): Promise<void> {
  await send(apiKey, "POST", `/external-link/task/${task.id}`, { url, title, resourceType: "pull_request" });
}

export async function fetchBlocks(apiKey: string): Promise<Block[]> {
  return parseBlocks(await getJson(apiKey, `/task-relation/project/${PROJECT_ID}`));
}

async function fetchTasksPage(apiKey: string, page: number, relatedPage: number): Promise<TasksPage> {
  return parseTasksPage(
    await getJson(apiKey, `/task/tasks/${PROJECT_ID}?limit=100&page=${page}&relatedPage=${relatedPage}`),
  );
}

/** Joins two copies of a task that come from different related pages, each with some of its labels. */
function mergeLabels(task: Task, other: Task): Task {
  return {
    ...task,
    labels: [...task.labels, ...other.labels],
    agentLabelId: task.agentLabelId ?? other.agentLabelId,
    humanLabelId: task.humanLabelId ?? other.humanLabelId,
  };
}

/** One page of tasks with all their labels: Kaneo splits them over related pages that repeat the tasks. */
async function fetchTasksWithAllLabels(apiKey: string, page: number): Promise<TasksPage> {
  const first = await fetchTasksPage(apiKey, page, 1);
  const byId = new Map(first.tasks.map((task) => [task.id, task]));
  for (let relatedPage = 2; relatedPage <= first.relatedTotalPages; relatedPage++) {
    for (const task of (await fetchTasksPage(apiKey, page, relatedPage)).tasks) {
      const known = byId.get(task.id);
      byId.set(task.id, known ? mergeLabels(known, task) : task);
    }
  }
  return { ...first, tasks: [...byId.values()] };
}

export async function fetchAllTasks(apiKey: string): Promise<Task[]> {
  const first = await fetchTasksWithAllLabels(apiKey, 1);
  const tasks = [...first.tasks];
  for (let page = 2; page <= first.totalPages; page++) {
    tasks.push(...(await fetchTasksWithAllLabels(apiKey, page)).tasks);
  }
  return tasks;
}

export async function comment(apiKey: string, task: Task, content: string): Promise<void> {
  await send(apiKey, "POST", `/comment/${task.id}`, { content });
}

/** Whether the task already has a comment with this text, written at `sinceMs` or later. */
export async function hasComment(apiKey: string, task: Task, content: string, sinceMs: number): Promise<boolean> {
  const body = await getJson(apiKey, `/comment/${task.id}`);
  if (!Array.isArray(body)) throw new Error(`Unexpected response for the comments of task ${task.id}`);
  return body.some(
    (raw: unknown) =>
      isRecord(raw) && raw.content === content && typeof raw.createdAt === "string" && Date.parse(raw.createdAt) >= sinceMs,
  );
}

export async function setStatus(apiKey: string, task: Task, status: string): Promise<void> {
  await send(apiKey, "PUT", `/task/status/${task.id}`, { status });
}

export async function removeAgentLabel(apiKey: string, task: Task): Promise<void> {
  if (task.agentLabelId) await send(apiKey, "DELETE", `/label/${task.agentLabelId}/task`);
}

let workspaceId: string | null = null;

async function fetchWorkspaceId(apiKey: string): Promise<string> {
  if (workspaceId) return workspaceId;
  const body = await getJson(apiKey, `/project/${PROJECT_ID}`);
  if (!isRecord(body) || typeof body.workspaceId !== "string") {
    throw new Error(`Unexpected response for project ${PROJECT_ID}: missing workspaceId`);
  }
  workspaceId = body.workspaceId;
  return workspaceId;
}

/** Marks the task as waiting for a human. Kaneo keeps one copy of each label per task, so this creates it. */
export async function addHumanLabel(apiKey: string, task: Task): Promise<void> {
  if (task.humanLabelId) return;
  await send(apiKey, "POST", "/label", {
    name: HUMAN_LABEL,
    color: "#dc2626",
    workspaceId: await fetchWorkspaceId(apiKey),
    taskId: task.id,
  });
}

/**
 * An agent takes the task again: it no longer waits for a human. Returns the task as it is now, without
 * the label id, so a later `addHumanLabel` on it creates the label again instead of skipping it.
 */
export async function removeHumanLabel(apiKey: string, task: Task): Promise<Task> {
  if (!task.humanLabelId) return task;
  await send(apiKey, "DELETE", `/label/${task.humanLabelId}/task`);
  return { ...task, humanLabelId: null };
}
