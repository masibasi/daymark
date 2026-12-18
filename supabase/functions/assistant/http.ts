// Small HTTP helpers and the error type shared by the REST and MCP surfaces.
export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

export const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

export const errorResponse = (error: ApiError) => json(error.status, { error: error.code, message: error.message });

// One body for every auth failure, so a caller cannot tell a missing token from a revoked or unknown one.
export const unauthorized = () => json(401, { error: 'unauthorized', message: 'Missing, invalid or revoked token.' }, { 'WWW-Authenticate': 'Bearer' });
