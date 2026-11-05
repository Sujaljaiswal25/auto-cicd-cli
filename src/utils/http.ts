import { CLIError } from './errors.js';
import { normalizeRoute } from './url.js';

/** Maximum accepted webhook request body size in bytes (5 MB). */
export const MAX_BODY_BYTES = 5 * 1024 * 1024;

/**
 * True when the request URL's pathname equals the configured route.
 * The query string is ignored and a single trailing slash is tolerated.
 */
export function matchesRoute(rawUrl: string | undefined, route: string): boolean {
  if (!rawUrl) return false;

  let pathname: string;
  try {
    pathname = new URL(rawUrl, 'http://localhost').pathname;
  } catch {
    return false;
  }

  if (pathname.length > 1 && pathname.endsWith('/')) {
    pathname = pathname.slice(0, -1);
  }
  return pathname === normalizeRoute(route);
}

/** True when a declared Content-Length header is a valid number greater than `limit`. */
export function exceedsContentLength(header: string | undefined, limit: number): boolean {
  if (!header || !/^\d+$/.test(header.trim())) return false;
  return Number(header.trim()) > limit;
}

/** Map an http server listen error to a user-facing CLIError. */
export function toListenError(err: unknown, port: number): CLIError {
  const code = (err as { code?: string } | null)?.code;

  if (code === 'EADDRINUSE') {
    return new CLIError(`Port ${port} is already in use.`, [
      'Start the server on a different port: `auto-cicd-cli serve --port <port>`.',
      `Or stop the process that is using port ${port} (find it with \`lsof -i :${port}\` on Linux/macOS or \`netstat -ano | findstr :${port}\` on Windows).`,
    ]);
  }

  if (code === 'EACCES') {
    return new CLIError(`Permission denied to listen on port ${port}.`, [
      'Ports below 1024 usually need elevated privileges.',
      'Use a higher port with `auto-cicd-cli serve --port <port>` and put a reverse proxy (nginx/caddy) in front.',
    ]);
  }

  const msg = err instanceof Error ? err.message : String(err);
  return new CLIError(`Failed to start webhook server: ${msg}`);
}
