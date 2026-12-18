// Pure planning for add_task: given a snapshot of the user's lists, folders and tasks, decide exactly what Task
// (and Inbox folder) to write. No database, clock or randomness except the injected id factory, so it is unit-testable.
import { activeLists, isISODate, matchFolder, matchList, newId, nextOrder, sanitizeTitle } from '../_shared/taskCore.ts';

export type Source = 'chat' | 'automation';
export interface Category { id: string; name: string; order: number; archived?: boolean; [key: string]: unknown }
export interface Project { id: string; title: string; categoryId: string; status: 'active' | 'done' | 'archived'; deadline?: string; order?: number; completionAcknowledged?: boolean; [key: string]: unknown }
export interface Task { id: string; title: string; categoryId: string; projectId?: string; scheduledDate?: string; completedAt?: string; order?: number; source?: Source; [key: string]: unknown }

export interface AddInput { title: string; date?: string; list?: string; folder?: string }
export interface Snapshot { categories: Category[]; projects: Project[]; tasks: Task[] }

export interface Planned {
  task: Task;
  // Folders to upsert alongside: a newly created Inbox, or a folder whose "all done" acknowledgement a new step clears.
  projects: Project[];
  landed: string;
  note?: string;
}
export type PlanResult = ({ ok: true } & Planned) | { ok: false; code: 'invalid' | 'not_found'; message: string };

export const INBOX_TITLE = 'Inbox';
const names = (values: string[]) => (values.length ? values.map((value) => `"${value}"`).join(', ') : '(none)');

export function planAdd(input: AddInput, snapshot: Snapshot, source: Source, makeId: (prefix: string) => string = newId): PlanResult {
  const title = sanitizeTitle(input.title ?? '');
  if (!title) return { ok: false, code: 'invalid', message: 'title is required.' };
  if (input.date !== undefined && !isISODate(input.date)) return { ok: false, code: 'invalid', message: 'date must be a real calendar date written yyyy-MM-dd.' };

  const lists = activeLists(snapshot.categories);
  if (lists.length === 0) return { ok: false, code: 'not_found', message: 'There are no lists in this Daymark account yet. Open the app and create one first.' };
  const activeFolders = snapshot.projects.filter((project) => project.status === 'active');

  const requestedList = input.list === undefined ? undefined : matchList(snapshot.categories, input.list);
  if (input.list !== undefined && !requestedList) return { ok: false, code: 'not_found', message: `No list "${input.list}" in your lists. Available lists: ${names(lists.map((list) => list.name))}.` };
  const requestedFolder = input.folder === undefined ? undefined : matchFolder(snapshot.projects, input.folder);
  if (input.folder !== undefined && !requestedFolder) return { ok: false, code: 'not_found', message: `No folder "${input.folder}" in your folders. Available folders: ${names(activeFolders.map((folder) => folder.title))}.` };

  // Automated sources are collected, not dropped on days nobody asked for: without a folder they always go to the Inbox, undated.
  let date = input.date;
  let note: string | undefined;
  if (source === 'automation' && !requestedFolder && date) {
    date = undefined;
    note = 'date ignored: automated additions without a folder are collected in the Inbox.';
  }

  const projects: Project[] = [];
  let folder = requestedFolder;
  if (!folder && !date) {
    // D1: no date and no folder -> the Inbox folder (reused by title, created on first use in the chosen list).
    folder = activeFolders.find((project) => project.title.normalize('NFC').trim().toLowerCase() === INBOX_TITLE.toLowerCase());
    if (!folder) {
      const homeList = requestedList ?? lists[0];
      const order = snapshot.projects.reduce((max, project) => Math.max(max, project.order ?? -1), -1) + 1;
      folder = { id: makeId('project'), title: INBOX_TITLE, categoryId: homeList.id, status: 'active', order };
      projects.push(folder);
    }
  }

  let categoryId: string;
  if (folder) {
    // A folder step belongs to the folder's list.
    categoryId = folder.categoryId;
    if (requestedList && requestedList.id !== categoryId) note = [note, `list ignored: the task uses the folder's list.`].filter(Boolean).join(' ');
  } else {
    categoryId = (requestedList ?? lists[0]).id;
  }

  const task: Task = {
    id: makeId('task'),
    title,
    categoryId,
    ...(folder ? { projectId: folder.id } : {}),
    ...(date ? { scheduledDate: date, order: nextOrder(snapshot.tasks, date, categoryId) } : {}),
    source,
  };
  if (folder && folder.completionAcknowledged && !projects.includes(folder)) projects.push({ ...folder, completionAcknowledged: false });

  const listName = snapshot.categories.find((category) => category.id === categoryId)?.name ?? '';
  const landed = folder
    ? (date ? `${folder.title} (folder), planned ${date} · ${listName}` : `${folder.title} (folder), not on a day yet`)
    : `${date} · ${listName}`;
  return { ok: true, task, projects, landed, ...(note ? { note } : {}) };
}

// Same title + date + list + folder created by the assistant within the last 10 minutes counts as a retry.
export const DUPLICATE_WINDOW_MS = 10 * 60 * 1000;
export function findDuplicate(candidate: Task, recent: Array<{ task: Task; clientUpdatedAt: string }>, nowMs: number): Task | undefined {
  return recent.find(({ task, clientUpdatedAt }) =>
    task.source !== undefined
    && task.title === candidate.title
    && task.scheduledDate === candidate.scheduledDate
    && task.categoryId === candidate.categoryId
    && task.projectId === candidate.projectId
    && nowMs - Date.parse(clientUpdatedAt) <= DUPLICATE_WINDOW_MS
    && nowMs - Date.parse(clientUpdatedAt) >= -60_000)?.task;
}
