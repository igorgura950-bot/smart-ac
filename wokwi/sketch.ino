// Розумний кондиціонер на ESP32 (емуляція у https://wokwi.com)
// DHT22 вимірює кімнату, LCD показує стан, світлодіоди: живлення, холод, тепло.
// Кнопка вмикає та вимикає кондиціонер вручну.
#include <WiFi.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>
#include <DHTesp.h>
#include <LiquidCrystal_I2C.h>

// ---------- Налаштування ----------
const char* WIFI_SSID = "Wokwi-GUEST";
const char* WIFI_PASS = "";
const char* MQTT_HOST = "broker.hivemq.com";   // для реальної плати: IP вашого ПК або Raspberry Pi
const int   MQTT_PORT = 1883;
const char* MQTT_USER = "";
const char* MQTT_PASS = "";
// Публічний брокер спільний для всіх, тому префікс має бути унікальним
// і збігатися з BRIDGE_PREFIX у .env. Для локального брокера: "smart-ac".
const String TOPIC_PREFIX = "smart-ac-caa2af47bc";
const String DEVICE_ID = "ac-wokwi";

const int PIN_DHT = 15, PIN_BUTTON = 4;
const int PIN_LED_POWER = 25, PIN_LED_COOL = 26, PIN_LED_HEAT = 27;
const unsigned long TELEMETRY_MS = 3000;

// ---------- Стан ----------
bool power = false;
bool compressor = false;
String mode = "cool";          // cool | heat | fan
float targetTemp = 22;
int fanSpeed = 2;              // 1..3
float temperature = 25, humidity = 50;
String lastRequestId = "";

WiFiClient wifi;
PubSubClient mqtt(wifi);
DHTesp dht;
LiquidCrystal_I2C lcd(0x27, 16, 2);

String topic(const char* kind) {
  return TOPIC_PREFIX + "/devices/" + DEVICE_ID + "/" + kind;
}

// ---------- Логіка кондиціонера ----------
void updateOutputs() {
  if (!power || mode == "fan") {
    compressor = false;
  } else {
    float excess = mode == "cool" ? temperature - targetTemp : targetTemp - temperature;
    if (excess > 0.5) compressor = true;   // гістерезис, щоб компресор не смикався
    if (excess <= 0) compressor = false;
  }
  digitalWrite(PIN_LED_POWER, power);
  digitalWrite(PIN_LED_COOL, compressor && mode == "cool");
  digitalWrite(PIN_LED_HEAT, compressor && mode == "heat");

  char line[17];
  snprintf(line, sizeof(line), "Room %4.1fC %3.0f%%", temperature, humidity);
  lcd.setCursor(0, 0);
  lcd.print(line);
  if (power) snprintf(line, sizeof(line), "%-4s %2.0fC fan %d  ", mode.c_str(), targetTemp, fanSpeed);
  else       snprintf(line, sizeof(line), "%-16s", "OFF");
  lcd.setCursor(0, 1);
  lcd.print(line);
}

int powerDraw() {
  if (!power) return 2;
  return 15 + fanSpeed * 15 + (compressor ? 850 : 0);
}

// ---------- MQTT ----------
void publishJson(const char* kind, JsonDocument& doc, bool retain) {
  char buffer[384];
  serializeJson(doc, buffer, sizeof(buffer));
  mqtt.publish(topic(kind).c_str(), buffer, retain);
}

void publishState() {
  JsonDocument doc;
  doc["power"] = power;
  doc["mode"] = mode;
  doc["targetTemp"] = targetTemp;
  doc["fanSpeed"] = fanSpeed;
  doc["compressor"] = compressor;
  doc["lastRequestId"] = lastRequestId;
  publishJson("state", doc, true);
}

