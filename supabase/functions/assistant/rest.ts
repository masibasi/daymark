// REST surface for scripts, schedulers and curl: the same tools as plain JSON.
import type { Principal } from './auth.ts';
import type { UserDb } from './db.ts';
import { ApiError, errorResponse, json } from './http.ts';
import type { AddInput } from './plan.ts';
import { addTasks, listFolders, listLists, listTasks } from './service.ts';

const need = (principal: Principal, scope: string) => {
  if (!principal.scopes.includes(scope)) throw new ApiError(403, 'forbidden', `This token does not allow ${scope}.`);
};

const asInput = (value: unknown): AddInput & { request_id?: string } => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new ApiError(400, 'invalid_request', 'Each task must be an object with a title.');
  const record = value as Record<string, unknown>;
  const optional = (key: string) => {
    const field = record[key];
    if (field === undefined || field === null) return undefined;
    if (typeof field !== 'string') throw new ApiError(400, 'invalid_request', `${key} must be a string.`);
    return field;
  };
  if (typeof record.title !== 'string') throw new ApiError(400, 'invalid_request', 'title is required and must be a string.');
  return { title: record.title, date: optional('date'), list: optional('list'), folder: optional('folder'), request_id: optional('request_id') };
};

export async function handleRest(req: Request, route: string, principal: Principal, db: UserDb): Promise<Response> {
  try {
    const url = new URL(req.url);
    if (route === 'lists' && req.method === 'GET') { need(principal, 'tasks:read'); return json(200, await listLists(db)); }
    if (route === 'folders' && req.method === 'GET') { need(principal, 'tasks:read'); return json(200, await listFolders(db)); }
    if (route === 'tasks' && req.method === 'GET') {
      need(principal, 'tasks:read');
      return json(200, await listTasks(db, { from: url.searchParams.get('from') ?? undefined, to: url.searchParams.get('to') ?? undefined }));
    }
    if (route === 'tasks' && req.method === 'POST') {
      need(principal, 'tasks:add');
      let body: unknown;
      try { body = await req.json(); } catch { throw new ApiError(400, 'invalid_request', 'Body must be JSON.'); }
      const batch = typeof body === 'object' && body !== null && Array.isArray((body as { tasks?: unknown }).tasks);
      const results = await addTasks(db, batch ? (body as { tasks: unknown[] }).tasks.map(asInput) : [asInput(body)], 'automation');
      return batch ? json(201, { results }) : json(201, results[0]);
    }
    if (['lists', 'folders', 'tasks'].includes(route)) throw new ApiError(405, 'method_not_allowed', 'Method not allowed.');
    throw new ApiError(404, 'not_found', 'Unknown route.');
  } catch (error) {
    if (error instanceof ApiError) return errorResponse(error);
    console.error('assistant error', error instanceof Error ? error.message : 'unknown');
    return errorResponse(new ApiError(500, 'server_error', 'Something went wrong on the server. Nothing was changed; try again later.'));
  }
}
