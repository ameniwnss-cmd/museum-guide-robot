#include <Arduino.h>
#include <Device.h>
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

uint32_t visitors() { return entries > exits ? min(entries - exits, kMaxVisitors) : 0; }

void sendEvent(JsonDocument& doc) {
  doc["ts"] = network.nowMs();
  network.publish("event", doc);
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
    lcdDirty = true;
  }
  if (exitBeam.pressed()) {
    ++exits;
    lcdDirty = true;
  }
  if (digitalRead(kPirPin) == HIGH) motionSeen = true;

#if HAS_DOOR_SENSOR
  const bool open = digitalRead(kDoorPin) == HIGH;
  if (open != doorOpen) {
    doorOpen = open;
    lcdDirty = true;
    JsonDocument event;
    event["type"] = "door";
    event["open"] = open;
    sendEvent(event);
  }
#endif
}

void publishTelemetry() {
  if (millis() - lastTelemetryMs < intervalMs || !network.online() || !network.clockReady()) return;
  lastTelemetryMs = millis();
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
  network.publish("telemetry", doc);
}

void drawLcd() {
  if (!lcdDirty || millis() - lastLcdMs < kLcdMs) return;
  lastLcdMs = millis();
  lcdDirty = false;
  lcd.clear();
  lcd.setCursor(0, 0);
  lcd.print(ROOM_NAME);
#if HAS_DOOR_SENSOR
  lcd.setCursor(12, 0);
  lcd.print(doorOpen ? "OPEN" : "    ");
#endif
  lcd.setCursor(0, 1);
  lcd.printf("Visitors: %lu", static_cast<unsigned long>(visitors()));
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
  publishTelemetry();
  drawLcd();
}