void publishTelemetry() {
  JsonDocument doc;
  doc["temperature"] = roundf(temperature * 10) / 10;
  doc["humidity"] = roundf(humidity * 10) / 10;
  doc["powerW"] = powerDraw();
  doc["power"] = power;
  doc["targetTemp"] = targetTemp;
  publishJson("telemetry", doc, false);
}

void readSensor() {
  TempAndHumidity data = dht.getTempAndHumidity();
  if (dht.getStatus() != DHTesp::ERROR_NONE) return;
  temperature = data.temperature;
  humidity = data.humidity;
}

void applyParams(JsonObjectConst params) {
  if (params["targetTemp"].is<float>()) targetTemp = constrain(params["targetTemp"].as<float>(), 16.0f, 30.0f);
  if (params["mode"].is<const char*>()) {
    String m = params["mode"].as<String>();
    if (m == "cool" || m == "heat" || m == "fan") mode = m;
  }
  if (params["fanSpeed"].is<int>()) fanSpeed = constrain(params["fanSpeed"].as<int>(), 1, 3);
}

void onCommand(char*, byte* payload, unsigned int length) {
  JsonDocument doc;
  if (deserializeJson(doc, payload, length)) return;   // не JSON
  String command = doc["command"] | "";
  Serial.println("Команда: " + command);

  if (command == "on") power = true;
  if (command == "off") power = false;
  if (command == "on" || command == "set") applyParams(doc["params"]);
  if (command == "get") readSensor();
  lastRequestId = doc["requestId"] | "";

  updateOutputs();
  publishTelemetry();   // свіжі дані мають прийти раніше за підтвердження
  publishState();       // підтвердження виконання
}

void connectMqtt() {
  static unsigned long lastTry = 0;
  if (mqtt.connected() || (lastTry && millis() - lastTry < 3000)) return;
  lastTry = millis();
  String clientId = TOPIC_PREFIX + "-" + DEVICE_ID;
  String status = topic("status");
  // Останній заповіт: якщо плата зникне, брокер сам опублікує "offline"
  if (mqtt.connect(clientId.c_str(), MQTT_USER, MQTT_PASS, status.c_str(), 1, true, "offline")) {
    Serial.println("MQTT підключено");
    mqtt.subscribe(topic("cmd").c_str());
    mqtt.publish(status.c_str(), "online", true);
    publishState();
  } else {
    Serial.printf("MQTT помилка %d\n", mqtt.state());
  }
}

void checkButton() {
  static bool last = HIGH;
  static unsigned long changedAt = 0;
  bool now = digitalRead(PIN_BUTTON);
  if (now == last || millis() - changedAt < 50) return;
  changedAt = millis();
  last = now;
  if (now == LOW) {
    power = !power;
    updateOutputs();
    publishState();
  }
}

// ---------- Старт і цикл ----------
void setup() {
  Serial.begin(115200);
  pinMode(PIN_BUTTON, INPUT_PULLUP);
  pinMode(PIN_LED_POWER, OUTPUT);
  pinMode(PIN_LED_COOL, OUTPUT);
  pinMode(PIN_LED_HEAT, OUTPUT);
  dht.setup(PIN_DHT, DHTesp::DHT22);
  lcd.init();
  lcd.backlight();
  lcd.print("WiFi...");

  WiFi.begin(WIFI_SSID, WIFI_PASS);
  while (WiFi.status() != WL_CONNECTED) delay(250);
  Serial.println("WiFi підключено");
  lcd.clear();

  mqtt.setServer(MQTT_HOST, MQTT_PORT);
  mqtt.setBufferSize(512);   // стандартних 256 байтів замало для наших JSON
  mqtt.setCallback(onCommand);
}

void loop() {
  connectMqtt();
  mqtt.loop();
  checkButton();

  static unsigned long lastSent = 0;
  if (millis() - lastSent >= TELEMETRY_MS) {
    lastSent = millis();
    bool before = compressor;
    readSensor();
    updateOutputs();
    if (compressor != before) publishState();
    publishTelemetry();
  }
  delay(10);
}
