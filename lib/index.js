var express = require('express');
var request = require('request');
var cors = require('cors');
var chalk = require('chalk');
var puppeteer = require('puppeteer');
var proxy = express();

var startProxy = (port, proxyUrl, proxyPartial, credentials, origin, bootstrapCf) => {
  // Maintain an upstream cookie jar so Cloudflare cookies persist across requests
  const upstreamJar = request.jar();
  // Cache for HTML fetched via Puppeteer to avoid repeated work
  const htmlCache = new Map(); // key: targetUrl, value: { body, ts }
  proxy.use(cors({ credentials: credentials, origin: origin }));
  proxy.options('*', cors({ credentials: credentials, origin: origin }));

  // remove trailing slash
  var cleanProxyUrl = proxyUrl.replace(/\/$/, '');
  // remove all forward slashes
  var cleanProxyPartial = proxyPartial.replace(/\//g, '');

  proxy.use('/' + cleanProxyPartial, function (req, res) {
    try {
      let _time = new Date().toISOString().replace('T', ' ').replace('Z', '')
      console.log(chalk.green(`[REQ][${_time}] proxied: ${req.url}`));
    } catch (e) { console.log(e); }
    // Build target URL and forward headers to look like a real browser
    const targetUrl = cleanProxyUrl + req.url;
    const targetHost = cleanProxyUrl.replace(/^https?:\/\/([^/]+).*/, '$1');
    const browserUA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36';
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

    // Prepare request with browser-like headers and cookie jar
    const reqUpstream = request({
      url: targetUrl,
      method: req.method,
      headers: forwardHeaders,
      jar: upstreamJar,
      followRedirect: true,
      encoding: null
    });

    req.pipe(reqUpstream).on('response', response => {
          // Normalize CORS headers
          const acao = response.headers['access-control-allow-origin'];
          if (acao && acao !== origin) {
            console.log(chalk.blue('Override access-control-allow-origin header from proxified URL : ' + chalk.green(acao) + '\n'));
            response.headers['access-control-allow-origin'] = origin;
          } else if (!acao) {
            response.headers['access-control-allow-origin'] = origin;
          }
          response.headers['access-control-allow-credentials'] = credentials ? 'true' : 'false';

          // Rewrite non-Cloudflare cookies so browser stores site cookies on localhost
          const setCookieHdr = response.headers['set-cookie'];
          if (setCookieHdr && Array.isArray(setCookieHdr)) {
            const rewritten = setCookieHdr.map(c => {
              try {
                const first = c.split(';')[0];
                const name = first.split('=')[0].trim().toLowerCase();
                // Skip Cloudflare-related cookies
                if (name.startsWith('cf_') || name.startsWith('__cf') || name.includes('cf_clearance')) {
                  return c; // leave untouched
                }
                return c
                  .replace(/Domain=[^;]+/i, 'Domain=localhost')
                  .replace(/;\s*Secure/ig, '')
                  .replace(/SameSite=[^;]+/i, 'SameSite=Lax');
              } catch (_) {
                return c;
              }
            });
            response.headers['set-cookie'] = rewritten;
          }

          // Rewrite location header on redirects to stay within the proxy
          const location = response.headers['location'];
          if (location && location.startsWith(cleanProxyUrl)) {
            response.headers['location'] = 'http://localhost:' + port + '/' + cleanProxyPartial + location.replace(cleanProxyUrl, '');
          }

          const contentType = response.headers['content-type'] || '';
          const isHtml = contentType.includes('text/html');
          const accept = (req.headers['accept'] || '').toLowerCase();
          const secFetchDest = (req.headers['sec-fetch-dest'] || '').toLowerCase();
          const path = req.url.toLowerCase();
          const isAssetPath = /\.(css|js|png|jpe?g|svg|webp|gif|ico|woff2?|ttf|map)(\?|$)/.test(path) || path.startsWith('/cdn-cgi/');
          const isDocRequest = !isAssetPath && (accept.includes('text/html') || secFetchDest === 'document' || path === '/' || /\.html(\?|$)/.test(path));

          // Copy upstream headers first
          res.status(response.statusCode);
          Object.keys(response.headers || {}).forEach(k => {
            const v = response.headers[k];
            if (typeof v !== 'undefined') res.set(k, v);
          });

          if (!isHtml) {
            // Binary or non-HTML: stream through unchanged
            reqUpstream.pipe(res);
            return;
          }

          // HTML: buffer and rewrite absolute/host-root URLs to keep navigation inside proxy
          const chunks = [];
          reqUpstream.on('data', d => chunks.push(d));
          reqUpstream.on('end', () => {
            const buf = Buffer.concat(chunks);
            const enc = (response.headers['content-encoding'] || '').toLowerCase();
            let htmlBuf = buf;
            try {
              const zlib = require('zlib');
              if (enc === 'gzip') htmlBuf = zlib.gunzipSync(buf);
              else if (enc === 'deflate') htmlBuf = zlib.inflateSync(buf);
              else if (enc === 'br' && zlib.brotliDecompressSync) htmlBuf = zlib.brotliDecompressSync(buf);
            } catch (e) {
              console.log(chalk.red(`[HTML] Decompress error: ${e && e.message ? e.message : e}`));
            }
            let html = htmlBuf.toString('utf8');

            // If Cloudflare block page detected, try fetching HTML via Puppeteer
            const isCfBlock = /cf\.errors|Please enable cookies|You are unable to access/.test(html);
            const maybeUsePuppeteer = bootstrapCf && isCfBlock && isDocRequest;
            const finishAndSend = (finalHtml) => {
              const proxyBase = 'http://localhost:' + port + '/' + cleanProxyPartial;
              const hostRegex = new RegExp('https?://'+targetHost.replace('.', '\\.'), 'gi');
              finalHtml = finalHtml.replace(hostRegex, proxyBase);
              finalHtml = finalHtml.replace(/href="\//gi, 'href="'+proxyBase+'/');
              finalHtml = finalHtml.replace(/src="\//gi, 'src="'+proxyBase+'/');
              finalHtml = finalHtml.replace(/action="\//gi, 'action="'+proxyBase+'/');
              // Scheme-relative URLs for garmoth domain
              const schemeRelGarmoth = new RegExp('([\"\'\(])//'+targetHost.replace('.', '\\.'),'gi');
              finalHtml = finalHtml.replace(schemeRelGarmoth, `$1${proxyBase}/`);
              // Inject base tag after <head>
              finalHtml = finalHtml.replace(/<head([^>]*)>/i, `<head$1><base href="${proxyBase}/">`);

              // Inject proxy helpers and consent sync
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
      if(host && WHITELIST.indexOf(host) >= 0) return u; // allow external CDNs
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
              finalHtml = finalHtml.replace(/<\/(head)>/i, helperScript+'\n</$1>');
              res.removeHeader('content-encoding');
              const outBuf = Buffer.from(finalHtml, 'utf8');
              res.set('content-length', String(outBuf.length));
              res.end(outBuf);
            };

            if (maybeUsePuppeteer) {
              (async () => {
                try {
                  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
                  const page = await browser.newPage();
                  await page.setUserAgent('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36');
                  await page.setExtraHTTPHeaders({ 'accept-language': 'es-ES,es;q=0.9,en;q=0.8' });
                  await page.goto(targetUrl, { waitUntil: 'networkidle2' });
                  await new Promise(r => setTimeout(r, 3000));
                  // Cache result briefly to avoid loops
                  const cacheKey = targetUrl;
                  const now = Date.now();
                  const cached = htmlCache.get(cacheKey);
                  if (cached && (now - cached.ts) < 5000) {
                    finishAndSend(cached.body);
                    await browser.close();
                    return;
                  }
                  const pageHtml = await page.content();
                  const cookies = await page.cookies();
                  cookies.forEach(c => {
                    try {
                      const attrs = [];
                      attrs.push(`${c.name}=${c.value}`);
                      if (c.domain) attrs.push(`Domain=${c.domain}`);
                      if (c.path) attrs.push(`Path=${c.path}`);
                      if (c.expires && c.expires > 0) attrs.push(`Expires=${new Date(c.expires * 1000).toUTCString()}`);
                      if (c.httpOnly) attrs.push('HttpOnly');
                      if (c.secure) attrs.push('Secure');
                      if (c.sameSite) attrs.push(`SameSite=${c.sameSite}`);
                      const cookieStr = attrs.join('; ');
                      upstreamJar.setCookie(cookieStr, cleanProxyUrl);
                    } catch (e) {}
                  });
                  await browser.close();
                  console.log(chalk.green('[CF] Served HTML via Puppeteer.'));
                  htmlCache.set(cacheKey, { body: pageHtml, ts: Date.now() });
                  finishAndSend(pageHtml);
                } catch (e) {
                  console.log(chalk.red(`[CF] Puppeteer HTML fetch failed: ${e && e.message ? e.message : e}`));
                  finishAndSend(html);
                }
              })();
              return;
            }
            const proxyBase = 'http://localhost:' + port + '/' + cleanProxyPartial;
            const hostRegex = new RegExp('https?://'+targetHost.replace('.', '\\.'), 'gi');
            html = html.replace(hostRegex, proxyBase);
            html = html.replace(/href="\//gi, 'href="'+proxyBase+'/');
            html = html.replace(/src="\//gi, 'src="'+proxyBase+'/');
            html = html.replace(/action="\//gi, 'action="'+proxyBase+'/');
            // Ensure base href exists for relative paths
            if (html.includes('<head')) {
              html = html.replace('<head', `<head><base href="${proxyBase}/">`);
            }
            // Send rewritten HTML, remove content-encoding and set length
            res.removeHeader('content-encoding');
            const outBuf = Buffer.from(html, 'utf8');
            res.set('content-length', String(outBuf.length));
            res.end(outBuf);
          });
        });
  });

  const server = proxy.listen(port);

  // Welcome Message
  console.log(chalk.bgGreen.black.bold.underline('\n Proxy Active \n'));
  console.log(chalk.blue('Proxy Url: ' + chalk.green(cleanProxyUrl)));
  console.log(chalk.blue('Proxy Partial: ' + chalk.green(cleanProxyPartial)));
  console.log(chalk.blue('PORT: ' + chalk.green(port)));
  console.log(chalk.blue('Credentials: ' + chalk.green(credentials)));
  console.log(chalk.blue('Origin: ' + chalk.green(origin) + '\n'));
  console.log(
    chalk.cyan(
      'To start using the proxy simply replace the proxied part of your url with: ' +
      chalk.bold('http://localhost:' + port + '/' + cleanProxyPartial + '\n')
    )
  );

  // Optionally bootstrap Cloudflare clearance cookies using a headless browser
  if (bootstrapCf) {
    (async () => {
      try {
        const targetHost = cleanProxyUrl.replace(/^https?:\/\/([^/]+).*/, '$1');
        console.log(chalk.cyan(`[CF] Bootstrapping cookies for ${targetHost} ...`));
        const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
        const page = await browser.newPage();
        await page.setUserAgent('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36');
        await page.setExtraHTTPHeaders({
          'accept-language': 'es-ES,es;q=0.9,en;q=0.8'
        });
        await page.goto(cleanProxyUrl, { waitUntil: 'networkidle2' });
        await new Promise(r => setTimeout(r, 6000));
        const cookies = await page.cookies();
        cookies.forEach(c => {
          try {
            const attrs = [];
            attrs.push(`${c.name}=${c.value}`);
            if (c.domain) attrs.push(`Domain=${c.domain}`);
            if (c.path) attrs.push(`Path=${c.path}`);
            if (c.expires && c.expires > 0) attrs.push(`Expires=${new Date(c.expires * 1000).toUTCString()}`);
            if (c.httpOnly) attrs.push('HttpOnly');
            if (c.secure) attrs.push('Secure');
            if (c.sameSite) attrs.push(`SameSite=${c.sameSite}`);
            const cookieStr = attrs.join('; ');
            upstreamJar.setCookie(cookieStr, cleanProxyUrl);
          } catch (e) {}
        });
        console.log(chalk.green(`[CF] Bootstrapped ${cookies.length} cookie(s).`));
        await browser.close();
      } catch (err) {
        console.log(chalk.red(`[CF] Bootstrap failed: ${err && err.message ? err.message : err}`));
      }
    })();
  }
  return server;
};

exports.startProxy = startProxy;
