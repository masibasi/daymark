// Proves every query userScoped makes is filtered by user_id (the service-role client bypasses RLS).
import { assert, assertEquals } from 'jsr:@std/assert@1';
import { type ClientLike, type Query, userScoped } from './db.ts';
import { addTasks, listTasks } from './service.ts';

interface Call { table: string; ops: Array<[string, ...unknown[]]> }

function fakeClient(rows: Record<string, unknown[]> = {}) {
  const calls: Call[] = [];
  const client: ClientLike = {
    from(table: string) {
      const call: Call = { table, ops: [] };
      calls.push(call);
      const query: Query = {
        select: (...args: unknown[]) => (call.ops.push(['select', ...args]), query),
        upsert: (...args: unknown[]) => (call.ops.push(['upsert', ...args]), query),
        update: (...args: unknown[]) => (call.ops.push(['update', ...args]), query),
        eq: (...args: unknown[]) => (call.ops.push(['eq', ...args]), query),
        in: (...args: unknown[]) => (call.ops.push(['in', ...args]), query),
        gte: (...args: unknown[]) => (call.ops.push(['gte', ...args]), query),
        lte: (...args: unknown[]) => (call.ops.push(['lte', ...args]), query),
        not: (...args: unknown[]) => (call.ops.push(['not', ...args]), query),
        order: (...args: unknown[]) => (call.ops.push(['order', ...args]), query),
        limit: (...args: unknown[]) => (call.ops.push(['limit', ...args]), query),
        // deno-lint-ignore no-explicit-any
        then: (resolve: any, reject: any) => Promise.resolve({ data: rows[table] ?? [], error: null }).then(resolve, reject),
      } as unknown as Query;
      return query;
    },
  };
  return { client, calls };
}

const UID = 'user-a';

function assertScoped(calls: Call[]) {
  assert(calls.length > 0);
  for (const call of calls) {
    assert(['daymark_items', 'daymark_assistant_requests'].includes(call.table));
    const upsert = call.ops.find((op) => op[0] === 'upsert');
    if (upsert) {
      const values = upsert[1] as Array<{ user_id?: string }>;
      assert(values.length > 0 && values.every((row) => row.user_id === UID), `upsert without user_id on ${call.table}`);
    } else {
      assert(call.ops.some((op) => op[0] === 'eq' && op[1] === 'user_id' && op[2] === UID), `read of ${call.table} is not filtered by user_id`);
    }
  }
}

Deno.test('every userScoped method filters or stamps user_id', async () => {
  const { client, calls } = fakeClient();
  const db = userScoped(client, UID);
  await db.categories();
  await db.projects();
  await db.tasksOnDays(['2026-12-18']);
  await db.tasksBetween('2026-12-18', '2026-12-20');
  await db.tasksByIds(['t1']);
  await db.assistantTasksSince('2026-12-18T00:00:00Z');
  await db.writeItems([{ kind: 'task', id: 't1', data: { id: 't1', title: 'a', categoryId: 'c' } }], '2026-12-18T00:00:00Z');
  await db.requestTaskIds(['r1']);
  await db.rememberRequests([{ requestId: 'r1', taskId: 't1' }]);
  assertEquals(calls.length, 9);
  assertScoped(calls);
});

Deno.test('service calls (add + list) only issue user-scoped queries', async () => {
  const { client, calls } = fakeClient({ daymark_items: [{ kind: 'category', id: 'study', data: { id: 'study', name: 'Study', order: 0 }, client_updated_at: '2026-12-18T00:00:00Z' }] });
  const db = userScoped(client, UID);
  await listTasks(db, { from: '2026-12-18', to: '2026-12-19' });
  await addTasks(db, [{ title: 'x', date: '2026-12-18' }], 'chat');
  assertScoped(calls);
});

Deno.test('a fake that returns another user\'s rows is never queried without user_id', async () => {
  const { client, calls } = fakeClient();
  const db = userScoped(client, 'user-b');
  await db.categories();
  assertEquals(calls[0].ops.filter((op) => op[0] === 'eq' && op[1] === 'user_id').map((op) => op[2]), ['user-b']);
});
