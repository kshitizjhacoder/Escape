# PROJECT ESCAPE

## Low-Poly Open-World Police Chase Game --- Complete Product & Technical Plan

**Document purpose:** Consolidated design, architecture, budget, development phases, TV mode, smartphone controller, implementation prompts, testing and deployment plan.

**Version:** 1.2
**Target:** Browser-based desktop/TV game with smartphone as wireless controller
**Development approach:** Claude Code + free/open-source technologies
**Budget objective:** Zero mandatory additional spending

---

# 1. Product vision

Project ESCAPE is a low-poly, first-person driving and police pursuit game. The player drives through an interconnected open city while police units detect, pursue, flank and attempt to intercept them.

The game runs in a browser. A computer connected to a television renders the game, while a smartphone on the same local Wi-Fi network acts as the controller.

The phone does **not** render the 3D game. It sends steering and button inputs to the game-running device. The TV/computer owns the game simulation, physics, rendering and police AI.

## Core experience (version 1)

- First-person cockpit camera, staying inside the vehicle.
- Low-poly open city with connected roads and intersections.
- One playable vehicle.
- Arcade-style driving, steering, braking and handbrake drifting.
- Civilian traffic.
- Police pursuit with coordinated AI behaviours.
- Five escalating heat levels.
- Escape by breaking line of sight and avoiding detection.
- Desktop keyboard controls and a phone controller from the first playable build (keyboard stays as a fallback).
- TV-friendly fullscreen display and large readable HUD.
- Single-player, local-first experience.

## Initial scope boundaries

This is not intended to be a GTA-sized commercial open world. The first release should be a compact but convincing procedural city with connected roads, repeatable driving, functioning police AI and a reliable controller connection.

Do not add online multiplayer, accounts, cloud saves, a large mission campaign or a native TV application to the first milestone. These can be future extensions.

## Later (not in version 1)

These features are valuable but are not needed for the first release. Add them only after Milestone D is complete:

- Day/night cycle and rain
- Mission objectives and progressive difficulty scaling
- Navigation indicator
- Graphics presets beyond low and medium
- Native TV application

---

# 2. Product requirements

## 2.1 Player vehicle and first-person camera

The player drives a low-poly car with a cockpit containing:

- Dashboard and speed display.
- Steering wheel.
- Windshield and visible hood.
- Basic mirrors and interior details.
- Wheel and steering animation.
- Subtle camera movement from acceleration, road bumps and collisions.

The camera remains inside the cockpit. Optional look-around controls must not allow the camera to leave the vehicle.

### Keyboard controls

| Input | Action |
|---|---|
| W / Up Arrow | Accelerate |
| S / Down Arrow | Brake / reverse |
| A / Left Arrow | Steer left |
| D / Right Arrow | Steer right |
| Space | Handbrake |
| C | Look around (version 1 uses C-key look only; see Section 9.4) |
| R | Reset vehicle |
| Escape | Pause |

The vehicle should use arcade-style handling initially: acceleration, braking, reverse, drag, rolling resistance, speed-sensitive steering, yaw, traction and handbrake drift. A fixed timestep should be used for physics.

**Physics decision:** the custom arcade controller moves the car. Rapier handles collision bodies only (colliders and contact response). Do not let Rapier also integrate the car's motion, so the vehicle is never simulated twice.

## 2.2 Open-world city

Build the city procedurally using seeded random generation.

City elements:

- Main roads and secondary roads.
- Connected intersections.
- Sidewalks and road markings.
- Residential, commercial and industrial districts.
- Buildings with varied heights and silhouettes.
- Streetlights, signs and traffic signals.
- Parking areas and alternate routes.
- Optional alleys and shortcuts.

Represent road connectivity as a graph:

- Nodes represent intersections or route points.
- Edges represent traversable road segments.
- Edges have length, direction and optional lane metadata.
- Provide shortest-path and route-query utilities.

Use deterministic seeds so a city can be regenerated consistently. Use chunk-based world streaming: load nearby chunks and unload distant chunks. Ensure roads connect correctly across chunk boundaries.

## 2.3 Civilian traffic

Civilian vehicles should:

- Follow the road graph.
- Maintain following distance.
- Slow down for intersections and obstacles.
- Respect basic traffic signals.
- Avoid driving through buildings.
- Use pooled objects and distance-based activation.

Traffic density must be configurable to protect performance.

## 2.4 Advanced police AI

Police vehicles must use the road graph rather than steering directly through buildings toward the player's coordinates.

Use a finite-state machine for each police vehicle and a central `PursuitDirector` to coordinate units.

### Police states

1. **Patrol:** move around the city.
2. **Detection:** evaluate distance, field of view and line of sight.
3. **Pursuit:** follow a road route toward the player's known position.
4. **Flank:** approach using an alternate connected route.
5. **Interception:** select a valid point ahead of the player.
6. **Roadblock:** deploy units at valid road locations ahead of the player.
7. **Search:** investigate the last known player position after losing visual contact.
8. **Return to patrol:** resume normal movement after pursuit ends.

Detection should use configurable distance, field of view and line-of-sight checks. Police should remember the last known player position. They must not magically know the player's current location after losing visual contact.

The PursuitDirector should:

- Assign different roles to different units.
- Avoid assigning every unit the same tactic.
- Predict likely player movement using current velocity and road topology.
- Choose interception points reachable through the road graph.
- Place roadblocks ahead of the player, never directly on top of them.
- Enforce spawn limits and cooldowns.
- Avoid visibly spawning police beside the player.

### Heat levels

| Heat | Response |
|---|---|
| 0 | No active pursuit |
| 1 | One patrol unit |
| 2 | Multiple pursuit units |
| 3 | Coordinated flank attempts |
| 4 | Roadblocks and interception |
| 5 | Full pursuit coordination |

Escalation should improve police coordination and tactics, not merely increase vehicle speed.

