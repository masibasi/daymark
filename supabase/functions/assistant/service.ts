// Tool core shared by the MCP and REST surfaces. Takes a user-scoped db, so it can only ever see one user's rows.
import { activeLists, isISODate } from '../_shared/taskCore.ts';
import type { UserDb } from './db.ts';
import { ApiError } from './http.ts';
import { type AddInput, findDuplicate, planAdd, type Project, type Snapshot, type Source, type Task } from './plan.ts';

export const MAX_BATCH = 20;
export const MAX_PER_HOUR = 120;
export const MAX_RANGE_DAYS = 31;
const HOUR_MS = 60 * 60 * 1000;

export interface TaskSummary { id: string; title: string; date?: string; list: string; folder?: string; done: boolean }
export interface AddResult { task: TaskSummary; landed: string; duplicate?: true; note?: string }

export async function listLists(db: UserDb) {
  return { lists: activeLists(await db.categories()).map((list) => ({ id: list.id, name: list.name })) };
}

export async function listFolders(db: UserDb) {
  const folders = (await db.projects()).filter((project) => project.status === 'active');
  return { folders: folders.map((folder) => ({ id: folder.id, title: folder.title, ...(folder.deadline ? { deadline: folder.deadline } : {}) })) };
}

const dayNumber = (iso: string) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) / 86_400_000;

export async function listTasks(db: UserDb, args: { from?: string; to?: string }, nowMs = Date.now()) {
  let note: string | undefined;
  let from = args.from;
  let to = args.to;
  if (!from && !to) {
    from = to = new Date(nowMs).toISOString().slice(0, 10);
    note = 'No dates were given, so UTC today was used. Send from/to in the user\'s local dates for accurate results.';
  } else {
    from ??= to;
    to ??= from;
  }
  if (!isISODate(from!) || !isISODate(to!)) throw new ApiError(400, 'invalid_request', 'from and to must be real dates written yyyy-MM-dd.');
  if (dayNumber(to!) < dayNumber(from!)) throw new ApiError(400, 'invalid_request', 'to must not be before from.');
  if (dayNumber(to!) - dayNumber(from!) + 1 > MAX_RANGE_DAYS) throw new ApiError(400, 'invalid_request', `The range may cover at most ${MAX_RANGE_DAYS} days.`);
  const [tasks, categories, projects] = await Promise.all([db.tasksBetween(from!, to!), db.categories(), db.projects()]);
  const list = new Map(categories.map((category) => [category.id, category.name]));
  const folder = new Map(projects.map((project) => [project.id, project.title]));
  const summaries = tasks
    .sort((a, b) => (a.scheduledDate ?? '').localeCompare(b.scheduledDate ?? '') || (a.order ?? 0) - (b.order ?? 0))
    .map((task) => summarize(task, list, folder));
  return { from, to, ...(note ? { note } : {}), tasks: summaries };
}

function summarize(task: Task, list: Map<string, string>, folder: Map<string, string>): TaskSummary {
  return {
    id: task.id,
    title: task.title,
    ...(task.scheduledDate ? { date: task.scheduledDate } : {}),
    list: list.get(task.categoryId) ?? '',
    ...(task.projectId && folder.get(task.projectId) ? { folder: folder.get(task.projectId) } : {}),
    done: Boolean(task.completedAt),
  };
}

