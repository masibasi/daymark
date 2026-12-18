import { getClient } from './client';

// Personal access tokens for the `assistant` Edge Function. Only a SHA-256 hash is stored; the token itself is shown once.
export interface AssistantToken { id: string; name: string; created_at: string; last_used_at: string | null; revoked_at: string | null }

export const MAX_ACTIVE_TOKENS = 10;

// Token creation needs Web Crypto (random bytes + SHA-256). Native builds do not have crypto.subtle yet.
export const canCreateTokens = (): boolean => typeof globalThis.crypto?.subtle?.digest === 'function' && typeof globalThis.crypto.getRandomValues === 'function';

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');

export async function createToken(name: string): Promise<string> {
  const token = `dmk_${base64url(globalThis.crypto.getRandomValues(new Uint8Array(32)))}`;
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  const { error } = await getClient().from('daymark_tokens').insert({ name: name.trim(), token_hash: hex(digest), scopes: ['tasks:add', 'tasks:read'] });
  if (error) throw new Error(error.message);
  return token;
}

export async function listTokens(): Promise<AssistantToken[]> {
  const { data, error } = await getClient().from('daymark_tokens').select('id,name,created_at,last_used_at,revoked_at').is('revoked_at', null).order('created_at', { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as AssistantToken[];
}

export async function revokeToken(id: string): Promise<void> {
  const { error } = await getClient().from('daymark_tokens').update({ revoked_at: new Date().toISOString() }).eq('id', id);
  if (error) throw new Error(error.message);
}
