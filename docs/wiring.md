# Wiring for real hardware

**None of this has been tested on physical hardware.** The Wokwi circuits check the firmware logic and the signal connections. Wokwi does not check voltages, currents or heat. Read the datasheet of the exact module you buy before powering it, because modules sold under the same name differ.

## Rules before powering anything

- Connect every ground together: battery, converters, ESP32 and every module.
- Never connect or disconnect a motor while its driver has power. It can destroy the driver.
- Set each converter's output voltage with a multimeter before connecting anything to it.
- No ESP32 pin may receive more than 3.3 V.
- A lithium battery needs a protection board, a matching charger and a fuse.
- The relay example switches a low-voltage LED only. Switching mains equipment needs a qualified electrician.

## Robot (Milo and Ami share this circuit)

### Power

```mermaid
flowchart LR
  battery[12 V battery with protection] --> fuse[Fuse] --> stop[Latching stop switch]
  stop --> motors[VMOT on both A4988 drivers]
  fuse --> buck[Step-down converter set to 5 V, 3 A]
  buck --> esp[ESP32 5 V pin]
  buck --> ring[LED ring and level shifter]
  esp --> logic[3.3 V pin: driver logic, screen, motion sensor, distance sensor]
```

- **Motor supply:** the A4988 carrier needs 8 to 35 V on VMOT ([Pololu](https://www.pololu.com/product/1182)). The 5 V pin is not enough.
- **Capacitor:** put an electrolytic capacitor across VMOT and ground, close to each driver. Pololu asks for at least 47 µF. Use 100 µF rated 35 V or more.
- **Current limit:** set it before attaching a motor under load, with `VREF = 8 × current × sense resistor`. Pololu carriers made since 2017 use 0.068 Ω, so 0.6 A needs about 0.33 V. Other makers use other resistors, so read yours. Stay at or below the motor's rating, and below about 1 A without a heat sink.
- **Stop switch:** it cuts motor power directly, without relying on software. The button on GPIO32 only tells the firmware, which toggles its stopped state on each press.

### Pins

| ESP32 pin  | Connects to                          | Real-build notes                                                                     |
| ---------- | ------------------------------------ | ------------------------------------------------------------------------------------ |
| 25, 26     | Left driver STEP, DIR                |                                                                                      |
| 27, 14     | Right driver STEP, DIR               |                                                                                      |
| 13         | ENABLE on both drivers               | Add a 10 kΩ pull-up to 3.3 V so the motors stay off while the ESP32 starts           |
| 5, 18      | Distance sensor TRIG, ECHO           | Use an HC-SR04P or another 3.3 V module. A plain HC-SR04 at 5 V returns 5 V          |
| 4          | LED ring data                        | Through a 74AHCT125 powered at 5 V, then 330 to 470 Ω. Add 1000 µF across ring power |
| 23         | Passive buzzer                       | A small piezo can connect directly. A magnetic buzzer needs a transistor             |
| 34         | Battery level                        | Divider from the battery: 100 kΩ on top, 27 kΩ to ground (12.6 V gives 2.7 V)        |
| 32         | Stop button, to ground               |                                                                                      |
| 21, 22     | I2C: screen (0x3C) and motion sensor | Pull-ups must go to 3.3 V, never 5 V                                                 |
| 3.3 V, GND | VDD and GND of the drivers           | Join RESET to SLEEP on each driver. Leave MS1 to MS3 open for full steps             |

### Motors and movement

The robot turns on the spot by driving one wheel forward and the other backward. The route assumes the wheels are 350 mm apart. The firmware slows below 200 cm from an obstacle and stops below 60 cm.

The firmware assumes a 200-step motor in full-step mode and a wheel 100 mm across, so one step moves about 1.57 mm. Walking at 1 m/s takes about 637 steps per second. A hardware timer makes the steps, starting at 200 per second and speeding up by 800 per second each second. If the main program stops responding for 250 ms, for example during a network reconnect, the steps pause so the robot cannot keep driving without reading its distance sensor.

If your wheels or motors differ, change `kWheelDiameterM` and `kStepsPerRevolution` in the firmware and the matching values in `apps/simulator/src/world/robots.ts`. A test checks that they agree.

Top speed, 2 m/s, needs about 1270 steps per second. A motor may lose torque and skip steps there. Test with the wheels off the ground first, and lower the limit if needed. Acceleration also needs tuning for the robot's real weight.

## Painting node

| ESP32 pin | Connects to                | Real-build notes                                                |
| --------- | -------------------------- | --------------------------------------------------------------- |
| 16        | DHT22 data                 | A bare sensor needs a 4.7 to 10 kΩ pull-up to 3.3 V             |
| 34        | Light sensor analog output | Power it at 3.3 V. Lux must be calibrated against a light meter |
| 21, 22    | Vibration sensor (I2C)     | The alarm threshold needs tuning on the real frame              |
| 17        | Alarm LED through 220 Ω    |                                                                 |
| 4         | Passive buzzer             |                                                                 |

The lux formula matches Wokwi's light sensor part. The ESP32 analog input is also not perfectly linear.

## Room node

| ESP32 pin | Connects to                      | Real-build notes                                                                      |
| --------- | -------------------------------- | ------------------------------------------------------------------------------------- |
| 27        | Motion sensor (PIR) output       | Many modules run on 5 V and output 3.3 V. Measure yours                               |
| 32, 33    | Entry and exit sensors           | Wokwi uses buttons. Real break-beam sensors need an open-collector or 3.3 V output    |
| 25        | Door switch to ground            | A reed switch: closed while the door is shut                                          |
| 26        | Air conditioning fault to ground | A voltage-free contact only. An open contact or broken wire reads as a fault          |
| 5, 18     | Approach sensor TRIG, ECHO       | A 3.3 V distance module, as on the robot                                              |
| 13        | Blinds servo signal              | Power the servo from the 5 V converter, not the ESP32 board. Add 470 µF at the servo  |
| 19        | Relay input                      | Choose a module that switches from 3.3 V and is active-high, so it stays off at start |
| 21, 22    | LCD with I2C backpack (0x27)     | A 5 V LCD needs a two-way I2C level shifter between it and the ESP32                  |

Use a 5 V supply rated at least 2 A. A small hobby servo cannot move real museum blinds; it only demonstrates the control signal.

## Startup pins

Some ESP32 pins are read while the chip starts ([Espressif](https://docs.espressif.com/projects/esptool/en/latest/esp32/advanced-topics/boot-mode-selection.html)). The stop button, DHT22 and alarm LED were moved off pins 15 and 2, and the relay off pin 14. Pin 5 still drives the distance sensor's trigger, which is an input on the sensor, so it should not force a level at startup. These pin choices assume an ESP32 DevKitC with a WROOM module. Boards with extra memory (WROVER) use pins 16 and 17 internally.

## What Wokwi stands in for

| In Wokwi                           | In a real build                                                                  |
| ---------------------------------- | -------------------------------------------------------------------------------- |
| No motor battery or converter      | The power circuit above                                                          |
| No level shifters or capacitors    | Required as listed                                                               |
| A slider for the battery level     | The voltage divider. The firmware still needs to convert volts to charge percent |
| Beacon strengths sent over MQTT    | Bluetooth scanning, which is not written yet                                     |
| Route and turning in the simulator | Steering and positioning, which the firmware does not have                       |
| An LED for the climate unit        | Control of the actual unit through suitable isolated equipment                   |
| Buttons and switches               | Break-beam sensors, a reed switch and a fault contact                            |

## Parts list

Prices are rough planning estimates in US dollars. They were not checked against any shop, and local prices will differ.

| Part                                           | Robot | Painting | Room  | Each, about |
| ---------------------------------------------- | ----- | -------- | ----- | ----------- |
| ESP32 DevKitC (WROOM)                          | 1     | 1        | 1     | 6 to 10     |
| A4988 stepper driver carrier                   | 2     |          |       | 2 to 8      |
| NEMA 17 stepper motor, 200 steps               | 2     |          |       | 10 to 18    |
| Wheel, 100 mm, with motor hub                  | 2     |          |       | 3 to 8      |
| 12 V battery pack with protection, and charger | 1     |          |       | 20 to 40    |
| Fuse and latching stop switch                  | 1     |          |       | 3 to 8      |
| Step-down converter, 5 V 3 A                   | 1     |          |       | 3 to 8      |
| 100 µF 35 V capacitor                          | 2     |          |       | under 1     |
| HC-SR04P distance sensor                       | 1     |          | 1     | 2 to 5      |
| MPU6050 motion sensor board                    | 1     | 1        |       | 2 to 6      |
| SSD1306 screen, 128 by 64, I2C                 | 1     |          |       | 4 to 8      |
| LED ring, 12 pixels (WS2812B)                  | 1     |          |       | 4 to 10     |
| 74AHCT125 level shifter and 1000 µF capacitor  | 1     |          |       | 1 to 3      |
| Passive buzzer                                 | 1     | 1        |       | 1           |
| Push button                                    | 1     |          |       | under 1     |
| DHT22 temperature and humidity sensor          |       | 1        |       | 3 to 8      |
| Light sensor board with analog output          |       | 1        |       | 1 to 3      |
| LED and 220 Ω resistor                         |       | 1        | 1     | under 1     |
| PIR motion sensor                              |       |          | 1     | 1 to 4      |
| Break-beam sensor pair                         |       |          | 2     | 3 to 8      |
| Reed door switch                               |       |          | 1     | 1 to 3      |
| Small servo                                    |       |          | 1     | 3 to 6      |
| Relay module, 3.3 V compatible                 |       |          | 1     | 2 to 5      |
| LCD 16 by 2 with I2C backpack                  |       |          | 1     | 4 to 8      |
| Two-way I2C level shifter                      |       |          | 1     | 1 to 3      |
| 5 V 2 A power supply                           |       | 1        | 1     | 5 to 10     |
| Resistors, wire, connectors and boards         | 1 set | 1 set    | 1 set | 5 to 15     |
