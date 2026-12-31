// Перевірка моста для Wokwi: замість публічного брокера другий локальний.
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { Aedes } from 'aedes';
import mqtt from 'mqtt';
import { startBridge } from '../mqtt-server/bridge.js';
import { keepOrder } from '../mqtt-server/ordered.js';

const [local, remote] = [await Aedes.createBroker(), await Aedes.createBroker()];
keepOrder(local);
keepOrder(remote);
createServer(local.handle).listen(18831, '127.0.0.1');
createServer(remote.handle).listen(18832, '127.0.0.1');
startBridge(local, { url: 'mqtt://127.0.0.1:18832', prefix: 'demo-xyz' });
await once(remote, 'subscribe');

const site = mqtt.connect('mqtt://127.0.0.1:18831');
const esp = mqtt.connect('mqtt://127.0.0.1:18832');
await Promise.all([site.subscribeAsync('smart-ac/#'), esp.subscribeAsync('demo-xyz/devices/ac-wokwi/cmd')]);

const got = [];
site.on('message', (topic, payload) => got.push(`${topic} ${payload}`));
// стан і телеметрія впритул: раніше брокер у цьому випадку губив стан
esp.publish('demo-xyz/devices/ac-wokwi/state', '{"power":true}', { retain: true });
esp.publish('demo-xyz/devices/ac-wokwi/telemetry', '{"temperature":25}');
const command = once(esp, 'message');
site.publish('smart-ac/devices/ac-wokwi/cmd', '{"command":"on"}');
assert.equal((await command)[1].toString(), '{"command":"on"}');
await new Promise((r) => setTimeout(r, 500));
assert.deepEqual(got.sort(), [
  'smart-ac/devices/ac-wokwi/cmd {"command":"on"}',
  'smart-ac/devices/ac-wokwi/state {"power":true}',
  'smart-ac/devices/ac-wokwi/telemetry {"temperature":25}',
]);
console.log('✓ міст переносить дані з Wokwi і команди назад, без зациклення');
process.exit(0);