### Escape behaviour

If the player breaks line of sight and stays outside detection range for a configurable period:

- Police transition to search.
- Police investigate the last known location.
- Search expires after a configurable duration.
- Pursuit ends and heat gradually decreases.

## 2.5 Game interface and progression

Implement:

- Main menu.
- Start game.
- Pause and resume.
- Restart.
- Settings.
- Game-over screen.
- Speedometer and gear indicator.
- RPM display.
- Heat indicator.
- Pursuit status.
- Police proximity indicator.
- Survival timer.
- Score and best score.

Scoring can reward survival duration, distance travelled during pursuit, near misses and successful escapes. Store local settings and best score using `localStorage`.

## 2.6 Audio and atmosphere

Use the Web Audio API and original/synthesized audio where possible:

- Engine sound that responds to RPM.
- Acceleration and deceleration.
- Tire skid.
- Collision.
- Police sirens.
- Ambient city sound.
- UI sounds.

Do not use copyrighted or unlicensed music or audio. Add volume controls.

Visual polish for version 1: low-poly materials, fog, sky, basic lighting, streetlights, road markings. Keep the first-person view unobstructed.

## 2.7 Starting gameplay values (GameConfig)

These are starting values to tune during playtesting. Put them in one `GameConfig` file so none are hard-coded.

| Setting | Starting value |
|---|---|
| Police detection range | 60 m |
| Police field of view | 110° |
| Lose-contact delay before search | 4 s |
| Search duration before pursuit ends | 20 s |
| Heat 1 police units | 1 |
| Heat 2 police units | 2 |
| Heat 3 police units | 3 |
| Heat 4 police units | 4 |
| Heat 5 police units | 6 |
| Police spawn cooldown | 8 s |
| Roadblock distance ahead of player | 80–150 m |
| Active civilian cars (low preset) | 30 |
| Phone input rate | 30 messages per second |
| Phone heartbeat interval | 500 ms |
| Neutral input timeout | 1.5 s without heartbeat |

---

# 3. TV gaming and smartphone controller

## 3.1 Intended experience

The preferred first implementation is:

- A laptop or desktop computer runs the game.
- HDMI connects the computer to the television.
- The television displays the game in fullscreen.
- A smartphone opens a controller web page.
- Both devices connect to the same local Wi-Fi network.
- A local Node.js server coordinates pairing and input messages.

This is more reliable as a first target than depending on the browser and GPU capabilities of an unknown Smart TV.

## 3.2 Architecture

```text
                 TELEVISION DISPLAY
                         |
                  HDMI from computer
                         |
                GAME-RUNNING COMPUTER
                         |
              +----------------------+
              | Project ESCAPE       |
              |                      |
              | Three.js renderer    |
              | Shared game engine   |
              | Vehicle simulation   |
              | City and traffic     |
              | Police AI            |
              | Game HUD and menus   |
              +----------------------+
                         |
                 Local WebSocket
                         |
              +----------------------+
              | Node.js local server |
              |                      |
              | Session management   |
              | Pairing codes        |
              | Input validation     |
              | Heartbeats/timeouts  |
              +----------------------+
                         |
                    Local Wi-Fi
                         |
              +----------------------+
              | Smartphone           |
              |                      |
              | Touch controller     |
              | Steering             |
              | Accelerate / brake   |
              | Handbrake / pause    |
              | Connection status    |
              +----------------------+
```

The game simulation remains on the computer. The phone only sends control inputs. This avoids streaming video or sending 3D assets to the phone.

## 3.3 Controller design

Mobile controller controls:

- Virtual steering wheel (touch drag). Touch is the default steering method.
- Hold-to-accelerate.
- Hold-to-brake.
- Handbrake.
- Pause.
- Restart/reconnect.
- Connection indicator.
- Optional vibration feedback where the browser supports it (Android Chrome only; not available on iOS Safari).

Tilt steering is an optional later addition. On iPhone it needs a secure (HTTPS) context, which a LAN HTTP page does not provide.

Use Pointer Events for touch controls. Inputs must be released when touch ends, the page loses focus, the controller disconnects or a heartbeat expires.

Example input message:

```json
{
  "type": "input",
  "seq": 1042,
  "timestamp": 1734420000123,
  "steering": -0.7,
  "throttle": 1,
  "brake": 0,
  "handbrake": false
}
```

The server must:

- Clamp numeric values to their allowed ranges (steering -1 to 1; throttle, brake 0 to 1).
- Reject messages with unknown fields, wrong types or malformed JSON.
- Drop any message whose `seq` is older than the last accepted message, so stale or out-of-order input is ignored.

## 3.4 Pairing flow

1. Start the game. The local server starts on the computer and binds to the laptop's LAN address.
2. The game's load screen shows a QR code, the LAN address and the 6-digit code.
3. Scan the QR code with the phone's camera. The link opens the controller page with the one-time code.
4. The server checks that the phone is on the same Wi-Fi. If not, it refuses with "Phone is not on the same Wi-Fi as this computer."
5. The server checks the code. A code is valid for 60 seconds. After 5 wrong attempts the code is locked for 60 seconds.
6. The controller connects over WebSocket and receives a session token. Only this connection can send input.
7. The TV shows "Controller connected" and the player starts the game.

A short-lived pairing code is preferable to an unrestricted control endpoint.

Pairing rules (starting values):

- Code: 6 digits.
- Expiry: 60 seconds, then a new code is needed.
- Wrong attempts: 5. After that the code is locked for 60 seconds.
- Each session has one primary controller. A second phone is refused while one is connected.
- A phone that is not on the same Wi-Fi is refused (see the Wi-Fi check below).

**Wi-Fi check:** browsers cannot read the Wi-Fi network name, so the server checks the network address instead. The phone's address must be a private address on the same network as the laptop (for example 192.168.1.x). Otherwise the connection is refused. Limits: guest Wi-Fi, client isolation, VPNs or mobile data can cause a refusal even when the phone is nearby. The refusal message must say this.

