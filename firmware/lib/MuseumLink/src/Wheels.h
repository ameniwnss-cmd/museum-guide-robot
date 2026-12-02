#pragma once

#include <Arduino.h>

namespace museum {

class Wheels {
 public:
  Wheels(uint8_t leftStepPin, uint8_t leftDirPin, uint8_t rightStepPin, uint8_t rightDirPin,
         uint8_t enablePin)
      : leftStepPin_(leftStepPin),
        leftDirPin_(leftDirPin),
        rightStepPin_(rightStepPin),
        rightDirPin_(rightDirPin),
        enablePin_(enablePin) {}

  void begin() {
    digitalWrite(enablePin_, HIGH);
    pinMode(enablePin_, OUTPUT);
    pinMode(leftStepPin_, OUTPUT);
    pinMode(rightStepPin_, OUTPUT);
    pinMode(leftDirPin_, OUTPUT);
    pinMode(rightDirPin_, OUTPUT);
    timer_ = timerBegin(kTimerHz);
    timerStop(timer_);
    timerAttachInterruptArg(timer_, &Wheels::onTimer, this);
  }

  void plan(int8_t leftSign, int8_t rightSign, uint32_t count) {
    halt();
    leftSign_ = leftSign;
    rightSign_ = rightSign;
    remaining_ = count;
    digitalWrite(leftDirPin_, leftSign > 0 ? HIGH : LOW);
    digitalWrite(rightDirPin_, rightSign > 0 ? LOW : HIGH);
  }

  bool done() const { return remaining_ == 0; }

  void drive(uint32_t stepsPerSecond) {
    if (done()) return;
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

  int32_t leftSteps() const { return leftSteps_; }
  int32_t rightSteps() const { return rightSteps_; }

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
    if (!running_ || remaining_ == 0) return;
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
    leftSteps_ = leftSteps_ + leftSign_;
    rightSteps_ = rightSteps_ + rightSign_;
    remaining_ = remaining_ - 1;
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
  uint8_t leftDirPin_;
  uint8_t rightStepPin_;
  uint8_t rightDirPin_;
  uint8_t enablePin_;
  hw_timer_t* timer_ = nullptr;
  volatile bool running_ = false;
  volatile int8_t leftSign_ = 1;
  volatile int8_t rightSign_ = 1;
  volatile int32_t leftSteps_ = 0;
  volatile int32_t rightSteps_ = 0;
  volatile uint32_t remaining_ = 0;
  volatile uint32_t targetMilliRate_ = 0;
  volatile uint32_t milliRate_ = 0;
  volatile uint32_t fedMs_ = 0;
};

}
