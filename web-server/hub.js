// Зв'язок вебсервера з MQTT: тримає в пам'яті поточний стан пристроїв,
// надсилає запити через Node-RED і чекає на підтвердження від пристрою.
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import mqtt from 'mqtt';
import { config, mqttUrl, mqttAuth, topics, parseDeviceTopic, parseJson, PREFIX } from '../shared/config.js';

const REPLY_TIMEOUT_MS = 6000;

export class Hub extends EventEmitter {
  constructor() {
    super();
    this.devices = {};
    this.events = [];
    this.services = { mqtt: false, nodeRed: false };
    this.pending = new Map(); // requestId -> { resolve, timer, deviceId }

    this.automationFile = path.join(config.dataDir, 'automation.json');
    this.automation = existsSync(this.automationFile)
      ? JSON.parse(readFileSync(this.automationFile, 'utf8')) : {};
    this.loadSaved();

    this.client = mqtt.connect(mqttUrl, { ...mqttAuth, clientId: 'web-server', reconnectPeriod: 2000 });
    this.client.on('connect', () => {
      this.client.subscribe([`${PREFIX}/devices/+/+`, topics.events, topics.nodeRedStatus]);
      for (const [id, rule] of Object.entries(this.automation)) this.publishRule(id, rule);
      this.setService('mqtt', true);
    });
    this.client.on('close', () => {
      this.setService('nodeRed', false);
      this.setService('mqtt', false);
    });
    this.client.on('error', (err) => console.error('MQTT:', err.message));
    this.client.on('message', (topic, payload) => this.onMessage(topic, payload));
  }

  // Після перезапуску показуємо відомі пристрої та останні події з файлів
  loadSaved() {
    const devices = path.join(config.dataDir, 'devices.json');
    const saved = (existsSync(devices) && parseJson(readFileSync(devices))) || {};
    for (const [id, d] of Object.entries(saved)) {
      this.devices[id] = { id, online: false, state: d.state || null, telemetry: null };
    }
    const events = path.join(config.dataDir, 'events.jsonl');
    if (existsSync(events)) {
      this.events = readFileSync(events, 'utf8').split('\n').filter(Boolean).slice(-30)
        .map(parseJson).filter(Boolean).reverse();
    }
  }

  onMessage(topic, payload) {
    if (topic === topics.nodeRedStatus) return this.setService('nodeRed', payload.toString() === 'online');
    if (topic === topics.events) return this.onEvent(parseJson(payload));
    const parsed = parseDeviceTopic(topic);
    if (!parsed || parsed.kind === 'cmd') return;

    const device = (this.devices[parsed.id] ??= { id: parsed.id, online: false, state: null, telemetry: null });
    if (parsed.kind === 'status') device.online = payload.toString() === 'online';
    if (parsed.kind === 'state') device.state = parseJson(payload) ?? device.state;
    if (parsed.kind === 'telemetry') device.telemetry = parseJson(payload) ?? device.telemetry;
    this.emit('update', { type: 'device', device: this.view(parsed.id) });

    const requestId = parsed.kind === 'state' && device.state?.lastRequestId;
    if (requestId && this.pending.get(requestId)?.deviceId === parsed.id) {
      this.finish(requestId, { ok: true, device: this.view(parsed.id) });
    }
  }

  onEvent(event) {
    if (!event || typeof event.message !== 'string') return;
    this.events = [event, ...this.events].slice(0, 30);
    this.emit('update', { type: 'event', event });
    if (event.level === 'error' && event.requestId) {
      this.finish(event.requestId, { ok: false, status: 400, error: event.message });
    }
  }

  setService(name, up) {
    if (this.services[name] === up) return;
    this.services[name] = up;
    this.emit('update', { type: 'services', services: this.services });
  }

  view(id) {
    return { ...this.devices[id], automation: this.automation[id] || { enabled: false, threshold: 27 } };
  }

  snapshot() {
    return {
      type: 'snapshot',
      devices: Object.keys(this.devices).sort().map((id) => this.view(id)),
      events: this.events,
      services: this.services,
    };
  }

  /** Надсилає запит у Node-RED і повертає результат після підтвердження пристрою */
  sendCommand(deviceId, { command, params }, source) {
    const refuse = (error) => Promise.resolve({ ok: false, status: 503, error });
    if (!this.services.mqtt) return refuse('MQTT-сервер не відповідає');
    if (!this.services.nodeRed) return refuse('Node-RED не запущено, команду нема кому передати');
    if (!this.devices[deviceId].online) return refuse('Пристрій не в мережі');

    const requestId = randomUUID();
    return new Promise((resolve) => {
      const timer = setTimeout(
        () => this.finish(requestId, { ok: false, status: 504, error: 'Пристрій не підтвердив команду' }),
        REPLY_TIMEOUT_MS,
      );
      this.pending.set(requestId, { resolve, timer, deviceId });
      this.client.publish(topics.request(deviceId), JSON.stringify({ requestId, command, params, source }));
    });
  }

  finish(requestId, result) {
    const waiting = this.pending.get(requestId);
    if (!waiting) return;
    clearTimeout(waiting.timer);
    this.pending.delete(requestId);
    waiting.resolve(result);
  }

  setAutomation(id, rule) {
    this.automation[id] = rule;
    writeFileSync(this.automationFile, JSON.stringify(this.automation, null, 2));
    this.publishRule(id, rule);
    this.emit('update', { type: 'device', device: this.view(id) });
  }

  publishRule(id, rule) {
    this.client.publish(topics.automation(id), JSON.stringify(rule), { retain: true });
  }
}
