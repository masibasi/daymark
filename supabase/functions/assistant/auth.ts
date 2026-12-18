// Bearer-token authentication. Resolves a `dmk_` personal access token to a user id and its scopes.
import type { ClientLike } from './db.ts';

export interface Principal { userId: string; scopes: string[] }

export const sha256Hex = async (text: string): Promise<string> =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))), (byte) => byte.toString(16).padStart(2, '0')).join('');

const TOKEN_SHAPE = /^dmk_[A-Za-z0-9_-]{20,100}$/;
const TOUCH_AFTER_MS = 60_000;

interface TokenRow { id: string; user_id: string; scopes: string[]; revoked_at: string | null; last_used_at: string | null }

export async function authenticate(req: Request, client: ClientLike): Promise<Principal | null> {
  const header = req.headers.get('authorization') ?? '';
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  if (!match) {
    // PHASE 2 HOOK: a Supabase OAuth access token (a JWT) will be verified here and resolved to the same Principal.
    return null;
  }
  const token = match[1];
  if (!TOKEN_SHAPE.test(token)) {
    // PHASE 2 HOOK: JWTs from the Supabase OAuth server arrive here too; accept them once the OAuth spike lands.
    return null;
  }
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

function touchToken(client: ClientLike, id: string): PromiseLike<unknown> {
  return client.from('daymark_tokens').update({ last_used_at: new Date().toISOString() }).eq('id', id);
}
