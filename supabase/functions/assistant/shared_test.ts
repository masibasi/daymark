import { assertEquals } from 'jsr:@std/assert@1';
import { activeLists, findByName, isISODate, matchFolder, matchList, newId, nextOrder, sanitizeTitle } from '../_shared/taskCore.ts';

const lists = [
  { id: 'l2', name: 'Personal', order: 1 },
  { id: 'l1', name: 'Study Group', order: 0 },
  { id: 'l3', name: 'Old', order: 2, archived: true },
  { id: 'l4', name: '공부', order: 3 },
];

Deno.test('activeLists drops archived and sorts by order', () => {
  assertEquals(activeLists(lists).map((l) => l.id), ['l1', 'l2', 'l4']);
});

Deno.test('matchList: id, exact before prefix, case-insensitive, NFC, never archived', () => {
  assertEquals(matchList(lists, 'l2')?.id, 'l2');
  assertEquals(matchList(lists, 'personal')?.id, 'l2');
  assertEquals(matchList(lists, 'study')?.id, 'l1');
  assertEquals(matchList(lists, 'study-group')?.id, 'l1');
  assertEquals(matchList(lists, 'old'), undefined);
  assertEquals(matchList(lists, '공부'.normalize('NFD'))?.id, 'l4');
  assertEquals(matchList(lists, 'nope'), undefined);
  assertEquals(matchList([{ id: 'a', name: 'Work', order: 0 }, { id: 'b', name: 'Work out', order: 1 }], 'work out')?.id, 'b');
  assertEquals(matchList([{ id: 'a', name: 'Workout', order: 0 }, { id: 'b', name: 'Work', order: 1 }], 'work')?.id, 'b');
});

Deno.test('matchFolder only sees active folders', () => {
  const projects = [{ id: 'p1', title: 'Thesis', status: 'archived' }, { id: 'p2', title: 'Thesis draft', status: 'active' }];
  assertEquals(matchFolder(projects, 'thesis')?.id, 'p2');
  assertEquals(matchFolder(projects, 'p1'), undefined);
});

Deno.test('findByName ignores empty queries', () => {
  assertEquals(findByName(lists, (l) => l.name, '  '), undefined);
});

Deno.test('sanitizeTitle strips control chars, collapses whitespace, caps at 200', () => {
  assertEquals(sanitizeTitle('  a\u0000b\n\tc   d  '), 'a b c d');
  assertEquals(sanitizeTitle('x'.repeat(300)).length, 200);
  assertEquals(Array.from(sanitizeTitle('가'.repeat(250))).length, 200);
  assertEquals(sanitizeTitle('\u0007\u0008'), '');
});

Deno.test('isISODate', () => {
  assertEquals(isISODate('2026-12-18'), true);
  assertEquals(isISODate('2026-02-30'), false);
  assertEquals(isISODate('2026-2-3'), false);
  assertEquals(isISODate('tomorrow'), false);
  assertEquals(isISODate('2024-02-29'), true);
});

Deno.test('nextOrder is max + 1 for that day and list', () => {
  const tasks = [
    { id: 'a', categoryId: 'l1', scheduledDate: '2026-12-18', order: 2 },
    { id: 'b', categoryId: 'l1', scheduledDate: '2026-12-18', order: 5 },
    { id: 'c', categoryId: 'l2', scheduledDate: '2026-12-18', order: 9 },
    { id: 'd', categoryId: 'l1', scheduledDate: '2026-12-19', order: 9 },
  ];
  assertEquals(nextOrder(tasks, '2026-12-18', 'l1'), 6);
  assertEquals(nextOrder(tasks, '2026-12-18', 'l1', 'b'), 3);
  assertEquals(nextOrder(tasks, '2026-12-20', 'l1'), 0);
});

Deno.test('newId keeps the prefix-time-random scheme', () => {
  assertEquals(/^task-[a-z0-9]+-[a-z0-9]+$/.test(newId('task')), true);
});
