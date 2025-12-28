/**
 * Mock Puppeteer to exercise Cloudflare bootstrap path without real browser.
 */
import express from 'express';
import http from 'http';
import supertest from 'supertest';

jest.mock('puppeteer', () => ({
  __esModule: true,
  default: {
    launch: jest.fn(async () => ({
      newPage: async () => ({
        setUserAgent: async () => {},
        setExtraHTTPHeaders: async () => {},
        goto: async () => {},
        content: async () => '<html><head></head><body>CF ok</body></html>',
        cookies: async () => [
          {
            name: 'session',
            value: 'x',
            domain: 'example.com',
            path: '/',
            expires: Math.floor(Date.now() / 1000) + 60,
            httpOnly: true,
            secure: true,
            sameSite: 'Lax'
          }
        ]
      }),
      close: async () => {}
    }))
  }
}));

import { startProxy } from '../src/proxy';

function startUpstreamCF(): Promise<{ app: express.Express; server: http.Server; url: string }> {
  return new Promise((resolve) => {
    const app = express();
    app.get('/cf', (_req, res) => {
      res.set('content-type', 'text/html');
      res.send('<html><head></head><body>Please enable cookies</body></html>');
    });
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      resolve({ app, server, url: `http://localhost:${port}` });
    });
  });
}

describe('puppeteer path', () => {
  let upstream: { app: express.Express; server: http.Server; url: string };
  let proxyServer: http.Server;
  const port = 9520;
  beforeAll(async () => {
    upstream = await startUpstreamCF();
    proxyServer = startProxy(port, upstream.url, '/proxy', true, 'http://localhost', true);
  });
  afterAll(async () => {
    await new Promise((r) => proxyServer.close(() => r(null)));
    await new Promise((r) => upstream.server.close(() => r(null)));
  });
  it('serves HTML via mocked puppeteer when CF block detected', async () => {
    const req = supertest(`http://localhost:${port}`);
    const res = await req.get('/proxy/cf').set('Accept', 'text/html');
    expect(res.status).toBe(200);
    expect(res.text).toContain('CF ok');
    expect(res.text).toContain('PROXY_BASE');
  });

  it('falls back to original HTML when puppeteer fails', async () => {
    const puppeteer = require('puppeteer').default;
    puppeteer.launch.mockImplementationOnce(async () => { throw new Error('boom'); });
    const req = supertest(`http://localhost:${port}`);
    const res = await req.get('/proxy/cf').set('Accept', 'text/html');
    expect(res.status).toBe(200);
    expect(res.text).toContain('Please enable cookies');
  });
});
