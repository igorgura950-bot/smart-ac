// Локальний емулятор кондиціонера. Говорить тим самим MQTT-протоколом, що й
// прошивка у wokwi/sketch.ino, але працює без інтернету і сам моделює кімнату.
import mqtt from 'mqtt';
import { mqttUrl, mqttAuth, topics, parseJson } from '../shared/config.js';

const id = process.env.DEVICE_ID || 'ac-1';
const TICK_MS = 2000;
const OUTSIDE = 31;            // °C надворі
const MODES = ['cool', 'heat', 'fan'];

const state = { power: false, mode: 'cool', targetTemp: 22, fanSpeed: 2 };
const room = { temperature: 26.5, humidity: 52 };
let compressor = false;
let lastRequestId = null;

const client = mqtt.connect(mqttUrl, {
  ...mqttAuth,
  clientId: `device-${id}`,
  reconnectPeriod: 2000,
  // Якщо пристрій зникне без попередження, брокер сам повідомить "offline"
  will: { topic: topics.device(id, 'status'), payload: 'offline', retain: true, qos: 1 },
});

client.on('connect', () => {
  console.log(`${id} підключено до ${mqttUrl}`);
  client.subscribe(topics.device(id, 'cmd'));
  client.publish(topics.device(id, 'status'), 'online', { retain: true, qos: 1 });
  publishState();
});
client.on('error', (err) => console.error(err.message));

client.on('message', (_topic, payload) => {
  const msg = parseJson(payload);
  if (!msg) return;
  if (msg.command === 'on') state.power = true;
  if (msg.command === 'off') state.power = false;
  if (msg.command === 'on' || msg.command === 'set') applyParams(msg.params || {});
  lastRequestId = msg.requestId || null;
  console.log(`команда ${msg.command}`, msg.params || '');
  updateCompressor();
  publishTelemetry();   // свіжі дані мають прийти раніше за підтвердження
  publishState();       // підтвердження виконання
});

function applyParams({ targetTemp, mode, fanSpeed }) {
  if (Number.isFinite(targetTemp)) state.targetTemp = Math.min(30, Math.max(16, targetTemp));
  if (MODES.includes(mode)) state.mode = mode;
  if ([1, 2, 3].includes(fanSpeed)) state.fanSpeed = fanSpeed;
}

function publishState() {
  client.publish(topics.device(id, 'state'), JSON.stringify({ ...state, compressor, lastRequestId }), { retain: true });
}

function publishTelemetry() {
  if (!client.connected) return;
  client.publish(topics.device(id, 'telemetry'), JSON.stringify({
    temperature: Number(room.temperature.toFixed(1)),
    humidity: Number(room.humidity.toFixed(1)),
    powerW: powerDraw(),
    power: state.power,
    targetTemp: state.targetTemp,
  }));
}

function powerDraw() {
  if (!state.power) return 2;                          // режим очікування
  return 15 + state.fanSpeed * 15 + (compressor ? 850 : 0);
}

// Термостат з гістерезисом 0.5°, щоб компресор не вмикався щосекунди
function updateCompressor() {
  if (!state.power || state.mode === 'fan') return (compressor = false);
  const excess = state.mode === 'cool'
    ? room.temperature - state.targetTemp
    : state.targetTemp - room.temperature;
  if (excess > 0.5) compressor = true;
  if (excess <= 0) compressor = false;
}

// Спрощена фізика: кімната тягнеться до температури надворі, кондиціонер протидіє.
// Процеси прискорені, щоб зміни було видно за хвилину-дві.
setInterval(() => {
  const before = compressor;
  updateCompressor();
  room.temperature += (OUTSIDE - room.temperature) * 0.006;
  room.humidity += (55 - room.humidity) * 0.01;
  if (compressor) {
    const strength = 0.08 + state.fanSpeed * 0.04;
    room.temperature += state.mode === 'cool' ? -strength : strength;
    if (state.mode === 'cool') room.humidity -= 0.12;
  }
  room.humidity += (Math.random() - 0.5) * 0.2;
  if (before !== compressor) publishState();
  publishTelemetry();
}, TICK_MS);
