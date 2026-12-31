// Наскрізна перевірка: піднімає всі сервіси на окремих портах із тимчасовою
// папкою даних і проходить шлях сайт -> Node-RED -> MQTT -> пристрій і назад.
// Telegram замінено локальною заглушкою, назовні нічого не надсилається.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import mqtt from 'mqtt';
import { WebSocket } from 'ws';
import { ROOT } from '../shared/config.js';

const dir = mkdtempSync(path.join(tmpdir(), 'smart-ac-'));
for (const f of ['flows.json', 'flows_cred.json']) copyFileSync(path.join(ROOT, 'node-red', f), path.join(dir, f));
const env = {
  ...process.env,
  MQTT_HOST: '127.0.0.1', MQTT_PORT: '18830', MQTT_BIND: '127.0.0.1', MQTT_USER: 'test', MQTT_PASS: 'test-pass',
  WEB_PORT: '13000', WEB_BIND: '127.0.0.1', ALLOW_REGISTRATION: 'true', BRIDGE_URL: '', NODE_RED_PORT: '11880',
  NODE_RED_DIR: dir, DATA_DIR: path.join(dir, 'data'), BOT_API_KEY: 'test-key', DEVICE_ID: 'ac-1',
};
const base = 'http://127.0.0.1:13000';
const children = [];
let log = '';
function run(...args) {
  const child = spawn(process.execPath, args, { cwd: ROOT, env });
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  children.push(child);
  return child;
}

