// Daymark `assistant` Edge Function: lets an AI assistant or script add Tasks to, and read, the signed-in user's own Daymark.
//   /mcp           MCP over Streamable HTTP (stateless, JSON responses, POST only); tasks are marked source 'chat'
//   /v1/lists, /v1/folders, /v1/tasks   the same tools as REST; tasks are marked source 'automation'
//   /.well-known/oauth-protected-resource[/mcp]   OAuth discovery (public)
//   /health        liveness
// Auth: `Authorization: Bearer …` with a `dmk_` personal access token (Settings → AI assistants) on /mcp and /v1, or a
// Supabase OAuth access token on /mcp only (claude.ai, ChatGPT). verify_jwt = false (supabase/config.toml) because callers
// send our own tokens too, and the metadata is public. SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are injected by Supabase.
// This function writes with the service role, which bypasses RLS: all data access goes through userScoped() in db.ts.
import { createClient } from 'npm:@supabase/supabase-js@2.49.4';
import { authenticate, type OAuthVerifier } from './auth.ts';
import { type ClientLike, userScoped } from './db.ts';
import { ApiError, errorResponse, json, resourceMetadata, unauthorized } from './http.ts';
import { handleMcp } from './mcp.ts';
import { handleRest } from './rest.ts';

let client: ReturnType<typeof createClient> | undefined;
function serviceClient() {
  if (!client) {
    const url = Deno.env.get('SUPABASE_URL');
    const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!url || !key) throw new ApiError(500, 'server_error', 'Server is not configured.');
    client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  }
  return client;
}

// Outside values the handler depends on; tests pass their own so they need no network or environment.
export interface HandlerDeps { supabaseUrl?: string; verifyUser?: OAuthVerifier['verifyUser'] }

// getUser() asks the Auth server, so a revoked grant or ended session is refused at once.
async function verifyWithAuthServer(token: string) {
  const { data, error } = await serviceClient().auth.getUser(token);
  return error || !data.user ? null : { id: data.user.id };
}

const defaultDeps = (): HandlerDeps => ({ supabaseUrl: Deno.env.get('SUPABASE_URL'), verifyUser: verifyWithAuthServer });

export async function handler(req: Request, supabase?: ClientLike, deps: HandlerDeps = defaultDeps()): Promise<Response> {
  const path = new URL(req.url).pathname.replace(/\/+$/, '');
  if (path.endsWith('/health')) return json(200, { ok: true });
  // Checked before the routes: the metadata path may itself end in /mcp.
  if (/\/\.well-known\/oauth-protected-resource(\/mcp)?$/.test(path)) {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET', 'Access-Control-Allow-Headers': '*' } });
    if (req.method !== 'GET') return json(405, { error: 'method_not_allowed', message: 'Use GET.' }, { Allow: 'GET' });
    if (!deps.supabaseUrl) return errorResponse(new ApiError(500, 'server_error', 'Server is not configured.'));
    return resourceMetadata(deps.supabaseUrl);
  }
  const route = /\/v1\/([a-z]+)$/.exec(path)?.[1] ?? /\/(mcp)$/.exec(path)?.[1];
  if (!route) return json(404, { error: 'not_found', message: 'Unknown route.' });

  const store = supabase ?? serviceClient() as unknown as ClientLike;
  // OAuth tokens are for MCP only; REST is for personal tokens.
  const oauth = route === 'mcp' && deps.supabaseUrl && deps.verifyUser ? { issuer: `${deps.supabaseUrl}/auth/v1`, verifyUser: deps.verifyUser } : undefined;
  const principal = await authenticate(req, store, oauth);
  if (!principal) return unauthorized(deps.supabaseUrl);
  // Stateless server: there is no stream to GET and no session to DELETE.
  if (route === 'mcp' && req.method !== 'POST') return json(405, { error: 'method_not_allowed', message: 'Use POST.' }, { Allow: 'POST' });
  const db = userScoped(store, principal.userId);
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
