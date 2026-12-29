# Lightshow | Product discovery brief

This is a standalone snapshot of Lightshow at commit `8b34852` on December 29, 2026. Use it to explore which parts could become products. Treat the capabilities below as implemented software, the validation section as evidence of what has been demonstrated, and the product ideas as hypotheses. The repository identifies the project as version 0.1.0 under the MIT license.

## What someone can do today

Lightshow lets an operator run an animated display of addressable RGB lights on a local network. They describe physical wiring once, give parts of the display names, and design animations against those names. A visitor can use a phone to paint a Christmas tree in real time while the rest of the display keeps running. An operator can also test the experience in software before connecting lights.

The current experience centers on three people who may overlap. An **installer** connects controllers and maps strings. An **operator** builds scenes, watches device health and decides when guests can participate. A **guest** opens a browser and takes a turn without installing an app or creating an account. Installer and operator share administrator access.

### Example installation

Imagine a tree with 20 strings of 50 pixels each. The bottom three pixels of each string sit behind a support. The installer uses the circular layout generator to describe 1,000 physical pixels as 20 columns of 47 visible lights. The software handles alternating wiring direction and keeps the 60 hidden pixels black during central rendering, including output tests.

The operator assigns Aurora to the resulting 940-pixel tree and a chase to a fence. A visitor paints a red stripe across the tree on a phone. The fence keeps moving. When the last visitor leaves in Auto mode, the tree returns to the point Aurora has reached in the meantime. If the installer later splits the tree across two controllers, they can edit its segments and reuse the same scene and guest canvas.

This example illustrates the supported workflow. The repository includes a rendering test for the 20 × 47 geometry. Physical performance at that size still needs measurement.

## Capabilities by workflow

### Install and maintain controllers

- Enroll controllers with an expiring, single-use credential tied to a hardware identity. Configure outputs, permitted pins, pixel counts, RGB wire order, listening mode, sender addresses and network timeout from the admin interface.
- Refresh configuration, detect conflicting edits using version numbers, revoke device access and remove devices. Controllers cache configuration and check for missed updates when reconnecting or reporting status.
- Watch a live dashboard that distinguishes a stale connection from a device reporting trouble. Diagnostics include firmware version, IP address, Wi-Fi signal where applicable, uptime, available memory, applied configuration, incoming and output frame rates, dropped or incomplete frames, packet age and errors.
- Use the lighting debugger to identify an output, light a named element or isolate a pixel at a chosen color and brightness. Restore scene control after testing. Individual pixel tests preserve the surrounding animation.

### Turn wiring into reusable display elements

- A named element represents a prop or section of the display. It can occupy part of an output or span multiple outputs and controllers. Segments can run in reverse and skip specific physical pixels without creating gaps in the animation.
- A layout assistant generates and previews circular arrangements from a contiguous range on one output. It supports alternating string directions, a reversed first string and hidden base pixels. Manual segments cover more complex wiring.
- The API checks physical bounds, overlapping reservations, full logical coverage and compatibility with saved scenes. It serializes competing mapping edits in database transactions. A skipped pixel stays reserved even while dark.

### Design and run scenes

The operator can create, edit, save, activate and stop scenes. One scene runs at a time. Each effect can target multiple elements. Later effects replace earlier ones on a shared target. The engine uses a persisted start time so it can recover animation phase after a reload.

| Effect family                                  | Available behavior                                                                                                                                                  |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Solid, Pulse, Fade, Chase, Rainbow and Flicker | Static color, brightness changes, color transitions, moving lights, hue sweeps and flickering light. Circular layouts also support directional chases and rainbows. |
| Gradient, Spiral and Snowfall                  | Use height and position around the tree. Spiral controls include palette transitions or bands, width and edge fading.                                               |
| Aurora and Comet Rain                          | Aurora wraps around the tree in a 30-second loop by default. Comet Rain staggers flights with white heads and colored trails, including a ten-second color cycle.   |

The editor exposes effect-specific settings such as speed, brightness, colors, direction and trail length. A white sparkle option works across all 11 effects. The current authoring model is live, parameter-driven scene playback. Playlist scheduling, music synchronization, audio analysis and a keyframe timeline are outside the implemented feature set.

### Let visitors draw on the display

- The operator selects a circular element as the tree. **Off** disables guest turns. **On** leaves the tree dark between turns. **Auto** resumes the scene when the line empties.
- **Draw the tree** is the guest activity implemented today. Visitors open the local site, join a first-come, first-served line, see their place and paint on a flattened view of the strings. They can change colors and brush sizes, erase, clear the tree and end their turn.
- One guest draws at a time. The queue holds up to 32 sessions including the active guest. Each new turn starts blank. Leaving or losing contact advances the line. A connected guest can keep a turn without a fixed time limit.
- The API validates each drawing against the selected layout. Guest access expires with the turn. The engine expires stale drawings, and administrator tests take priority. The queue lives in one API process and clears on restart.

### Demonstrate and integrate

- A software ESP simulator enrolls like a device, reports health, receives configuration and displays actual network pixel frames in a browser. A local inspection endpoint exposes pixel data. Multiple simulator instances can represent distinct controllers.
- The demo script enrolls a simulator, maps an element with four skipped pixels, starts an orange pulse and checks frame delivery. It requires a running development stack.
- An authenticated REST API with interactive documentation supports device management, settings, element and scene editing, show control, overrides and status. Scripts can use revocable administrator tokens. Browser dashboards receive live updates through server-sent events.

