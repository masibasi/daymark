import { assert, assertEquals, assertRejects } from 'jsr:@std/assert@1';
import type { UserDb } from './db.ts';
import type { Category, Project, Task } from './plan.ts';
import { addTasks, listTasks } from './service.ts';

function memoryDb(seed: { categories?: Category[]; projects?: Project[]; tasks?: Task[] } = {}) {
  const state = {
    categories: seed.categories ?? [{ id: 'study', name: 'Study', order: 0 }],
    projects: [...(seed.projects ?? [])],
    tasks: [...(seed.tasks ?? [])],
    times: new Map<string, string>(),
    requests: new Map<string, string>(),
  };
  const db: UserDb = {
    categories: () => Promise.resolve(state.categories),
    projects: () => Promise.resolve(state.projects),
    tasksOnDays: (days) => Promise.resolve(state.tasks.filter((t) => t.scheduledDate && days.includes(t.scheduledDate))),
    tasksBetween: (from, to) => Promise.resolve(state.tasks.filter((t) => t.scheduledDate && t.scheduledDate >= from && t.scheduledDate <= to)),
    tasksByIds: (ids) => Promise.resolve(state.tasks.filter((t) => ids.includes(t.id))),
    assistantTasksSince: (since) => Promise.resolve(state.tasks.filter((t) => t.source && (state.times.get(t.id) ?? '') >= since).map((task) => ({ task, clientUpdatedAt: state.times.get(task.id)! }))),
    writeItems: (entries, nowIso) => {
      for (const entry of entries) {
        if (entry.kind === 'task') { state.tasks.push(entry.data as Task); state.times.set(entry.id, nowIso); } else state.projects.push(entry.data as Project);
      }
      return Promise.resolve();
    },
    requestTaskIds: (ids) => Promise.resolve(new Map(ids.filter((id) => state.requests.has(id)).map((id) => [id, state.requests.get(id)!]))),
    rememberRequests: (entries) => { for (const e of entries) state.requests.set(e.requestId, e.taskId); return Promise.resolve(); },
  };
  return { db, state };
}

const NOW = Date.parse('2026-12-18T12:00:00Z');

Deno.test('request_id retry returns the same task with duplicate: true', async () => {
  const { db, state } = memoryDb();
  const [first] = await addTasks(db, [{ title: 'a', date: '2026-12-18', request_id: 'r1' }], 'chat', NOW);
  const [second] = await addTasks(db, [{ title: 'a different title', date: '2026-12-18', request_id: 'r1' }], 'chat', NOW + 1000);
  assertEquals(second.task.id, first.task.id);
  assertEquals(second.duplicate, true);
  assertEquals(state.tasks.length, 1);
});

Deno.test('same title+date+list within 10 minutes is a duplicate; later is not', async () => {
  const { db, state } = memoryDb();
  await addTasks(db, [{ title: 'a', date: '2026-12-18' }], 'chat', NOW);
  const [again] = await addTasks(db, [{ title: 'a', date: '2026-12-18' }], 'chat', NOW + 5 * 60_000);
  assertEquals(again.duplicate, true);
  const [later] = await addTasks(db, [{ title: 'a', date: '2026-12-18' }], 'chat', NOW + 30 * 60_000);
  assertEquals(later.duplicate, undefined);
  assertEquals(state.tasks.length, 2);
});

Deno.test('batch: orders increase, Inbox created once, invalid item writes nothing', async () => {
  const { db, state } = memoryDb();
  const results = await addTasks(db, [{ title: 'a', date: '2026-12-18' }, { title: 'b', date: '2026-12-18' }, { title: 'c' }, { title: 'd' }], 'chat', NOW);
  assertEquals(results.length, 4);
  assertEquals(state.tasks.filter((t) => t.scheduledDate).map((t) => t.order), [0, 1]);
  assertEquals(state.projects.filter((p) => p.title === 'Inbox').length, 1);
  const before = state.tasks.length;
  await assertRejects(() => addTasks(db, [{ title: 'ok', date: '2026-12-19' }, { title: 'bad', date: 'soon' }], 'chat', NOW), Error, 'tasks[1]');
  assertEquals(state.tasks.length, before);
});

Deno.test('limits: 20 per call, 120 per hour', async () => {
  const { db } = memoryDb();
  await assertRejects(() => addTasks(db, Array.from({ length: 21 }, (_, i) => ({ title: `t${i}` })), 'chat', NOW), Error, '20');
  for (let batch = 0; batch < 6; batch += 1) await addTasks(db, Array.from({ length: 20 }, (_, i) => ({ title: `b${batch}-${i}`, date: '2026-12-18' })), 'chat', NOW);
  await assertRejects(() => addTasks(db, [{ title: 'one more', date: '2026-12-18' }], 'chat', NOW), Error, 'per hour');
});

Deno.test('listTasks: range limits, summaries, done flag', async () => {
  const { db } = memoryDb({
    projects: [{ id: 'p', title: 'Thesis', categoryId: 'study', status: 'active' }],
    tasks: [{ id: 't', title: 'a', categoryId: 'study', projectId: 'p', scheduledDate: '2026-12-18', completedAt: '2026-12-18T01:00:00Z' }],
  });
  const result = await listTasks(db, { from: '2026-12-18' }, NOW);
  assertEquals(result.tasks, [{ id: 't', title: 'a', date: '2026-12-18', list: 'Study', folder: 'Thesis', done: true }]);
  await assertRejects(() => listTasks(db, { from: '2026-12-01', to: '2027-01-15' }, NOW), Error, '31');
  await assertRejects(() => listTasks(db, { from: '2026-12-20', to: '2026-12-18' }, NOW), Error, 'before');
  const noDates = await listTasks(db, {}, NOW);
  assert(noDates.note?.includes('UTC'));
});
