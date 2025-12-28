import express, { Request as ExpressRequest, Response as ExpressResponse } from 'express';
import request, { CookieJar } from 'request';
import cors from 'cors';
import puppeteer from 'puppeteer';
import { Server } from 'http';
import zlib from 'zlib';
import { logger } from './logger.js';

export function startProxy(
  port: number,
  proxyUrl: string,
  proxyPartial: string,
  credentials: boolean,
  origin: string,
  bootstrapCf: boolean
): Server {
  const proxy = express();
  const upstreamJar: CookieJar = request.jar();
  const htmlCache = new Map<string, { body: string; ts: number }>();

  proxy.use(cors({ credentials: credentials, origin: origin }));
  proxy.options('*', cors({ credentials: credentials, origin: origin }));

  const cleanProxyUrl = proxyUrl.replace(/\/$/, '');
  const cleanProxyPartial = proxyPartial.replace(/\//g, '');

  proxy.use('/' + cleanProxyPartial, function (req: ExpressRequest, res: ExpressResponse) {
    try {
      const _time = new Date().toISOString().replace('T', ' ').replace('Z', '');
      logger.info(`[REQ][${_time}] proxied: ${req.url}`);
    } catch (e) {
      logger.error(String(e));
    }

    const targetUrl = cleanProxyUrl + req.url;
    const targetHostMatch = cleanProxyUrl.match(/^https?:\/\/([^/]+).*/);
    const targetHost = targetHostMatch ? targetHostMatch[1] : '';
    const browserUA =
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36';
    const forwardHeaders = Object.assign({}, req.headers, {
      host: targetHost,
      'user-agent': browserUA,
      'accept-language': 'es-ES,es;q=0.9,en;q=0.8',
      referer: cleanProxyUrl,
      origin: cleanProxyUrl,
      'sec-fetch-site': 'same-origin',
      'sec-fetch-mode': 'navigate',
      'sec-fetch-user': '?1',
      'sec-fetch-dest': 'document'
    });

    const reqUpstream = request({
      url: targetUrl,
      method: req.method,
      headers: forwardHeaders as any,
      jar: upstreamJar,
      followRedirect: true,
      encoding: null
    });

    req
      .pipe(reqUpstream)
      .on('response', (response: request.Response) => {
        const acao = response.headers['access-control-allow-origin'] as string | undefined;
        if (acao && acao !== origin) {
          logger.info('Override access-control-allow-origin header from proxified URL : ' + acao);
          (response.headers as any)['access-control-allow-origin'] = origin;
        } else if (!acao) {
          (response.headers as any)['access-control-allow-origin'] = origin;
        }
        (response.headers as any)['access-control-allow-credentials'] = credentials ? 'true' : 'false';

        const setCookieHdr = response.headers['set-cookie'] as string[] | undefined;
        if (setCookieHdr && Array.isArray(setCookieHdr)) {
          const rewritten = setCookieHdr.map((c) => {
            try {
              const first = c.split(';')[0];
              const name = first.split('=')[0].trim().toLowerCase();
              if (name.startsWith('cf_') || name.startsWith('__cf') || name.includes('cf_clearance')) {
                return c;
              }
              return c
                .replace(/Domain=[^;]+/i, 'Domain=localhost')
                .replace(/;\s*Secure/gi, '')
                .replace(/SameSite=[^;]+/i, 'SameSite=Lax');
            } catch (_) {
              return c;
            }
          });
          (response.headers as any)['set-cookie'] = rewritten;
        }

        const location = response.headers['location'] as string | undefined;
        if (location && location.startsWith(cleanProxyUrl)) {
          (response.headers as any)['location'] = 'http://localhost:' + port + '/' + cleanProxyPartial + location.replace(cleanProxyUrl, '');
        }

        const contentType = (response.headers['content-type'] || '') as string;
        const isHtml = contentType.includes('text/html');
        const accept = (req.headers['accept'] || '').toString().toLowerCase();
        const secFetchDest = (req.headers['sec-fetch-dest'] || '').toString().toLowerCase();
        const path = req.url.toLowerCase();
        const isAssetPath = /\.(css|js|png|jpe?g|svg|webp|gif|ico|woff2?|ttf|map)(\?|$)/.test(path) || path.startsWith('/cdn-cgi/');
        const isDocRequest = !isAssetPath && (accept.includes('text/html') || secFetchDest === 'document' || path === '/' || /\.html(\?|$)/.test(path));

        res.status(response.statusCode);
        Object.keys(response.headers || {}).forEach((k) => {
          const v = (response.headers as any)[k];
          if (typeof v !== 'undefined') res.set(k, v as any);
        });

        if (!isHtml) {
          reqUpstream.pipe(res);
          return;
        }

        const chunks: Buffer[] = [];
        reqUpstream.on('data', (d: Buffer) => chunks.push(d));
        reqUpstream.on('end', () => {
          const buf = Buffer.concat(chunks);
          const enc = (response.headers['content-encoding'] || '').toString().toLowerCase();
          let htmlBuf = buf;
          try {
            if (enc === 'gzip') htmlBuf = zlib.gunzipSync(buf);
            else if (enc === 'deflate') htmlBuf = zlib.inflateSync(buf);
            else if (enc === 'br' && (zlib as any).brotliDecompressSync) htmlBuf = (zlib as any).brotliDecompressSync(buf);
          } catch (e: any) {
            logger.error(`[HTML] Decompress error: ${e && e.message ? e.message : e}`);
          }
          let html = htmlBuf.toString('utf8');

          const isCfBlock = /cf\.errors|Please enable cookies|You are unable to access/.test(html);
          const maybeUsePuppeteer = bootstrapCf && isCfBlock && isDocRequest;
          const finishAndSend = (finalHtml: string) => {
            const proxyBase = 'http://localhost:' + port + '/' + cleanProxyPartial;
            let out = rewriteHtml(finalHtml, targetHost, proxyBase);
            const helperScript = `
<script>(function(){try{
  var PROXY_BASE='${proxyBase}/';
  var ORIGIN_HOST='${targetHost}';
  var WHITELIST=['secure.cdn.fastclick.net','cdn.id5-sync.com','s.nitropay.com'];
  function toProxyUrl(u){
    try{
      if(!u) return u;
      if(u.startsWith(PROXY_BASE)) return u;
      var abs; try { abs=new URL(u, window.location.origin); } catch(_) { abs=null; }
      var host = abs ? abs.host : '';
      if(host && WHITELIST.indexOf(host) >= 0) return u;
      if(u.startsWith('/')) return PROXY_BASE+u.replace(/^\//,'');
      if(host === ORIGIN_HOST){
        return PROXY_BASE + (abs.pathname||'').replace(/^\//,'') + (abs.search||'') + (abs.hash||'');
      }
      if(u.startsWith('//'+ORIGIN_HOST)){
        var abs2 = new URL(('https:'+u), window.location.origin);
        return PROXY_BASE + (abs2.pathname||'').replace(/^\//,'') + (abs2.search||'') + (abs2.hash||'');
      }
      return u;
    }catch(e){return u;}
  }
  var _fetch=window.fetch;
  window.fetch=function(input,init){
    try{
      var url=(typeof input==='string')?input:(input&&input.url)||'';
      var proxied=toProxyUrl(url);
      if(typeof input==='string') return _fetch(proxied,init||{});
      var req=new Request(proxied,input);
      return _fetch(req,init||{});
    }catch(e){return _fetch(input,init);} };
  var _open=XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open=function(method,url,async,user,pw){
    try{ return _open.call(this,method,toProxyUrl(url),async,user,pw);}catch(e){ return _open.call(this,method,url,async,user,pw);} };
  function getCookie(name){ var m=document.cookie.match(new RegExp('(?:^|; )'+name.replace(/([.$?*|{}()\[\]\\\/\+^])/g,'\\$1')+'=([^;]*)')); return m?decodeURIComponent(m[1]):null; }
  function syncConsent(){ try{
    var names=['consent','cookieconsent','cookie_consent','privacy','gdpr','cc_cookie','cookiebanner','cookie_notice'];
    var found=null; for(var i=0;i<names.length;i++){ var v=getCookie(names[i]); if(v){ found={name:names[i],value:v}; break; } }
    if(found){ try{ localStorage.setItem('cookieconsent_status','allow'); localStorage.setItem('cookie_consent','true'); }catch(e){}
      window.dispatchEvent(new Event('consentAccepted')); }
  }catch(e){} }
  syncConsent();
  document.addEventListener('click',function(){ setTimeout(syncConsent,200); },true);
}catch(e){/*noop*/}})();</script>`;
            out = out.replace(/<\/(head)>/i, helperScript + '\n</$1>');
            res.removeHeader('content-encoding');
            const outBuf = Buffer.from(out, 'utf8');
            res.set('content-length', String(outBuf.length));
            res.end(outBuf);
          };

          if (maybeUsePuppeteer) {
            (async () => {
              try {
                const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
                const page = await browser.newPage();
                await page.setUserAgent(
                  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36'
                );
                await page.setExtraHTTPHeaders({ 'accept-language': 'es-ES,es;q=0.9,en;q=0.8' });
                await page.goto(targetUrl, { waitUntil: 'networkidle2' });
                await new Promise((r) => setTimeout(r, 3000));
                const cacheKey = targetUrl;
                const now = Date.now();
                const cached = htmlCache.get(cacheKey);
                if (cached && now - cached.ts < 5000) {
                  finishAndSend(cached.body);
                  await browser.close();
                  return;
                }
                const pageHtml = await page.content();
                const cookies = await page.cookies();
                cookies.forEach((c) => {
                  try {
                    const attrs: string[] = [];
                    attrs.push(`${c.name}=${c.value}`);
                    if (c.domain) attrs.push(`Domain=${c.domain}`);
                    if (c.path) attrs.push(`Path=${c.path}`);
                    if (c.expires && c.expires > 0) attrs.push(`Expires=${new Date(c.expires * 1000).toUTCString()}`);
                    if (c.httpOnly) attrs.push('HttpOnly');
                    if (c.secure) attrs.push('Secure');
                    if ((c as any).sameSite) attrs.push(`SameSite=${(c as any).sameSite}`);
                    const cookieStr = attrs.join('; ');
                    upstreamJar.setCookie(cookieStr, cleanProxyUrl);
                  } catch (e) {}
                });
                await browser.close();
                logger.info('[CF] Served HTML via Puppeteer.');
                htmlCache.set(cacheKey, { body: pageHtml, ts: Date.now() });
                finishAndSend(pageHtml);
              } catch (e: any) {
                logger.error(`[CF] Puppeteer HTML fetch failed: ${e && e.message ? e.message : e}`);
                finishAndSend(html);
              }
            })();
            return;
          }

          const proxyBase = 'http://localhost:' + port + '/' + cleanProxyPartial;
          html = rewriteHtml(html, targetHost, proxyBase);
          res.removeHeader('content-encoding');
          const outBuf = Buffer.from(html, 'utf8');
          res.set('content-length', String(outBuf.length));
          res.end(outBuf);
        });
      });
  });

  const server = proxy.listen(port);

  logger.info('Proxy Active');
  logger.info('Proxy Url: ' + cleanProxyUrl);
  logger.info('Proxy Partial: ' + cleanProxyPartial);
  logger.info('PORT: ' + String(port));
  logger.info('Credentials: ' + String(credentials));
  logger.info('Origin: ' + origin);
  logger.info('To start using the proxy simply replace the proxied part of your url with: ' +
    'http://localhost:' + port + '/' + cleanProxyPartial);

  if (bootstrapCf) {
    (async () => {
      try {
        const targetHostMatch = cleanProxyUrl.match(/^https?:\/\/([^/]+).*/);
        const targetHost = targetHostMatch ? targetHostMatch[1] : '';
        logger.info(`[CF] Bootstrapping cookies for ${targetHost} ...`);
        const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
        const page = await browser.newPage();
        await page.setUserAgent(
          'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36'
        );
        await page.setExtraHTTPHeaders({ 'accept-language': 'es-ES,es;q=0.9,en;q=0.8' });
        await page.goto(cleanProxyUrl, { waitUntil: 'networkidle2' });
        await new Promise((r) => setTimeout(r, 6000));
        const cookies = await page.cookies();
        cookies.forEach((c) => {
          try {
            const attrs: string[] = [];
            attrs.push(`${c.name}=${c.value}`);
            if (c.domain) attrs.push(`Domain=${c.domain}`);
            if (c.path) attrs.push(`Path=${c.path}`);
            if (c.expires && c.expires > 0) attrs.push(`Expires=${new Date(c.expires * 1000).toUTCString()}`);
            if (c.httpOnly) attrs.push('HttpOnly');
            if (c.secure) attrs.push('Secure');
            if ((c as any).sameSite) attrs.push(`SameSite=${(c as any).sameSite}`);
            const cookieStr = attrs.join('; ');
            upstreamJar.setCookie(cookieStr, cleanProxyUrl);
          } catch (e) {}
        });
        logger.info(`[CF] Bootstrapped ${cookies.length} cookie(s).`);
        await browser.close();
      } catch (err: any) {
        logger.error(`[CF] Bootstrap failed: ${err && err.message ? err.message : err}`);
      }
    })();
  }

  return server;
}

export function rewriteHtml(html: string, targetHost: string, proxyBase: string): string {
  const escHost = targetHost.replace('.', '\\.');
  let out = html.replace(/\b(href|src|action)=\"([^\"]+)\"/gi, (match: string, attr: string, url: string) => {
    try {
      if (url.startsWith('//'+targetHost)) {
        const path = url.replace(new RegExp('^//'+escHost), '');
        return `${attr}="${proxyBase}${path}"`;
      }
      if (/^https?:\/\//i.test(url)) {
        const u = new URL(url);
        if (u.host.toLowerCase() === targetHost.toLowerCase()) {
          return `${attr}="${proxyBase}${u.pathname}${u.search}${u.hash}"`;
        }
        return match;
      }
      if (url.startsWith('/')) {
        return `${attr}="${proxyBase}${url}"`;
      }
      return match;
    } catch (_) {
      return match;
    }
  });
  out = out.replace(/<head([^>]*)>/i, `<head$1><base href="${proxyBase}/">`);
  return out;
}
