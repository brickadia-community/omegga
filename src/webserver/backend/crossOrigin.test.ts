import { mockOmegga } from '@/test/util';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import Webserver from '.';
import { generateSecret } from './totp';

vi.mock('@/logger', () => ({
  default: {
    verbose: () => {},
    log: () => {},
    error: () => {},
    logp: () => {},
    errorp: () => {},
  },
}));
// nothing here needs a file: the databases live in memory, and the folder the
// session secret would go in doesn't exist
vi.mock('@/db/connection', async original => {
  const { openDb } = await original<typeof import('@/db/connection')>();
  return { openDb: () => openDb(':memory:') };
});
vi.mock('@/db/nedbImport', () => ({ importNedbIfNeeded: async () => {} }));

let web: Webserver;
let port: number;
let cookie: string;
let setCookie: string;
const stop = vi.fn(async () => {});

type Headers = Record<string, string>;

/** a request with exactly these headers, `host` included, which fetch refuses */
const send = (
  method: string,
  url: string,
  headers: Headers = {},
  body?: string,
): Promise<{
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}> =>
  new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method, path: url, headers },
      res => {
        let text = '';
        res.on('data', chunk => (text += chunk));
        res.on('end', () =>
          resolve({
            status: res.statusCode!,
            headers: res.headers,
            body: text,
          }),
        );
      },
    );
    req.on('error', reject);
    req.end(body);
  });

const JSON_BODY = { 'content-type': 'application/json' };
const FORM_BODY = {
  'content-type': 'multipart/form-data; boundary=x',
};

/** what the UI's client sends to stop the server */
const stopAsUi = (headers: Headers) =>
  send('POST', '/trpc/server.stop', { cookie, ...JSON_BODY, ...headers });
/** what a form on another site can send */
const stopAsForm = (headers: Headers) =>
  send(
    'POST',
    '/trpc/server.stop',
    { cookie, ...FORM_BODY, ...headers },
    '--x--\r\n',
  );

beforeAll(async () => {
  const omegga = mockOmegga();
  omegga.path = path.join(__dirname, 'no-such-folder');
  omegga.configPath = omegga.path;
  omegga.started = true;
  omegga.stop = stop;
  web = new Webserver({ port: 0, https: false }, omegga);
  await web.created;
  await new Promise<void>(resolve =>
    web.server!.listen(0, '127.0.0.1', resolve),
  );
  port = (web.server!.address() as AddressInfo).port;

  const res = await send(
    'POST',
    '/api/v1/auth',
    JSON_BODY,
    JSON.stringify({ username: 'boss', password: 'secret' }),
  );
  expect(res.status).toBe(200);
  setCookie = res.headers['set-cookie']![0];
  cookie = setCookie.split(';')[0];
});

afterAll(() => {
  web.stop();
});

beforeEach(() => {
  stop.mockClear();
});

it('keeps the session cookie from cross-site requests', () => {
  expect(setCookie).toContain('SameSite=Lax');
  expect(setCookie).toContain('HttpOnly');
});