**QR code option:** the default QR code contains the controller address and the one-time code. For shared spaces, a URL-only option is available: the QR code opens the controller page, and the phone then asks for the 6-digit code shown on the TV.

**IP address changes:** the QR code encodes the laptop's LAN address. If the address changes (for example after reconnecting to Wi-Fi), the server restarts and the load screen shows a new QR code and address. The typed 6-digit code is the fallback.

## 3.5 Networking choices

| Option | Description | Recommendation |
|---|---|---|
| Same Wi-Fi + WebSocket | Local computer hosts the game and controller connection | Best first version |
| Cloud server | Devices connect through an internet service | Not needed initially |
| Bluetooth | Phone communicates directly over Bluetooth | Not needed initially |

GitHub Pages can host static game files, but it cannot itself host the local WebSocket server. For the TV + phone local experience, use a small Node.js server on the computer. The server can serve the built game and controller page from the same local origin.

## 3.6 Smart TV compatibility

A TV browser may support WebGL but still have limited GPU performance, memory, browser APIs or input behaviour. Compatibility must be tested on the actual TV model.

Recommended sequence:

1. Laptop/desktop connected to TV over HDMI.
2. Test fullscreen and controller pairing.
3. Test direct Smart TV browser only after the game is stable.
4. Consider a native Android TV application only if the TV browser is unsuitable.

The TV's operating system and model are not yet known, so direct-TV compatibility cannot be guaranteed.

---

# 4. Technology stack

| Technology | Purpose | Cost |
|---|---|---|
| Three.js (`three`) | 3D rendering | Free |
| TypeScript | Application and game code | Free |
| Vite | Development server and build | Free |
| Rapier 3D (`@dimforge/rapier3d-compat`) | Collision bodies and contact response | Free |
| Vitest | Unit and integration tests | Free |
| Playwright | Headless browser tests and screenshots, so the app can be checked automatically | Free |
| Node.js | Local WebSocket and session server | Free |
| `ws` | WebSocket server and client library | Free |
| `qrcode` | Pairing QR code generation | Free |
| Web Audio API | Audio | Browser API |
| Blender | Optional model creation | Free |
| Git and GitHub | Source control | Free |
| GitHub Pages | Static hosting for the desktop version | Free |

Useful documentation:

- Three.js: https://threejs.org/docs/
- Rapier: https://rapier.rs/docs/
- Vite: https://vite.dev/guide/
- Vitest: https://vitest.dev/
- Playwright: https://playwright.dev/
- Node.js: https://nodejs.org/
- Blender: https://www.blender.org/
- GitHub Pages: https://pages.github.com/

No paid API is required for gameplay. Claude Pro is used during development; players do not need Claude or an AI API to play.

---

# 5. Recommended project architecture

```text
project-escape/
├── public/
│   └── assets/
│       ├── models/
│       ├── textures/
│       └── audio/
│
├── index.html                  # desktop and TV game entry point
├── controller.html             # phone controller entry point (separate page)
│
├── src/                        # game client (runs on the computer/TV)
│   ├── main.ts                 # starts the game client
│   ├── core/
│   │   ├── Game.ts             # top-level game object
│   │   ├── GameLoop.ts         # fixed-timestep loop
│   │   ├── SceneManager.ts     # Three.js scene, renderer and resize
│   │   ├── InputManager.ts     # merges keyboard and phone input
│   │   ├── AssetManager.ts     # loads models, textures and audio
│   │   ├── EventBus.ts         # typed game events
│   │   └── GameConfig.ts       # tunable values (Section 2.7)
│   │
│   ├── vehicle/
│   │   ├── PlayerVehicle.ts    # the car as a game object
│   │   ├── VehiclePhysics.ts   # arcade handling (moves the car)
│   │   ├── VehicleController.ts# turns input into vehicle commands
│   │   ├── VehicleCamera.ts    # cockpit camera
│   │   ├── Cockpit.ts          # dashboard and steering wheel model
│   │   └── VehicleDamage.ts
│   │
│   ├── world/
│   │   ├── CityGenerator.ts    # builds the whole city from a seed
│   │   ├── RoadGenerator.ts
│   │   ├── BuildingGenerator.ts
│   │   ├── Intersection.ts
│   │   ├── RoadGraph.ts        # road network and shortest paths
│   │   ├── WorldStreamer.ts    # loads and unloads chunks
│   │   └── TrafficManager.ts   # civilian cars
│   │
│   ├── police/
│   │   ├── PoliceVehicle.ts    # the police car as a game object
│   │   ├── PoliceStateMachine.ts # states and transitions only
│   │   ├── PoliceAI.ts         # per-unit decisions (route, target)
│   │   ├── PursuitDirector.ts  # coordinates all units and roles
│   │   ├── DetectionSystem.ts  # distance, field of view, line of sight
│   │   ├── InterceptionSystem.ts
│   │   ├── RoadblockManager.ts
│   │   └── PoliceSpawner.ts
│   │
│   ├── physics/
│   │   ├── PhysicsWorld.ts     # Rapier world, fixed step
│   │   └── CollisionManager.ts # collision events
│   │
│   ├── gameplay/
│   │   ├── GameState.ts
│   │   ├── HeatSystem.ts
│   │   ├── MissionManager.ts   # later (not version 1)
│   │   ├── ScoreManager.ts
│   │   └── SaveManager.ts      # localStorage settings and best score
│   │
│   ├── audio/
│   │   └── AudioManager.ts
│   │
│   ├── networking/             # client side of the controller link
│   │   ├── NetworkClient.ts    # WebSocket connection to the local server
│   │   ├── InputProtocol.ts    # message types and validation shared with server
│   │   └── ConnectionManager.ts# pairing state, reconnect, heartbeat
│   │
│   ├── ui/
│   │   ├── MainMenu.ts
│   │   ├── HUD.ts              # in-game HUD (desktop and TV)
│   │   ├── Speedometer.ts
│   │   ├── HeatIndicator.ts
│   │   ├── PauseMenu.ts
│   │   ├── TVLayout.ts         # larger fonts and safe margins for TV mode
│   │   └── PairingScreen.ts    # QR code, address and 6-digit code
│   │
│   └── utils/
│       ├── MathUtils.ts
│       ├── SeededRandom.ts
│       └── PerformanceMonitor.ts
│
├── controller/                 # phone controller app (separate small web app)
│   ├── src/
│   │   ├── main.ts             # controller entry point
│   │   ├── TouchController.ts  # steering, throttle, brake, handbrake
│   │   ├── ControllerUI.tsx    # or plain DOM: status, pause, reconnect
│   │   └── InputSender.ts      # sends validated input at 30 Hz
│   └── index.html              # served as controller.html
│
├── server/                     # local Node.js server (built with tsc or tsx)
│   ├── index.ts                # starts HTTP and WebSocket on the LAN address
│   ├── WebSocketServer.ts
│   ├── SessionRegistry.ts      # pairing codes, sessions, expiry
│   └── InputValidator.ts       # validation, clamping, sequence checks
│
├── tests/
│   ├── unit/                   # Vitest
│   └── e2e/                    # Playwright
├── package.json
├── tsconfig.json
├── vite.config.ts
└── README.md
```

