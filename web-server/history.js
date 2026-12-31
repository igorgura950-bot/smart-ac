// Читає файли, які записав збирач MQTT-сервера, і рахує статистику.
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const DAY = 24 * 3600 * 1000;
export const RANGES = { '10m': 10 * 60 * 1000, '1h': 3600 * 1000, '24h': DAY, '7d': 7 * DAY };
const POINTS = 120;       // більше точок на графіку око не розрізнить
const MAX_GAP_MS = 30000; // довша пауза означає, що пристрій був вимкнений від мережі

export async function getHistory(dataDir, id, range) {
  const to = Date.now();
  const from = to - RANGES[range];
  const rows = await readRows(path.join(dataDir, 'telemetry', id), from, to);
  return { from, to, stats: getStats(rows), points: downsample(rows, from, RANGES[range]) };
}

async function readRows(dir, from, to) {
  const rows = [];
  const firstDay = Math.floor(from / DAY) * DAY;
  for (let day = firstDay; day <= to; day += DAY) {
    const file = path.join(dir, `${new Date(day).toISOString().slice(0, 10)}.jsonl`);
    const text = await readFile(file, 'utf8').catch((err) => {
      if (err.code === 'ENOENT') return '';
      throw err;
    });
    for (const line of text.split('\n')) {
      if (!line) continue;
      try {
        const row = JSON.parse(line);
        row.t = Date.parse(row.ts);
        if (row.t >= from && row.t <= to) rows.push(row);
      } catch { /* рядок обірвався під час вимкнення сервера */ }
    }
  }
  return rows;
}

function getStats(rows) {
  if (!rows.length) return null;
  let min = Infinity, max = -Infinity, sumT = 0, sumH = 0, runMs = 0, wattMs = 0;
  rows.forEach((row, i) => {
    min = Math.min(min, row.temperature);
    max = Math.max(max, row.temperature);
    sumT += row.temperature;
    sumH += row.humidity;
    const gap = i ? row.t - rows[i - 1].t : 0;
    if (gap > 0 && gap <= MAX_GAP_MS) {
      wattMs += rows[i - 1].powerW * gap;
      if (rows[i - 1].power) runMs += gap;
    }
  });
  return {
    minTemp: min,
    maxTemp: max,
    avgTemp: round(sumT / rows.length, 1),
    avgHumidity: round(sumH / rows.length, 0),
    runMinutes: round(runMs / 60000, 1),
    energyKwh: round(wattMs / 3.6e9, 3), // Вт·мс -> кВт·год
  };
}

function downsample(rows, from, length) {
  const size = length / POINTS;
  const buckets = new Map();
  for (const row of rows) {
    const key = Math.floor((row.t - from) / size);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(row);
  }
  return [...buckets.values()].map((group) => {
    const last = group.at(-1);
    const avg = (field) => group.reduce((sum, r) => sum + r[field], 0) / group.length;
    return {
      t: last.t,
      temperature: round(avg('temperature'), 1),
      humidity: round(avg('humidity'), 0),
      powerW: round(avg('powerW'), 0),
      targetTemp: last.power ? last.targetTemp : null,
    };
  });
}

const round = (n, digits) => Number(n.toFixed(digits));
