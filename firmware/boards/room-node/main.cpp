#include <Arduino.h>
#include <Device.h>
#include <ESP32Servo.h>
#include <LiquidCrystal_I2C.h>
#include <Wire.h>

#ifndef HAS_DOOR_SENSOR
#define HAS_DOOR_SENSOR 0
#endif

namespace {

constexpr uint8_t kPirPin = 27;
constexpr uint8_t kEntryPin = 32;
constexpr uint8_t kExitPin = 33;
constexpr uint8_t kDoorPin = 25;
constexpr uint8_t kAcFailurePin = 26;
constexpr uint8_t kApproachTrig = 5;
constexpr uint8_t kApproachEcho = 18;
constexpr uint8_t kBlindsPin = 13;
constexpr uint8_t kClimatePin = 14;

constexpr int kBlindsOpenDeg = 0;
constexpr int kBlindsClosedDeg = 90;
constexpr float kApproachNearCm = 100;
constexpr float kApproachFarCm = 130;
constexpr float kNoEchoCm = 400;
constexpr uint32_t kApproachMs = 200;
constexpr uint32_t kSwitchSettleMs = 200;
constexpr uint32_t kUrgentGapMs = 300;
constexpr uint32_t kDisplayCapacity = 3;

constexpr uint32_t kDefaultIntervalS = 5;
constexpr uint32_t kDebounceMs = 40;
constexpr uint32_t kLcdMs = 500;
constexpr uint32_t kMaxVisitors = 1000;

struct Button {
  uint8_t pin;
  bool down;
  uint32_t changedMs;

