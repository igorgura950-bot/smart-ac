// Міст між локальним і публічним брокером.
// Wokwi працює у хмарі й не бачить localhost, тому емульована ESP32 підключається
// до публічного брокера, а міст переносить її повідомлення сюди і команди назад.
import mqtt from 'mqtt';
import { PREFIX, parseDeviceTopic } from '../shared/config.js';

const FROM_DEVICE = ['state', 'telemetry', 'status'];

export function startBridge(broker, { url, prefix }) {
  if (!prefix || prefix === PREFIX) {
    console.error('Міст не запущено: задайте унікальний BRIDGE_PREFIX у .env');
    return;
  }
  const remote = mqtt.connect(url, { reconnectPeriod: 5000 });
  remote.on('connect', () => {
    console.log(`міст підключено до ${url}`);
    remote.subscribe(FROM_DEVICE.map((kind) => `${prefix}/devices/+/${kind}`));
  });
  remote.on('error', (err) => console.error('міст:', err.message));

  // публічний брокер -> локальний: дані пристрою
  remote.on('message', (topic, payload) => {
    const device = parseDeviceTopic(topic, prefix);
    if (!device || !FROM_DEVICE.includes(device.kind) || payload.length > 1024) return;
    broker.publish({
      cmd: 'publish',
      topic: `${PREFIX}/devices/${device.id}/${device.kind}`,
      payload,
      qos: 0,
      retain: device.kind !== 'telemetry',
    }, () => {});
  });

  // локальний брокер -> публічний: лише команди, тому повідомлення не зациклюються
  broker.on('publish', (packet) => {
    const device = parseDeviceTopic(packet.topic);
    if (device?.kind === 'cmd') remote.publish(`${prefix}/devices/${device.id}/cmd`, packet.payload);
  });
}
