/**
 * The panel's HTTP server: transport and security around `routes.ts`.
 *
 * Every request goes through the same steps:
 *  0. connections from public internet addresses are refused (unless configured otherwise);
 *  1. the Host must be a local or explicitly allowed name (defeats DNS rebinding);
 *  2. a cross-site `Sec-Fetch-Site` is refused;
 *  3. the route is matched (anything else is `not_found`);
 *  4. a session cookie is required for everything but health, setup and login;
 *  5. state changes need an `Origin` equal to the panel's own origin and the CSRF token;
 *  6. sensitive routes need the password re-entered recently;
 *  7. a per-minute limit applies per session (or per address before login);
 *  8. the JSON body is parsed under a size cap and validated to an exact shape.
 * Responses are `no-store` JSON with a strict CSP. Errors carry a stable code
 * and a request id, never a stack, path or value. State changes are audited
 * without bodies.
 */
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

import { classifyAddress } from './model-endpoint.js';
import { Auth } from './auth.js';
import { BackupJobs } from './backup-job.js';
import type { PanelBackend } from './backend.js';
import {
  HttpError,
  buildRoutes,
  toHttpError,
  type LimitClass,
  type Reply,
  type Route,
  type RouteDeps,
} from './routes.js';
import type { ScryptParams } from './password.js';
import { clientKey, type Session } from './sessions.js';
import type { PanelState } from './state.js';
import { icon, MANIFEST } from './app-icon.js';
import { GUIDE_HTML } from './guide-html.js';
import { APP_CSS, APP_JS, INDEX_HTML, UI_CSP } from './ui.js';

export const MAX_BODY_BYTES = 64 * 1024;
const ICON_PATH = /^\/(?:icon-(192|512)|apple-touch-icon)\.png$/;
const BODY_TIMEOUT_MS = 30_000;
const COOKIE_SECURE = '__Host-manager_panel';
const COOKIE_PLAIN = 'manager_panel';
const MAX_RATE_BUCKETS = 2048;
const HARD_MAX_RATE_BUCKETS = 16_384;
const RATE_LIMITS: Readonly<Record<LimitClass, number>> = { read: 240, mutation: 30, probe: 30, login: 20 };

const API_HEADERS: Readonly<Record<string, string>> = {
  'cache-control': 'no-store',
  'content-type': 'application/json; charset=utf-8',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
};

export interface PanelServerConfig {
  state: PanelState;
  backend: PanelBackend;
  /** Serve over HTTPS directly (certificate and key), or sit behind a TLS-terminating proxy. */
  tls?: { cert: Buffer; key: Buffer };
  /** Exact origin the browser uses, when it differs from the Host header (behind a proxy). */
  publicOrigin?: string;
  /** Host names accepted besides local ones (comma list from configuration). */
  allowedHosts?: string[];
  /** Milliseconds a hot backup waits for running agents. */
  backupWaitMs?: number;
  /** Refuse connections from public internet addresses (default true). */
  lanOnly?: boolean;
  /** Called with the real error behind every 500, which the browser never sees. */
  onError?: (error: unknown) => void;
  now?: () => number;
  scrypt?: ScryptParams;
}

/** Names that cannot be reached by a remote attacker's DNS: loopback, IP literals and LAN-only labels. */
export function hostAllowed(hostHeader: string | undefined, extra: readonly string[]): boolean {
  if (!hostHeader || hostHeader.length > 255) return false;
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(hostHeader);
  const name = (bracketed ? bracketed[1] : hostHeader.replace(/:\d+$/, '')).toLowerCase();
  if (net.isIP(name)) return true;
  if (extra.some((allowed) => allowed.toLowerCase() === name)) return true;
  if (name === 'localhost' || name.endsWith('.localhost')) return true;
  if (!name.includes('.')) return /^[a-z0-9-]+$/.test(name); // single-label LAN name
  return /\.(?:local|lan|internal|home\.arpa)$/.test(name);
}

/** Connections from public internet addresses are refused unless the operator opted in. */
export function networkAllowed(remoteAddress: string | undefined, lanOnly: boolean): boolean {
  return !lanOnly || classifyAddress(remoteAddress ?? '') !== 'public';
}

/** The cookie's value; a name sent twice with different values (shadowed by another service) counts as absent. */
function cookieValue(request: http.IncomingMessage, name: string): string | undefined {
  const found = new Set<string>();
  for (const part of (request.headers.cookie ?? '').split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) found.add(rest.join('='));
  }
  return found.size === 1 ? [...found][0] : undefined;
}