**Entry points:**

- Game (desktop and TV): `index.html` → `src/main.ts`, built by Vite.
- Phone controller: `controller.html` → `controller/src/main.ts`, built by Vite, served by the local server.
- Local server: `server/index.ts`, run with `npm run server` (built with `tsc` or started with `tsx`).

Keep modules small and focused. Do not create a giant game file. Separate simulation from rendering, use typed interfaces and events, and keep the game engine independent of whether inputs originate from keyboard or phone.

---

# 6. Budget

## 6.1 Zero-cost software approach

| Expense | Estimated additional cost |
|---|---|
| Three.js | ₹0 |
| TypeScript | ₹0 |
| Vite | ₹0 |
| Rapier | ₹0 |
| Playwright | ₹0 |
| Blender | ₹0 |
| Free/procedural assets | ₹0 |
| Local Node.js server | ₹0 |
| `ws` and `qrcode` libraries | ₹0 |
| GitHub | ₹0 |
| GitHub Pages | ₹0 |
| Web Audio API | ₹0 |
| Claude API | Not required |
| Existing Claude Pro | Already subscribed |

## 6.2 Optional spending

| Optional item | Planning estimate |
|---|---|
| Custom domain | ₹800–₹1,500/year |
| Premium 3D/audio assets | ₹0–₹3,500 |
| Optional asset purchases overall | Keep within ₹5,000 |

**Recommended additional budget: ₹0–₹5,000**, assuming a computer, TV, smartphone, Wi-Fi and Claude Pro subscription are already available.

This is a planning estimate, not a vendor quote. Asset prices and domain renewals vary.

## 6.3 Hardware caveat

If a computer and TV are already available, use HDMI and the phone as controller.

If the goal is to run directly on a Smart TV without a computer, hardware costs depend on the TV's existing capabilities or any additional device required. No hardware purchase is included in the ₹0–₹5,000 software budget.

---

# 7. Development plan and phases

The implementation should be incremental. Do not ask Claude Code to build the whole game in one prompt.

| Phase | Deliverable | Planning estimate |
|---|---|---|
| 0 | Project setup and runnable Three.js scene | 15–30 min |
| 1 | Procedural city and road graph, plus performance benchmark | 3–6 hours |
| 2 | Vertical slice: player vehicle, cockpit and driving physics on a flat test road | 4–8 hours |
| 2b | Phone link: QR pairing on the load screen, Wi-Fi check, phone steering of the vertical slice (Section 3.4) | 3–5 hours |
| 3 | Civilian traffic | 2–5 hours |
| 4a | Police patrol and detection | 3–6 hours |
| 4b | Police pursuit, flank, interception and roadblocks | 3–6 hours |
| 5 | HUD, menus, scoring and gameplay | 2–5 hours |
| 6 | Audio, atmosphere and optimization | 3–6 hours |
| 7 | QA and deployment | 2–5 hours |
| 8 | TV interface and pairing screen | 2–4 hours |
| 9 | Mobile controller | 3–6 hours |
| 10 | Local WebSocket server and security | 3–6 hours |

These are rough planning estimates for implementation and initial verification, not guaranteed completion times. Debugging, integration and visual refinement may add significant time. Police AI (Phases 4a and 4b) is the most likely to overrun. Add a contingency of about 30 percent to the total. If time runs short, cut the optional items in Section 1 "Later" first, then reduce traffic and police counts, not the police state machine.

A realistic part-time target is approximately 4–8 weeks.

## 7.1 Mapping phases to milestones and build order

Three numbering systems are used in this plan. This table shows how they match.

| Phase (Section 7) | Milestone (Section 11) | Build order (Section 13) |
|---|---|---|
| 0, 2 | Milestone A: Driving prototype (vertical slice on a flat test road) | 1 |
| 2b, 9, 10 | Milestone C: phone controller (built early, right after the slice) | 2 |
| 1 | Milestone A: procedural city | 3 |
| 3 | Milestone A (traffic for a realistic drive) | 4 |
| 4a, 4b | Milestone B: Police pursuit | 5 |
| 5, 6 | Milestone B (UI and polish) and Milestone D (quality) | 6 |
| 8 | Milestone C: TV mode | 7 |
| 7 | Milestone D: Release | 8 |

