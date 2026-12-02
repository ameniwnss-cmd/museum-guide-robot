#include <Adafruit_GFX.h>
#include <Adafruit_MPU6050.h>
#include <Adafruit_NeoPixel.h>
#include <Adafruit_SSD1306.h>
#include <Arduino.h>
#include <Chime.h>
#include <Device.h>
#include <Wheels.h>
#include <Wire.h>

namespace {

constexpr uint8_t kLeftStep = 25;
constexpr uint8_t kLeftDir = 26;
constexpr uint8_t kRightStep = 27;
constexpr uint8_t kRightDir = 14;
constexpr uint8_t kMotorEnable = 13;
constexpr uint8_t kSonarTrig = 5;
constexpr uint8_t kSonarEcho = 18;
constexpr uint8_t kRingPin = 4;
constexpr uint8_t kBuzzer = 23;
constexpr uint8_t kBattery = 34;
constexpr uint8_t kEmergencyStop = 32;
constexpr uint8_t kRingPixels = 12;

constexpr uint32_t kTelemetryMs = 1000;
constexpr uint32_t kMovingTelemetryMs = 250;
constexpr uint32_t kTurnStepsPerSecond = 400;
constexpr size_t kMaxLegs = 32;
constexpr float kWheelDiameterM = 0.1f;
constexpr float kStepsPerRevolution = 200;
constexpr float kStepsPerMetre = kStepsPerRevolution / (PI * kWheelDiameterM);
constexpr float kDefaultSpeedMps = 1.0f;
constexpr float kMinSpeedMps = 0.3f;
constexpr float kMaxSpeedMps = 2.0f;
constexpr uint32_t kSonarMs = 100;
constexpr uint32_t kImuMs = 20;
constexpr uint32_t kFaceMs = 250;
constexpr uint32_t kRingMs = 50;
constexpr uint32_t kBumpCooldownMs = 2000;
constexpr uint32_t kDebounceMs = 40;

constexpr float kObstacleStopCm = 60;
constexpr float kObstacleClearCm = 75;
constexpr float kObstacleSlowCm = 200;
constexpr float kSlowFactor = 0.4f;
constexpr uint32_t kSimSonarStaleMs = 1000;
constexpr uint32_t kFirstReadingWaitMs = 1500;
constexpr uint32_t kReportBlockedMs = 4000;
constexpr float kMaxRangeCm = 400;
constexpr float kLowBatteryPct = 20;
constexpr float kBatteryRecoveredPct = 25;
constexpr float kBumpG = 1.5;
constexpr int kPresenceRssi = -80;
constexpr const char* kDockRoom = "robot-bay";

enum class State : uint8_t { Idle, Moving, Guiding, Paused, Charging, Fault, EmergencyStop };
enum class Light : uint8_t { Idle, Guiding, Charging, Warning, Fault };
enum class Face : uint8_t { Neutral, Happy, Listening, Thinking, Speaking, Surprised, Sad };

constexpr const char* kStateNames[] = {"idle",   "moving", "guiding",       "paused",
                                       "charging", "fault", "emergency-stop"};
constexpr const char* kLightNames[] = {"idle", "guiding", "charging", "warning", "fault"};
constexpr const char* kFaceNames[] = {"neutral",  "happy",     "listening", "thinking",
                                      "speaking", "surprised", "sad"};

template <typename E, size_t N>
bool parseEnum(const char* value, const char* const (&names)[N], E& out) {
  if (value == nullptr) return false;
  for (size_t i = 0; i < N; ++i) {
    if (strcmp(value, names[i]) == 0) {
      out = static_cast<E>(i);
      return true;
    }
  }
  return false;
}

template <typename E, size_t N>
const char* nameOf(E value, const char* const (&names)[N]) {
  return names[static_cast<size_t>(value)];
}

museum::Link network(deviceConfig());
museum::Chime chime(kBuzzer);
museum::Wheels wheels(kLeftStep, kLeftDir, kRightStep, kRightDir, kMotorEnable);
Adafruit_SSD1306 display(128, 64, &Wire, -1);
Adafruit_MPU6050 imu;
Adafruit_NeoPixel ring(kRingPixels, kRingPin, NEO_GRB + NEO_KHZ800);

State state = State::Idle;
Light light = Light::Idle;
Face face = Face::Neutral;
String target;
String pendingMove;
String room;
float obstacleCm = -1;
float batteryPct = 100;
float speedMps = kDefaultSpeedMps;
String screenMessage;
struct Leg {
  int32_t turnSteps;
  uint32_t driveSteps;
};
Leg legs[kMaxLegs];
size_t legCount = 0;
size_t nextSegment = 0;
bool turning = false;
bool awaitingRoute = false;
float simAheadCm = -1;
float simCmPerStep = 0;
int32_t simAtSteps = 0;
uint32_t simAheadAtMs = 0;
uint32_t routeAtMs = 0;
uint32_t blockedSinceMs = 0;
bool reportedBlock = false;
bool blocked = false;
bool lowBattery = false;
bool displayReady = false;
bool imuReady = false;
bool buttonDown = false;

uint32_t lastTelemetryMs = 0;
uint32_t lastSonarMs = 0;
uint32_t lastImuMs = 0;
uint32_t lastFaceMs = 0;
uint32_t lastRingMs = 0;
uint32_t lastBumpMs = 0;
uint32_t buttonChangedMs = 0;

Light lightFor(State s) {
  switch (s) {
    case State::Charging:
      return Light::Charging;
    case State::Fault:
    case State::EmergencyStop:
      return Light::Fault;
    case State::Moving:
    case State::Guiding:
    case State::Paused:
      return Light::Guiding;
    default:
      return Light::Idle;
  }
}

void setState(State next) {
  if (next == state) return;
  state = next;
  light = lightFor(next);
  Serial.printf("[robot] state -> %s\r\n", nameOf(state, kStateNames));
}

void sendEvent(JsonDocument& doc) {
  doc["ts"] = network.nowMs();
  network.publish("event", doc);
}

void finishMove(const char* status, const char* detail = nullptr) {
  if (pendingMove.length() == 0) return;
  network.ack(pendingMove.c_str(), status, detail);
  pendingMove = "";
}

void clearRoute() {
  awaitingRoute = false;
  legCount = 0;
  nextSegment = 0;
  turning = false;
  blocked = false;
  wheels.plan(1, 1, 0);
}

void publishTelemetry() {
  if (!network.online() || !network.clockReady()) return;
  lastTelemetryMs = millis();
  JsonDocument doc;
  doc["seq"] = network.nextSeq();
  doc["ts"] = network.nowMs();
  doc["state"] = nameOf(state, kStateNames);
  doc["batteryPct"] = roundf(batteryPct * 10) / 10;
  if (obstacleCm < 0) doc["obstacleCm"] = nullptr;
  else doc["obstacleCm"] = roundf(obstacleCm);
  if (room.length() == 0) doc["roomId"] = nullptr;
  else doc["roomId"] = room;
  doc["odometry"]["leftSteps"] = wheels.leftSteps();
  doc["odometry"]["rightSteps"] = wheels.rightSteps();
  doc["speedMps"] = roundf(speedMps * 10) / 10;
  doc["message"] = screenMessage;
  if (awaitingRoute && pendingMove.length() > 0) {
    doc["awaiting"]["commandId"] = pendingMove;
    doc["awaiting"]["target"] = target;
  }
  network.publish("telemetry", doc);
}

void arrive() {
  JsonDocument event;
  event["type"] = "arrived";
  event["target"] = target;
  sendEvent(event);
  finishMove("done");
  setState(target == kDockRoom ? State::Charging : State::Guiding);
  face = Face::Happy;
  chime.play("success");
  publishTelemetry();
}

void startMove(const char* commandId, const char* destination) {
  if (state == State::EmergencyStop) {
    network.ack(commandId, "rejected", "emergency stop engaged");
    return;
  }
  if (state == State::Fault) {
    network.ack(commandId, "rejected", "robot fault");
    return;
  }
  finishMove("failed", "replaced by a newer command");
  clearRoute();
  target = destination;
  pendingMove = commandId;
  awaitingRoute = true;
  network.ack(commandId, "accepted");
  setState(State::Moving);
  publishTelemetry();
}

void handleCommand(const char* commandId, JsonObjectConst command) {
  const char* action = command["action"] | "";

  if (strcmp(action, "move-to") == 0) {
    const char* destination = command["target"];
    if (destination == nullptr) network.ack(commandId, "rejected", "missing target");
    else startMove(commandId, destination);
  } else if (strcmp(action, "dock") == 0) {
    startMove(commandId, kDockRoom);
  } else if (strcmp(action, "stop") == 0) {
    if (state == State::Moving) setState(State::Paused);
    if (state == State::Paused) network.ack(commandId, "done");
    else network.ack(commandId, "rejected", "not moving");
  } else if (strcmp(action, "resume") == 0) {
    if (state != State::Paused) {
      network.ack(commandId, "rejected", "not paused");
    } else {
      setState(State::Moving);
      network.ack(commandId, "done");
    }
  } else if (strcmp(action, "set-expression") == 0) {
    if (parseEnum(command["expression"].as<const char*>(), kFaceNames, face)) network.ack(commandId, "done");
    else network.ack(commandId, "rejected", "unknown expression");
  } else if (strcmp(action, "set-light") == 0) {
    if (parseEnum(command["mode"].as<const char*>(), kLightNames, light)) network.ack(commandId, "done");
    else network.ack(commandId, "rejected", "unknown light mode");
  } else if (strcmp(action, "chime") == 0) {
    if (chime.play(command["pattern"] | "")) network.ack(commandId, "done");
    else network.ack(commandId, "rejected", "unknown pattern");
  } else if (strcmp(action, "show-message") == 0) {
    screenMessage = command["text"] | "";
    network.ack(commandId, "done");
  } else if (strcmp(action, "set-speed") == 0) {
    const float wanted = command["metresPerSecond"] | 0.0f;
    if (wanted < kMinSpeedMps || wanted > kMaxSpeedMps) {
      network.ack(commandId, "rejected", "speed out of range");
    } else {
      speedMps = wanted;
      network.ack(commandId, "done");
    }
  } else {
    network.ack(commandId, "rejected", "unknown action");
  }
}

void handleBeacons(const char*, JsonObjectConst scan) {
  const char* best = nullptr;
  int bestRssi = -1000;
  for (JsonPairConst beacon : scan["rssi"].as<JsonObjectConst>()) {
    const int rssi = beacon.value().as<int>();
    if (rssi > bestRssi) {
      bestRssi = rssi;
      best = beacon.key().c_str();
    }
  }
  if (best == nullptr || bestRssi < kPresenceRssi) return;
  room = best;
}

void handleRoute(const char*, JsonObjectConst route) {
  if (!awaitingRoute || pendingMove != (route["commandId"] | "")) return;
  legCount = 0;
  for (JsonArrayConst leg : route["legs"].as<JsonArrayConst>()) {
    if (legCount == kMaxLegs) break;
    legs[legCount++] = {leg[0] | 0, leg[1] | 0u};
  }
  nextSegment = 0;
  routeAtMs = millis();
  awaitingRoute = false;
}

void handleSonar(const char*, JsonObjectConst sonar) {
  simAheadCm = sonar["aheadCm"] | -1.0f;
  simAtSteps = sonar["atSteps"] | 0;
  simCmPerStep = sonar["cmPerStep"] | 0.0f;
  simAheadAtMs = millis();
}

void toggleEmergencyStop() {
  const bool engage = state != State::EmergencyStop;
  JsonDocument event;
  event["type"] = "emergency-stop";
  event["engaged"] = engage;
  sendEvent(event);

  if (engage) {
    clearRoute();
    finishMove("failed", "emergency stop engaged");
    setState(State::EmergencyStop);
    face = Face::Surprised;
    chime.play("warning");
  } else {
    target = "";
    setState(State::Idle);
    face = Face::Neutral;
  }
}

void readEmergencyStop() {
  const bool down = digitalRead(kEmergencyStop) == LOW;
  if (down == buttonDown || millis() - buttonChangedMs < kDebounceMs) return;
  buttonDown = down;
  buttonChangedMs = millis();
  if (down) toggleEmergencyStop();
}

bool planNextSegment() {
  while (nextSegment < legCount * 2) {
    const Leg& leg = legs[nextSegment / 2];
    turning = nextSegment % 2 == 0;
    ++nextSegment;
    if (turning && leg.turnSteps != 0) {
      const int8_t side = leg.turnSteps > 0 ? 1 : -1;
      wheels.plan(side, -side, abs(leg.turnSteps));
      return true;
    }
    if (!turning && leg.driveSteps != 0) {
      wheels.plan(1, 1, leg.driveSteps);
      lastSonarMs = millis() - kSonarMs;
      return true;
    }
  }
  return false;
}

void driveWheels() {
  if (state != State::Moving || awaitingRoute) {
    wheels.halt();
    return;
  }
  if (wheels.done()) {
    wheels.halt();
    publishTelemetry();
    if (!planNextSegment()) {
      arrive();
      return;
    }
  }
  const bool noReadingYet =
      simAheadAtMs <= routeAtMs && millis() - routeAtMs < kFirstReadingWaitMs;
  if (turning) {
    wheels.drive(kTurnStepsPerSecond);
  } else if (blocked || noReadingYet || (obstacleCm >= 0 && obstacleCm < kObstacleStopCm)) {
    wheels.halt();
  } else {
    const bool slow = obstacleCm >= 0 && obstacleCm < kObstacleSlowCm;
    wheels.drive(lroundf(speedMps * (slow ? kSlowFactor : 1.0f) * kStepsPerMetre));
  }
}

void readSonar() {
  if (millis() - lastSonarMs < kSonarMs) return;
  lastSonarMs = millis();
  digitalWrite(kSonarTrig, HIGH);
  delayMicroseconds(10);
  digitalWrite(kSonarTrig, LOW);
  const unsigned long echoUs = pulseIn(kSonarEcho, HIGH, 25000);
  obstacleCm = echoUs == 0 ? -1 : min(echoUs / 58.0f, kMaxRangeCm);

  const bool simFresh = simAheadCm >= 0 && millis() - simAheadAtMs < kSimSonarStaleMs;
  if (simFresh) {
    const int32_t driven = (wheels.leftSteps() + wheels.rightSteps()) / 2 - simAtSteps;
    const float aheadNow = max(simAheadCm - max<int32_t>(driven, 0) * simCmPerStep, 0.0f);
    if (obstacleCm < 0 || aheadNow < obstacleCm) obstacleCm = aheadNow;
  }

  if (state != State::Moving || awaitingRoute || turning) {
    if (blocked) light = lightFor(state);
    blocked = false;
    return;
  }
  if (!blocked && obstacleCm >= 0 && obstacleCm < kObstacleStopCm) {
    blocked = true;
    blockedSinceMs = millis();
    reportedBlock = false;
    light = Light::Warning;
    chime.play("attention");
  } else if (blocked && (obstacleCm < 0 || obstacleCm > kObstacleClearCm)) {
    blocked = false;
    light = lightFor(state);
  } else if (blocked && !reportedBlock && millis() - blockedSinceMs >= kReportBlockedMs) {
    reportedBlock = true;
    JsonDocument event;
    event["type"] = "obstacle-stop";
    event["distanceCm"] = max(obstacleCm, 0.0f);
    sendEvent(event);
  }
}

void readImu() {
  if (!imuReady || millis() - lastImuMs < kImuMs) return;
  lastImuMs = millis();
  sensors_event_t accel, gyro, temp;
  imu.getEvent(&accel, &gyro, &temp);
  const float g = sqrtf(accel.acceleration.x * accel.acceleration.x +
                        accel.acceleration.y * accel.acceleration.y +
                        accel.acceleration.z * accel.acceleration.z) /
                  SENSORS_GRAVITY_STANDARD;
  const float shock = fabsf(g - 1.0f);
  if (shock < kBumpG || millis() - lastBumpMs < kBumpCooldownMs) return;
  lastBumpMs = millis();
  JsonDocument event;
  event["type"] = "bump";
  event["peakG"] = min(shock, 16.0f);
  sendEvent(event);
}

void readBattery() {
  batteryPct = analogRead(kBattery) * 100.0f / 4095.0f;
  if (!network.online() || !network.clockReady()) return;
  if (!lowBattery && batteryPct < kLowBatteryPct) {
    lowBattery = true;
    JsonDocument event;
    event["type"] = "low-battery";
    event["batteryPct"] = roundf(batteryPct * 10) / 10;
    sendEvent(event);
  } else if (lowBattery && batteryPct > kBatteryRecoveredPct) {
    lowBattery = false;
  }
}

void reportTelemetry() {
  const uint32_t every = state == State::Moving ? kMovingTelemetryMs : kTelemetryMs;
  if (millis() - lastTelemetryMs >= every) publishTelemetry();
}

void drawEyes(int16_t dy, int16_t radius, bool hollow) {
  for (int16_t x : {40, 88}) {
    if (hollow) display.drawCircle(x, 24 + dy, radius, SSD1306_WHITE);
    else display.fillCircle(x, 24 + dy, radius, SSD1306_WHITE);
  }
}

void drawFace() {
  if (!displayReady || millis() - lastFaceMs < kFaceMs) return;
  lastFaceMs = millis();
  const bool tick = (millis() / kFaceMs) % 2 == 0;
  display.clearDisplay();

  switch (face) {
    case Face::Happy:
      drawEyes(0, 7, false);
      display.fillCircle(64, 36, 12, SSD1306_WHITE);
      display.fillRect(50, 24, 28, 13, SSD1306_BLACK);
      break;
    case Face::Listening:
      drawEyes(0, 9, false);
      display.drawFastHLine(56, 44, 16, SSD1306_WHITE);
      break;
    case Face::Thinking:
      drawEyes(-4, 6, false);
      for (int16_t i = 0; i < 3; ++i) display.fillCircle(56 + i * 8, 44, tick && i == 2 ? 1 : 2, SSD1306_WHITE);
      break;
    case Face::Speaking:
      drawEyes(0, 7, false);
      display.fillRoundRect(54, tick ? 38 : 42, 20, tick ? 10 : 4, 2, SSD1306_WHITE);
      break;
    case Face::Surprised:
      drawEyes(0, 9, true);
      display.drawCircle(64, 44, 5, SSD1306_WHITE);
      break;
    case Face::Sad:
      drawEyes(2, 6, false);
      display.drawLine(30, 12, 48, 16, SSD1306_WHITE);
      display.drawLine(80, 16, 98, 12, SSD1306_WHITE);
      display.fillCircle(64, 52, 12, SSD1306_WHITE);
      display.fillRect(50, 46, 28, 16, SSD1306_BLACK);
      break;
    default:
      drawEyes(0, 7, false);
      display.drawFastHLine(54, 44, 20, SSD1306_WHITE);
      break;
  }

  display.setTextSize(1);
  display.setTextColor(SSD1306_WHITE);
  display.setCursor(0, 56);
  if (screenMessage.length() > 0) display.print(screenMessage.substring(0, 21));
  else display.printf("%s %.0f%%", nameOf(state, kStateNames), batteryPct);
  if (!network.online()) {
    display.setCursor(104, 56);
    display.print("off");
  }
  display.display();
}

uint32_t colorFor(Light mode) {
  const uint32_t ms = millis();
  const bool blink = (ms / 400) % 2 == 0;
  const uint8_t pulse = static_cast<uint8_t>(20 + 60 * (0.5f + 0.5f * sinf(ms / 300.0f)));
  switch (mode) {
    case Light::Guiding:
      return ring.Color(0, 80, 30);
    case Light::Charging:
      return ring.Color(pulse, pulse / 2, 0);
    case Light::Warning:
      return blink ? ring.Color(120, 60, 0) : 0;
    case Light::Fault:
      return blink ? ring.Color(140, 0, 0) : 0;
    default:
      return ring.Color(0, 20, 60);
  }
}

void drawRing() {
  if (millis() - lastRingMs < kRingMs) return;
  lastRingMs = millis();
  ring.fill(colorFor(light));
  ring.show();
}

}

void setup() {
  Serial.begin(115200);
  wheels.begin();
  pinMode(kSonarTrig, OUTPUT);
  pinMode(kSonarEcho, INPUT);
  pinMode(kEmergencyStop, INPUT_PULLUP);

  Wire.begin();
  displayReady = display.begin(SSD1306_SWITCHCAPVCC, 0x3C);
  imuReady = imu.begin();
  ring.begin();
  chime.begin();
  Serial.printf("[robot] %s display:%d imu:%d\r\n", DEVICE_ID, displayReady, imuReady);

  network.onCommand(handleCommand);
  network.onMessage("beacons", handleBeacons);
  network.onMessage("route", handleRoute);
  network.onMessage("sonar", handleSonar);
  network.begin();
}

void loop() {
  network.loop();
  readEmergencyStop();
  driveWheels();
  readSonar();
  readImu();
  readBattery();
  reportTelemetry();
  drawFace();
  drawRing();
  chime.update();
}
