// End-to-end through the HTTP handler (auth, REST routes, MCP tools/list + tools/call) with an in-memory fake client.
import { assert, assertEquals } from 'jsr:@std/assert@1';
import { sha256Hex } from './auth.ts';
import type { ClientLike, Query } from './db.ts';
import { handler } from './index.ts';

const TOKEN = `dmk_${'a'.repeat(43)}`;

async function fakeSupabase(revoked = false) {
  const hash = await sha256Hex(TOKEN);
  const written: unknown[] = [];
  const client: ClientLike = {
    from(table: string) {
      let data: unknown = [];
      const query = {
        select: () => query, eq: (column: string, value: unknown) => {
          if (table === 'daymark_tokens' && column === 'token_hash') data = value === hash ? [{ id: 'tok', user_id: 'u1', scopes: ['tasks:add', 'tasks:read'], revoked_at: revoked ? 'x' : null, last_used_at: null }] : [];
          if (table === 'daymark_items' && column === 'kind' && value === 'category') data = [{ kind: 'category', id: 'study', data: { id: 'study', name: 'Study', order: 0 }, client_updated_at: 'x' }];
          return query;
        },
        update: () => query, in: () => query, gte: () => query, lte: () => query, not: () => query, order: () => query, limit: () => query,
        upsert: (values: unknown) => { written.push(values); return query; },
        then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data, error: null }).then(resolve),
      };
      return query as unknown as Query;
    },
  };
  return { client, written };
}

const call = (path: string, init: RequestInit = {}, token: string | null = TOKEN) =>
  new Request(`https://x.supabase.co/functions/v1/assistant${path}`, { ...init, headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(init.headers ?? {}) } });

// --- OAuth access tokens (MCP only) ---

const URL_ = 'https://x.supabase.co';
const encode = (value: unknown) => btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const jwt = (claims: Record<string, unknown> = {}) => `${encode({ alg: 'ES256' })}.${encode({ sub: 'u1', role: 'authenticated', iss: `${URL_}/auth/v1`, client_id: 'c1', ...claims })}.c2ln`;
const deps = (verifyUser: (token: string) => Promise<{ id: string } | null> = () => Promise.resolve({ id: 'u1' })) => ({ supabaseUrl: URL_, verifyUser });
const rpcList = { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) };

Deno.test('401 is identical for missing, malformed, unknown and revoked tokens', async () => {
  const live = await fakeSupabase();
  const revoked = await fakeSupabase(true);
  const bodies = await Promise.all([
    handler(call('/v1/lists', {}, null), live.client, deps()),
    handler(call('/v1/lists', {}, 'nope'), live.client, deps()),
    handler(call('/v1/lists', {}, `dmk_${'b'.repeat(43)}`), live.client, deps()),
    handler(call('/v1/lists'), revoked.client, deps()),
  ].map(async (pending) => { const res = await pending; return [res.status, res.headers.get('www-authenticate'), await res.text()]; }));
  for (const body of bodies) assertEquals(body, bodies[0]);
  assertEquals(bodies[0][0], 401);
  assertEquals(bodies[0][1], `Bearer resource_metadata="${URL_}/functions/v1/assistant/.well-known/oauth-protected-resource"`);
});

Deno.test('OAuth: a verified token with client_id works on /mcp', async () => {
  const { client, written } = await fakeSupabase();
  assertEquals((await handler(call('/mcp', rpcList, jwt()), client, deps())).status, 200);
  const add = { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'add_task', arguments: { title: 'Read', date: '2026-12-24' } } }) };
  assertEquals((await handler(call('/mcp', add, jwt()), client, deps())).status, 200);
  const rows = written.flat() as Array<{ kind: string; user_id: string; data: { source?: string } }>;
  assertEquals(rows.find((r) => r.kind === 'task')?.data.source, 'chat');
  assert(rows.every((r) => r.kind === undefined || r.user_id === 'u1'));
});

Deno.test('OAuth: every failure is the same 401', async () => {
  const { client } = await fakeSupabase();
  const unsigned = `${encode({ alg: 'none' })}.${jwt().split('.')[1]}.`;
  const reference = await handler(call('/mcp', rpcList, null), client, deps());
  const expected = [reference.status, reference.headers.get('www-authenticate'), await reference.text()];
  assertEquals(expected[0], 401);
  assertEquals(expected[1], `Bearer resource_metadata="${URL_}/functions/v1/assistant/.well-known/oauth-protected-resource"`);
  const cases: Array<[string, string, ReturnType<typeof deps>]> = [
    ['app session without client_id', jwt({ client_id: undefined }), deps()],
    ['empty client_id', jwt({ client_id: '' }), deps()],
    ['wrong issuer', jwt({ iss: 'https://evil.example/auth/v1' }), deps()],
    ['sub mismatch', jwt({ sub: 'u2' }), deps()],
    ['wrong role', jwt({ role: 'service_role' }), deps()],
    ['verifier says no', jwt(), deps(() => Promise.resolve(null))],
    ['verifier throws', jwt(), deps(() => Promise.reject(new Error('down')))],
    ['unsigned', unsigned, deps()],
    ['too long', jwt({ pad: 'a'.repeat(5000) }), deps()],
  ];
  for (const [name, token, using] of cases) {
    const res = await handler(call('/mcp', rpcList, token), client, using);
    assertEquals([res.status, res.headers.get('www-authenticate'), await res.text()], expected, name);
  }
});

