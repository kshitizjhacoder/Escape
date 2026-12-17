# Project ESCAPE

Low-poly, first-person police chase game that runs in the browser. An optional phone acts as the controller over the same Wi-Fi network.

Design and build plan: `Project_ESCAPE_Complete_Design_and_Build_Plan.md`
Progress log: `PROGRESS.md`

## Requirements

- Node.js 20 or newer (tested with Node 24.14.0)
- npm (tested with npm 11.11.1)
- Chrome or Edge for development

## Setup

```bash
npm install
```

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | Starts the Vite development server on `http://127.0.0.1:5173` |
| `npm run typecheck` | Runs TypeScript in strict mode with no emit |
| `npm test` | Runs the Vitest unit tests |
| `npm run build` | Builds the production bundle into `dist/` |
| `npm run preview` | Serves the production build locally for checking |

## Project layout (current)

```text
index.html            game page
src/main.ts           starts the game and the frame loop
src/core/GameConfig.ts  tunable values (grows as systems are added)
src/core/GameLoop.ts  fixed-timestep accumulator
src/core/SceneManager.ts  Three.js renderer, scene and camera
tests/unit/           Vitest unit tests
```

The folders for vehicle, world, police, networking and controller are added in later phases, as listed in the design doc.

## Status

Phase 0 (setup and runnable scene) is in progress. See `PROGRESS.md`.
