// Pure checks behind the /connect consent page (app/connect.tsx). No imports, so it can be exercised outside the app.

// The authorization id Supabase Auth appends to the consent URL. It goes into a request path, so the alphabet is strict.
export const parseAuthorizationId = (value: unknown): string | null =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value) ? value : null;

const KNOWN_HOSTS = ['claude.ai', 'claude.com', 'chatgpt.com', 'chat.openai.com', 'platform.openai.com'];
const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]'];
const BLOCKED_PROTOCOLS = ['javascript:', 'data:', 'vbscript:', 'blob:', 'file:', 'about:'];

const parseUrl = (value: string): URL | null => {
  try { return new URL(value); } catch { return null; }
};

// Where the browser may be sent: https, http only on this computer, or an app's own scheme (cursor://).
export function isSafeRedirectUrl(value: unknown): value is string {
  const url = typeof value === 'string' ? parseUrl(value) : null;
  if (!url || BLOCKED_PROTOCOLS.includes(url.protocol)) return false;
  if (url.protocol === 'http:') return LOOPBACK_HOSTS.includes(url.hostname);
  return true;
}

export interface RedirectTarget { kind: 'known' | 'local' | 'unknown'; label: string }

// The client names itself, so where it returns to is the only hint of who it is.
export function describeRedirect(value: string): RedirectTarget | null {
  const url = isSafeRedirectUrl(value) ? parseUrl(value) : null;
  if (!url) return null;
  const web = url.protocol === 'https:' || url.protocol === 'http:';
  if (!web) return { kind: 'unknown', label: `${url.protocol}//${url.host}` };
  if (LOOPBACK_HOSTS.includes(url.hostname)) return { kind: 'local', label: url.host };
  const known = url.protocol === 'https:' && KNOWN_HOSTS.some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`));
  return { kind: known ? 'known' : 'unknown', label: url.host };
}

// Self-declared text: drop control and direction-override characters, collapse whitespace, cap the length.
export const cleanClientName = (value: unknown): string =>
  Array.from((typeof value === 'string' ? value : '').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, 80).join('');
