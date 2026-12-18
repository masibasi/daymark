import { assert, assertEquals } from 'jsr:@std/assert@1';
import { findDuplicate, planAdd, type Snapshot, type Task } from './plan.ts';

const base = (): Snapshot => ({
  categories: [{ id: 'study', name: 'Study', order: 0 }, { id: 'life', name: 'Life', order: 1 }, { id: 'old', name: 'Old', order: 2, archived: true }],
  projects: [{ id: 'thesis', title: 'Thesis', categoryId: 'study', status: 'active', order: 0 }],
  tasks: [{ id: 't1', title: 'x', categoryId: 'study', scheduledDate: '2026-12-18', order: 3 }],
});
let n = 0;
const ids = (prefix: string) => `${prefix}-${++n}`;

Deno.test('dated chat task: default list, next order, no Inbox', () => {
  const result = planAdd({ title: ' Read  paper ', date: '2026-12-18' }, base(), 'chat', ids);
  assert(result.ok);
  assertEquals(result.task.categoryId, 'study');
  assertEquals(result.task.scheduledDate, '2026-12-18');
  assertEquals(result.task.order, 4);
  assertEquals(result.task.title, 'Read paper');
  assertEquals(result.task.source, 'chat');
  assertEquals(result.task.projectId, undefined);
  assertEquals(result.projects, []);
  assertEquals(result.landed, '2026-12-18 · Study');
});

Deno.test('explicit list wins; unknown list errors with available names', () => {
  const ok = planAdd({ title: 'a', date: '2026-12-19', list: 'life' }, base(), 'chat', ids);
  assert(ok.ok && ok.task.categoryId === 'life' && ok.task.order === 0);
  const bad = planAdd({ title: 'a', date: '2026-12-19', list: 'old' }, base(), 'chat', ids);
  assert(!bad.ok && bad.code === 'not_found' && bad.message.includes('"Study"') && bad.message.includes('"Life"') && !bad.message.includes('"Old"'));
});

Deno.test('no date and no folder creates the Inbox in the chosen list', () => {
  const result = planAdd({ title: 'later', list: 'Life' }, base(), 'chat', ids);
  assert(result.ok);
  assertEquals(result.projects.length, 1);
  const inbox = result.projects[0];
  assertEquals([inbox.title, inbox.categoryId, inbox.status, inbox.deadline], ['Inbox', 'life', 'active', undefined]);
  assertEquals(result.task.projectId, inbox.id);
  assertEquals(result.task.scheduledDate, undefined);
  assertEquals(result.task.order, undefined);
  assertEquals(result.task.categoryId, 'life');
});

Deno.test('existing Inbox is reused case-insensitively; its list wins with a note', () => {
  const snapshot = base();
  snapshot.projects.push({ id: 'inbox1', title: ' inbox ', categoryId: 'study', status: 'active' });
  const result = planAdd({ title: 'later', list: 'life' }, snapshot, 'chat', ids);
  assert(result.ok);
  assertEquals(result.projects, []);
  assertEquals(result.task.projectId, 'inbox1');
  assertEquals(result.task.categoryId, 'study');
  assert(result.note?.includes('list ignored'));
});

Deno.test('folder step: undated step has no scheduledDate/order; dated step is ordered', () => {
  const undated = planAdd({ title: 'outline', folder: 'thesis' }, base(), 'chat', ids);
  assert(undated.ok);
  assertEquals(undated.task, { id: undated.task.id, title: 'outline', categoryId: 'study', projectId: 'thesis', source: 'chat' });
  const dated = planAdd({ title: 'outline', folder: 'Thesis', date: '2026-12-18' }, base(), 'chat', ids);
  assert(dated.ok && dated.task.scheduledDate === '2026-12-18' && dated.task.order === 4);
});

Deno.test('unknown folder errors with available folder names', () => {
  const result = planAdd({ title: 'a', folder: 'Nothing' }, base(), 'chat', ids);
  assert(!result.ok && result.code === 'not_found' && result.message.includes('"Thesis"'));
});

Deno.test('adding a step clears a folder\'s completion acknowledgement', () => {
  const snapshot = base();
  snapshot.projects[0].completionAcknowledged = true;
  const result = planAdd({ title: 'more', folder: 'thesis' }, snapshot, 'chat', ids);
  assert(result.ok);
  assertEquals(result.projects.map((p) => [p.id, p.completionAcknowledged]), [['thesis', false]]);
});

Deno.test('automation without a folder: Inbox, undated, date ignored with a note', () => {
  const result = planAdd({ title: 'email follow-up', date: '2026-12-18' }, base(), 'automation', ids);
  assert(result.ok);
  assertEquals(result.task.scheduledDate, undefined);
  assertEquals(result.task.source, 'automation');
  assertEquals(result.projects[0].title, 'Inbox');
  assert(result.note?.includes('date ignored'));
});

Deno.test('automation with a folder keeps the date', () => {
  const result = planAdd({ title: 'ship', folder: 'thesis', date: '2026-12-20' }, base(), 'automation', ids);
  assert(result.ok && result.task.scheduledDate === '2026-12-20' && result.task.projectId === 'thesis' && result.note === undefined);
});

Deno.test('validation: empty title, bad date, no lists', () => {
  assert(!planAdd({ title: ' \u0000 ' }, base(), 'chat', ids).ok);
  const bad = planAdd({ title: 'a', date: '2026-02-30' }, base(), 'chat', ids);
  assert(!bad.ok && bad.code === 'invalid');
  const none = planAdd({ title: 'a' }, { categories: [], projects: [], tasks: [] }, 'chat', ids);
  assert(!none.ok && none.code === 'not_found');
});

Deno.test('findDuplicate: same fields within 10 minutes only, assistant tasks only', () => {
  const now = Date.parse('2026-12-18T12:00:00Z');
  const candidate: Task = { id: 'new', title: 'a', categoryId: 'study', scheduledDate: '2026-12-18', source: 'chat' };
  const existing: Task = { ...candidate, id: 'old' };
  const at = (msAgo: number) => new Date(now - msAgo).toISOString();
  assertEquals(findDuplicate(candidate, [{ task: existing, clientUpdatedAt: at(5 * 60_000) }], now)?.id, 'old');
  assertEquals(findDuplicate(candidate, [{ task: existing, clientUpdatedAt: at(11 * 60_000) }], now), undefined);
  assertEquals(findDuplicate(candidate, [{ task: { ...existing, categoryId: 'life' }, clientUpdatedAt: at(1000) }], now), undefined);
  assertEquals(findDuplicate(candidate, [{ task: { ...existing, scheduledDate: undefined }, clientUpdatedAt: at(1000) }], now), undefined);
  assertEquals(findDuplicate(candidate, [{ task: { ...existing, source: undefined }, clientUpdatedAt: at(1000) }], now), undefined);
});