function readBody(request: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    request.on('error', () => reject(new HttpError(400, 'invalid_request')));
    if (Number(request.headers['content-length'] ?? 0) > MAX_BODY_BYTES) {
      reject(new HttpError(413, 'payload_too_large'));
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    const timer = setTimeout(() => {
      reject(new HttpError(408, 'request_timeout'));
      request.destroy();
    }, BODY_TIMEOUT_MS);
    request.on('close', () => clearTimeout(timer));
    request.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        // Stop reading; the connection is closed once the 413 has been sent.
        request.removeAllListeners('data');
        request.pause();
        clearTimeout(timer);
        chunks.length = 0;
        reject(new HttpError(413, 'payload_too_large'));
      } else chunks.push(chunk);
    });
    request.on('end', () => {
      clearTimeout(timer);
      if (size === 0) return resolve(undefined);
      if (!/^application\/json(?:;\s*charset=utf-8)?$/i.test(String(request.headers['content-type'] ?? ''))) {
        return reject(new HttpError(415, 'unsupported_media_type'));
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        // eslint-disable-next-line no-catch-all/no-catch-all -- a malformed body is reported as a client error
      } catch {
        reject(new HttpError(400, 'invalid_request'));
      }
    });
  });
}

export function createPanelServer(config: PanelServerConfig): http.Server {
  const now = config.now ?? Date.now;
  const auth = new Auth(config.state, now, config.scrypt);
  const routes = buildRoutes();
  const secure = Boolean(config.tls) || config.publicOrigin?.startsWith('https:') === true;
  // Without TLS there is no `__Host-` protection and browsers share cookies between ports on one host name,
  // so the name carries the listening port: two panels (or another local service) do not overwrite each other.
  let listenPort = 0;
  let cookieName = secure ? COOKIE_SECURE : `${COOKIE_PLAIN}_${listenPort}`;
  const attributes = secure ? 'Path=/; Secure; HttpOnly; SameSite=Strict' : 'Path=/; HttpOnly; SameSite=Strict';
  const headers: Record<string, string> = secure
    ? { ...API_HEADERS, 'strict-transport-security': 'max-age=31536000' }
    : { ...API_HEADERS };
  const allowedHosts = config.allowedHosts ?? [];
  const windows = new Map<string, { start: number; count: number }>();

  const deps: RouteDeps = {
    backend: config.backend,
    auth,
    state: config.state,
    insecureHttp: !secure,
    setCookie: (token) => `${cookieName}=${token}; ${attributes}`,
    clearCookie: () => `${cookieName}=; ${attributes}; Max-Age=0`,
    backupJobs: new BackupJobs(config.backend.backups, {
      waitMs: config.backupWaitMs ?? 60_000,
      now,
      onError: config.onError,
    }),
  };

  let lastSweep = 0;

  function limit(key: string, kind: LimitClass): void {
    const at = now();
    const bucket = windows.get(`${kind}:${key}`);
    if (!bucket || at - bucket.start >= 60_000) {
      if (!bucket && windows.size >= MAX_RATE_BUCKETS) {
        // Only expired windows are dropped (at most once a second); live ones keep counting.
        if (at - lastSweep >= 1000) {
          lastSweep = at;
          for (const [name, window] of windows) if (at - window.start >= 60_000) windows.delete(name);
        }
        if (windows.size >= HARD_MAX_RATE_BUCKETS) throw new HttpError(429, 'rate_limited', { 'retry-after': '60' });
      }
      windows.set(`${kind}:${key}`, { start: at, count: 1 });
      return;
    }
    bucket.count += 1;
    if (bucket.count > RATE_LIMITS[kind]) throw new HttpError(429, 'rate_limited', { 'retry-after': '60' });
  }

  function expectedOrigin(request: http.IncomingMessage): string {
    return config.publicOrigin ?? `${secure ? 'https' : 'http'}://${request.headers.host}`;
  }

  function match(method: string, pathname: string): { route: Route; params: string[] } | null {
    for (const route of routes) {
      if (route.method !== method) continue;
      const found = route.pattern.exec(pathname);
      if (found) return { route, params: found.slice(1) };
    }
    return null;
  }

  async function handleApi(request: http.IncomingMessage, url: URL, seen: { route: Route | null }): Promise<Reply> {
    const method = request.method ?? 'GET';
    if (!['GET', 'POST', 'DELETE'].includes(method)) throw new HttpError(405, 'method_not_allowed');
    const found = match(method, url.pathname);
    if (!found) throw new HttpError(404, 'not_found');
    const { route, params } = found;
    seen.route = route; // set early so failed attempts are audited too

    const site = request.headers['sec-fetch-site'];
    if (site && site !== 'same-origin' && site !== 'none') throw new HttpError(403, 'cross_site_request');
    if (route.mutating && request.headers.origin !== expectedOrigin(request))
      throw new HttpError(403, 'origin_mismatch');

    const token = cookieValue(request, cookieName);
    let session: Session | null = null;
    if (route.access === 'session') {
      session = auth.sessions.get(token, auth.generation());
      if (!session) throw new HttpError(401, 'unauthenticated');
      if (
        route.mutating &&
        !auth.sessions.csrfMatches(session, request.headers['x-csrf-token'] as string | undefined)
      ) {
        throw new HttpError(403, 'csrf_mismatch');
      }
      if (route.reauth && !auth.sessions.hasReauth(session)) throw new HttpError(403, 'reauth_required');
    }
    const address = request.socket.remoteAddress ?? 'unknown';
    // Before login the key is the client (a whole /64 for IPv6), so a host cannot mint buckets by rotating addresses.
    limit(session ? session.csrf.slice(0, 16) : clientKey(address), route.limit);

    const body = route.method === 'GET' ? route.parse(undefined) : route.parse(await readBody(request));
    return route.run({ params, body, session, token, address, deps });
  }

  function sendJson(
    response: http.ServerResponse,
    status: number,
    body: unknown,
    extra: Record<string, string> = {},
  ): void {
    response.writeHead(status, { ...headers, ...extra });
    response.end(status === 204 || body === undefined ? undefined : JSON.stringify(body));
  }

  /** A page asked by the browser (not the API) that failed: what happened and what to do, instead of raw JSON. */
  function sendErrorPage(
    response: http.ServerResponse,
    failure: { status: number; code: string; headers: Record<string, string> },
    id: string,
    host: string | undefined,
  ): void {
    response.writeHead(failure.status, {
      ...failure.headers,
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': `default-src 'none'; style-src '${ERROR_STYLE_HASH}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'referrer-policy': 'no-referrer',
      ...(secure ? { 'strict-transport-security': 'max-age=31536000' } : {}),
    });
    response.end(errorPage(failure.status, failure.code, id, host));
  }

  function sendStatic(response: http.ServerResponse, type: string, body: string | Buffer): void {
    response.writeHead(200, {
      'content-type': type,
      'cache-control': 'no-store',
      'content-security-policy': UI_CSP,
      'cross-origin-opener-policy': 'same-origin',
      'cross-origin-resource-policy': 'same-origin',
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'referrer-policy': 'no-referrer',
      ...(secure ? { 'strict-transport-security': 'max-age=31536000' } : {}),
    });
    response.end(body);
  }

  const listener: http.RequestListener = (request, response) => {
    const id = `req_${randomBytes(8).toString('hex')}`;
    void (async () => {
      const seen: { route: Route | null } = { route: null };
      let status = 500;
      try {
        if (!networkAllowed(request.socket.remoteAddress, config.lanOnly !== false))
          throw new HttpError(403, 'network_not_allowed');
        if (!hostAllowed(request.headers.host, allowedHosts)) throw new HttpError(421, 'host_not_allowed');
        const url = new URL(request.url ?? '/', 'http://panel.invalid');
        if (request.method === 'GET' && !url.pathname.startsWith('/api/')) {
          if (url.pathname === '/' || url.pathname === '/index.html')
            sendStatic(response, 'text/html; charset=utf-8', INDEX_HTML);
          else if (url.pathname === '/guide' || url.pathname === '/guide/')
            sendStatic(response, 'text/html; charset=utf-8', GUIDE_HTML);
          else if (url.pathname === '/app.js') sendStatic(response, 'text/javascript; charset=utf-8', APP_JS);
          else if (url.pathname === '/app.css') sendStatic(response, 'text/css; charset=utf-8', APP_CSS);
          else if (url.pathname === '/manifest.webmanifest')
            sendStatic(response, 'application/manifest+json; charset=utf-8', MANIFEST);
          else if (ICON_PATH.test(url.pathname))
            sendStatic(
              response,
              'image/png',
              icon(url.pathname === '/apple-touch-icon.png' ? 180 : Number(ICON_PATH.exec(url.pathname)![1]))!,
            );
          else throw new HttpError(404, 'not_found');
          return;
        }
        const reply = await handleApi(request, url, seen);
        status = reply.status;
        if (reply.file) {
          const size = fs.statSync(reply.file.path).size;
          response.writeHead(200, {
            ...headers,
            'content-type': 'application/octet-stream',
            'content-length': String(size),
            'content-disposition': `attachment; filename="${reply.file.filename}"`,
          });
          fs.createReadStream(reply.file.path)
            .on('error', () => response.destroy())
            .pipe(response);
        } else {
          sendJson(response, reply.status, reply.body, reply.headers);
        }
        // eslint-disable-next-line no-catch-all/no-catch-all -- auditing must never break a request that already finished
      } catch (error) {
        const failure = toHttpError(error);
        status = failure.status;
        if (failure.status >= 500) config.onError?.(error);
        const oversized = failure.status === 413;
        if (request.method === 'GET' && !(request.url ?? '/').startsWith('/api/')) {
          sendErrorPage(response, failure, id, request.headers.host);
          return;
        }
        sendJson(
          response,
          failure.status,
          { error: { code: failure.code, request_id: id, ...(failure.detail ? { detail: failure.detail } : {}) } },
          oversized ? { ...failure.headers, connection: 'close' } : failure.headers,
        );
        // The rest of an oversized body is never read: drop the connection once the answer is out.
        if (oversized) response.once('finish', () => request.destroy());
      } finally {
        if (seen.route?.mutating) {
          try {
            config.state.audit({
              at: new Date(now()).toISOString(),
              endpoint: seen.route.name,
              status,
              request_id: id,
            });
            // eslint-disable-next-line no-catch-all/no-catch-all -- every error is mapped to a public code; the cause goes to onError
          } catch {
            // Auditing must never break a request that already finished.
          }
        }
      }
    })();
  };

  const server = config.tls
    ? https.createServer({ cert: config.tls.cert, key: config.tls.key, minVersion: 'TLSv1.2' }, listener)
    : http.createServer(listener);
  server.on('listening', () => {
    const address = server.address();
    if (address && typeof address === 'object') listenPort = address.port;
    if (!secure) cookieName = `${COOKIE_PLAIN}_${listenPort}`;
  });
  server.headersTimeout = 15_000;
  server.requestTimeout = 0; // downloads may be long; JSON bodies have their own deadline
  server.keepAliveTimeout = 5_000;
  return server;
}

