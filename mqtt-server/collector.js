// Зберігає дані пристроїв у файли:
//   data/telemetry/<пристрій>/<дата>.jsonl  показники датчиків, один JSON на рядок
//   data/devices.json                       останній відомий стан кожного пристрою
//   data/events.jsonl                       журнал подій (автоматизація, помилки)
import { appendFile, mkdir, rename, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseJson } from '../shared/config.js';

const SAVE_EVERY_MS = 5000; // телеметрія приходить частіше, але для графіків цього досить

export class Collector {
  constructor(dir) {
    this.dir = dir;
    this.lastSaved = new Map();
    this.queue = mkdir(dir, { recursive: true });
    const file = path.join(dir, 'devices.json');
    this.devices = (existsSync(file) && parseJson(readFileSync(file))) || {};
  }

  // Усі записи йдуть по черзі, щоб не пошкодити файл одночасним записом.
  write(job) {
    this.queue = this.queue.then(job).catch((err) => console.error('Помилка запису:', err.message));
  }

  handleDevice(id, kind, payload) {
    if (kind === 'telemetry') return this.saveTelemetry(id, parseJson(payload));
    if (kind === 'state') {
      const state = parseJson(payload);
      if (state) this.updateDevice(id, { state });
    }
    if (kind === 'status') this.updateDevice(id, { online: payload.toString() === 'online' });
  }

  updateDevice(id, patch) {
    this.devices[id] = { ...this.devices[id], ...patch, updatedAt: new Date().toISOString() };
    this.write(async () => {
      const file = path.join(this.dir, 'devices.json');
      await writeFile(`${file}.tmp`, JSON.stringify(this.devices, null, 2));
      await rename(`${file}.tmp`, file);
    });
  }

  saveTelemetry(id, data) {
    if (!data || !Number.isFinite(data.temperature) || !Number.isFinite(data.humidity)) return;
    const now = Date.now();
    if (now - (this.lastSaved.get(id) || 0) < SAVE_EVERY_MS) return;
    this.lastSaved.set(id, now);

    const ts = new Date(now).toISOString();
    const row = {
      ts,
      temperature: data.temperature,
      humidity: data.humidity,
      powerW: Number(data.powerW) || 0,
      power: data.power === true,
      targetTemp: Number(data.targetTemp) || null,
    };
    this.write(async () => {
      const dir = path.join(this.dir, 'telemetry', id);
      await mkdir(dir, { recursive: true });
      await appendFile(path.join(dir, `${ts.slice(0, 10)}.jsonl`), JSON.stringify(row) + '\n');
    });
  }

  saveEvent(event) {
    if (!event) return;
    this.write(() => appendFile(path.join(this.dir, 'events.jsonl'), JSON.stringify(event) + '\n'));
  }
}
