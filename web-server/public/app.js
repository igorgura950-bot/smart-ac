import { drawChart, formatTime } from './chart.js';

const $ = (id) => document.getElementById(id);
const MIN = 16, MAX = 30;
const store = { devices: new Map(), events: [], services: {}, current: null, range: '1h', history: null };
let socket = null, historyTimer = null, dragging = false, registering = false;

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: body && { 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  }).catch(() => { throw new Error('Вебсервер не відповідає'); });
  const data = await res.json().catch(() => ({}));
  if (res.ok) return data;
  if (res.status === 401 && path !== '/login') showAuth();
  throw new Error(data.error || 'Невідома помилка');
}

// ---------- Вхід ----------
function showAuth() {
  clearInterval(historyTimer);
  const old = socket;
  socket = null;
  old?.close();
  $('app').hidden = true;
  $('auth').hidden = false;
}

$('auth-switch').onclick = () => {
  registering = !registering;
  $('auth-submit').textContent = registering ? 'Створити акаунт' : 'Увійти';
  $('auth-switch').textContent = registering ? 'У мене вже є акаунт' : 'Створити акаунт';
  $('auth-hint').textContent = registering
    ? "Ім'я від 3 символів, пароль від 8." : 'Увійдіть, щоб керувати кліматом у кімнаті.';
  $('auth-error').textContent = '';
};

$('auth-form').onsubmit = async (e) => {
  e.preventDefault();
  $('auth-error').textContent = '';
  try {
    await api(registering ? '/register' : '/login', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
    e.target.reset();
    await start();
  } catch (err) {
    $('auth-error').textContent = err.message;
  }
};

$('logout').onclick = async () => {
  await api('/logout', { method: 'POST' }).catch(() => {});
  showAuth();
};

async function start() {
  const me = await api('/me');
  $('user').textContent = me.name;
  $('auth').hidden = true;
  $('app').hidden = false;
  connect();
  clearInterval(historyTimer);
  historyTimer = setInterval(loadHistory, 10000);
}

// ---------- Дані в реальному часі ----------
function connect() {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  socket = ws;
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.type === 'snapshot') {
      store.devices = new Map(msg.devices.map((d) => [d.id, d]));
      store.events = msg.events;
      store.services = msg.services;
      renderEvents();
    }
    if (msg.type === 'device') store.devices.set(msg.device.id, msg.device);
    if (msg.type === 'services') store.services = msg.services;
    if (msg.type === 'event') {
      store.events = [msg.event, ...store.events].slice(0, 30);
      renderEvents();
    }
    if (!store.devices.has(store.current) && store.devices.size) {
      const all = [...store.devices.values()];
      selectDevice((all.find((d) => d.online) || all[0]).id);
    }
    render();
  };
  ws.onclose = () => {
    if (socket !== ws) return; // вихід з акаунта або вже є нове з'єднання
    store.services = {};
    render();
    // /me перевіряє, чи сесія ще дійсна: якщо ні, api() покаже форму входу
    setTimeout(() => socket === ws && api('/me').then(connect, () => socket === ws && ws.onclose()), 2000);
  };
}

function selectDevice(id) {
  store.current = id;
  store.history = null;
  const rule = store.devices.get(id).automation;
  $('auto-on').checked = rule.enabled;
  $('auto-temp').value = rule.threshold;
  loadHistory();
}
$('device').onchange = (e) => { selectDevice(e.target.value); render(); };

// ---------- Команди ----------
async function send(command, params) {
  $('cmd-error').textContent = '';
  try {
    const device = await api(`/devices/${store.current}/command`, { method: 'POST', body: { command, params } });
    store.devices.set(device.id, device);
  } catch (err) {
    $('cmd-error').textContent = err.message;
  } finally {
    render();
  }
}

$('power').onclick = () => send(device()?.state?.power ? 'off' : 'on');
$('refresh').onclick = async () => { await send('get'); loadHistory(); };
$('mode').onclick = (e) => e.target.dataset.value && send('set', { mode: e.target.dataset.value });
$('fanSpeed').onclick = (e) => e.target.dataset.value && send('set', { fanSpeed: Number(e.target.dataset.value) });
$('target').oninput = (e) => { dragging = true; renderTarget(Number(e.target.value)); };
$('target').onchange = async (e) => {
  await send('set', { targetTemp: Number(e.target.value) });
  dragging = false;
  render();
};

$('auto-form').onsubmit = async (e) => {
  e.preventDefault();
  const body = { enabled: $('auto-on').checked, threshold: Number($('auto-temp').value) };
  try {
    await api(`/devices/${store.current}/automation`, { method: 'PUT', body });
    $('auto-saved').textContent = 'Збережено';
  } catch (err) {
    $('auto-saved').textContent = err.message;
  }
  setTimeout(() => ($('auto-saved').textContent = ''), 3000);
};

// ---------- Відображення ----------
const device = () => store.devices.get(store.current);
const percent = (t) => ((Math.min(MAX, Math.max(MIN, t)) - MIN) / (MAX - MIN)) * 100;
const degrees = (t) => `${t.toLocaleString('uk-UA', { minimumFractionDigits: 1 })}°`;

