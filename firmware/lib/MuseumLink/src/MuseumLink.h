#pragma once

#include <Arduino.h>
#include <ArduinoJson.h>
#include <PubSubClient.h>
#include <WiFiClient.h>
#include <WiFiClientSecure.h>

#include <functional>
#include <vector>

namespace museum {

struct LinkConfig {
  const char* kind;
  const char* deviceId;
  const char* firmware;
  const char* wifiSsid;
  const char* wifiPassword;
  const char* mqttHost;
  uint16_t mqttPort;
  bool mqttTls;
  const char* mqttUsername;
  const char* mqttPassword;
};

using CommandHandler = std::function<void(const char* commandId, JsonObjectConst command)>;
using MessageHandler = std::function<void(const char* channel, JsonObjectConst payload)>;

class Link {
 public:
  explicit Link(const LinkConfig& config);

  void onCommand(CommandHandler handler);
  void onMessage(const char* channel, MessageHandler handler);
  void begin();
  void loop();

  bool online();
  bool clockReady() const;
  uint64_t nowMs() const;
  uint32_t nextSeq();

  bool publish(const char* channel, const JsonDocument& doc, bool retained = false);
  void ack(const char* commandId, const char* status, const char* detail = nullptr);

 private:
  struct Seen {
    String id;
    String status;
  };
  struct Subscription {
    String channel;
    MessageHandler handler;
  };

  void connectWifi();
  bool connectMqtt();
  void dispatch(char* topic, uint8_t* payload, unsigned int length);
  void handleCommand(JsonObjectConst command);
  Seen* remembered(const char* commandId);
  String topicFor(const char* channel) const;

  LinkConfig config_;
  WiFiClient plain_;
  WiFiClientSecure secure_;
  PubSubClient mqtt_;
  CommandHandler commandHandler_;
  std::vector<Subscription> subscriptions_;
  Seen seen_[8];
  uint8_t seenNext_ = 0;
  uint32_t seq_ = 0;
  uint32_t lastAttemptMs_ = 0;
  bool announced_ = false;
  bool clockStarted_ = false;
};

}
