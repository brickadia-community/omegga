import type express from 'express';
import { HttpError } from './middleware';

// methods a browser sends cross-site without asking first; a logged-in user's
// cookie rides along on them, so they are refused from another origin
const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** `host` as the origin's scheme writes it: lower case, no default port */
function hostFor(protocol: string, host: string): string | null {
  try {
    return new URL(`${protocol}//${host.trim()}`).host;
  } catch {
    return null;
  }
}

/** whether a browser sent this from a page on another origin */
function crossOrigin(req: express.Request): boolean {
  // the browser's own answer, which a page can't change. It holds however a
  // proxy rewrote Host, but browsers leave it out on plain http
  const site = req.get('sec-fetch-site');
  if (site === 'same-origin' || site === 'none') return false;
  if (site === 'cross-site') return true;

  const { origin } = req.headers;
  if (!origin) return false;
  let from: URL;
  try {
    from = new URL(origin);
  } catch {
    // `null`, from a sandboxed page
    return true;
  }
  // a page can't set either header, so a match on any of them is the truth
  const hosts = [
    req.headers.host ?? '',
    ...(req.get('x-forwarded-host') ?? '').split(','),
  ];
  return !hosts.some(host => hostFor(from.protocol, host) === from.host);
}

/**
 * A page needs the server's leave (a CORS preflight, which omegga never
 * answers) to send JSON to another origin. So JSON with an Origin that doesn't
 * match came through a proxy that replaced Host, and not from another site.
 */
const isJson = (req: express.Request) =>
  req.get('content-type')?.split(';')[0].trim().toLowerCase() ===
  'application/json';

/** whether this could change something, and came from another origin */
export const isCrossOriginWrite = (req: express.Request) =>
  UNSAFE.has(req.method) &&
  crossOrigin(req) &&
  (req.get('sec-fetch-site') !== undefined || !isJson(req));

/** Refuses a request that could change something and came from another origin. */
export const refuseCrossOrigin: express.RequestHandler = (req, _res, next) => {
  next(
    isCrossOriginWrite(req)
      ? new HttpError(403, 'request from another site')
      : undefined,
  );
};
