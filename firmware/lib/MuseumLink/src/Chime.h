#pragma once

#include <Arduino.h>

namespace museum {

class Chime {
 public:
  struct Note {
    uint16_t hz;
    uint16_t ms;
  };

  explicit Chime(uint8_t pin) : pin_(pin) {}

  void begin() { pinMode(pin_, OUTPUT); }

  bool play(const char* pattern) {
    static constexpr Note kAttention[] = {{880, 110}, {0, 60}, {1175, 160}};
    static constexpr Note kSuccess[] = {{660, 90}, {880, 90}, {1320, 180}};
    static constexpr Note kWarning[] = {{440, 300}, {0, 120}, {440, 300}};
    static constexpr Note kAlarm[] = {{1760, 150}, {0, 150}};

    if (strcmp(pattern, "attention") == 0) return start(kAttention, 3);
    if (strcmp(pattern, "success") == 0) return start(kSuccess, 3);
    if (strcmp(pattern, "warning") == 0) return start(kWarning, 3);
    if (strcmp(pattern, "alarm") == 0) return start(kAlarm, 2);
    return false;
  }

  void stop() {
    notes_ = nullptr;
    noTone(pin_);
  }

  bool playing() const { return notes_ != nullptr; }

  void update() {
    if (notes_ == nullptr || millis() - startedMs_ < notes_[index_].ms) return;
    if (++index_ >= count_) {
      stop();
      return;
    }
    sound();
  }

 private:
  bool start(const Note* notes, uint8_t count) {
    notes_ = notes;
    count_ = count;
    index_ = 0;
    sound();
    return true;
  }

  void sound() {
    startedMs_ = millis();
    const uint16_t hz = notes_[index_].hz;
    if (hz == 0) noTone(pin_);
    else tone(pin_, hz);
  }

  uint8_t pin_;
  const Note* notes_ = nullptr;
  uint8_t count_ = 0;
  uint8_t index_ = 0;
  uint32_t startedMs_ = 0;
};

}