async function until(what, check, ms = 30000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await Promise.resolve().then(check).catch(() => null);
    if (value) return value;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Не дочекались: ${what}`);
}

let cookie = '';
async function call(url, method = 'GET', body, headers = {}) {
  const res = await fetch(base + url, {
    method, headers: { cookie, 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json(), cookie: res.headers.get('set-cookie') };
}
const command = (command, params) => call('/api/devices/ac-1/command', 'POST', { command, params });

async function test(name, fn) {
  await fn();
  console.log(`✓ ${name}`);
}

let telegram;
try {
  run('mqtt-server/server.js');
  await until('брокер', () => log.includes('MQTT-брокер слухає'));
  const emulator = run('device-emulator/emulator.js');
  run('web-server/server.js');
  run('node_modules/node-red/red.js', '-s', 'node-red/settings.cjs');
  await until('вебсервер', () => fetch(base));

  await test('без входу API недоступний', async () => {
    assert.equal((await call('/api/devices')).status, 401);
  });
  await test('реєстрація, вхід і відмова з неправильним паролем', async () => {
    assert.equal((await call('/api/register', 'POST', { name: 'tester', password: 'short' })).status, 400);
    assert.equal((await call('/api/register', 'POST', { name: 'tester', password: 'long-password' })).status, 200);
    assert.equal((await call('/api/login', 'POST', { name: 'tester', password: 'wrong-password' })).status, 401);
    const ok = await call('/api/login', 'POST', { name: 'tester', password: 'long-password' });
    assert.equal(ok.status, 200);
    cookie = ok.cookie.split(';')[0];
    assert.doesNotMatch(readFileSync(path.join(env.DATA_DIR, 'users.json'), 'utf8'), /long-password/);
  });

  const messages = [];
  const ws = new WebSocket('ws://127.0.0.1:13000/ws', { headers: { cookie, origin: base } });
  ws.on('message', (m) => messages.push(JSON.parse(m)));
  await test('WebSocket повідомляє, що Node-RED і пристрій у мережі', async () => {
    await until('Node-RED', () => messages.some((m) => m.services?.nodeRed));
    await until('пристрій', () => messages.some((m) => m.device?.online || m.devices?.some((d) => d.online)));
  });
  await test('WebSocket відхиляє чужий сайт', async () => {
    const bad = new WebSocket('ws://127.0.0.1:13000/ws', { headers: { cookie, origin: 'http://evil.example' } });
    await new Promise((resolve, reject) => { bad.on('error', resolve); bad.on('open', () => reject(new Error('пустив'))); });
  });
  await test('увімкнути, змінити параметри, отримати дані, вимкнути', async () => {
    let r = await command('on');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.state.power, true);
    r = await command('set', { targetTemp: 19, mode: 'cool', fanSpeed: 3 });
    assert.deepEqual([r.body.state.targetTemp, r.body.state.fanSpeed], [19, 3]);
    r = await command('get');
    assert.ok(Number.isFinite(r.body.telemetry.temperature));
    r = await command('off');
    assert.equal(r.body.state.power, false);
  });
  await test('Node-RED відхиляє некоректні команди', async () => {
    for (const [c, p] of [['set', { targetTemp: 99 }], ['set', { mode: 'turbo' }], ['set', {}], ['explode'], ['set', { targetTemp: null }]]) {
      assert.equal((await command(c, p)).status, 400, `${c} ${JSON.stringify(p)}`);
    }
  });
  await test('автоматика вмикає холод і не сперечається з людиною', async () => {
    assert.equal((await call('/api/devices/ac-1/automation', 'PUT', { enabled: true, threshold: 18 })).status, 200);
    await until('автоматика', async () => (await call('/api/devices')).body[0].state.power);
    await command('off');
    await new Promise((r) => setTimeout(r, 5000));
    assert.equal((await call('/api/devices')).body[0].state.power, false);
  });
  await test('телеметрія у файлах, статистика рахується', async () => {
    const folder = path.join(env.DATA_DIR, 'telemetry', 'ac-1');
    await until('файл', () => existsSync(folder) && readdirSync(folder).length);
    const { body } = await until('дві точки', async () => {
      const r = await call('/api/devices/ac-1/history?range=10m');
      return r.body.points.length > 1 && r;
    });
    assert.ok(body.stats.maxTemp > 20 && body.stats.energyKwh >= 0);
    assert.ok(readFileSync(path.join(env.DATA_DIR, 'events.jsonl'), 'utf8').includes('автоматика'));
  });
  await test('Telegram-бот (webhook) керує пристроєм, чужих не пускає', async () => {
    const sent = [];
    telegram = createServer((req, res) => {
      let body = '';
      req.on('data', (d) => (body += d)).on('end', () => {
        sent.push(JSON.parse(body));
        res.end('{"ok":true,"result":true}');
      });
    });
    await new Promise((r) => telegram.listen(18081, '127.0.0.1', r));
    Object.assign(process.env, {
      TELEGRAM_API: 'http://127.0.0.1:18081', TELEGRAM_BOT_TOKEN: 'fake', TELEGRAM_WEBHOOK_SECRET: 's3',
      ALLOWED_CHAT_IDS: '42', BOT_API_KEY: 'test-key', API_URL: base, DEVICE_ID: 'ac-1',
    });
    const { default: webhook } = await import('../telegram-bot/api/webhook.js');
    const hook = async (chat, text, secret = 's3') => {
      let status;
      const res = { status(s) { status = s; return this; }, end() {} };
      await webhook({ method: 'POST', headers: { 'x-telegram-bot-api-secret-token': secret }, body: { message: { chat: { id: chat }, text } } }, res);
      return status;
    };
    assert.equal(await hook(42, '/on', 'wrong'), 401);
    await hook(7, '/on');
    assert.match(sent.at(-1).text, /не має доступу/);
    await hook(42, '/on');
    assert.match(sent.at(-1).text, /увімкнено/);
    await hook(42, '/temp 24');
    assert.match(sent.at(-1).text, /24°/);
    await hook(42, '/temp abc');
    assert.match(sent.at(-1).text, /Не вийшло/);
    await hook(42, '/off');
    assert.match(sent.at(-1).text, /вимкнено/);
  });
  await test('брокер не пускає без пароля', async () => {
    const c = mqtt.connect('mqtt://127.0.0.1:18830', { reconnectPeriod: 0 });
    await new Promise((resolve, reject) => { c.on('error', resolve); c.on('connect', () => reject(new Error('пустив'))); });
    c.end(true);
  });
  await test('зниклий пристрій видно як офлайн', async () => {
    emulator.kill('SIGKILL');
    await until('офлайн', async () => (await call('/api/devices')).body[0].online === false);
    assert.equal((await command('on')).status, 503);
  });
  ws.close();
  console.log('\nУсі перевірки пройдено');
} catch (err) {
  console.error(`\n✗ ${err.stack}\n\nЖурнал сервісів:\n${log.slice(-3000)}`);
  process.exitCode = 1;
} finally {
  telegram?.close();
  await Promise.all(children.map((c) => c.exitCode !== null || c.signalCode ? null : new Promise((r) => { c.on('exit', r); c.kill(); })));
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
