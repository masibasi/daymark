// MCP surface (stateless Streamable HTTP). Tools call the same core as the REST routes.
import { McpServer } from 'npm:@modelcontextprotocol/sdk@1.32.2/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from 'npm:@modelcontextprotocol/sdk@1.32.2/server/webStandardStreamableHttp.js';
import { z } from 'npm:zod@3.25.76';
import { SHARED_CORE_VERSION } from '../_shared/taskCore.ts';
import type { Principal } from './auth.ts';
import type { UserDb } from './db.ts';
import { ApiError } from './http.ts';
import { addTasks, listFolders, listLists, listTasks, MAX_BATCH } from './service.ts';

const PLANNER = 'Daymark is the user\'s personal daily planner.';
const DATES = 'Dates are yyyy-MM-dd in the user\'s local time zone: send explicit dates (work out "tomorrow" or "Friday" from the user\'s own today), because this server does not know their time zone.';
const ASK = 'Ask the user before adding more than five tasks at once.';

const taskShape = {
  title: z.string().min(1).max(1000).describe('What to do, as a short task title (max 200 characters; longer is cut).'),
  date: z.string().optional().describe('Day to plan it on, yyyy-MM-dd, user-local. Omit to leave it undated: it then goes to the Inbox folder.'),
  list: z.string().optional().describe('Name (or id) of one of the user\'s lists. Call list_lists first if unsure. Defaults to the first list.'),
  folder: z.string().optional().describe('Name (or id) of one of the user\'s folders, to file the task as a step of it. Call list_folders first if unsure.'),
  request_id: z.string().max(100).optional().describe('Optional unique id for this request. Retrying with the same id never creates a duplicate.'),
};

const ok = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });
const fail = (error: unknown) => {
  const message = error instanceof ApiError ? error.message : 'Something went wrong on the server. Nothing was changed; try again later.';
  return { isError: true, content: [{ type: 'text' as const, text: message }] };
};

export function buildServer(principal: Principal, db: UserDb): McpServer {
  const server = new McpServer({ name: 'daymark', version: '1.0.0' });
  const guarded = <A>(scope: string, run: (args: A) => Promise<unknown>) => async (args: A) => {
    if (!principal.scopes.includes(scope)) return fail(new ApiError(403, 'forbidden', `This token does not allow ${scope}.`));
    try { return ok(await run(args)); } catch (error) { return fail(error); }
  };

  server.registerTool('ping', { description: 'Check the connection. Returns pong.', inputSchema: { message: z.string().max(200).optional() }, annotations: { readOnlyHint: true } },
    ({ message }: { message?: string }) => ok({ pong: message ?? '', core: SHARED_CORE_VERSION }));

  server.registerTool('list_lists', {
    description: `${PLANNER} Lists the user's task lists (their categories, such as Study or Personal) with ids and names. Use the names when adding tasks.`,
    inputSchema: {}, annotations: { readOnlyHint: true },
  }, guarded('tasks:read', () => listLists(db)));

  server.registerTool('list_folders', {
    description: `${PLANNER} Lists the user's active folders (projects or goals, optionally with a deadline). A task can be filed into a folder.`,
    inputSchema: {}, annotations: { readOnlyHint: true },
  }, guarded('tasks:read', () => listFolders(db)));

  server.registerTool('list_tasks', {
    description: `${PLANNER} Lists tasks planned on a range of days (at most 31 days) with their list, folder and whether they are done. Use it to answer "what is on my plate" and to avoid adding duplicates. ${DATES} Always pass from/to; if omitted, UTC today is used.`,
    inputSchema: { from: z.string().optional().describe('First day, yyyy-MM-dd, user-local.'), to: z.string().optional().describe('Last day, yyyy-MM-dd, inclusive. Defaults to from.') },
    annotations: { readOnlyHint: true },
  }, guarded('tasks:read', (args: { from?: string; to?: string }) => listTasks(db, args)));

  server.registerTool('add_task', {
    description: `${PLANNER} Adds one task for the user. With a date it appears on that day; with no date it goes to the user's Inbox folder to be planned later. It can only add: it never completes, moves or deletes anything. ${DATES} ${ASK} The response says where the task landed; tell the user in their language.`,
    inputSchema: taskShape, annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  }, guarded('tasks:add', async (args: { title: string; date?: string; list?: string; folder?: string; request_id?: string }) => {
    const [result] = await addTasks(db, [args], 'chat');
    return result;
  }));

  server.registerTool('add_tasks', {
    description: `${PLANNER} Adds up to ${MAX_BATCH} tasks in one call, each shaped like add_task. All are checked first; if any is invalid nothing is added. ${DATES} ${ASK}`,
    inputSchema: { tasks: z.array(z.object(taskShape)).min(1).max(MAX_BATCH) },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  }, guarded('tasks:add', async (args: { tasks: Array<{ title: string; date?: string; list?: string; folder?: string; request_id?: string }> }) => ({ results: await addTasks(db, args.tasks, 'chat') })));

  return server;
}

export async function handleMcp(req: Request, principal: Principal, db: UserDb): Promise<Response> {
  const server = buildServer(principal, db);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  return transport.handleRequest(req);
}