describe('requests that work', () => {
  it.each<[string, Headers]>([
    [
      'the page itself',
      { origin: 'http://10.0.0.5:8080', host: '10.0.0.5:8080' },
    ],
    ['a script that sends no Origin', {}],
    ['IPv6', { origin: 'http://[::1]:8080', host: '[::1]:8080' }],
    [
      'a proxy that keeps Host',
      { origin: 'https://omegga.example.com', host: 'omegga.example.com' },
    ],
    [
      'a proxy that adds the default port to Host',
      { origin: 'https://omegga.example.com', host: 'omegga.example.com:443' },
    ],
    [
      'a proxy that moves Host to X-Forwarded-Host',
      {
        origin: 'https://omegga.example.com',
        host: '127.0.0.1:8080',
        'x-forwarded-host': 'omegga.example.com',
      },
    ],
    [
      'two proxies in a row',
      {
        origin: 'https://omegga.example.com',
        host: 'omegga:8080',
        'x-forwarded-host': 'omegga.example.com, inner.example.com',
      },
    ],
    [
      'a proxy that replaces Host, over https',
      {
        origin: 'https://omegga.example.com',
        host: '127.0.0.1:8080',
        'sec-fetch-site': 'same-origin',
      },
    ],
    [
      'a dev server that forwards to omegga',
      {
        origin: 'http://localhost:5173',
        host: 'localhost:8080',
        'sec-fetch-site': 'same-origin',
      },
    ],
    [
      // browsers send no Sec-Fetch-Site to a plain http address
      'a proxy that replaces Host, over http',
      { origin: 'http://omegga.lan', host: 'omegga:8080' },
    ],
  ])('%s', async (_name, headers) => {
    expect((await stopAsUi(headers)).status).toBe(200);
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('reading from another origin, which a browser keeps from the page', async () => {
    const res = await send('GET', '/trpc/session.info', {
      cookie,
      origin: 'https://elsewhere.example',
      'sec-fetch-site': 'cross-site',
    });
    expect(res.status).toBe(200);
  });
});

describe('requests from another site', () => {
  it.each<[string, Headers]>([
    [
      'by Sec-Fetch-Site',
      { origin: 'https://elsewhere.example', 'sec-fetch-site': 'cross-site' },
    ],
    ['by Origin alone', { origin: 'http://elsewhere.example' }],
    ['with a hidden Origin', { origin: 'null' }],
    [
      'from a subdomain beside omegga',
      { origin: 'https://blog.example.com', 'sec-fetch-site': 'same-site' },
    ],
    ['from another port', { origin: 'http://omegga.example.com:3000' }],
  ])('are refused %s', async (_name, headers) => {
    const host = 'omegga.example.com';
    const res = await stopAsForm({ host, ...headers });
    expect(res.status).toBe(403);
    expect(JSON.parse(res.body).message).toMatch(/another site/);
    // nor by a form without a type, which is how a page would try to hide it
    const { status } = await send('POST', '/trpc/server.stop', {
      cookie,
      host,
      ...headers,
    });
    expect(status).toBe(403);
    expect(stop).not.toHaveBeenCalled();
  });

  it('are refused as JSON when the browser says where they are from', async () => {
    for (const site of ['cross-site', 'same-site'])
      expect(
        (
          await stopAsUi({
            origin: 'https://blog.example.com',
            host: 'omegga.example.com',
            'sec-fetch-site': site,
          })
        ).status,
      ).toBe(403);
    expect(stop).not.toHaveBeenCalled();
  });

  it('cannot ask first and then send JSON', async () => {
    const res = await send('OPTIONS', '/trpc/server.stop', {
      origin: 'http://elsewhere.example',
      'access-control-request-method': 'POST',
      'access-control-request-headers': 'content-type',
    });
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('cannot sign someone in', async () => {
    const res = await send(
      'POST',
      '/api/v1/auth',
      { ...FORM_BODY, origin: 'http://elsewhere.example' },
      '--x--\r\n',
    );
    expect(res.status).toBe(403);
  });
});

describe('signing in', () => {
  const signIn = (username: string, headers: Headers = {}) =>
    send(
      'POST',
      '/api/v1/auth',
      { ...JSON_BODY, ...headers },
      JSON.stringify({ username, password: 'pw' }),
    );

  it('works after a sign-in that stopped at the two-factor code', async () => {
    await web.database!.createUser('plain', 'pw');
    await web.database!.createUser('careful', 'pw');
    await web.database!.setUserTotp('careful', generateSecret(), true);

    const first = await signIn('careful');
    expect(JSON.parse(first.body)).toEqual({ mfaRequired: true });
    const session = first.headers['set-cookie']![0].split(';')[0];
    const asSession = () =>
      send('GET', '/trpc/session.info', { cookie: session });
    expect((await asSession()).status).toBe(401);

    expect((await signIn('plain', { cookie: session })).status).toBe(200);
    expect((await asSession()).status).toBe(200);
  });
});
