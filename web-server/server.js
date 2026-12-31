// HTTP-сервер (сайт і REST API) та WebSocket-сервер (оновлення в реальному часі).
import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import path from 'node:path';
import express from 'express';
import { WebSocketServer } from 'ws';
import { config, ROOT } from '../shared/config.js';
import { Users, readToken } from './users.js';
import { Hub } from './hub.js';
import { getHistory, RANGES } from './history.js';

const users = new Users(config.dataDir);
const hub = new Hub();
const app = express();
app.disable('x-powered-by');
if (config.web.behindProxy) app.set('trust proxy', 1);
if (process.env.DEMO_USER) users.ensure(process.env.DEMO_USER, process.env.DEMO_PASSWORD);
app.use((_req, res, next) => {
  res.set({
    'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
    'X-Content-Type-Options': 'nosniff',
  });
  next();
});
app.use(express.json({ limit: '10kb' }));
app.use(express.static(path.join(ROOT, 'web-server', 'public')));

// --- Акаунти ---
const setCookie = (res, token) =>
  res.cookie('session', token, { httpOnly: true, secure: res.req.secure, sameSite: 'strict', maxAge: 7 * 24 * 3600 * 1000 });

app.post('/api/register', (req, res) => {
  if (!config.web.allowRegistration) return res.status(403).json({ error: 'Реєстрацію вимкнено' });
  answerAuth(res, users.register(req.body?.name, req.body?.password), 400);
});
app.post('/api/login', (req, res) => answerAuth(res, users.login(req.body?.name, req.body?.password), 401));
app.post('/api/logout', (req, res) => {
  users.closeSession(readToken(req.headers.cookie));
  res.clearCookie('session').json({ ok: true });
});

function answerAuth(res, { token, error }, status) {
  if (error) return res.status(status).json({ error });
  setCookie(res, token);
  res.json({ ok: true });
}

// --- Далі лише для користувачів сайту (cookie) або Telegram-бота (ключ) ---
app.use('/api', (req, res, next) => {
  const name = users.fromCookie(req.headers.cookie);
  if (name) req.source = `сайт, ${name}`;
  else if (isBot(req.headers.authorization)) req.source = 'Telegram';
  else return res.status(401).json({ error: 'Потрібно увійти' });
  req.userName = name;
  next();
});

function isBot(header = '') {
  if (!config.botApiKey) return false;
  const digest = (s) => createHash('sha256').update(s).digest();
  return timingSafeEqual(digest(header), digest(`Bearer ${config.botApiKey}`));
}

app.param('id', (req, res, next, id) => {
  if (!Object.hasOwn(hub.devices, id)) return res.status(404).json({ error: 'Такого пристрою немає' });
  next();
});

app.get('/api/me', (req, res) => res.json({ name: req.userName }));
app.get('/api/devices', (_req, res) => res.json(hub.snapshot().devices));

app.post('/api/devices/:id/command', async (req, res) => {
  const { command, params } = req.body || {};
  const result = await hub.sendCommand(req.params.id, { command, params }, req.source);
  if (result.ok) res.json(result.device);
  else res.status(result.status).json({ error: result.error });
});

app.put('/api/devices/:id/automation', (req, res) => {
  const { enabled, threshold } = req.body || {};
  if (typeof enabled !== 'boolean' || !Number.isFinite(threshold) || threshold < 18 || threshold > 35) {
    return res.status(400).json({ error: 'Поріг має бути від 18 до 35 °C' });
  }
  hub.setAutomation(req.params.id, { enabled, threshold });
  res.json({ ok: true });
});

app.get('/api/devices/:id/history', async (req, res) => {
  const range = Object.hasOwn(RANGES, req.query.range) ? req.query.range : '1h';
  res.json(await getHistory(config.dataDir, req.params.id, range));
});

app.use('/api', (_req, res) => res.status(404).json({ error: 'Не знайдено' }));
app.use((err, _req, res, _next) => {
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 ? 'Помилка сервера' : 'Некоректний запит' });
});

// --- WebSocket ---
const server = createServer(app);
const wss = new WebSocketServer({ noServer: true });
server.on('upgrade', (req, socket, head) => {
  let sameOrigin = false;
  try { sameOrigin = new URL(req.headers.origin).host === req.headers.host; } catch { /* немає Origin */ }
  if (req.url !== '/ws' || !sameOrigin || !users.fromCookie(req.headers.cookie)) return socket.destroy();
  wss.handleUpgrade(req, socket, head, (ws) => {
    ws.cookie = req.headers.cookie;
    ws.on('error', () => ws.terminate());
    ws.send(JSON.stringify(hub.snapshot()));
  });
});
hub.on('update', (message) => {
  const text = JSON.stringify(message);
  for (const ws of wss.clients) {
    if (!users.fromCookie(ws.cookie)) ws.close(4001); // користувач вийшов або сесія скінчилась
    else if (ws.readyState === ws.OPEN) ws.send(text);
  }
});

server.on('error', (err) => {
  console.error(err.code === 'EADDRINUSE' ? `Порт ${config.web.port} уже зайнятий` : err.message);
  process.exit(1);
});
server.listen(config.web.port, config.web.bind, () => console.log(`Сайт: http://localhost:${config.web.port}`));