function render() {
  const d = device();
  const { services } = store;
  $('s-mqtt').classList.toggle('up', !!services.mqtt);
  $('s-nodeRed').classList.toggle('up', !!services.nodeRed);
  $('s-device').classList.toggle('up', !!(services.mqtt && d?.online));

  const problem = services.mqtt === undefined ? "Немає зв'язку з вебсервером. Підключаємось знову."
    : !services.mqtt ? 'MQTT-сервер не запущено, тому дані не оновлюються.'
    : !d ? 'Пристроїв ще немає. Запустіть емулятор або схему у Wokwi.'
    : !d.online ? `Пристрій ${d.id} не в мережі. Показано останній відомий стан.`
    : !services.nodeRed ? 'Node-RED не запущено. Дані видно, але команди не працюватимуть.' : '';
  $('banner').hidden = !problem;
  $('banner').textContent = problem;

  $('picker').hidden = store.devices.size < 2;
  const ids = [...store.devices.keys()].sort();
  if ([...$('device').options].map((o) => o.value).join() !== ids.join()) {
    $('device').replaceChildren(...ids.map((id) => new Option(id, id)));
  }
  $('device').value = store.current;

  const s = d?.state;
  const t = d?.telemetry;
  const live = !!(d?.online && s && services.mqtt);
  const canSend = live && services.nodeRed;
  const on = live && s.power;
  $('room').className = `room ${on ? 'on' : 'off'} mode-${s?.mode || 'cool'}`;
  $('room').style.setProperty('--blow', `${[2.4, 1.6, 0.9][(s?.fanSpeed || 2) - 1]}s`);
  $('display').textContent = on ? `${s.targetTemp}°` : '';
  $('status').textContent = statusText(live, s);

  $('power').textContent = on ? 'Вимкнути' : 'Увімкнути';
  $('power').setAttribute('aria-pressed', on);
  for (const name of ['mode', 'fanSpeed']) {
    for (const b of $(name).children) {
      b.setAttribute('aria-pressed', String(s?.[name]) === b.dataset.value);
      b.disabled = !canSend;
    }
  }
  $('power').disabled = $('refresh').disabled = $('target').disabled = !canSend;

  $('now').hidden = !t;
  if (t) {
    $('now').style.left = `${percent(t.temperature)}%`;
    $('now-value').textContent = degrees(t.temperature);
  }
  $('humidity').textContent = t ? `${Math.round(t.humidity)} %` : 'немає';
  $('watts').textContent = t ? `${t.powerW} Вт` : 'немає';
  if (s && !dragging) {
    $('target').value = s.targetTemp;
    renderTarget(s.targetTemp);
  }
}

function renderTarget(value) {
  const want = percent(value);
  $('want').style.left = `${want}%`;
  $('want-value').textContent = `${value}°`;
  const now = percent(device()?.telemetry?.temperature ?? value);
  $('gap').style.left = `${Math.min(now, want)}%`;
  $('gap').style.width = `${Math.abs(now - want)}%`;
}

function statusText(live, s) {
  if (!live) return "Немає зв'язку з кондиціонером";
  if (!s.power) return 'Вимкнено';
  if (s.mode === 'fan') return 'Працює лише вентилятор';
  if (!s.compressor) return `Підтримує ${s.targetTemp}°`;
  return s.mode === 'cool' ? `Охолоджує до ${s.targetTemp}°` : `Нагріває до ${s.targetTemp}°`;
}

function renderEvents() {
  $('events').replaceChildren(...store.events.map((ev) => {
    const li = document.createElement('li');
    const time = document.createElement('time');
    time.textContent = new Date(ev.ts).toLocaleString('uk-UA', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    const text = document.createElement('span');
    text.textContent = ev.message;
    if (ev.level === 'error') text.className = 'bad';
    li.append(time, text);
    return li;
  }));
  if (!store.events.length) $('events').textContent = 'Поки що подій немає. Тут з\'являться команди та спрацювання автоматики.';
}

// ---------- Статистика ----------
async function loadHistory() {
  const id = store.current, range = store.range;
  if (!id) return;
  try {
    const history = await api(`/devices/${id}/history?range=${range}`);
    if (id !== store.current || range !== store.range) return;
    store.history = history;
    renderHistory();
  } catch { /* про втрату зв'язку вже повідомляє банер */ }
}

$('range').onclick = (e) => {
  if (!e.target.dataset.value) return;
  store.range = e.target.dataset.value;
  for (const b of $('range').children) b.setAttribute('aria-pressed', b === e.target);
  loadHistory();
};

function renderHistory() {
  const h = store.history;
  if (!h) return;
  $('empty').hidden = !!h.stats;
  $('stats-body').hidden = !h.stats;
  if (!h.stats) return;
  const s = h.stats;
  const num = (n) => n.toLocaleString('uk-UA');
  const figures = {
    'Середня температура': `${num(s.avgTemp)} °C`,
    'Найнижча й найвища': `${num(s.minTemp)}–${num(s.maxTemp)} °C`,
    'Середня вологість': `${s.avgHumidity} %`,
    'Час роботи': s.runMinutes >= 60 ? `${num(Number((s.runMinutes / 60).toFixed(1)))} год` : `${num(s.runMinutes)} хв`,
    'Спожито': `${num(s.energyKwh)} кВт·год`,
  };
  $('figures').replaceChildren(...Object.entries(figures).map(([name, value]) => {
    const div = document.createElement('div');
    const dt = document.createElement('dt'), dd = document.createElement('dd');
    dt.textContent = name;
    dd.textContent = value;
    div.append(dt, dd);
    return div;
  }));
  drawChart($('chart-temp'), h, { field: 'temperature', aim: 'targetTemp', unit: '°C' });
  drawChart($('chart-power'), h, { field: 'powerW', unit: 'Вт', zero: true });
  $('rows').replaceChildren(...h.points.toReversed().map((p) => {
    const tr = document.createElement('tr');
    for (const v of [formatTime(p.t, h.to - h.from), p.temperature, p.targetTemp ?? '', p.humidity, p.powerW]) {
      tr.insertCell().textContent = v;
    }
    return tr;
  }));
}
window.addEventListener('resize', renderHistory);

start().catch(showAuth);