// Plans every item first (nothing is written if any is invalid), then writes tasks, folders and request ids together.
export async function addTasks(db: UserDb, inputs: Array<AddInput & { request_id?: string }>, source: Source, nowMs = Date.now()): Promise<AddResult[]> {
  if (inputs.length < 1 || inputs.length > MAX_BATCH) throw new ApiError(400, 'invalid_request', `Send between 1 and ${MAX_BATCH} tasks per call.`);
  const requestIds = inputs.map((input) => input.request_id).filter((id): id is string => typeof id === 'string' && id.length > 0);
  if (requestIds.some((id) => id.length > 100)) throw new ApiError(400, 'invalid_request', 'request_id must be at most 100 characters.');

  const [categories, projects, recent, known] = await Promise.all([
    db.categories(),
    db.projects(),
    db.assistantTasksSince(new Date(nowMs - HOUR_MS).toISOString()),
    db.requestTaskIds(requestIds),
  ]);
  if (recent.length + inputs.length > MAX_PER_HOUR) throw new ApiError(429, 'rate_limited', `At most ${MAX_PER_HOUR} tasks can be added per hour. Try again later.`);

  const existing = new Map((await db.tasksByIds([...known.values()])).map((task) => [task.id, task]));
  const days = [...new Set(inputs.map((input) => input.date).filter((date): date is string => typeof date === 'string' && isISODate(date)))];
  const snapshot: Snapshot = { categories, projects: [...projects], tasks: await db.tasksOnDays(days) };
  const nameOf = (task: Task) => categories.find((category) => category.id === task.categoryId)?.name ?? '';
  const folderOf = (task: Task) => snapshot.projects.find((project) => project.id === task.projectId)?.title;
  const summaryOf = (task: Task): TaskSummary => ({ id: task.id, title: task.title, ...(task.scheduledDate ? { date: task.scheduledDate } : {}), list: nameOf(task), ...(folderOf(task) ? { folder: folderOf(task) } : {}), done: Boolean(task.completedAt) });
  const landedOf = (task: Task) => (task.projectId ? `${folderOf(task) ?? 'a folder'} (folder)${task.scheduledDate ? `, planned ${task.scheduledDate}` : ', not on a day yet'}` : `${task.scheduledDate} · ${nameOf(task)}`);

  const results: AddResult[] = [];
  const newTasks: Task[] = [];
  const touchedProjects = new Map<string, Project>();
  const remembered: Array<{ requestId: string; taskId: string }> = [];
  const byRequest = new Map<string, Task>();

  for (const [index, input] of inputs.entries()) {
    const fail = (message: string, status = 400, code = 'invalid_request') => new ApiError(status, code, inputs.length > 1 ? `tasks[${index}]: ${message}` : message);
    const requestId = input.request_id;
    const prior = requestId ? byRequest.get(requestId) ?? (known.has(requestId) ? existing.get(known.get(requestId)!) : undefined) : undefined;
    if (prior) { results.push({ task: summaryOf(prior), landed: landedOf(prior), duplicate: true }); continue; }

    const plan = planAdd(input, snapshot, source);
    if (!plan.ok) throw fail(plan.message, plan.code === 'not_found' ? 404 : 400, plan.code === 'not_found' ? 'not_found' : 'invalid_request');

    const duplicate = requestId ? undefined : findDuplicate(plan.task, [...recent, ...newTasks.map((task) => ({ task, clientUpdatedAt: new Date(nowMs).toISOString() }))], nowMs);
    if (duplicate) { results.push({ task: summaryOf(duplicate), landed: landedOf(duplicate), duplicate: true }); continue; }

    for (const project of plan.projects) {
      const at = snapshot.projects.findIndex((item) => item.id === project.id);
      if (at >= 0) snapshot.projects[at] = project; else snapshot.projects.push(project);
      touchedProjects.set(project.id, project);
    }
    snapshot.tasks.push(plan.task);
    newTasks.push(plan.task);
    if (requestId) { byRequest.set(requestId, plan.task); remembered.push({ requestId, taskId: plan.task.id }); }
    results.push({ task: summaryOf(plan.task), landed: plan.landed, ...(plan.note ? { note: plan.note } : {}) });
  }

  // Folders first so a device never sees a step whose folder it does not have yet.
  const nowIso = new Date(nowMs).toISOString();
  await db.writeItems([
    ...[...touchedProjects.values()].map((project) => ({ kind: 'project' as const, id: project.id, data: project })),
    ...newTasks.map((task) => ({ kind: 'task' as const, id: task.id, data: task })),
  ], nowIso);
  await db.rememberRequests(remembered);
  return results;
}