Deno.test('OAuth: a forged token is only ever judged by the verifier', async () => {
  const { client } = await fakeSupabase();
  const seen: string[] = [];
  const forged = `${encode({ alg: 'none' })}.${jwt().split('.')[1]}.Zm9yZ2Vk`;
  const res = await handler(call('/mcp', rpcList, forged), client, deps((token) => { seen.push(token); return Promise.resolve(null); }));
  assertEquals(res.status, 401);
  assertEquals(seen, [forged]);
});

Deno.test('OAuth: tokens are not accepted on /v1', async () => {
  const { client } = await fakeSupabase();
  let asked = false;
  const res = await handler(call('/v1/lists', {}, jwt()), client, deps(() => { asked = true; return Promise.resolve({ id: 'u1' }); }));
  assertEquals(res.status, 401);
  assertEquals(asked, false);
});

Deno.test('protected resource metadata is public, at both paths', async () => {
  const { client } = await fakeSupabase();
  for (const path of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']) {
    const res = await handler(call(path, { headers: { host: 'evil.example', 'x-forwarded-host': 'evil.example' } }, null), client, deps());
    assertEquals(res.status, 200);
    assertEquals(res.headers.get('access-control-allow-origin'), '*');
    assertEquals(await res.json(), {
      resource: `${URL_}/functions/v1/assistant/mcp`,
      authorization_servers: [`${URL_}/auth/v1`],
      bearer_methods_supported: ['header'],
      scopes_supported: ['email', 'offline_access'],
      resource_name: 'Daymark',
    });
  }
});

Deno.test('/mcp: non-POST is 405 after auth', async () => {
  const { client } = await fakeSupabase();
  for (const method of ['GET', 'DELETE']) {
    const res = await handler(call('/mcp', { method }), client, deps());
    assertEquals([res.status, res.headers.get('allow')], [405, 'POST']);
    await res.body?.cancel();
    assertEquals((await handler(call('/mcp', { method }, null), client, deps())).status, 401);
  }
});

Deno.test('REST: lists, and POST /v1/tasks marks the task automation and goes to the Inbox', async () => {
  const { client, written } = await fakeSupabase();
  const lists = await (await handler(call('/v1/lists'), client)).json();
  assertEquals(lists, { lists: [{ id: 'study', name: 'Study' }] });
  const res = await handler(call('/v1/tasks', { method: 'POST', body: JSON.stringify({ title: 'Call dentist', date: '2026-12-20' }) }), client);
  assertEquals(res.status, 201);
  const body = await res.json();
  assertEquals(body.note.startsWith('date ignored'), true);
  assert(body.landed.startsWith('Inbox'));
  const rows = (written.find((w) => Array.isArray(w) && w.some((r: { kind: string }) => r.kind === 'task')) as Array<{ kind: string; user_id: string; data: { source: string } }>);
  assert(rows.every((r) => r.user_id === 'u1'));
  assertEquals(rows.find((r) => r.kind === 'task')?.data.source, 'automation');
  assertEquals((await handler(call('/v1/tasks', { method: 'POST', body: '{"title":5}' }), client)).status, 400);
  assertEquals((await handler(call('/v1/nothing'), client)).status, 404);
});

Deno.test('MCP: tools/list shows annotations; add_task works and is marked chat', async () => {
  const { client, written } = await fakeSupabase();
  const rpc = async (id: number, method: string, params: unknown) => (await (await handler(call('/mcp', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) }), client)).json());
  const list = await rpc(1, 'tools/list', {});
  const tools = Object.fromEntries(list.result.tools.map((t: { name: string; annotations: Record<string, boolean> }) => [t.name, t.annotations]));
  assertEquals(Object.keys(tools).sort(), ['add_task', 'add_tasks', 'list_folders', 'list_lists', 'list_tasks', 'ping']);
  assertEquals(tools.list_tasks.readOnlyHint, true);
  assertEquals(tools.add_task.destructiveHint, false);
  const added = await rpc(2, 'tools/call', { name: 'add_task', arguments: { title: 'Read chapter 3', date: '2026-12-21' } });
  const text = JSON.parse(added.result.content[0].text);
  assertEquals(text.task.date, '2026-12-21');
  const rows = written.flat() as Array<{ kind: string; data: { source?: string } }>;
  assertEquals(rows.find((r) => r.kind === 'task')?.data.source, 'chat');
  const ping = await rpc(3, 'tools/call', { name: 'ping', arguments: {} });
  assert(ping.result.content[0].text.includes('taskCore-1'));
  const bad = await rpc(4, 'tools/call', { name: 'add_task', arguments: { title: 'x', list: 'Nope' } });
  assertEquals(bad.result.isError, true);
});
