// Запуск на хостингу (Render): сайт, MQTT-сервер та емулятор пристрою в одному процесі,
// Node-RED у другому, щоб вкластися в 512 МБ пам'яті. Назовні відкрито лише сайт.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

Object.assign(process.env, {
  WEB_PORT: process.env.PORT || '10000',
  WEB_BIND: '0.0.0.0',
  BEHIND_PROXY: 'true',
  MQTT_HOST: '127.0.0.1',
  MQTT_BIND: '127.0.0.1',
});

await import('./mqtt-server/server.js');
await import('./web-server/server.js');
await import('./device-emulator/emulator.js');
startNodeRed();

function startNodeRed() {
  const args = ['--max-old-space-size=160', 'node_modules/node-red/red.js', '-s', 'node-red/settings.cjs'];
  spawn(process.execPath, args, { cwd: fileURLToPath(new URL('.', import.meta.url)), stdio: 'inherit' }).on('exit', (code) => {
    console.error(`Node-RED зупинився (код ${code}), перезапуск за 5 секунд`);
    setTimeout(startNodeRed, 5000);
  });
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(0));