/** The error page's only style, allowed by its hash: the page has no other inline code. */
const ERROR_STYLE =
  'body{font-family:system-ui,sans-serif;max-width:40em;margin:3em auto;padding:0 1em;line-height:1.5}' +
  '.code{color:#5b6672;font-size:13px}';
const ERROR_STYLE_HASH = `sha256-${createHash('sha256').update(ERROR_STYLE).digest('base64')}`;

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/**
 * The page for a browser request the panel refused. [host] is what the browser asked for: escaped, and cut short,
 * since it comes from the request.
 */
export function errorPage(status: number, code: string, id: string, host: string | undefined): string {
  const name = escapeHtml((host ?? '').replace(/:\d+$/, '').slice(0, 100));
  const text: Record<string, string> = {
    host_not_allowed:
      `This panel does not answer to the name <b>${name}</b>. Open it by its IP address, or add the name to ` +
      '<code>PANEL_ALLOWED_HOSTS</code> in the install&#39;s <code>.env</code> and restart NanoClaw.',
    network_not_allowed:
      'Connections from the internet are refused. Open the panel from the local network or through a VPN.',
    not_found: 'There is nothing at this address. <a href="/">Go to the panel</a>.',
  };
  return (
    '<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, ' +
    `initial-scale=1"><title>NanoClaw Manager</title><style>${ERROR_STYLE}</style></head><body>\n` +
    '<h1>NanoClaw Manager</h1>\n' +
    `<p>${text[code] ?? 'Something went wrong. Try again in a moment.'}</p>\n` +
    `<p class="code">${escapeHtml(code)} &middot; ${escapeHtml(id)} &middot; HTTP ${status}</p>\n` +
    '</body></html>\n'
  );
}
