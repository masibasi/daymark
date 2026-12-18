// The ONLY module that touches `daymark_items` and `daymark_assistant_requests`.
// The service-role client bypasses RLS, so every query here adds `.eq('user_id', uid)` and every write sets `user_id: uid`.
// db_test.ts proves that with a recording fake client. Do not reference these table names anywhere else.
import type { Category, Project, Task } from './plan.ts';

export interface QueryResult { data: unknown; error: { message: string } | null }
export interface Query extends PromiseLike<QueryResult> {
  select(columns?: string): Query;
  upsert(values: unknown, options?: { onConflict?: string }): Query;
  update(values: unknown): Query;
  eq(column: string, value: unknown): Query;
  in(column: string, values: unknown[]): Query;
  gte(column: string, value: unknown): Query;
  lte(column: string, value: unknown): Query;
  not(column: string, operator: string, value: unknown): Query;
  order(column: string, options?: { ascending?: boolean }): Query;
  limit(count: number): Query;
}
export interface ClientLike { from(table: string): Query }

const ITEMS = 'daymark_items';
const REQUESTS = 'daymark_assistant_requests';

interface ItemRow { kind: string; id: string; data: unknown; client_updated_at: string }
export interface AssistantTaskRow { task: Task; clientUpdatedAt: string }

async function run(query: Query): Promise<unknown> {
  const { data, error } = await query;
  if (error) throw new Error(`database: ${error.message}`);
  return data ?? [];
}

export function userScoped(client: ClientLike, uid: string) {
  const items = () => client.from(ITEMS).select('kind,id,data,client_updated_at').eq('user_id', uid).eq('deleted', false);
  const rowsOf = async (query: Query) => (await run(query)) as ItemRow[];

  return {
    async categories(): Promise<Category[]> {
      return (await rowsOf(items().eq('kind', 'category').limit(500))).map((row) => row.data as Category);
    },
    async projects(): Promise<Project[]> {
      return (await rowsOf(items().eq('kind', 'project').limit(1000))).map((row) => row.data as Project);
    },
    // Tasks scheduled on any of the given days (for ordering and listing).
    async tasksOnDays(days: string[]): Promise<Task[]> {
      if (days.length === 0) return [];
      return (await rowsOf(items().eq('kind', 'task').in('data->>scheduledDate', days).limit(1000))).map((row) => row.data as Task);
    },
    async tasksBetween(from: string, to: string): Promise<Task[]> {
      return (await rowsOf(items().eq('kind', 'task').gte('data->>scheduledDate', from).lte('data->>scheduledDate', to).limit(1000))).map((row) => row.data as Task);
    },
    async tasksByIds(ids: string[]): Promise<Task[]> {
      if (ids.length === 0) return [];
      return (await rowsOf(items().eq('kind', 'task').in('id', ids))).map((row) => row.data as Task);
    },
    // Tasks the assistant created since a moment (rate limit and duplicate detection).
    async assistantTasksSince(sinceIso: string): Promise<AssistantTaskRow[]> {
      const rows = await rowsOf(items().eq('kind', 'task').not('data->>source', 'is', null).gte('client_updated_at', sinceIso).limit(1000));
      return rows.map((row) => ({ task: row.data as Task, clientUpdatedAt: row.client_updated_at }));
    },
    async writeItems(entries: Array<{ kind: 'task' | 'project'; id: string; data: Task | Project }>, nowIso: string): Promise<void> {
      if (entries.length === 0) return;
      const rows = entries.map((entry) => ({ user_id: uid, kind: entry.kind, id: entry.id, data: entry.data, deleted: false, client_updated_at: nowIso }));
      await run(client.from(ITEMS).upsert(rows, { onConflict: 'user_id,kind,id' }));
    },
    async requestTaskIds(requestIds: string[]): Promise<Map<string, string>> {
      if (requestIds.length === 0) return new Map();
      const rows = (await run(client.from(REQUESTS).select('request_id,task_id').eq('user_id', uid).in('request_id', requestIds))) as Array<{ request_id: string; task_id: string }>;
      return new Map(rows.map((row) => [row.request_id, row.task_id]));
    },
    async rememberRequests(entries: Array<{ requestId: string; taskId: string }>): Promise<void> {
      if (entries.length === 0) return;
      const rows = entries.map((entry) => ({ user_id: uid, request_id: entry.requestId, task_id: entry.taskId }));
      await run(client.from(REQUESTS).upsert(rows, { onConflict: 'user_id,request_id' }));
    },
  };
}

export type UserDb = ReturnType<typeof userScoped>;
