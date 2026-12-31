// Запускає всі сервіси.
//   npm start                      у цьому вікні, зупинка через Ctrl+C
//   node launcher.js --background  у фоні без вікна (start.bat), потім відкриває сайт
//   node launcher.js --stop        зупиняє запущений проєкт (stop.bat)
import { spawn } from 'node:child_process';
import { createWriteStream, readFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import path from 'node:path';
import { config, ROOT } from './shared/config.js';

// Через цей канал Windows запущений проєкт повідомляє адресу сайту і приймає команду зупинки
const PIPE = process.platform === 'win32' ? '\\\\.\\pipe\\smart-ac' : null;
let readyUrl = '';

// null: проєкт не запущено; '': запускається; інакше адреса сайту
function ask(command) {
  return new Promise((resolve) => {
    if (!PIPE) return resolve(null);
    let answer = '';
    const socket = connect(PIPE, () => socket.write(command));
    socket.on('data', (chunk) => { answer += chunk; });
    socket.on('end', () => resolve(answer.trim()));
    socket.on('error', () => resolve(null));
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LOG_PATH = path.join(ROOT, 'start-log.txt');

if (process.argv.includes('--stop')) {
  if ((await ask('stop')) === null) console.log('Проєкт не запущено.');
  else {
    while ((await ask('url')) !== null) await sleep(200);
    console.log('Проєкт зупинено.');
  }
  process.exit(0);
}
if (process.argv.includes('--background')) await startInBackground();

async function startInBackground() {
  let failed = false;
  if ((await ask('url')) === null) {
    const child = spawn(process.execPath, ['launcher.js'], { cwd: ROOT, detached: true, windowsHide: true, stdio: 'ignore' });
    child.on('exit', () => { failed = true; });
    child.on('error', () => { failed = true; });
    child.unref();
  }
  for (let i = 0; i < 300 && !failed; i++) {
    const url = await ask('url');
    if (url) {
      console.log(`Готово. Сайт: ${url}`);
      spawn('cmd', ['/c', 'start', '', url], { stdio: 'ignore', windowsHide: true }).on('exit', () => process.exit(0));
      await sleep(5000);
      process.exit(0);
    }
    await sleep(300);
  }
  console.error('Не вдалося запустити проєкт. Подробиці у файлі start-log.txt:\n');
  try { console.error(readFileSync(LOG_PATH, 'utf8')); } catch { /* журналу ще немає */ }
  process.exit(1);
}

if ((await ask('url')) !== null) {
  console.error('Проєкт уже запущено. Щоб зупинити його: stop.bat');
  process.exit(1);
}

// Усе, що видно у вікні, пишеться і в start-log.txt: за ним легко знайти причину збою
const logFile = createWriteStream(LOG_PATH);
logFile.on('error', () => {});
function log(text) {
  console.log(text);
  logFile.write(`${text}\n`);
}

const services = [
  ['web', 'web-server/server.js'],
  ['device', 'device-emulator/emulator.js'],
  ['node-red', 'node_modules/node-red/red.js', '-s', 'node-red/settings.cjs'],
];
if (process.env.TELEGRAM_BOT_TOKEN) services.push(['telegram', 'telegram-bot/polling.js']);

const children = [];
let stopping = false;

function run([name, ...args]) {
  const child = spawn(process.execPath, args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  children.push(child);
  const print = (chunk) => {
    for (const line of chunk.toString().split('\n')) if (line.trim()) log(`[${name}] ${line.trimEnd()}`);
  };
  child.stdout.on('data', print);
  child.stderr.on('data', print);
  child.on('exit', (code) => {
    if (stopping) return;
    log(`[${name}] зупинився (код ${code})`);
    if (name === 'mqtt' || name === 'web') stop(1); // без них решта не має сенсу
  });
}

function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill();
  setTimeout(() => process.exit(code), 500);
}
process.on('SIGINT', () => stop());
process.on('SIGTERM', () => stop());

function canConnect(port, host) {
  return new Promise((resolve) => {
    const socket = connect({ port, host, timeout: 1000 });
    const done = (result) => { socket.destroy(); resolve(result); };
    socket.on('connect', () => done(true));
    socket.on('error', () => done(false));
    socket.on('timeout', () => done(false));
  });
}

function canListen(port) {
  return new Promise((resolve) => {
    const server = createServer();
    server.on('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

// Якщо порт зайняла інша програма, береться наступний вільний
async function freePort(wanted) {
  for (let port = wanted; port < wanted + 50; port++) {
    if (!(await canConnect(port, '127.0.0.1')) && (await canListen(port))) {
      if (port !== wanted) log(`Порт ${wanted} зайнятий іншою програмою, використовую ${port}`);
      return port;
    }
  }
  log(`Немає вільного порту поруч із ${wanted}`);
  process.exit(1);
}

const siteUrl = (port) => `http://127.0.0.1:${port}`;

if (PIPE) {
  createServer((socket) => {
    socket.on('error', () => {});
    socket.once('data', (command) => {
      socket.end(`${readyUrl}\n`);
      if (command.toString() === 'stop') stop();
    });
  }).on('error', (err) => log(err.message)).listen(PIPE);
}

// Відкриті в мережу сервери лишаються на заданих портах: на них налаштовані пристрої
const isLocal = (host) => host === '127.0.0.1';
const mqttPort = isLocal(config.mqtt.bind) ? await freePort(config.mqtt.port) : config.mqtt.port;
const webPort = isLocal(config.web.bind) ? await freePort(config.web.port) : config.web.port;
const nodeRedPort = await freePort(Number(process.env.NODE_RED_PORT || 1880));
Object.assign(process.env, { MQTT_PORT: mqttPort, WEB_PORT: webPort, NODE_RED_PORT: nodeRedPort });
if (webPort !== config.web.port) process.env.API_URL = siteUrl(webPort);

run(['mqtt', 'mqtt-server/server.js']);
while (!(await canConnect(mqttPort, config.mqtt.host))) await new Promise((r) => setTimeout(r, 200));
services.forEach(run);

// Сайт відкривається у браузері, щойно вебсервер відповість
while (!(await fetch(siteUrl(webPort)).then(() => true, () => false))) await new Promise((r) => setTimeout(r, 300));
readyUrl = siteUrl(webPort);
log(`
============================================================
 ГОТОВО. Сайт:  ${siteUrl(webPort)}
 Node-RED:      ${siteUrl(nodeRedPort)}
============================================================
`);
