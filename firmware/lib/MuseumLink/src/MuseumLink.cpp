#include "MuseumLink.h"

#include <WiFi.h>
#include <sys/time.h>
#include <time.h>

#include "RootCa.h"

namespace museum {

namespace {
constexpr uint32_t kWifiRetryMs = 5000;
constexpr uint32_t kMqttRetryMs = 2000;
constexpr time_t kValidEpoch = 1700000000;
constexpr const char* kOffline = "{\"online\":false}";
}

Link::Link(const LinkConfig& config) : config_(config) {}

void Link::onCommand(CommandHandler handler) { commandHandler_ = std::move(handler); }

void Link::onMessage(const char* channel, MessageHandler handler) {
  subscriptions_.push_back({String(channel), std::move(handler)});
}

void Link::begin() {
  WiFi.mode(WIFI_STA);
  connectWifi();

  if (config_.mqttTls) {
    secure_.setCACert(BROKER_ROOT_CAS);
    mqtt_.setClient(secure_);
  } else {
    mqtt_.setClient(plain_);
  }
  mqtt_.setServer(config_.mqttHost, config_.mqttPort);
  mqtt_.setBufferSize(1024);
  mqtt_.setKeepAlive(15);
  mqtt_.setCallback(
      [this](char* topic, uint8_t* payload, unsigned int length) { dispatch(topic, payload, length); });
}

void Link::connectWifi() {
  Serial.printf("[link] connecting to Wi-Fi \"%s\"\r\n", config_.wifiSsid);
  WiFi.begin(config_.wifiSsid, config_.wifiPassword);
  lastAttemptMs_ = millis();
}

void Link::loop() {
  const uint32_t now = millis();
  if (WiFi.status() != WL_CONNECTED) {
    announced_ = false;
    if (now - lastAttemptMs_ > kWifiRetryMs) {
      WiFi.disconnect();
      connectWifi();
    }
    return;
  }

  if (!clockStarted_) {
    configTime(0, 0, "pool.ntp.org", "time.google.com");
    clockStarted_ = true;
    Serial.println("[link] waiting for network time");
    return;
  }
  if (!clockReady()) return;

  if (!mqtt_.connected()) {
    announced_ = false;
    if (now - lastAttemptMs_ > kMqttRetryMs) {
      lastAttemptMs_ = now;
      connectMqtt();
    }
    return;
  }

  mqtt_.loop();

  if (!announced_ && clockReady()) {
    JsonDocument status;
    status["online"] = true;
    status["firmware"] = config_.firmware;
    status["ts"] = nowMs();
    announced_ = publish("status", status, true);
  }
}

bool Link::connectMqtt() {
  const String willTopic = topicFor("status");
  const char* user = strlen(config_.mqttUsername) > 0 ? config_.mqttUsername : nullptr;
  const char* pass = strlen(config_.mqttPassword) > 0 ? config_.mqttPassword : nullptr;

  Serial.printf("[link] connecting to MQTT %s:%u as %s\r\n", config_.mqttHost, config_.mqttPort,
                config_.deviceId);
  if (!mqtt_.connect(config_.deviceId, user, pass, willTopic.c_str(), 1, true, kOffline)) {
    Serial.printf("[link] MQTT connect failed, state %d\r\n", mqtt_.state());
    return false;
  }

  mqtt_.subscribe(topicFor("cmd").c_str(), 1);
  for (const auto& subscription : subscriptions_) {
    mqtt_.subscribe(topicFor(subscription.channel.c_str()).c_str(), 0);
  }
  Serial.println("[link] MQTT connected");
  return true;
}

void Link::dispatch(char* topic, uint8_t* payload, unsigned int length) {
  const String prefix = topicFor("");
  const String full(topic);
  if (!full.startsWith(prefix)) return;
  const String channel = full.substring(prefix.length());

  JsonDocument doc;
  if (deserializeJson(doc, payload, length) != DeserializationError::Ok) {
    Serial.printf("[link] ignored malformed JSON on %s\r\n", topic);
    return;
  }
  const JsonObjectConst body = doc.as<JsonObjectConst>();

  if (channel == "cmd") {
    handleCommand(body);
    return;
  }
  for (const auto& subscription : subscriptions_) {
    if (subscription.channel == channel) subscription.handler(channel.c_str(), body);
  }
}

void Link::handleCommand(JsonObjectConst command) {
  const char* commandId = command["commandId"];
  if (commandId == nullptr || commandHandler_ == nullptr) return;

  if (Seen* seen = remembered(commandId)) {
    if (seen->status.length() > 0) ack(commandId, seen->status.c_str(), "duplicate");
    return;
  }

  seen_[seenNext_] = {String(commandId), String()};
  seenNext_ = (seenNext_ + 1) % (sizeof(seen_) / sizeof(seen_[0]));
  commandHandler_(commandId, command);
}

Link::Seen* Link::remembered(const char* commandId) {
  for (auto& seen : seen_) {
    if (seen.id == commandId) return &seen;
  }
  return nullptr;
}

void Link::ack(const char* commandId, const char* status, const char* detail) {
  if (Seen* seen = remembered(commandId)) seen->status = status;

  JsonDocument doc;
  doc["commandId"] = commandId;
  doc["status"] = status;
  if (detail != nullptr) doc["detail"] = detail;
  doc["ts"] = nowMs();
  publish("ack", doc);
}

bool Link::publish(const char* channel, const JsonDocument& doc, bool retained) {
  if (!mqtt_.connected()) return false;
  char buffer[1024];
  const size_t length = serializeJson(doc, buffer, sizeof(buffer));
  if (length == 0 || length >= sizeof(buffer)) return false;
  return mqtt_.publish(topicFor(channel).c_str(), reinterpret_cast<const uint8_t*>(buffer), length,
                       retained);
}

bool Link::online() { return mqtt_.connected(); }

bool Link::clockReady() const { return time(nullptr) > kValidEpoch; }

uint64_t Link::nowMs() const {
  timeval tv{};
  gettimeofday(&tv, nullptr);
  return static_cast<uint64_t>(tv.tv_sec) * 1000ULL + static_cast<uint64_t>(tv.tv_usec / 1000);
}

uint32_t Link::nextSeq() { return seq_++; }

String Link::topicFor(const char* channel) const {
  return String("museum/") + config_.kind + "/" + config_.deviceId + "/" + channel;
}

}
