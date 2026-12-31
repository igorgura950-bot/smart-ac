// Спільні налаштування всіх сервісів: змінні середовища та MQTT-топіки.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envFile = path.join(ROOT, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const env = process.env;

export const config = {
  mqtt: {
    host: env.MQTT_HOST || '127.0.0.1',
    port: Number(env.MQTT_PORT || 1883),
    bind: env.MQTT_BIND || '127.0.0.1',
    user: env.MQTT_USER || '',
    pass: env.MQTT_PASS || '',
  },
  web: {
    port: Number(env.WEB_PORT || 3000),
    bind: env.WEB_BIND || '127.0.0.1',
    behindProxy: env.BEHIND_PROXY === 'true', // хостинг приймає HTTPS і передає запит далі
    allowRegistration: env.ALLOW_REGISTRATION !== 'false',
  },
  bridge: { url: env.BRIDGE_URL || '', prefix: env.BRIDGE_PREFIX || '' },
  botApiKey: env.BOT_API_KEY || '',
  dataDir: env.DATA_DIR ? path.resolve(env.DATA_DIR) : path.join(ROOT, 'data'),
};

export const mqttUrl = `mqtt://${config.mqtt.host}:${config.mqtt.port}`;
export const mqttAuth = config.mqtt.user
  ? { username: config.mqtt.user, password: config.mqtt.pass }
  : {};

// Топіки описані в README, розділ «MQTT-топіки».
export const PREFIX = 'smart-ac';
export const topics = {
  request: (id) => `${PREFIX}/requests/${id}`,
  automation: (id) => `${PREFIX}/automation/${id}`,
  events: `${PREFIX}/events`,
  nodeRedStatus: `${PREFIX}/services/node-red`,
  device: (id, kind) => `${PREFIX}/devices/${id}/${kind}`,
};

// id потрапляє в імена файлів, тому дозволені лише безпечні символи.
export const isDeviceId = (id) => /^[a-z0-9-]{1,32}$/.test(id);

/** "smart-ac/devices/ac-1/state" -> { id: "ac-1", kind: "state" }, інакше null */
export function parseDeviceTopic(topic, prefix = PREFIX) {
  if (!topic.startsWith(`${prefix}/devices/`)) return null;
  const [id, kind, extra] = topic.slice(prefix.length + 9).split('/');
  return isDeviceId(id) && kind && extra === undefined ? { id, kind } : null;
}

export function parseJson(payload) {
  try {
    const value = JSON.parse(payload.toString());
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}
