// Налаштування Node-RED. Адреса брокера передається у потік через змінні середовища.
const path = require('node:path');
const { existsSync } = require('node:fs');

const envFile = path.join(__dirname, '..', '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);
process.env.MQTT_HOST ||= '127.0.0.1';
process.env.MQTT_PORT ||= '1883';
process.env.MQTT_USER ||= '';
process.env.MQTT_PASS ||= '';

module.exports = {
  userDir: process.env.NODE_RED_DIR || __dirname,
  flowFile: 'flows.json',
  flowFilePretty: true,
  // У flows_cred.json лежать лише назви змінних ${MQTT_USER} і ${MQTT_PASS}, не самі паролі
  credentialSecret: false,
  uiPort: Number(process.env.NODE_RED_PORT || 1880),
  uiHost: '127.0.0.1', // редактор без пароля, тому доступний лише з цього комп'ютера
  telemetry: { enabled: false },
  diagnostics: { enabled: false, ui: false },
  editorTheme: { tours: false, projects: { enabled: false } },
  logging: { console: { level: 'info', metrics: false, audit: false } },
};
