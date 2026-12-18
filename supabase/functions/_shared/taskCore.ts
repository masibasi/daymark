// Pure Task helpers shared by the Expo app (imported extensionless) and the `assistant` Edge Function (Deno).
// Keep this file dependency-free and structural: it must not import from `src/`, and the app's Task/Category/Project
// types must stay assignable to the minimal shapes below.

// Marker the assistant's `ping` tool echoes, proving this folder was bundled into the deployed function.
export const SHARED_CORE_VERSION = 'taskCore-1';

export interface ListLike { id: string; name: string; order: number; archived?: boolean }
export interface FolderLike { id: string; title: string; status?: string; order?: number }
export interface TaskPlacement { id: string; categoryId: string; scheduledDate?: string; order?: number }

// Globally unique: two devices may create items at the same millisecond, so ids carry random bits.
const randomPart = (): string => {
  const bytes = globalThis.crypto?.getRandomValues?.(new Uint32Array(2));
  return bytes ? `${bytes[0].toString(36)}${bytes[1].toString(36)}` : `${Math.random().toString(36).slice(2, 10)}${Math.random().toString(36).slice(2, 6)}`;
};
export const newId = (prefix: string): string => `${prefix}-${Date.now().toString(36)}-${randomPart()}`;

// Order for a task newly placed at the end of a list on a day (max + 1).
export const nextOrder = (tasks: TaskPlacement[], day: string, categoryId: string, excludeId?: string): number =>
  tasks.reduce((max, task) => task.scheduledDate === day && task.categoryId === categoryId && task.id !== excludeId && task.order !== undefined ? Math.max(max, task.order) : max, -1) + 1;

export const activeLists = <T extends ListLike>(categories: T[]): T[] => categories.filter((category) => !category.archived).sort((a, b) => a.order - b.order);

// Case-, whitespace-, "_" and "-"-insensitive comparison, NFC-normalised so composed and decomposed Hangul match.
export const normalizeName = (text: string): string => text.normalize('NFC').toLowerCase().replace(/[\s_-]+/g, '');

// Exact normalised match first, then prefix match.
export function findByName<T>(items: T[], nameOf: (item: T) => string, query: string): T | undefined {
  const q = normalizeName(query);
  if (!q) return undefined;
  return items.find((item) => normalizeName(nameOf(item)) === q) ?? items.find((item) => normalizeName(nameOf(item)).startsWith(q));
}

// `nameOrId`: an exact id wins, else a name match among the given (already filtered) items.
export function matchList<T extends ListLike>(categories: T[], nameOrId: string): T | undefined {
  const active = activeLists(categories);
  return active.find((item) => item.id === nameOrId) ?? findByName(active, (item) => item.name, nameOrId);
}

export function matchFolder<T extends FolderLike>(projects: T[], nameOrId: string): T | undefined {
  const active = projects.filter((project) => (project.status ?? 'active') === 'active');
  return active.find((item) => item.id === nameOrId) ?? findByName(active, (item) => item.title, nameOrId);
}

// Strip control characters, collapse whitespace, trim, cap at 200 characters (by code point).
export function sanitizeTitle(value: string): string {
  const cleaned = value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim();
  const chars = Array.from(cleaned);
  return chars.length > 200 ? chars.slice(0, 200).join('').trim() : cleaned;
}

// A real calendar date written yyyy-MM-dd (rejects 2026-02-30).
export function isISODate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}
