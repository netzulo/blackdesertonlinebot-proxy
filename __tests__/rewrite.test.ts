import { rewriteHtml } from '../src/proxy';

describe('rewriteHtml', () => {
  const targetHost = 'example.com';
  const proxyBase = 'http://localhost:9510/proxy';

  it('rewrites absolute URLs to proxy base', () => {
    const html = '<a href="https://example.com/foo">Foo</a><img src="http://example.com/a.png"/>';
    const out = rewriteHtml(html, targetHost, proxyBase);
    expect(out).toContain(`href="${proxyBase}/foo"`);
    expect(out).toContain(`src="${proxyBase}/a.png"`);
  });

  it('rewrites host-root URLs to proxy base', () => {
    const html = '<form action="/login"><script src="/app.js"></script></form>';
    const out = rewriteHtml(html, targetHost, proxyBase);
    expect(out).toContain(`action="${proxyBase}/login"`);
    expect(out).toContain(`src="${proxyBase}/app.js"`);
  });

  it('rewrites absolute URLs on target host', () => {
    const html = '<a href="http://example.com/a">A</a><img src="https://example.com/b.png"/>';
    const out = rewriteHtml(html, targetHost, proxyBase);
    expect(out).toContain(`href="${proxyBase}/a"`);
    expect(out).toContain(`src="${proxyBase}/b.png"`);
  });

  it('keeps external host URLs unchanged', () => {
    const html = '<a href="https://other.com/x">X</a>';
    const out = rewriteHtml(html, targetHost, proxyBase);
    expect(out).toContain('href="https://other.com/x"');
  });

  it('leaves relative URLs unchanged', () => {
    const html = '<script src="rel.js"></script>';
    const out = rewriteHtml(html, targetHost, proxyBase);
    expect(out).toContain('src="rel.js"');
  });

  it('inserts base tag under head', () => {
    const html = '<html><head id="h"></head><body></body></html>';
    const out = rewriteHtml(html, targetHost, proxyBase);
    expect(out).toContain(`<base href="${proxyBase}/">`);
  });

  it('rewrites scheme-relative references', () => {
    const html = '<script src="//example.com/cdn.js"></script>';
    const out = rewriteHtml(html, targetHost, proxyBase);
    expect(out).toContain(`src="${proxyBase}/cdn.js"`);
  });
});