## How the parts fit together

| Component                 | Responsibility and dependencies                                                                                                                                                                                          |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Browser interface         | React and TypeScript guest and admin experiences. Caddy serves as the entry point. Static assets run locally.                                                                                                            |
| Fastify API and MongoDB 8 | Validate and persist configuration, authentication, desired show state and guest settings. A MongoDB replica set supports transactions and live change notifications.                                                    |
| Show Engine               | Reads configuration, compiles mappings and effects ahead of time, and renders RGB frames. It applies guest drawings and operator tests before sending pixels to controllers. Database reads stay outside the frame loop. |
| Mosquitto MQTT broker     | Carries configuration notifications, show commands, guest drawing snapshots and device state over TLS. Devices fetch configuration and report diagnostics over HTTPS.                                                    |
| ESP32 firmware            | Receives full RGB frames over DDP, converts them to the physical wire order and drives WS2811 strings with FastLED. Lighting runs separately from network requests. The controller only needs to know its outputs.       |

The renderer and receiver use standard RGB DDP over UDP, normally on port 4048. Incomplete or out-of-order frames are discarded. Busy senders drop frames to avoid accumulating delay. Listening controllers default to blackout after five seconds of inactivity. A separately selected local mode runs a built-in dim rainbow independently of the central show. It does not replay saved scenes.

## Operating envelope

| Area                 | Current boundary                                                                                                                                                                                                      |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Controller hardware  | WT32-ETH01 Ethernet and original ESP32 WROOM development boards with Wi-Fi. Both use board-specific output pin lists.                                                                                                 |
| Physical capacity    | Up to four outputs per controller, 2,048 pixels per output and 4,096 total per controller. These are configuration limits.                                                                                            |
| Logical capacity     | Up to 32,768 logical pixels and 64 segments per element. The circular generator accepts 2–64 strings.                                                                                                                 |
| Playback             | Default target of 40 frames per second. Actual throughput depends on string lengths, simultaneous outputs, host load and network conditions.                                                                          |
| Hosting              | Docker Compose on a Raspberry Pi 5 or compatible ARM64 or x86-64 host. Setup and deployment scripts support remote updates over SSH, persistent state and health checks.                                              |
| Local infrastructure | Runtime can operate without public internet after provisioning. The installation supplies local DNS, accurate time, network access and certificate trust. Firmware provisioning and flashing require installer tools. |

The deployment uses one administrator password, revocable sessions and script tokens, separate device and broker credentials, and certificate validation for HTTPS and MQTT. Guest access can use optional HTTP on a trusted LAN to avoid installing a private certificate on visitors’ phones. DDP relies on permitted sender IPs and a temporary source lock. It has no cryptographic sender authentication.

The current deployment model is one locally managed installation. A hosted multi-site console, separate staff roles, unattended firmware updates, historical fleet analytics and customer billing would require additional work.

## What has been demonstrated

- **Current checkout.** Type checking, the production UI build and the native C++ DDP parser test passed. The automated unit run had 36 passes, zero failures and one Linux-only deployment test skipped on macOS. These checks ran on Node 26.13.0, while the project specifies Node 24.
- **Recorded stack validation.** October 2026 project records report passing full-stack integration, browser checks and builds for both firmware targets. The repository contains tests for enrollment, authorization, simulator pixel delivery, blackout, mapping, guest turns and newer effects. The earlier results cover the code at that time. The live stack and browser suites were not rerun for this brief.
- **Recorded hardware validation.** One original Wi-Fi ESP32 was flashed and observed enrolling, reporting authenticated heartbeats and publishing MQTT availability for over 150 seconds following a watchdog fix. The records leave Ethernet hardware, physical LED output, sustained frame rates, extended operation and outage recovery on real strings open for validation.

## Product directions to discuss

| Potential offering                     | What a buyer could use                                                        | First question to test                                                                                                              |
| -------------------------------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Interactive tree experience for venues | Phone drawing, exclusive turns and automatic return to the operator's show    | Will venues accept local Wi-Fi access, and how long should each visitor hold the tree during a busy event?                          |
| Installer setup and diagnostics tool   | Layout generation, wiring validation, live telemetry and pixel identification | How much setup time does it save on a second installation, and which existing controllers must it support?                          |
| Tree animation software                | Geometry-aware effects that survive rewiring and a standard RGB output path   | Can operators use it with their current receivers? Test address layout, packet handling and playback on named third-party hardware. |
| Pre-installation simulator             | Virtual controllers, inspectable pixel output and automated demo              | Would designers pay for the current output viewer, or do they need a preview of the whole installation in its physical shape?       |
| Complete local controller kit          | Pi deployment, admin UI, firmware and guest activity in one installation      | What installation and support effort remains after repeatable hardware tests, provisioning and recovery trials?                     |

For a product discussion, identify who buys each option, who installs it and what they can already use on day one. Compare the smallest field trial for each option, the extra engineering it requires and the evidence that would justify charging for it. The repository supplies implementation evidence. Customer demand, willingness to pay and support costs remain open questions.
