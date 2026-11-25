# Museum Guide Robot

A fleet of AI guide robots for the Impressionism and Post-Impressionism galleries of the Art Institute of Chicago. Robots, artwork sensors and room counters are ESP32 devices that talk MQTT; a Node backend stores their data, runs trained models and an LLM agent, and streams everything to a live dashboard.

Work in progress.

## Real data, simulated hardware

| Part                                                                | Source                                             |
| ------------------------------------------------------------------- | -------------------------------------------------- |
| Artworks (80 works on view in Galleries 201, 240, 241, 242 and 243) | Real, from the Art Institute of Chicago public API |
| Gallery numbers and positions                                       | Real, from the same API                            |
| Room sizes, doorways and the robot bay                              | Approximations made for this project               |
| Robots, sensors and their readings                                  | Simulated (Wokwi boards and software twins)        |

## Layout

| Path                    | Contents                                                                                                            |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `packages/protocol`     | MQTT topic tree and message schemas shared by every device and service                                              |
| `packages/venue`        | Gallery map, doorways, charging dock and device registry                                                            |
| `packages/collection`   | Artwork data and the script that imports it                                                                         |
| `firmware`              | ESP32 firmware and Wokwi wiring for the three board types                                                           |
| `apps/device-console`   | Command-line tool to watch, validate and command devices                                                            |
| `apps/api`              | Backend: MQTT ingest, alert rules, command tracking, REST API and live WebSocket                                    |
| `apps/web`              | Operations dashboard                                                                                                |
| `apps/simulator`        | World simulator: visitors, gallery climate, software twins of the other devices, robot tracking and fault injection |
| `packages/api-contract` | Types shared by the backend and the dashboard                                                                       |
| `infra`                 | Local broker configuration                                                                                          |

## Run locally

Requires Node 24 and Docker.

```sh
npm install
cp .env.example .env
npm run infra:up
npm test
```

Start the backend and the dashboard in two terminals, then open http://localhost:5190:

```sh
npm run api
npm run web
npm run sim
```

The simulator brings the rest of the wing to life: visitors walk the real galleries, the climate responds to them and to the time of day, and ten software twins publish exactly like the Wokwi boards. Set `SIM_SPEED` (for example `SIM_SPEED=20`) to run the museum clock faster and `SIM_START` (for example `13:30`, default `12:00`) to choose the starting time of day. The dashboard's Museum map tab shows it live and can inject faults: an air-conditioning failure, direct sunlight, a visitor touching a painting or a tour group.

The backend uses the broker set in `.env` (`MQTT_URL`, `MQTT_USERNAME`, `MQTT_PASSWORD`) and the local Postgres from `compose.yaml`.

Refresh the artwork data from the museum's API:

```sh
npm run collection:import
```

## Devices

Three ESP32 boards run in the [Wokwi](https://wokwi.com) simulator, all in Gallery 240:

| Board                          | Device id | Parts                                                                                                             |
| ------------------------------ | --------- | ----------------------------------------------------------------------------------------------------------------- |
| `firmware/boards/robot-body`   | `guide-1` | 2 stepper wheels, ultrasonic sensor, OLED face, accelerometer, status ring, buzzer, battery level, emergency stop |
| `firmware/boards/artwork-node` | `art-240` | Temperature and humidity, light level, vibration, alarm LED and buzzer                                            |
| `firmware/boards/room-node`    | `rn-240`  | Motion sensor, entry and exit beams, robot bay door, visitor display                                              |

Each board folder holds its firmware (`main.cpp`), its wiring (`diagram.json`) and its Wokwi config (`wokwi.toml`). The boards share one library, `firmware/lib/MuseumLink`, for Wi-Fi, MQTT over TLS, clock sync, online status and command acknowledgements.

### Build and simulate

1. Create a free [EMQX Cloud Serverless](https://www.emqx.com/en/cloud/serverless-mqtt) deployment with the spend limit at 0, and add a device user under Access Control → Authentication. Wokwi runs in the cloud, so it cannot reach a broker on your laptop.
2. Copy `firmware/include/secrets.example.h` to `firmware/include/secrets.h` and fill in the deployment address and the device user. `secrets.h` is ignored by git.
3. Build with [PlatformIO](https://platformio.org): `cd firmware && pio run`.
4. In VS Code with the Wokwi extension, open a board's `diagram.json` and start the simulator.

### Watch and command devices

Set `MQTT_URL`, `MQTT_USERNAME` and `MQTT_PASSWORD` in `.env` (for EMQX Cloud the URL is `mqtts://<deployment-address>:8883`), then:

```sh
npm run devices -- watch
npm run devices -- send robot guide-1 move-to target=gallery-243
npm run devices -- beacons guide-1 gallery-243=-55
```

`watch` checks every message against the shared schemas and shows why a message is rejected.

## Credits

Artwork data comes from the [Art Institute of Chicago API](https://api.artic.edu/docs/). Artwork descriptions are licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/); all other data is [CC0](https://creativecommons.org/publicdomain/zero/1.0/). This is an independent student project and is not affiliated with or endorsed by the Art Institute of Chicago.
