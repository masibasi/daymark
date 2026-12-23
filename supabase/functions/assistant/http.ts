// Small HTTP helpers and the error type shared by the REST and MCP surfaces.
export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

export const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

export const errorResponse = (error: ApiError) => json(error.status, { error: error.code, message: error.message });

// One body and header for every auth failure, so a caller cannot tell a missing token from a revoked or unknown one.
// The header points OAuth clients at the metadata below (RFC 9728), which is how they find the authorization server.
export const unauthorized = (supabaseUrl?: string) => json(401, { error: 'unauthorized', message: 'Missing, invalid or revoked token.' }, {
  'WWW-Authenticate': supabaseUrl ? `Bearer resource_metadata="${supabaseUrl}/functions/v1/assistant/.well-known/oauth-protected-resource"` : 'Bearer',
});

// Protected resource metadata. Built from the configured project URL, never from request headers.
export const resourceMetadata = (supabaseUrl: string) => json(200, {
  resource: `${supabaseUrl}/functions/v1/assistant/mcp`,
  authorization_servers: [`${supabaseUrl}/auth/v1`],
  bearer_methods_supported: ['header'],
  scopes_supported: ['email', 'offline_access'],
  resource_name: 'Daymark',
}, { 'Access-Control-Allow-Origin': '*' });