Phase numbers are used in the prompts. Milestones are the acceptance checks. The build order is the sequence to follow. Prompts 9 and 10 (phone app and server) are run in Phase 2b, straight after Prompt 2.

## 7.2 Phase gates

A phase is done only when every check in its gate passes. Do not start the next phase until the gate passes.

| Phase | Check | How |
|---|---|---|
| 0 | Scene runs with no errors | `npm run typecheck`, `npm run dev`, Playwright screenshot with zero console errors |
| 1 | Road graph is connected; city runs; performance recorded | Unit test: every node reachable from every other node within a chunk; frame time and draw calls on the target laptop recorded in the README |
| 2 | Driving feels right and is frame-rate independent | Playwright holds W for 5 s and checks speed; the same distance is covered at 30 and 60 FPS in simulated time; R resets to the spawn point |
| 2b | Phone link works end to end | Playwright pairs a phone page using the load-screen code; a phone on a different network is refused with the Wi-Fi message; steering and throttle from the phone move the car; disconnecting neutralizes the car within 1.5 s |
| 3 | Traffic obeys the road | Test: no car sits inside a building bounding box; 5 minutes of driving with no player-traffic collision bug |
| 4a | Police detect correctly | Test: the player inside the 60 m, 110° cone is detected and the player outside is not; a unit loses sight after 4 s |
| 4b | Pursuit works | Test: roadblocks land 80–150 m ahead on a road; flank and interception take different routes. Human playtest: escape possible at heat 1, catch likely at heat 5 |
| 5–6 | No leaks; stable performance | Heap snapshot before and after a 10-minute drive; memory growth under 100 MB |
| 7 | Release works | Full Playwright suite passes; production build loads from the GitHub Pages subpath |
| 8–10 | Phone link is safe | Pairing works; a bad Origin is rejected; 5 wrong codes lock the session; disconnect neutralizes input within 1.5 s |

## 7.3 Stop rule

If a gate fails twice, cut scope rather than adding time. Cut the "Later" list in Section 1 first, then reduce traffic and police counts. Do not remove the police state machine.

## 7.4 Language choice

**TypeScript is the chosen language.** Reasons:

- Browsers run JavaScript natively, so players need nothing installed.
- Three.js and Rapier both have browser-ready packages. Rapier's physics engine runs as WebAssembly, so the heavy physics work is already fast.
- The Node.js server uses the same language, so the pairing and input message types can be shared between the game and the server.

Alternatives, one line each:

- **Godot (GDScript):** fastest to prototype, but web export is heavier and the phone-controller link takes more work.
- **Unity (C#):** strong 3D tools, but WebGL builds are large and slow to load.
- **Java:** not a browser language. It would need a transpiler or a desktop-only build, which fails the TV-and-phone-in-a-browser goal.
- **Rust to WebAssembly:** fastest runtime, but slowest to build. Not worth it for this scope.

---

# 8. Claude Code implementation prompts

Use one prompt at a time. After each phase, run the application, inspect it, test it and fix issues before proceeding.

## Prompt 0 --- Project architect and setup

```text
You are the lead game-engineering architect for Project ESCAPE, a browser-based low-poly first-person open-world police chase game. We will use Three.js, TypeScript, Vite, Rapier 3D (@dimforge/rapier3d-compat), Vitest and Playwright. This project must have zero mandatory paid dependencies and no paid APIs, and no proprietary paid assets. The desktop game has no backend. The optional phone controller mode adds a small local Node.js server, described in Prompt 10; do not build that server in this prompt.

First inspect the existing repository and environment. Do not overwrite existing work blindly. Create the project structure and establish strict TypeScript, Vite, Vitest, Playwright and lint/type-check scripts. Use modular architecture with separate core, vehicle, world, police, physics, gameplay, audio, UI and utilities modules.

Engineering requirements:
1. Use delta-time-based updates and a fixed timestep for physics.
2. Separate simulation from rendering.
3. Avoid giant files, circular dependencies and global mutable state.
4. Use deterministic seeded random generation.
5. Provide typed interfaces for systems and events.
6. Add error handling and useful logs.
7. Support desktop keyboard controls.
8. Keep all dependencies free and browser compatible.
9. Write a README with setup and development commands.
10. Do not create fake placeholder implementations that claim to work.
11. Put every tunable value in a GameConfig file, not in the code.
12. Configure Playwright so that a test can open the game, take a screenshot and collect console errors.

Create the initial runnable application with a basic Three.js scene, renderer, camera, resize handling and game loop. Install dependencies, run type checking, tests and production build. Fix all errors. Report files created, commands executed, test results and remaining limitations. Do not begin implementing the complete game yet.
```

## Prompt 1 --- Procedural city generator

```text
Continue Project ESCAPE. Inspect the existing code and implement a procedural low-poly open-world city. Generate an interconnected road grid with main roads, side roads, four-way intersections, sidewalks, buildings of varied height, streetlights, parking lots and distinct residential, commercial and industrial zones.

Create RoadGenerator, RoadGraph, BuildingGenerator, CityGenerator and WorldStreamer as separate modules. Represent road connectivity as a weighted graph with nodes at intersections and edges representing traversable road segments. Expose road queries and shortest-path utilities for future traffic and police navigation.

Use seeded randomness so the city is reproducible. Use original procedural geometry, shared materials and instancing wherever useful. Avoid expensive per-frame object creation. Implement chunk-based loading and unloading around a configurable world radius. Maintain connected roads across chunk boundaries.

Create a playable test scene with a visible road network and buildings. Add unit tests for road connectivity, seeded generation and graph pathfinding. Run the app, inspect for visual and console errors, type-check and build. Do not implement police AI yet.

Finally, run a performance benchmark of the city alone (frame time and draw calls on the target laptop, in its default graphics preset). Record the numbers in the README. The results set the budget for the later phases.
```

## Prompt 2 --- Vehicle physics and cockpit

```text
Implement the complete playable player vehicle in Project ESCAPE. Use a low-poly car model made from original procedural geometry initially, including chassis, wheels, windshield, steering wheel, dashboard, mirrors and interior details.

Implement arcade vehicle handling with acceleration, braking, reverse, drag, rolling resistance, steering sensitivity based on speed, handbrake drift, yaw rotation, traction and collision response. Use a fixed physics timestep. The custom arcade controller moves the car. Use Rapier for collision bodies and contact response only. Do not let Rapier also integrate the car's motion.

Create PlayerVehicle, VehicleController, VehiclePhysics, VehicleCamera, Cockpit and VehicleDamage. The camera must remain inside the cockpit at all times. Use C-key look around only for version 1. Do not use mouse look or Pointer Lock. Add suspension-like visual movement and subtle camera vibration.

Controls: W/S acceleration and braking, A/D steering, Space handbrake, C look around, R reset, Escape pause. Prevent browser scrolling while game controls are active. Add speedometer and gear display.

Implement collision with city objects and roads. Test driving, reversing, turning, collisions, reset and frame-rate independence. Run type checks, tests and production build. Fix all discovered issues.
```

## Prompt 3 --- Civilian traffic

```text
Implement civilian traffic for Project ESCAPE using the existing RoadGraph. Create a TrafficManager and TrafficVehicle system. Spawn low-poly civilian cars on connected roads. Each car should follow road paths, maintain safe following distance, slow down for intersections and obstacles, obey traffic signals and avoid collisions. Implement simple lane assignment and deterministic traffic spawning. Use pooled objects, configurable traffic density and distance-based activation/deactivation. Ensure vehicles never drive through buildings or take impossible shortcuts across the city. Include a debug visualization for traffic routes. Test path following, intersections, stopping distances and vehicle collisions. Verify that player vehicle controls and cockpit camera still work. Run tests, type-check and production build.
```

## Prompt 4 --- Advanced police AI

```text
Build 4a first, check its gate, then 4b.

Implement the advanced police pursuit system in Project ESCAPE. This is the core gameplay feature. Build a modular AI architecture using finite-state machines and a central PursuitDirector.

Police vehicles must use the RoadGraph for route planning and must drive on roads rather than directly steering through buildings. Implement patrol, detection, pursuit, flank, interception, roadblock, search and return-to-patrol states.

Detection must use the values in GameConfig (distance, field of view, line of sight). Maintain a last-known player position and lose visual contact after the configured delay. Police must search the last-known location instead of magically tracking the player.

The PursuitDirector must coordinate multiple units, assign different roles and prevent all units from choosing the same tactic. Use predicted player position and available road routes to plan interception points. Roadblocks must spawn ahead at valid road graph locations, never directly on top of the player. Flanking units should approach from alternate connected routes.

Implement police vehicle movement with speed control, steering, braking, traffic awareness, obstacle avoidance, collision response, siren and flashing emergency lights.

Create a heat system with five escalating levels using the unit counts in GameConfig. Each level increases police response capability, not simply vehicle speed. Add configurable police spawn limits and cooldowns. Police must not spawn visibly beside the player.

Implement escape mechanics: if the player breaks line of sight and stays outside detection range for the configured duration, police enter search mode. If the search expires, pursuit ends and heat gradually decreases.

Create debug tools to display each police vehicle's state, target, assigned role, planned route and detection status. Add tests for state transitions, detection, unit assignments, roadblock placement and lost-target behaviour. Run the game and verify the pursuit actually works. Do not simulate AI using teleportation or scripted movement that only looks convincing.
```

## Prompt 5 --- Game UI and progression

```text
Build the complete gameplay UI for Project ESCAPE. Create a polished low-poly arcade driving interface that does not obstruct the first-person windshield view. Implement a main menu, start game button, pause menu, restart, resume, settings and game-over screen. Add a speedometer, gear indicator, RPM display, heat level, pursuit status, police proximity indicator, survival timer and score.

Implement a scoring system based on survival duration, distance travelled during pursuit, near misses and successful escapes. Persist settings and best score using localStorage. Do not add mission objectives, difficulty scaling or a navigation indicator in this prompt; those are in the "Later" list in Section 1.

Make all UI responsive for desktop browser sizes, ensure keyboard focus and menu navigation work, and handle pause/resume correctly without simulation continuing in the background. Test persistence, game state transitions, score calculations and all menu actions. Run type checking and production build.
```

## Prompt 6 --- Audio and atmosphere

```text
Polish Project ESCAPE visually and acoustically without sacrificing performance. Add a cohesive low-poly art direction, basic lighting, shadows, fog, sky, ambient city atmosphere, streetlights, road markings and building variety. Do not add a day/night cycle or rain in this prompt; those are in the "Later" list in Section 1.

Use Web Audio API to create or synthesize original engine loops, acceleration and deceleration effects, tire skid, collisions, police sirens, ambient city noise and UI sounds. Do not use copyrighted music or unlicensed audio. Record the license of every asset in an assets file. Add sound controls and master volume settings.

Add subtle cockpit effects including steering wheel rotation, speed vibration, collision shake, dashboard lights and windshield effects. Keep the first-person camera inside the vehicle.

Optimize draw calls, geometry reuse, shadows, materials, chunk streaming and AI update frequencies. Use the low graphics preset as the default, with shadows off. Add a medium preset and an FPS/performance debug overlay. Test on a normal desktop browser, monitor memory growth during driving and confirm that long gameplay sessions do not cause runaway object creation. Run all checks and production build.
```

## Prompt 7 --- QA and deployment

```text
Act as the release engineer for Project ESCAPE. Audit the entire game rather than adding new features. Run type checks, automated tests, Playwright end-to-end tests, production build and dependency/security audit. Fix broken systems, incorrect asset paths, console errors, unhandled exceptions, memory leaks, camera clipping, physics instability, police navigation bugs, chunk boundary issues and UI problems.

Perform end-to-end gameplay verification: start the game, drive around the city, collide with objects, encounter civilian traffic, trigger police detection, survive escalating pursuit, experience flank and roadblock behaviour, break line of sight, escape, restart and pause/resume. Use Playwright to capture a screenshot for each step.

Check that the application works from a production build served under a subpath suitable for GitHub Pages. Configure the Vite base path correctly and create a GitHub Actions workflow that builds and deploys the static site to GitHub Pages. No secrets or paid services are required.

Write a complete README covering installation, development, controls, architecture, tests, build, deployment and limitations. Do not claim that a feature works unless you have actually verified it. Provide a final test report with known bugs and performance limitations.
```

## Prompt 8 --- TV gaming mode

```text
Extend Project ESCAPE with a dedicated TV gaming mode. The game must support fullscreen 16:9 display, large readable HUD elements, safe screen margins, simplified menus and controller-friendly navigation. Add separate display modes for desktop, TV and mobile controller. The TV client must render the game and own the simulation. Do not render the 3D game on the phone. Show the QR code on the game's load screen, with the LAN address and the 6-digit pairing code. The QR code opens the controller page with the one-time code. Detect viewport changes and handle browser fullscreen restrictions gracefully. Keep keyboard controls available as a fallback. Test on desktop browsers with Playwright and document Smart TV browser compatibility requirements. Preserve the existing first-person cockpit camera and gameplay systems.
```

## Prompt 9 --- Mobile controller

```text
Implement a dedicated mobile controller web application for Project ESCAPE in the controller/ folder, served as controller.html. Use responsive HTML, CSS and TypeScript with touch-friendly controls. The controller must connect to the local Node.js WebSocket server using the 6-digit pairing code. Implement virtual steering by touch drag, throttle, brake, handbrake, pause and reconnect controls. Touch steering is the default. Do not implement tilt steering in this prompt.

Use pointer events for reliable press-and-hold controls and always release throttle/brake when touch ends, the page loses focus or the connection drops. Send compact validated input messages at 30 messages per second, each with a sequence number and timestamp. Implement a heartbeat every 500 ms and a connection status display. Support optional device vibration through the browser vibration API where supported (Android Chrome). Add a clear disconnect and reconnect workflow. The mobile interface must work in Android Chrome without requiring installation. Do not send game state or 3D assets to the mobile device. Test connection, disconnection, reconnection, simultaneous button input and stale-input safety.
```

## Prompt 10 --- Local WebSocket server

```text
Implement the local Node.js WebSocket session server for Project ESCAPE in the server/ folder, using the ws library. Use a lightweight TypeScript server. It must create game sessions, generate 6-digit pairing codes with a 60-second expiry, lock a code for 60 seconds after 5 wrong attempts, validate controller connections, associate one primary controller with one TV game session and reject unauthorized connections.

Reject connections whose Origin header is not the local game origin. Refuse any phone whose address is not on the same private network as the laptop, and return the message "Phone is not on the same Wi-Fi as this computer." Bind the server to the LAN address, not 0.0.0.0. Print the LAN address and pairing code for the TV screen.

Add heartbeat every 500 ms, a 1.5-second timeout that sends neutral input, input validation, rate limiting, input clamping and sequence-number checks. Neutralize inputs on disconnect. Restrict the server to the local network by default, document network firewall requirements and avoid exposing it publicly. Serve the built TV game and controller page from the local server, so both devices use the same origin and assets.

Add tests for pairing expiry, lockout after wrong attempts, unauthorized access, bad Origin headers, malformed messages, stale sequence numbers, rate limits, disconnects and session cleanup. Never allow remote controller input to modify arbitrary game state or execute code. Document local setup and troubleshooting, including what to do when the laptop's IP address changes.
```

## Reusable debugging prompt

```text
Act as a senior game-engine debugging engineer. Investigate the issue I have reported using the existing source code, browser console errors and reproduction steps. First identify the root cause. Do not blindly rewrite entire modules or remove existing functionality. Fix the underlying issue, add a regression test where possible, and verify that previously working features remain functional. Run type checks, automated tests and production build. Explain the root cause, files changed, fix and any remaining limitations.
```

---

# 9. Development workflow

## Initial setup

Install Node.js LTS and Git if they are not already installed.

```bash
mkdir project-escape
cd project-escape
claude
```

Give Claude Code Prompt 0.

After project setup:

```bash
npm install
npm run dev
```

Use the local development URL printed by Vite.

Verification commands (the exact scripts should be created during setup):

```bash
npm run typecheck
npm run test
npm run test:e2e
npm run build
```

## 9.1 Repeatable development loop

1. Give Claude one phase prompt.
2. Let it inspect and modify the repository.
3. Run the application locally.
4. Test the actual game in the browser, using Playwright where possible.
5. Capture screenshots and console errors.
6. Give Claude the debugging prompt with the exact issue.
7. Verify the fix and rerun tests.
8. Commit the working version to Git.
9. Move to the next phase only when the current phase is stable.

Example Git workflow:

```bash
git add .
git commit -m "Complete procedural city foundation"
```

Do not accept a claim that a feature works just because code was generated. Verify it in the running application.

## 9.2 Repository hygiene

- Add `node_modules/`, build output and local environment files to `.gitignore` before the first commit.
- Keep a record of the license for every asset in `public/assets/LICENSES.md`.

## 9.3 Hardware check before Phase 1

Before the first benchmark, confirm that the laptop's HDMI output works with the TV. This is required for Milestone C and is cheap to check now.

## 9.4 Controls decisions for version 1

- Look around: C key only. Mouse look is not used in version 1, which avoids Pointer Lock.
- Pause: Escape. This is also why mouse look was dropped, since browsers release Pointer Lock when Escape is pressed.

---

# 10. Quality and security requirements

## Performance

Initial target:

- Aim for stable 60 FPS on the target laptop with the low preset, and on a reasonably capable desktop with the medium preset.
- Provide lower graphics settings for weaker hardware.
- Reuse geometry and materials.
- Use instancing where appropriate.
- Pool frequently created objects.
- Limit active traffic and police units (Section 2.7).
- Stream nearby world chunks.
- Update distant AI less frequently.
- Avoid memory leaks and per-frame allocations.

60 FPS is a target, not a guarantee. The target laptop uses an integrated AMD Radeon GPU (see Section 12, item 4). Shadows, traffic and police are the most likely causes of frame drops, so measure after each phase.

## Networking safety

- Use 6-digit pairing codes with a 60-second expiry and a lockout after 5 wrong attempts.
- Check the Origin header on every WebSocket connection. Reject any origin that is not the local game origin, to prevent cross-site WebSocket hijacking from other web pages open on the TV browser.
- Bind the local server to the LAN address, not 0.0.0.0.
- Refuse any phone that is not on the same private network as the laptop, and show "Phone is not on the same Wi-Fi as this computer."
- Validate every incoming message: reject unknown fields, wrong types and malformed JSON.
- Clamp steering, throttle and brake values to their allowed ranges.
- Use sequence numbers and timestamps. Drop stale or out-of-order input.
- Limit message frequency to 30 per second.
- Require a heartbeat every 500 ms. Neutralize inputs after 1.5 seconds without one.
- Neutralize inputs on disconnect or timeout.
- Reject unauthorized sessions.
- Do not expose the local server publicly.
- Do not allow controller messages to execute code or modify arbitrary game state.

## Browser and device compatibility

- Desktop Chrome is the initial development target.
- Android Chrome is the initial phone controller target.
- iPhone Safari works for touch controls, but it has no vibration API and does not allow tilt steering over plain HTTP.
- TV browser support must be tested on the actual TV.
- Fullscreen must be initiated through a user interaction where required by the browser.
- Browser vibration support is optional and device-dependent.
- Local network access, firewall rules and Wi-Fi client isolation can affect phone-to-computer connectivity.

---

# 11. Release milestones and acceptance criteria

The numbers below are proposed starting checks. Adjust them after the Phase 1 benchmark.

## Milestone A --- Driving prototype

The first milestone is complete only when:

- Game opens in Chrome with no console errors.
- Low-poly city is visible through the windshield.
- Player can accelerate, brake, steer and reverse.
- Intersections can be navigated.
- Collision with obstacles works.
- Speedometer works.
- A 30-minute drive runs without crashes, and memory growth stays under 100 MB after the first 5 minutes of play.
- Frame rate on the target laptop with the low preset averages at least 30 FPS in the city, and shows no long stalls above 200 ms.

Do not add advanced police AI before this milestone is stable.

## Milestone B --- Police pursuit

Complete when:

- Police detect the player within the configured range and field of view.
- Police follow valid road routes.
- Multiple units can pursue.
- Flanking and interception are distinguishable behaviours (for example, flank units arrive from a different road direction).
- Roadblocks appear at valid locations, 80–150 m ahead of the player, and never on top of the player.
- Police lose visual contact after the configured delay and move to the last known position.
- Search and escape mechanics work: pursuit ends after the search duration and heat decreases.
- Heat levels change police tactics and unit counts as set in Section 2.7.

## Milestone C --- TV and phone controller

Complete when:

- Game runs fullscreen on the TV display through the connected computer.
- The load screen shows the QR code, the LAN address and the 6-digit code.
- Pairing works with the QR code and with the typed code.
- Phone connects over local Wi-Fi.
- Steering, throttle, brake and handbrake work through the phone.
- Disconnecting the phone neutralizes vehicle input within 1.5 seconds.
- Reconnection works safely.
- A bad Origin header and a locked-out code are both rejected.
- A phone on a different network is refused with the Wi-Fi message.
- Keyboard fallback remains available.

## Milestone D --- Release

Complete when:

- Production build passes.
- Automated unit and Playwright tests pass.
- No critical browser console errors remain.
- README and controls are documented.
- GitHub Pages deployment works for the static desktop version.
- Local server instructions work for the TV/phone version, including the IP address change steps.
- Known limitations are documented honestly.

---

# 12. Decisions still to confirm

These choices do not block the initial desktop prototype, but they matter before finalizing the TV deployment.

1. **TV platform:** Android TV / Google TV, Samsung Tizen, LG webOS, or another platform.
2. **Game host:** Laptop or desktop connected over HDMI, or direct Smart TV browser.
3. **Phone:** Android or iPhone (both can use a browser controller, subject to browser support; see Section 10 for iPhone limits).
4. **Computer specifications (partly answered):** The target laptop is a Ryzen 5 5625U (6 cores, 12 threads) with 16 GB RAM and AMD Radeon integrated graphics. There is no discrete GPU. This sets the default graphics preset to low, with shadows off. Still to confirm: whether the laptop's HDMI port works with the TV, and the TV's model.

The recommended first implementation remains laptop/desktop + HDMI TV + smartphone controller.

---

# 13. Final recommendation

Build the game in this order:

1. Vertical slice: one car driving on a flat test road in the browser, with keyboard control.
2. Phone link: QR pairing on the load screen, the Wi-Fi check, phone steering and a safe stop.
3. Working low-poly city.
4. Civilian traffic.
5. Intelligent police pursuit.
6. Game UI and progression.
7. TV display mode.
8. Testing, optimization and deployment.

This sequence reduces risk. The game should first be fun to drive with a keyboard. The phone link is then built right after the vertical slice, so every later feature is tested with the phone as well as the keyboard.

**Project ESCAPE's first objective is a playable driving simulator, not a large collection of unfinished features.**