  bool pressed() {
    const bool now = digitalRead(pin) == LOW;
    if (now == down || millis() - changedMs < kDebounceMs) return false;
    down = now;
    changedMs = millis();
    return now;
  }
};

museum::Link network(deviceConfig());
LiquidCrystal_I2C lcd(0x27, 16, 2);
Servo blinds;

Button entry{kEntryPin, false, 0};
Button exitBeam{kExitPin, false, 0};
uint32_t entries = 0;
uint32_t exits = 0;
bool motionSeen = false;
bool doorOpen = false;
uint32_t intervalMs = kDefaultIntervalS * 1000;
uint32_t lastTelemetryMs = 0;
uint32_t lastLcdMs = 0;
bool lcdDirty = true;
bool reportNow = false;
bool blindsClosed = false;
bool climateOn = false;
bool acFailed = false;
bool approaching = false;
uint32_t lastApproachMs = 0;
uint32_t acChangedMs = 0;

void changed() {
  lcdDirty = true;
  reportNow = true;
}

bool setAssist(const char* mode, bool on) {
  if (strcmp(mode, "blinds") == 0) {
    blindsClosed = on;
    blinds.write(on ? kBlindsClosedDeg : kBlindsOpenDeg);
  } else if (strcmp(mode, "climate") == 0) {
    climateOn = on;
    digitalWrite(kClimatePin, on ? HIGH : LOW);
  } else {
    return false;
  }
  Serial.printf("[room] %s -> %s\r\n", mode, on ? "on" : "off");
  changed();
  return true;
}

void readAcFailure() {
  const bool failed = digitalRead(kAcFailurePin) == HIGH;
  if (failed == acFailed || millis() - acChangedMs < kSwitchSettleMs) return;
  acFailed = failed;
  acChangedMs = millis();
  changed();
}

void readApproach() {
  if (millis() - lastApproachMs < kApproachMs) return;
  lastApproachMs = millis();
  digitalWrite(kApproachTrig, HIGH);
  delayMicroseconds(10);
  digitalWrite(kApproachTrig, LOW);
  const unsigned long echoUs = pulseIn(kApproachEcho, HIGH, 25000);
  const float cm = echoUs == 0 ? kNoEchoCm : echoUs / 58.0f;
  const bool near = approaching ? cm < kApproachFarCm : cm < kApproachNearCm;
  if (near == approaching) return;
  approaching = near;
  Serial.printf("[room] someone %s\r\n", near ? "is approaching" : "moved away");
  changed();
}

uint32_t visitors() { return entries > exits ? min(entries - exits, kMaxVisitors) : 0; }

void sendEvent(JsonDocument& doc) {
  doc["ts"] = network.nowMs();
  network.publish("event", doc);
}

void handleCommand(const char* commandId, JsonObjectConst command) {
  const char* action = command["action"] | "";

  if (strcmp(action, "set-assist") == 0) {
    if (setAssist(command["mode"] | "", command["on"] | false)) network.ack(commandId, "done");
    else network.ack(commandId, "rejected", "unknown equipment");
    return;
  }

  if (strcmp(action, "set-interval") == 0) {
    const uint32_t seconds = command["seconds"] | 0;
    if (seconds < 1 || seconds > 3600) {
      network.ack(commandId, "rejected", "seconds must be 1 to 3600");
      return;
    }
    intervalMs = seconds * 1000;
    network.ack(commandId, "done");
  } else if (strcmp(action, "reset-counter") == 0) {
    entries = 0;
    exits = 0;
    lcdDirty = true;
    JsonDocument event;
    event["type"] = "counter-reset";
    sendEvent(event);
    network.ack(commandId, "done");
  } else if (strcmp(action, "ping") == 0) {
    network.ack(commandId, "done");
  } else {
    network.ack(commandId, "rejected", "unknown action");
  }
}

void readSensors() {
  if (entry.pressed()) {
    ++entries;
    changed();
  }
  if (exitBeam.pressed()) {
    ++exits;
    changed();
  }
  if (digitalRead(kPirPin) == HIGH) motionSeen = true;

#if HAS_DOOR_SENSOR
  const bool open = digitalRead(kDoorPin) == HIGH;
  if (open != doorOpen) {
    doorOpen = open;
    changed();
    JsonDocument event;
    event["type"] = "door";
    event["open"] = open;
    sendEvent(event);
  }
#endif
}

void publishTelemetry() {
  const uint32_t waited = millis() - lastTelemetryMs;
  const bool due = waited >= intervalMs || (reportNow && waited >= kUrgentGapMs);
  if (!due || !network.online() || !network.clockReady()) return;
  lastTelemetryMs = millis();
  reportNow = false;
  JsonDocument doc;
  doc["seq"] = network.nextSeq();
  doc["ts"] = network.nowMs();
  doc["visitors"] = visitors();
  doc["entries"] = entries;
  doc["exits"] = exits;
  doc["motion"] = motionSeen || digitalRead(kPirPin) == HIGH;
#if HAS_DOOR_SENSOR
  doc["doorOpen"] = doorOpen;
#else
  doc["doorOpen"] = nullptr;
#endif
  motionSeen = false;
  doc["approaching"] = approaching;
  doc["hvacFault"] = acFailed;
  doc["assist"]["climate"] = climateOn;
  doc["assist"]["blinds"] = blindsClosed;
  network.publish("telemetry", doc);
}

void drawLcd() {
  if (!lcdDirty || millis() - lastLcdMs < kLcdMs) return;
  lastLcdMs = millis();
  lcdDirty = false;
  lcd.clear();
  lcd.setCursor(0, 0);
  lcd.printf("Inside: %lu/%lu%s", static_cast<unsigned long>(visitors()),
             static_cast<unsigned long>(kDisplayCapacity),
             visitors() >= kDisplayCapacity ? " FULL" : "");
  lcd.setCursor(0, 1);
  lcd.printf("AC:%s B:%s C:%s", acFailed ? "NO" : "OK", blindsClosed ? "DN" : "UP",
             climateOn ? "ON" : "--");
}

}

void setup() {
  Serial.begin(115200);
  pinMode(kPirPin, INPUT);
  pinMode(kEntryPin, INPUT_PULLUP);
  pinMode(kExitPin, INPUT_PULLUP);
#if HAS_DOOR_SENSOR
  pinMode(kDoorPin, INPUT_PULLUP);
  doorOpen = digitalRead(kDoorPin) == HIGH;
#endif

  pinMode(kAcFailurePin, INPUT_PULLUP);
  pinMode(kApproachTrig, OUTPUT);
  pinMode(kApproachEcho, INPUT);
  pinMode(kClimatePin, OUTPUT);
  digitalWrite(kClimatePin, LOW);
  blinds.attach(kBlindsPin);
  blinds.write(kBlindsOpenDeg);
  acFailed = digitalRead(kAcFailurePin) == HIGH;

  Wire.begin();
  lcd.init();
  lcd.backlight();
  Serial.printf("[room] %s in %s\r\n", DEVICE_ID, ROOM_NAME);

  network.onCommand(handleCommand);
  network.begin();
}

void loop() {
  network.loop();
  readSensors();
  readAcFailure();
  readApproach();
  publishTelemetry();
  drawLcd();
}
