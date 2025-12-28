# Abstract

Lightweight HTTP proxy focused on local development workflows where CORS restrictions block direct API access. It forwards requests to a target origin while normalizing CORS headers and rewriting HTML content to keep navigation inside the proxy.

This project is intended for prototyping and testing. Do not deploy it as a public-facing service.

## Features

- Normalizes `Access-Control-Allow-*` headers for local clients.
- Rewrites absolute and host-root URLs in HTML to remain inside the proxy path.
- Optional Cloudflare bootstrap using a headless browser to establish clearance cookies (`--bootstrapCf`).
- CLI for quick usage and Docker support for isolation.

## Quick Start

```bash
npm ci
npm run proxy
# or
node bin/lcp.js --proxyUrl https://example.com --origin http://localhost
```

Example proxied URL mapping:

- Original: https://example.com/graphql
- Via proxy: http://localhost:9432/proxy/graphql

## CLI Options

- **--proxyUrl**: Target origin to proxy (required).
- **--proxyPartial**: URL path prefix to mount, default `proxy`.
- **--port**: Local port, default `9432`.
- **--credentials**: Enable credentialed CORS, default `false`.
- **--origin**: Allowed origin for CORS, default `*`.
- **--bootstrapCf**: Attempt to establish Cloudflare clearance via headless browser, default `false`.

## Development

- Lint: `npm run lint`
- Format: `npm run format`
- Test: `npm test` (coverage threshold ≥80%)

See copilot guidelines in [copilot-instructions.md](copilot-instructions.md).
