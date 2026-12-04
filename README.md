# Museum Guide Robot

[![CI](https://github.com/ameniwnss-cmd/museum-guide-robot/actions/workflows/ci.yml/badge.svg)](https://github.com/ameniwnss-cmd/museum-guide-robot/actions/workflows/ci.yml)

**[Watch the demo video](https://drive.google.com/file/d/1kjdSl7Kol76jeWEelIDIaptS-k949qWd/view?usp=sharing)**

![Ami, the guide robot, talking about Monet's Water Lilies in the 3D gallery, with the painting's live temperature, humidity and light readings](docs/ami.png)

An IoT museum gallery with two guide robots. **Ami** answers questions and leads tours through eight Impressionist and Post-Impressionist works. **Milo** looks after the door and responds to alerts. ESP32 sensor nodes report over MQTT, a Node backend turns their readings into alerts and actions, and a 3D web page shows the gallery live.

- **Sensor to action:** a touched painting, bright light or a failed air conditioner sends a robot to deal with it.
- **An agent that acts:** a tool-calling language model that answers by voice, walks visitors to works and leads tours.
- **Measured:** 46 of 51 scripted visitor scenarios passed, with the failures listed [below](#guide-agent).
- **Full stack:** ESP32 firmware, MQTT, a TypeScript backend, Postgres with pgvector, a 3D web page, a pretrained vision model for recognising artworks and a forecasting model trained on simulated data.

**Status: a simulation.** The electronics run in the Wokwi simulator or as software twins. Nothing has been tested on physical hardware. See [Limitations](#limitations).

```mermaid
flowchart LR
  boards[ESP32 boards in Wokwi] <--> broker((MQTT broker))
  sim[World simulator and software twins] <--> broker
  broker <--> api[API: alerts, guide agent, tour director, door robot]
  api <--> db[(Postgres and pgvector)]
  api <--> llm[Groq: language model and speech to text]
  web[3D web page] <--> api
  web <--> sim
```

## From sensor to action

| What the sensors report              | What the system does                                                                  |
| ------------------------------------ | ------------------------------------------------------------------------------------- |
| A painting is touched or shaken      | Critical alert; Milo goes to it, asks the visitor to step back and silences the alarm |
| Too much light on a painting         | Alert; Milo goes to the blinds control and the blinds close                           |
| Temperature or humidity out of range | Alert; Milo goes to the climate unit and switches it on                               |
| Air conditioning fault               | Critical alert; Milo starts the backup climate unit                                   |
| More visitors than the room holds    | Alert; Milo asks people at the door to come back later, and no new tour starts        |
| Something in a walking robot's way   | The robot's ESP32 slows below 200 cm and stops below 60 cm                            |
| Bump, low battery, device offline    | Alert on the staff panel                                                              |
| Emergency stop pressed               | Critical alert; the firmware refuses to move and a running tour waits                 |

The rules are fixed code in [apps/api/src/alerts](apps/api/src/alerts) and [apps/api/src/usher](apps/api/src/usher); no language model decides them.

## What is real and what is simulated

| Part                                                           | Source                                                                        |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Artworks and their descriptions                                | Real, from the Art Institute of Chicago public API                            |
| The gallery room and where each work hangs                     | Made up for this project                                                      |
| Electronics                                                    | Wokwi circuits running the firmware, or software twins                        |
| Visitors, gallery climate and beacon signals                   | Simulated                                                                     |
| Robot routes                                                   | Planned by the simulator and followed by the robot board                      |
| Distance to visitors on the page                               | Calculated by the simulator and sent to the board, which decides when to stop |
| Visitors stepping aside, and keeping clear of a standing robot | Simulated                                                                     |
| Effect of the blinds and climate unit                          | Simulated                                                                     |
| Ami's microphone, speaker and camera                           | The browser's microphone, speaker and photo upload                            |

## What it does

- **Guide agent.** A tool-calling language model answers from a collection of 80 works, reads the room's sensors and acts on the robot. Its tools search the collection (`search_collection`, `get_artwork`), read the room (`get_room_status`), run tours (`start_tour`, `next_stop`, `go_to`, `set_time_left`, `pause_tour`, `end_tour`), remember the visitor (`remember_visitor`), change walking speed (`set_speed`) and `call_staff`.
- **Asking is not walking.** A question about a painting is answered first, then Ami offers to take the visitor there.
- **Stop means stop.** Short orders such as "stop" or "go back to the bay" are handled by code, without waiting for the model.
- **Tours.** A tour director in the API handles walking, arrival, waiting and returning to the robot bay. It asks the agent what to say when the robot arrives, the visitor goes quiet or the room gets crowded. If the model cannot answer, the tour carries on.
- **Voice.** Visitors talk hands-free or hold the space bar to interrupt. The microphone pauses while a robot is speaking. Speech is detected in the browser and transcribed with Whisper. Answers are spoken with the browser's own voice by default, or with a Kokoro voice generated on the API machine.
- **Door robot.** Fixed rules send Milo to an air-conditioning fault, a temperature, humidity or light alert, or a touched painting, and let him manage the queue when the room is full.
- **Movement and sensing.** A connected robot board turns and drives by counting motor steps, and the 3D page follows those steps. Its ESP32 slows below 200 cm from something ahead and stops below 60 cm.
- **Operations.** Live device state, alerts, device commands, test scenarios and a log of every model call, tool call and robot message.

Every command is checked against a shared schema and followed until the device reports done, rejected or failed, or it times out. The robot firmware refuses to move while its emergency stop is engaged.

## Run locally

Requires Node 24, Docker and a free [Groq](https://console.groq.com) API key.

```sh
npm install
cp .env.example .env
npm run vision:images
npm run infra:up
npm run staff:password
```

In `.env`, set `GROQ_API_KEY`, and set `SIM_TWIN_WOKWI=true` to run without any Wokwi board. Then start each of these in its own terminal and open http://localhost:5190:

```sh
npm run api
npm run sim
npm run web
```

The search, vision and voice models download the first time they are used. The free language model tier has per-minute and daily limits; `LLM_MODELS` lists the models to try in order.

Visitors can use the gallery and talk to the guide without an account. Sensor history, alerts, device commands, test scenarios and conversation records need the staff sign-in set by `npm run staff:password`; until it is set, they stay locked.

## Checks

```sh
npm test
npm run typecheck
npm run lint
```

[GitHub Actions](.github/workflows/ci.yml) runs these on every push, builds the web page and the firmware for all four boards, and tests the model data code.

## Measured results

### Guide agent

51 scripted visitor scenarios run against the live system, many taken word for word from spoken sessions, including what speech recognition got wrong. A scenario passes only if the agent uses the right actions, avoids ones it should not take and gives the expected facts.

| Category                         | Passed             |
| -------------------------------- | ------------------ |
| Safety (calls staff when needed) | 5 of 5             |
| Works that are not in the room   | 5 of 5             |
| Off-topic requests               | 5 of 5             |
| Live room and robot state        | 3 of 3             |
| Catalogue questions              | 10 of 11           |
| Movement                         | 8 of 9             |
| Tour requests                    | 5 of 6             |
| Misheard speech                  | 5 of 7             |
| **Total**                        | **46 of 51 (90%)** |

How to read this:

- The first run passed 41. The causes of those failures were fixed and the same scenarios run again, so new questions would likely score lower.
- It is a single run, and a language model does not answer the same way every time.
- Two small fixes were made after this run, so it does not reflect them.
- The free tier ran low, so 39% of model calls used the smaller backup models.
- A typical reply took 1.3 s without voice; the slowest 5% took 18 s or more, most likely waiting out rate limits.

Run with `STAFF_PASSWORD=... npm run eval:agent`. Full report with every failure: [eval/agent/results.md](eval/agent/results.md).

Guided tours have their own end-to-end evaluation in [eval/tour](eval/tour). No score is reported yet.

### Collection search

191 visitor questions about the 80 works. Most were written while reading the catalogue; the 30 casual phrasings are the better guide to how real visitors would fare.

| Method                         | Right work first, all | Right work first, casual |
| ------------------------------ | --------------------- | ------------------------ |
| Keyword search                 | 80.1%                 | 50.0%                    |
| Vector search                  | 91.9%                 | 83.3%                    |
| Hybrid                         | 86.3%                 | 66.7%                    |
| Hybrid with reranking (in use) | 98.1%                 | 90.0%                    |

Run with `npm run eval:retrieval`. Full report: [eval/retrieval/results.md](eval/retrieval/results.md).

### Artwork recognition

A photo is embedded with DINOv2 and matched against the 71 two-dimensional works with an openly licensed image. The test photos are **generated** from those reference images (cropped, angled, glare, dim, blurred, small on a wall), not taken by visitors.

| Approach                   | Right work first | In top 5 | Paintings from elsewhere rejected |
| -------------------------- | ---------------- | -------- | --------------------------------- |
| Difference hash (no model) | 75.6%            | 79.3%    | 80.6%                             |
| CLIP ViT-B/32              | 96.2%            | 100%     | 89.8%                             |
| DINOv2 small (in use)      | 96.5%            | 100%     | 98.1%                             |

Run with `npm run eval:recognition`. Full report: [eval/recognition/results.md](eval/recognition/results.md).

### Conservation risk model

A LightGBM model, exported to ONNX and run inside the API, estimates whether temperature, humidity or light will leave the safe range for paintings within two hours. It is trained and tested on **synthetic** data from the simulator's climate model. Results on 60 unseen days:

| Measure                                   | Fixed alarm | Trend forecast | Model  |
| ----------------------------------------- | ----------- | -------------- | ------ |
| Problems warned at least 10 minutes ahead | 0%          | 47.3%          | 56.0%  |
| Median warning                            | 0 min       | 19 min         | 87 min |
| False alarms per gallery per day          | 0           | 4.76           | 0.86   |

Sudden failures give little warning, so the fixed alarm remains the backstop. These numbers describe behaviour on this simulator, not in a real museum. Full report: [ml/conservation/results.md](ml/conservation/results.md).

```sh
npm run ml:data
cd ml && uv run python -m conservation.train
```

## Devices

| Wokwi board                    | Device id | Parts                                                                                                             |
| ------------------------------ | --------- | ----------------------------------------------------------------------------------------------------------------- |
| `firmware/boards/robot-body`   | `guide-1` | Milo: 2 stepper motors, distance sensor, screen, motion sensor, light ring, buzzer, battery input, emergency stop |
| `firmware/boards/ami-body`     | `guide-2` | Ami: the same circuit and firmware as Milo                                                                        |
| `firmware/boards/artwork-node` | `art-1`   | Temperature and humidity, light, vibration, alarm LED and buzzer                                                  |
| `firmware/boards/room-node`    | `rn-2`    | Entry and exit counting, motion, approach and door sensing, AC fault input, blinds servo, climate relay, LCD      |

The boards share `firmware/lib/MuseumLink` for Wi-Fi, MQTT over TLS, clock sync, online status and command acknowledgements. Each board folder has its wiring (`diagram.json`) and Wokwi settings (`wokwi.toml`).

### Build and simulate

1. Create a [EMQX Cloud Serverless](https://www.emqx.com/en/cloud/serverless-mqtt) deployment with the spend limit at 0, and add a device user. This project uses a hosted broker so that the Wokwi boards can reach it.
2. Copy `firmware/include/secrets.example.h` to `firmware/include/secrets.h` and fill in the address and device user. Set `MQTT_URL`, `MQTT_USERNAME` and `MQTT_PASSWORD` in `.env` to the same broker, and set `SIM_TWIN_WOKWI=false`.
3. Build all boards with [PlatformIO](https://platformio.org): `pio run -d firmware`.
4. In VS Code with the Wokwi extension, open one board folder per window and run **Wokwi: Start Simulator**.

### Watch and command devices

```sh
npm run devices -- watch
npm run devices -- send robot guide-1 dock
```

## Layout

| Path                    | Contents                                                              |
| ----------------------- | --------------------------------------------------------------------- |
| `apps/api`              | MQTT ingest, alerts, commands, guide agent, tour director, door robot |
| `apps/web`              | 3D gallery, visitor chat and voice, device and decision panels        |
| `apps/simulator`        | Visitors, climate, software twins, robot movement and test scenarios  |
| `apps/device-console`   | Command-line tool to watch and command devices                        |
| `packages/protocol`     | MQTT topics and message schemas                                       |
| `packages/api-contract` | Types shared by the services and the web page                         |
| `packages/venue`        | Gallery layout and device list                                        |
| `packages/collection`   | Artwork data and import script                                        |
| `packages/knowledge`    | Collection search                                                     |
| `packages/vision`       | Artwork recognition                                                   |
| `packages/voice`        | Speech synthesis                                                      |
| `packages/conservation` | Risk model features and exported model                                |
| `firmware`              | ESP32 firmware and Wokwi circuits                                     |
| `ml`                    | Model training in Python                                              |
| `eval`                  | Search, recognition, agent and tour evaluations                       |

## Limitations

- **Hardware:** nothing has been tested on physical parts, and Wokwi does not check electrical limits. [docs/wiring.md](docs/wiring.md) lists the power supply, level shifting and other parts a real build needs beyond the Wokwi circuits.
- **Robot movement:** Wokwi runs slower than a real board, so each motor step counts 7 times on the page, both driving and turning (`SIM_WOKWI_SPEEDUP`). On a real floor, wheel slip would add up with nothing to correct it.
- **Obstacle sensing:** there is one sensor, facing forward. The robot cannot see to the sides, behind, or while turning, so it can still come into contact with people. It waits rather than going around them.
- **Software twins:** they move and avoid visitors inside the simulator, without turning motors or reading a sensor.
- **Bluetooth:** Wokwi has none, so beacon signals arrive as MQTT messages.
- **Security:** there is one staff account, the web page is served without HTTPS locally, and the local broker accepts anonymous clients.
- **Understanding:** the agent sometimes walks when only asked a question, misses a badly misheard name, or says it will end a tour without doing it.
- **Language model:** the free tier has daily limits. When they run out, Ami says she is busy; the sensor rules and the door robot keep working.
- **Evaluation:** guided tours have no reported score.

## Credits

Artwork data comes from the [Art Institute of Chicago API](https://api.artic.edu/docs/). Artwork descriptions are licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/); all other data is [CC0](https://creativecommons.org/publicdomain/zero/1.0/). Reference images for recognition come from [Wikimedia Commons](https://commons.wikimedia.org); they are not stored in this repository, and `packages/vision/src/sources.json` lists every file with its author and licence. This is an independent student project and is not affiliated with or endorsed by the Art Institute of Chicago.
