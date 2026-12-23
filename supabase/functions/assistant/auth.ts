// Bearer-token authentication. Two kinds of credential resolve to the same Principal:
//   - a `dmk_` personal access token (REST and MCP);
//   - a Supabase Auth OAuth access token, a JWT carrying `client_id` (MCP only; the caller passes `oauth` to allow it).
// Tokens are never logged.
import type { ClientLike } from './db.ts';

export interface Principal { userId: string; scopes: string[] }

// What is needed to accept OAuth access tokens. `verifyUser` must ask the Auth server (so a revoked grant stops at once).
export interface OAuthVerifier { issuer: string; verifyUser: (token: string) => Promise<{ id: string } | null> }

export const sha256Hex = async (text: string): Promise<string> =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))), (byte) => byte.toString(16).padStart(2, '0')).join('');

const TOKEN_SHAPE = /^dmk_[A-Za-z0-9_-]{20,100}$/;
const JWT_SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const MAX_JWT_LENGTH = 4096;
const TOUCH_AFTER_MS = 60_000;

interface TokenRow { id: string; user_id: string; scopes: string[]; revoked_at: string | null; last_used_at: string | null }

export async function authenticate(req: Request, client: ClientLike, oauth?: OAuthVerifier): Promise<Principal | null> {
  const header = req.headers.get('authorization') ?? '';
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  if (!match) return null;
  const token = match[1];
  if (!TOKEN_SHAPE.test(token)) return oauth ? authenticateOAuth(token, oauth) : null;
  const hash = await sha256Hex(token);
  const { data, error } = await client.from('daymark_tokens').select('id,user_id,scopes,revoked_at,last_used_at').eq('token_hash', hash).limit(1);
  const row = (error ? undefined : (data as TokenRow[] | null)?.[0]);
  if (!row || row.revoked_at) return null;
  if (!row.last_used_at || Date.now() - Date.parse(row.last_used_at) > TOUCH_AFTER_MS) {
    // Fire and forget: a failed timestamp update must never block the request.
    void Promise.resolve(touchToken(client, row.id)).catch(() => undefined);
  }
  return { userId: row.user_id, scopes: row.scopes ?? [] };
}

async function authenticateOAuth(token: string, oauth: OAuthVerifier): Promise<Principal | null> {
  if (token.length > MAX_JWT_LENGTH || !JWT_SHAPE.test(token)) return null;
  try {
    // Nothing in the token is trusted until the Auth server has accepted it.
    const user = await oauth.verifyUser(token);
    if (!user?.id) return null;
    const claims = decodePayload(token);
    // A token without client_id is a normal app session, which is not accepted here.
    if (typeof claims.client_id !== 'string' || !claims.client_id) return null;
    if (claims.sub !== user.id || claims.role !== 'authenticated' || claims.iss !== oauth.issuer) return null;
    return { userId: user.id, scopes: ['tasks:add', 'tasks:read'] };
  } catch {
    return null;
  }
}

function decodePayload(token: string): Record<string, unknown> {
  const base64 = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
  const bytes = Uint8Array.from(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')), (char) => char.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes)) ?? {};
}

function touchToken(client: ClientLike, id: string): PromiseLike<unknown> {
  return client.from('daymark_tokens').update({ last_used_at: new Date().toISOString() }).eq('id', id);
}
