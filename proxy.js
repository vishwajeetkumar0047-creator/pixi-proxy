import http from 'node:http';

// Bot dashboard address (no trailing slash). Set TARGET in Render > Environment.
const TARGET = (process.env.TARGET || 'http://bots.meowlix.us:3514').replace(/\/+$/, '');
const TARGET_ORIGIN = new URL(TARGET).origin;

// Leave this UNSET when the bot's DASHBOARD_BASE_URL is the Render/custom domain
// (e.g. https://pixi.vexron.online). Only set it if the bot's base URL is different.
const BOT_ORIGIN = process.env.BOT_ORIGIN ? new URL(process.env.BOT_ORIGIN).origin : null;

const PORT = process.env.PORT || 3000; // Render sets PORT automatically
const TIMEOUT_MS = 25_000;
const SKIP = new Set(['host', 'connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'trailer', 'content-length', 'content-encoding']);

http.createServer(async (req, res) => {
  // Render health check
  if (req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ status: 'ok', target: TARGET }));
  }

  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;

    const publicHost = req.headers.host || '';

    const headers = {};
    for (const [key, value] of Object.entries(req.headers)) {
      if (!SKIP.has(key)) headers[key] = value;
    }

    // Only rewrite Origin/Referer when BOT_ORIGIN is set (bot's base URL differs from this domain)
    if (BOT_ORIGIN) {
      const publicOrigins = [`https://${publicHost}`, `http://${publicHost}`];
      if (headers.origin && publicOrigins.includes(headers.origin)) {
        headers.origin = BOT_ORIGIN;
      }
      if (headers.referer) {
        headers.referer = headers.referer.replace(/^https?:\/\/[^/]+/, BOT_ORIGIN);
      }
    }

    headers['x-forwarded-host'] = publicHost;
    headers['x-forwarded-proto'] = 'https';
    headers['x-forwarded-for'] = req.socket.remoteAddress || '';

    const upstream = await fetch(TARGET + req.url, {
      method: req.method,
      headers,
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

    const outHeaders = {};
    upstream.headers.forEach((value, key) => {
      if (!SKIP.has(key) && key !== 'set-cookie') outHeaders[key] = value;
    });

    // Keep login cookies working through the proxy
    const cookies = typeof upstream.headers.getSetCookie === 'function' ? upstream.headers.getSetCookie() : [];
    if (cookies.length) outHeaders['set-cookie'] = cookies;

    // Redirects that point at the bot directly are sent back through the proxy
    if (outHeaders.location && outHeaders.location.startsWith(TARGET_ORIGIN)) {
      outHeaders.location = outHeaders.location.slice(TARGET_ORIGIN.length) || '/';
    }

    const data = Buffer.from(await upstream.arrayBuffer());
    res.writeHead(upstream.status, outHeaders);
    res.end(data);
  } catch (error) {
    const timedOut = error.name === 'TimeoutError' || error.name === 'AbortError';
    console.error('Proxy error:', timedOut ? 'upstream timeout' : (error.cause?.code || error.message));
    res.writeHead(timedOut ? 504 : 502, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(timedOut
      ? 'The bot took too long to respond. Try again in a minute.'
      : 'Bot is not reachable right now. Try again in a minute.');
  }
}).listen(PORT, '0.0.0.0', () => console.log(`Proxy running on ${PORT} -> ${TARGET}`));
