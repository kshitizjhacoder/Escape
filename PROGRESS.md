# Project ESCAPE: Progress Log

This file records what has been built, what was checked, and what is still open.
It is updated after each step.

Last updated: 2026-12-17

## Current phase

**Phase 0: setup and runnable Three.js scene**, with the start of the vertical slice (a fixed-step loop and a flat test road).

Status: code written, type check, unit tests and production build pass. **The browser check is not done yet** (see "Open items").

## Environment

| Item | Version or detail |
|---|---|
| OS | Windows 11 Pro |
| Node.js | 24.14.0 |
| npm | 11.11.1 |
| Git | 2.45.2 |
| Project folder | `Project_ESCAPE\` |

## Dependencies installed

| Package | Version | Used for |
|---|---|---|
| three | 0.170.0 | 3D rendering |
| @types/three | 0.170.0 | TypeScript types for Three.js |
| typescript | 5.9.3 | Type checking |
| vite | 5.4.21 | Dev server and build |
| vitest | 2.1.9 | Unit tests |

Not yet installed: `@dimforge/rapier3d-compat` (needed in Phase 2), `ws` and `qrcode` (needed in Phase 2b), Playwright (needed for the browser check).

## Steps completed

| # | Step | Result |
|---|---|---|
| 1 | Checked folder and tools | Folder held only the design doc. Node, npm and Git are installed |
| 2 | Created `package.json` | Scripts: `dev`, `build`, `preview`, `typecheck`, `test` |
| 3 | Created `tsconfig.json` | Strict TypeScript with unused-code checks |
| 4 | Created `vite.config.ts` | Relative base path (`./`), dev server on `127.0.0.1:5173`, Vitest config |
| 5 | Created `.gitignore` | Excludes `node_modules/`, `dist/`, logs, environment files |
| 6 | Created `index.html` | Full-screen game container and an FPS counter |
| 7 | Created `src/core/GameConfig.ts` | Physics step (1/60 s), frame clamp, camera and pixel-ratio settings |
| 8 | Created `src/core/GameLoop.ts` | Fixed-timestep accumulator with a clamp for long frames |
| 9 | Created `src/core/SceneManager.ts` | Renderer, camera and scene, with resize handling |
| 10 | Created `src/main.ts` | Flat ground, a flat test road along the Z axis, a red placeholder box for the car, and the frame loop |
| 11 | Created `tests/unit/GameLoop.test.ts` | 7 tests (see results below) |
| 12 | Created `README.md` | Setup and commands |
| 13 | Ran `npm install` | Installed 5 packages with their dependencies |
| 14 | Ran `npm run typecheck` | Passed with no errors |
| 15 | Ran `npm test` | 7 of 7 tests passed |
| 16 | Ran `npm run build` | Passed. Output: `dist/index.html`, one JavaScript bundle of about 468 kB (118 kB gzipped) |

## Test results

**Unit tests (Vitest): 7 of 7 passed.**

- Runs one step for one step of elapsed time.
- Carries leftover time into the next frame.
- Gives the same number of steps at 30 FPS and 144 FPS for the same two seconds (within one step).
- Clamps very long frames.
- Rejects invalid frame times.
- Rejects invalid configuration.
- Reset clears leftover time.

**Type check:** passed.

**Production build:** passed.

**Dependency audit:**
- Production dependencies: 0 known vulnerabilities (`npm audit --omit=dev`).
- Full install, including development tools: `npm install` reported 6 vulnerabilities (3 moderate, 3 critical). These are in development tools (Vite and Vitest), not in the game code that ships. To review: run `npm audit`. Do not run `npm audit fix --force` without reading what it changes, because it can break the build.

## Open items

1. **Browser check (Phase 0 gate) not done.** Needs a running server to load the page, and the design doc asks for a Playwright screenshot with zero console errors. Starting a local server needs your permission first (see the question below).
2. **Git repository not started.** The design doc uses Git from Phase 0. Nothing is committed yet, because commits are made only when you ask.
3. **Development-tool vulnerabilities** listed above. Review before Phase 7 (release).
4. **Playwright not installed.** Needed for the browser check and for the end-to-end tests in later phases.

## Next steps

1. Browser check of Phase 0: start the dev server, load the page, take a screenshot, confirm no console errors. **Waiting for your permission to start the server.**
2. Initialise Git and make the first commit, when you ask.
3. Vertical slice (Phase 2): add the car physics and the cockpit camera on the flat test road.
4. Phase 2b: the phone link (QR pairing, Wi-Fi check, phone steering).
