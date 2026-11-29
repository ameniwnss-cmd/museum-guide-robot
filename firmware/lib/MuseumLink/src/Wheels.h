#pragma once

#include <Arduino.h>

namespace museum {

class Wheels {
 public:
  Wheels(uint8_t leftStepPin, uint8_t rightStepPin, uint8_t enablePin)
      : leftStepPin_(leftStepPin), rightStepPin_(rightStepPin), enablePin_(enablePin) {}

  void begin() {
    digitalWrite(enablePin_, HIGH);
    pinMode(enablePin_, OUTPUT);
    pinMode(leftStepPin_, OUTPUT);
    pinMode(rightStepPin_, OUTPUT);
    timer_ = timerBegin(kTimerHz);
    timerStop(timer_);
    timerAttachInterruptArg(timer_, &Wheels::onTimer, this);
  }

  void drive(uint32_t stepsPerSecond) {
    targetMilliRate_ = stepsPerSecond * 1000;
    fedMs_ = millis();
    if (running_) return;
    milliRate_ = startMilliRate();
    running_ = true;
    digitalWrite(enablePin_, LOW);
    delayMicroseconds(kEnableSettleUs);
    timerWrite(timer_, 0);
    timerAlarm(timer_, intervalUs(), true, 0);
    timerStart(timer_);
  }

  void halt() {
    if (!running_) return;
    running_ = false;
    timerStop(timer_);
    digitalWrite(enablePin_, HIGH);
  }

  int32_t steps() const { return steps_; }

 private:
  static constexpr uint32_t kTimerHz = 1000000;
  static constexpr uint32_t kStartStepsPerSecond = 200;
  static constexpr uint32_t kAccelStepsPerSecond2 = 800;
  static constexpr uint32_t kStaleMs = 250;
  static constexpr uint32_t kPulseUs = 2;
  static constexpr uint32_t kEnableSettleUs = 1000;

  static void ARDUINO_ISR_ATTR onTimer(void* self) { static_cast<Wheels*>(self)->step(); }

  uint32_t ARDUINO_ISR_ATTR startMilliRate() const {
    const uint32_t target = targetMilliRate_;
    return min<uint32_t>(kStartStepsPerSecond * 1000, target);
  }

  uint32_t ARDUINO_ISR_ATTR intervalUs() const { return 1000000000UL / milliRate_; }

  void ARDUINO_ISR_ATTR step() {
    if (!running_) return;
    if (millis() - fedMs_ > kStaleMs) {
      milliRate_ = startMilliRate();
      timerAlarm(timer_, intervalUs(), true, 0);
      return;
    }
    digitalWrite(leftStepPin_, HIGH);
    digitalWrite(rightStepPin_, HIGH);
    delayMicroseconds(kPulseUs);
    digitalWrite(leftStepPin_, LOW);
    digitalWrite(rightStepPin_, LOW);
    steps_ = steps_ + 1;
    ramp();
  }

  void ARDUINO_ISR_ATTR ramp() {
    const uint32_t target = targetMilliRate_;
    if (milliRate_ == target) return;
    const uint32_t change = kAccelStepsPerSecond2 * intervalUs() / 1000;
    if (milliRate_ < target) milliRate_ = min<uint32_t>(milliRate_ + change, target);
    else milliRate_ = milliRate_ - target > change ? milliRate_ - change : target;
    timerAlarm(timer_, intervalUs(), true, 0);
  }

  uint8_t leftStepPin_;
  uint8_t rightStepPin_;
  uint8_t enablePin_;
  hw_timer_t* timer_ = nullptr;
  volatile bool running_ = false;
  volatile int32_t steps_ = 0;
  volatile uint32_t targetMilliRate_ = 0;
  volatile uint32_t milliRate_ = 0;
  volatile uint32_t fedMs_ = 0;
};

}
