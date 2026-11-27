import http from 'node:http';

// Bot dashboard address (no trailing slash). Set TARGET in Render > Environment.
const TARGET = (process.env.TARGET || 'http://bots.meowlix.us:3627').replace(/\/+$/, '');
const TARGET_ORIGIN = new URL(TARGET).origin;
const PORT = process.env.PORT || 3000; // Render sets PORT automatically
const TIMEOUT_MS = 25_000;
const SKIP = new Set(['host', 'connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'trailer', 'content-length', 'content-encoding']);

http.createServer(async (req, res) => {
  // Render health check and a simple status page
  if (req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ status: 'ok', target: TARGET }));
  }

  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;

    const publicHost = req.headers.host || '';
    const publicOrigin = publicHost ? `https://${publicHost}` : '';

    const headers = {};
    for (const [key, value] of Object.entries(req.headers)) {
      if (!SKIP.has(key)) headers[key] = value;
    }

    // The bot blocks POSTs whose Origin is not its own base URL.
    // Requests coming from this proxy's own domain are rewritten to the bot's origin.
    if (headers.origin && (headers.origin === publicOrigin || headers.origin === `http://${publicHost}`)) {
      headers.origin = TARGET_ORIGIN;
    }
    if (headers.referer) {
      headers.referer = headers.referer.replace(/^https?:\/\/[^/]+/, TARGET_ORIGIN);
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
    console.error('Proxy error:', timedOut ? 'upstream timeout' : error.message);
    res.writeHead(timedOut ? 504 : 502, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(timedOut
      ? 'The bot took too long to respond. Try again in a minute.'
      : 'Bot is not reachable right now. Try again in a minute.');
  }
}).listen(PORT, '0.0.0.0', () => console.log(`Proxy running on ${PORT} -> ${TARGET}`));
