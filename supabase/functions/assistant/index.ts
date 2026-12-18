// Daymark `assistant` Edge Function: lets an AI assistant or script add Tasks to, and read, the signed-in user's own Daymark.
//   /mcp           MCP over Streamable HTTP (stateless, JSON responses); tasks are marked source 'chat'
//   /v1/lists, /v1/folders, /v1/tasks   the same tools as REST; tasks are marked source 'automation'
//   /health        liveness
// Auth: `Authorization: Bearer dmk_…` personal access tokens (Settings → AI assistants). verify_jwt = false (supabase/config.toml)
// because callers send our own tokens, not Supabase JWTs. SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are injected by Supabase.
// This function writes with the service role, which bypasses RLS: all data access goes through userScoped() in db.ts.
import { createClient } from 'npm:@supabase/supabase-js@2.49.4';
import { authenticate } from './auth.ts';
import { type ClientLike, userScoped } from './db.ts';
import { ApiError, errorResponse, json, unauthorized } from './http.ts';
import { handleMcp } from './mcp.ts';
import { handleRest } from './rest.ts';

let client: ClientLike | undefined;
function serviceClient(): ClientLike {
  if (!client) {
    const url = Deno.env.get('SUPABASE_URL');
    const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!url || !key) throw new ApiError(500, 'server_error', 'Server is not configured.');
    client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }) as unknown as ClientLike;
  }
  return client;
}

export async function handler(req: Request, supabase: ClientLike = serviceClient()): Promise<Response> {
  const path = new URL(req.url).pathname.replace(/\/+$/, '');
  if (path.endsWith('/health')) return json(200, { ok: true });
  const route = /\/v1\/([a-z]+)$/.exec(path)?.[1] ?? /\/(mcp)$/.exec(path)?.[1];
  if (!route) return json(404, { error: 'not_found', message: 'Unknown route.' });

  const principal = await authenticate(req, supabase);
  if (!principal) return unauthorized();
  const db = userScoped(supabase, principal.userId);
  try {
    return route === 'mcp' ? await handleMcp(req, principal, db) : await handleRest(req, route, principal, db);
  } catch (error) {
    if (error instanceof ApiError) return errorResponse(error);
    console.error('assistant error', error instanceof Error ? error.message : 'unknown');
    return errorResponse(new ApiError(500, 'server_error', 'Something went wrong on the server.'));
  }
}

if (import.meta.main) {
  Deno.serve((req) => handler(req).catch((error) => (error instanceof ApiError ? errorResponse(error) : errorResponse(new ApiError(500, 'server_error', 'Something went wrong on the server.')))));
}
