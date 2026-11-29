#include <Adafruit_MPU6050.h>
#include <Arduino.h>
#include <Chime.h>
#include <DHTesp.h>
#include <Device.h>
#include <Wire.h>

namespace {

constexpr uint8_t kDhtPin = 16;
constexpr uint8_t kLightPin = 34;
constexpr uint8_t kAlarmLed = 17;
constexpr uint8_t kBuzzer = 4;

constexpr uint32_t kClimateMs = 2000;
constexpr uint32_t kImuMs = 20;
constexpr uint32_t kAlarmRepeatMs = 600;
constexpr uint32_t kDefaultIntervalS = 5;
constexpr float kVibrationAlarmG = 0.5f;

constexpr float kAdcMax = 4095.0f;
constexpr float kSeriesOhms = 10000.0f;
constexpr float kGamma = 0.7f;
constexpr float kRl10 = 50.0f;
constexpr float kMaxLux = 100000.0f;

museum::Link network(deviceConfig());
museum::Chime chime(kBuzzer);
DHTesp dht;
Adafruit_MPU6050 imu;

bool imuReady = false;
bool alarmActive = false;
float temperatureC = NAN;
float humidityPct = NAN;
float peakVibrationG = 0;
uint32_t intervalMs = kDefaultIntervalS * 1000;
uint32_t lastTelemetryMs = 0;
uint32_t lastClimateMs = 0;
uint32_t lastImuMs = 0;
uint32_t lastAlarmSoundMs = 0;

float readLux() {
  const float ratio = analogRead(kLightPin) / kAdcMax;
  if (ratio <= 0.0f) return kMaxLux;
  if (ratio >= 1.0f) return 0.0f;
  const float resistance = kSeriesOhms * ratio / (1.0f - ratio);
  const float lux = powf(kRl10 * 1e3f * powf(10.0f, kGamma) / resistance, 1.0f / kGamma);
  return constrain(lux, 0.0f, kMaxLux);
}

void sendEvent(JsonDocument& doc) {
  doc["ts"] = network.nowMs();
  network.publish("event", doc);
}

void raiseAlarm(float peakG) {
  if (alarmActive) return;
  alarmActive = true;
  digitalWrite(kAlarmLed, HIGH);
  JsonDocument event;
  event["type"] = "vibration-alarm";
  event["peakG"] = roundf(peakG * 100) / 100;
  sendEvent(event);
  Serial.printf("[artwork] vibration alarm %.2fg\r\n", peakG);
}

void silenceAlarm() {
  alarmActive = false;
  digitalWrite(kAlarmLed, LOW);
  chime.stop();
  JsonDocument event;
  event["type"] = "alarm-silenced";
  sendEvent(event);
}

void handleCommand(const char* commandId, JsonObjectConst command) {
  const char* action = command["action"] | "";

  if (strcmp(action, "set-interval") == 0) {
    const uint32_t seconds = command["seconds"] | 0;
    if (seconds < 1 || seconds > 3600) {
      network.ack(commandId, "rejected", "seconds must be 1 to 3600");
      return;
    }
    intervalMs = seconds * 1000;
    network.ack(commandId, "done");
  } else if (strcmp(action, "silence-alarm") == 0) {
    if (!alarmActive) {
      network.ack(commandId, "rejected", "no active alarm");
      return;
    }
    silenceAlarm();
    network.ack(commandId, "done");
  } else if (strcmp(action, "ping") == 0) {
    network.ack(commandId, "done");
  } else {
    network.ack(commandId, "rejected", "unknown action");
  }
}

void readClimate() {
  if (millis() - lastClimateMs < kClimateMs) return;
  lastClimateMs = millis();
  const TempAndHumidity reading = dht.getTempAndHumidity();
  if (dht.getStatus() != DHTesp::ERROR_NONE) return;
  temperatureC = reading.temperature;
  humidityPct = reading.humidity;
}

void readVibration() {
  if (!imuReady || millis() - lastImuMs < kImuMs) return;
  lastImuMs = millis();
  sensors_event_t accel, gyro, temp;
  imu.getEvent(&accel, &gyro, &temp);
  const float g = sqrtf(accel.acceleration.x * accel.acceleration.x +
                        accel.acceleration.y * accel.acceleration.y +
                        accel.acceleration.z * accel.acceleration.z) /
                  SENSORS_GRAVITY_STANDARD;
  const float shake = min(fabsf(g - 1.0f), 16.0f);
  peakVibrationG = max(peakVibrationG, shake);
  if (shake >= kVibrationAlarmG) raiseAlarm(shake);
}

void soundAlarm() {
  if (!alarmActive || chime.playing() || millis() - lastAlarmSoundMs < kAlarmRepeatMs) return;
  lastAlarmSoundMs = millis();
  chime.play("alarm");
}

void publishTelemetry() {
  if (millis() - lastTelemetryMs < intervalMs || !network.online() || !network.clockReady()) return;
  if (isnan(temperatureC) || isnan(humidityPct)) return;
  lastTelemetryMs = millis();
  JsonDocument doc;
  doc["seq"] = network.nextSeq();
  doc["ts"] = network.nowMs();
  doc["temperatureC"] = roundf(temperatureC * 10) / 10;
  doc["humidityPct"] = roundf(humidityPct * 10) / 10;
  doc["lux"] = roundf(readLux());
  doc["vibrationG"] = roundf(peakVibrationG * 1000) / 1000;
  peakVibrationG = 0;
  network.publish("telemetry", doc);
}

}

void setup() {
  Serial.begin(115200);
  pinMode(kAlarmLed, OUTPUT);
  dht.setup(kDhtPin, DHTesp::DHT22);
  Wire.begin();
  imuReady = imu.begin();
  chime.begin();
  Serial.printf("[artwork] %s imu:%d\r\n", DEVICE_ID, imuReady);

  network.onCommand(handleCommand);
  network.begin();
}

void loop() {
  network.loop();
  readClimate();
  readVibration();
  soundAlarm();
  publishTelemetry();
  chime.update();
}
