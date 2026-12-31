// MQTT-сервер: брокер + збирач даних, який пише все у файлову систему.
import { createServer } from 'node:net';
import { Aedes } from 'aedes';
import { config, parseDeviceTopic, topics, parseJson } from '../shared/config.js';
import { Collector } from './collector.js';
import { startBridge } from './bridge.js';
import { keepOrder } from './ordered.js';

const { port, bind, user, pass } = config.mqtt;
const isLocal = ['127.0.0.1', 'localhost', '::1'].includes(bind);
if (!isLocal && !(user && pass)) {
  console.error('MQTT_BIND відкриває брокер у мережу: задайте MQTT_USER і MQTT_PASS у .env');
  process.exit(1);
}

const broker = await Aedes.createBroker();
keepOrder(broker);
if (user) {
  broker.authenticate = (client, username, password, done) =>
    done(null, username === user && password?.toString() === pass);
}

const collector = new Collector(config.dataDir);

broker.on('client', (c) => console.log(`підключився ${c.id}`));
broker.on('clientDisconnect', (c) => console.log(`відключився ${c.id}`));
broker.on('publish', (packet) => {
  const device = parseDeviceTopic(packet.topic);
  if (device) collector.handleDevice(device.id, device.kind, packet.payload);
  else if (packet.topic === topics.events) collector.saveEvent(parseJson(packet.payload));
});

const server = createServer(broker.handle);
server.on('error', (err) => {
  console.error(err.code === 'EADDRINUSE' ? `Порт ${port} уже зайнятий` : err.message);
  process.exit(1);
});
server.listen(port, bind, () => {
  console.log(`MQTT-брокер слухає ${bind}:${port}, дані: ${config.dataDir}`);
  if (config.bridge.url) startBridge(broker, config.bridge);
});
