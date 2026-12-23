import { GameConfig } from "../core/GameConfig";
import { CarHealth, DAMAGE_THRESHOLD, type Obstacle } from "../physics/AccidentImpact";
import { type CarHit, collideCars, velocityOf } from "../physics/CarCollision";
import { type BodyPart, type Collider, resolveCollisions } from "../physics/Collision";
import type { EnginePower } from "../vehicle/Gearbox";
import { type BodyPose, LEVEL_POSE } from "../vehicle/PlayerVehicle";
import { Suspension } from "../vehicle/Suspension";
import { NEUTRAL_INPUT, stepVehicle, type VehicleInput, type VehicleState } from "../vehicle/VehiclePhysics";
import { BLOCK } from "../world/CityLayout";
import type { Ground } from "../world/Ground";
import { between, intBetween, seededRandom } from "../world/Random";
import {
  clamp,
  clearLine,
  distance,
  followPath,
  inStreet,
  interceptPoint,
  LANE_OFFSET,
  planRoute,
  type Point,
  roadAccess,
  steerTo,
} from "./PoliceAI";

/**
 * The police cars that hunt the player (more on each level): a "rammer" charges from behind (or
 * head-on), a "swerver" pulls alongside and swerves into the player's side. At most two attack
 * at once; the others hang back or cut off the way ahead. They drive with the same physics,
 * crash rules and suspension as the player's car.
 *
 * The player can escape: once every car is far away, or has lost sight of it, the squad is
 * `searching`. Then no car knows where the player is; they go to where it was last seen and
 * roam the streets around, until one comes across it again.
 */

export type PoliceRole = "rammer" | "swerver";
export type PoliceMode = "route" | "attack" | "recover" | "wrecked" | "hold" | "search";

export interface PoliceWorld {
  collidersNear(x: number, z: number): readonly Collider[];
  groundAt(x: number, z: number): Ground;
  heightAt(x: number, z: number): number;
  knockDown(c: Collider, dirX: number, dirZ: number): boolean;
}

export interface PoliceUnit {
  readonly role: PoliceRole;
  readonly state: VehicleState;
  readonly pose: BodyPose;
  readonly input: VehicleInput;
  readonly health: number;
  readonly wrecked: boolean;
  readonly mode: PoliceMode;
}

export interface PoliceEvent {
  readonly kind: "ram" | "crash";
  readonly unit: number;
  readonly impact: number;
  /** For "ram": the part of the PLAYER hit. For "crash": the part of the police car. */
  readonly part: BodyPart;
  readonly what: Obstacle;
  readonly x: number;
  readonly z: number;
  readonly playerDamage: number;
}

export interface PoliceStep {
  readonly player: VehicleState;
  readonly events: readonly PoliceEvent[];
}

/** Police tuning. Metres, seconds, m/s and m/s². */
export const POLICE = {
  /** The chase starts this long after the player first drives faster than `triggerSpeed`. */
  startDelay: 4,
  triggerSpeed: 3,

  /** Spawn ring around the player, distance kept from the other unit, and the rolling start. */
  spawnMin: 80,
  spawnMax: 130,
  spawnApart: 45,
  spawnSpeed: 14,
  /** Cars in a chase: the default, and the most. */
  defaultCount: 2,
  maxCount: 6,

  /** The player is lost when every working car is farther than `loseDistance`, or farther than
   * `blindDistance` without a clear line of sight for `blindTime`. */
  loseDistance: 110,
  blindDistance: 60,
  blindTime: 3,
  /** Found again within `foundDistance` in plain sight, or within `nearDistance` anyway. */
  foundDistance: 50,
  nearDistance: 25,
  /** It cannot be lost before a car has come within `blindDistance` once, or this long has passed. */
  graceTime: 15,
  /** Searching: speed, how close to a goal is good enough, the longest time spent on one goal. */
  searchSpeed: 17,
  searchReach: 22,
  searchGoalTime: 25,
  /** Beyond this (in the fog, where no city is built) cars just follow the streets, without collisions. */
  farDistance: 240,

  /** Most cars attacking at once, and how far back the others stay: first, and per further car. */
  attackers: 2,
  supportGap: 20,
  supportStep: 8,
  /** This many of the others (0 to 2) drive for the parallel streets, this far ahead of the player. */
  cutCars: 1,
  cutAhead: 60,

  /** Strongest push (at rest; it fades to nothing at `accelFade`, as the player's does at 35),
   * braking, and the top speed. A strong push at speed would undo every corner the player takes well. */
  accel: 10,
  accelFade: 60,
  brake: 14,
  topSpeed: 28.5,
  /** Top speed of a car until it has first caught up (at most this long), so a chase really starts. */
  openingSpeed: 33,
  openingTime: 30,
  /** Top speed of the cars behind the leading two, so that more cars do not make escape impossible. */
  supportSpeed: 22,
  /** Speed error to acceleration, per second. */
  speedGain: 3,
  /** Overspeed over the player while charging: base + perMetre × distance. */
  overspeed: 4.5,
  overspeedPerMetre: 0.25,
  /** Slowest charge at a parked player, and at one coming head-on. */
  minCharge: 6,
  minChargeHeadOn: 11,

  /** Attack mode: start and give-up distance, and the clearance of the line of sight from walls. */
  attackRange: 45,
  attackLeave: 52,
  lineMargin: 1.05,
  /** How often a unit looks and plans again. */
  thinkTime: 0.1,
  routeTime: 0.25,

  /** After a ram on a moving player, hang back this far for this long before the next charge. */
  hangBack: 9,
  cooldown: 4.5,
  /** A player slower than this is rammed by both units, which then reverse for another go. */
  slowPlayer: 5,

  /**
   * Swerver: gap between the cars' centres alongside, how far ahead it sits (a little back, so its
   * nose meets the player's door and not the front corner), and the swerve. */
  sideGap: 3.1,
  sideAhead: -0.7,
  swerveTime: 0.9,
  swerveCooldown: 2.5,

  /** Recover: nearly stopped this long while wanting to move, then reverse this long. */
  stuckSpeed: 0.7,
  stuckTime: 1.2,
  reverseTime: 1.4,
  reverseSpeed: 7,
  /** Circling a slow player it cannot turn into for this long also counts as stuck. */
  circleTime: 0.9,
  /** No progress for this long, with the player in contact but unable to see the car: move it to
   * another street, no nearer than it was and at least `relocateMin` away. */
  hopelessTime: 7,
  relocateMin: 120,
  relocateMax: 200,

  /** Player's health lost per m/s of closing speed over the threshold, and the most per ram. */
  ramDamage: 1.8,
  ramThreshold: 1.5,
  maxRamDamage: 25,
  /** The same per m/s for the police car, and the share of world crash damage it takes. */
  selfRamDamage: 0.6,
  worldDamage: 0.5,
  /** The cars must be apart this long before a new contact counts as another ram. */
  rearmTime: 0.4,
  /** Leaning on the player for this long without a new ram: back off for another run-up. */
  leanTime: 0.9,

  /** Rolling resistance of a wreck. Wrecks stay where they stop. */
  wreckDrag: 3,

  /** Distance kept from a wrecked player. */
  holdDistance: 8,
  /** Extra for every two further cars. */
  holdStep: 4,
  /** Breadcrumbs of the player's off-road path: spacing and most kept. */
  crumbSpacing: 3,
  crumbMax: 80,
  seed: 911,
} as const;

const DT_EPS = 1e-9;
const finite = (s: VehicleState): boolean =>
  Number.isFinite(s.x) &&
  Number.isFinite(s.z) &&
  Number.isFinite(s.heading) &&
  Number.isFinite(s.speed) &&
  Number.isFinite(s.slide ?? 0) &&
  Number.isFinite(s.spin ?? 0) &&
  Number.isFinite(s.yawRate ?? 0);

/** Forward/right position of `p` as seen from the car at `s`. */
function relative(s: VehicleState, p: Point): { along: number; side: number } {
  const dx = p.x - s.x;
  const dz = p.z - s.z;
  const fx = Math.sin(s.heading);
  const fz = -Math.cos(s.heading);
  return { along: dx * fx + dz * fz, side: -dx * fz + dz * fx };
}

/** A contact between two cars, so one touch is counted once. */
class ContactLatch {
  private apart = Infinity;
  private counted = false;
  /** How long the cars have been pressed together (short gaps do not end it). */
  leaning = 0;

  /** Call every step; true when this hit counts as a new ram. */
  update(dt: number, hit: CarHit | null): boolean {
    if (!hit) {
      this.apart += dt;
      if (this.apart >= POLICE.rearmTime) {
        this.counted = false;
        this.leaning = 0;
      }
      return false;
    }
    this.apart = 0;
    this.leaning += dt;
    if (this.counted || hit.impact <= POLICE.ramThreshold) return false;
    this.counted = true;
    return true;
  }
}

/** What a unit wants to do this step. */
interface Order {
  readonly aim: Point;
  readonly speed: number;
  /** Ignore the bend speed limit (a swerve throws the car at the grip limit). */
  readonly hard?: boolean;
}

class Unit implements PoliceUnit {
  state: VehicleState = { x: 0, z: 0, heading: 0, speed: 0 };
  pose: BodyPose = LEVEL_POSE;
  input: VehicleInput = NEUTRAL_INPUT;
  mode: PoliceMode = "route";
  readonly car = new CarHealth();
  readonly suspension = new Suspension();
  latch = new ContactLatch();
  touching = false;

  path: readonly Point[] = [];
  /** The player can be driven at in a straight line. */
  sees = false;
  /** No building between the car and the player, and how long there has been one. */
  inSight = false;
  blindFor = 0;
  /** One of the cars attacking now; otherwise it supports. */
  attacking = false;
  /** Place in the queue, nearest working car first. */
  rank = 0;
  /** Where it searches, and for how long it has. */
  goal: Point | null = null;
  goalFor = 0;
  /** Following the streets far away, without collisions. */
  gliding = false;
  /** Has been close to the player once. */
  met = false;
  thinkIn = 0;
  routeIn = 0;
  cooldown = 0;
  /** Swerver: side of the player it is on (1 right, -1 left) and time left of the swerve. */
  side: 1 | -1 = 1;
  swerveLeft = 0;
  slowFor = 0;
  circleFor = 0;
  reverseLeft = 0;
  reverseSteer = 0;
  /** Which way the engine pushes: 1 forwards, -1 in reverse. */
  gear: 1 | -1 = 1;
  /** Recoveries in a row without a ram or real progress. */
  attempts = 0;
  /** Where progress was last measured from, and for how long there has been none. */
  anchor: Point = { x: 0, z: 0 };
  idleFor = 0;

  constructor(
    readonly role: PoliceRole,
    readonly index: number,
  ) {}

  get health(): number {
    return this.car.health;
  }

  get wrecked(): boolean {
    return this.car.wrecked;
  }

  /** Puts the car somewhere else. It keeps its damage. */
  place(state: VehicleState, world: PoliceWorld): void {
    this.state = state;
    const { height, pitch, roll } = this.suspension.reset(state, (x, z) => world.heightAt(x, z));
    this.pose = { height, pitch, roll };
    this.input = NEUTRAL_INPUT;
    this.mode = "route";
    this.latch = new ContactLatch();
    this.touching = false;
    this.path = [];
    this.sees = false;
    this.inSight = false;
    this.blindFor = 0;
    this.attacking = false;
    this.goal = null;
    this.goalFor = 0;
    this.gliding = false;
    this.thinkIn = 0;
    this.routeIn = 0;
    this.cooldown = 0;
    this.swerveLeft = 0;
    this.slowFor = 0;
    this.circleFor = 0;
    this.reverseLeft = 0;
    this.attempts = 0;
    this.anchor = state;
    this.idleFor = 0;
  }
}

export class PoliceSquad {
  private squad: Unit[] = [];
  /** Seconds since the player first drove off, or null before that. */
  private countdown: number | null = null;
  private random = seededRandom(POLICE.seed);
  /** Contacts between each pair of units. */
  private pairs = new Map<number, ContactLatch>();
  private size: number = POLICE.defaultCount;
  private delay: number = POLICE.startDelay;
  private chaseFor = 0;
  /** A car has been close to the player (or the grace time is over), so the player can be lost. */
  private met = false;
  private lost = false;
  private lastKnown: Point = { x: 0, z: 0 };
  private assignIn = 0;
  /** The player's way since it left the streets, oldest first; the first is still on a street. */
  private crumbs: Point[] = [];
  private lastPlayer: Point | null = null;

  constructor(private readonly world: PoliceWorld) {}

  /** Every police car once the chase is on (wrecks included); empty before. */
  get units(): readonly PoliceUnit[] {
    return this.squad;
  }

  /** Cars in this chase, or in the next one while waiting. */
  get count(): number {
    return this.size;
  }

  /** The chase is on, but no working car is in contact with the player. */
  get searching(): boolean {
    return this.active && this.lost;
  }

  get active(): boolean {
    return this.squad.length > 0;
  }

  /**
   * Call the chase off and wait for the player to drive away again; `startDelay` seconds later
   * the next chase starts with `count` cars.
   */
  reset(count: number = POLICE.defaultCount, startDelay: number = POLICE.startDelay): void {
    this.size = Number.isFinite(count) ? clamp(Math.round(count), 1, POLICE.maxCount) : POLICE.defaultCount;
    this.delay = Number.isFinite(startDelay) ? Math.max(0, startDelay) : POLICE.startDelay;
    this.squad = [];
    this.countdown = null;
    this.random = seededRandom(POLICE.seed);
    this.pairs = new Map();
    this.chaseFor = 0;
    this.met = false;
    this.lost = false;
    this.assignIn = 0;
    this.crumbs = [];
    this.lastPlayer = null;
  }

  /** One physics step, after the player's own step and world collisions. */
  step(dt: number, player: VehicleState, playerWrecked: boolean): PoliceStep {
    const events: PoliceEvent[] = [];
    if (!(dt > DT_EPS) || !Number.isFinite(dt) || !finite(player)) return { player, events };

    if (this.squad.length === 0) {
      if (this.countdown === null) {
        if (Math.abs(player.speed) > POLICE.triggerSpeed) this.countdown = 0;
        return { player, events };
      }
      this.countdown += dt;
      if (this.countdown < this.delay) return { player, events };
      this.lastKnown = { x: player.x, z: player.z };
      for (let i = 0; i < this.size; i += 1) {
        const unit = new Unit(i % 2 === 0 ? "rammer" : "swerver", i);
        this.spawn(unit, player);
        // They think on different steps, to spread the work.
        unit.thinkIn = (POLICE.thinkTime * i) / this.size;
        this.squad.push(unit);
      }
    }

    this.dropCrumb(player);
    this.assess(dt, player);
    this.assign(dt, player);
    this.squad.forEach((unit, i) => {
      const d = distance(unit.state, player);
      // A wreck at rest needs no physics until something hits it.
      const s = unit.state;
      const asleep = unit.wrecked && Math.abs(s.speed) + Math.abs(s.slide ?? 0) + Math.abs(s.spin ?? 0) < 0.05;
      if (unit.wrecked && (asleep || d > POLICE.farDistance)) {
        unit.mode = "wrecked";
        unit.input = NEUTRAL_INPUT;
        return;
      }
      if (d > POLICE.farDistance) {
        this.glide(unit, dt, player);
        return;
      }
      if (unit.gliding) {
        unit.gliding = false;
        unit.suspension.reset(unit.state, (x, z) => this.world.heightAt(x, z));
      }
      this.manage(unit, dt, player, playerWrecked);
      this.drive(unit, i, dt, events);
    });

    this.collideUnits(dt);
    let next = player;
    this.squad.forEach((unit, i) => {
      next = this.collidePlayer(unit, i, dt, next, playerWrecked, events);
    });
    return { player: next, events };
  }

  // ---------------------------------------------------------------- spawning

  /** Puts a new unit on a street 80 to 130 m away, out of the player's view if possible. */
  private spawn(unit: Unit, player: VehicleState): void {
    // Farther apart if there is room; the last try takes any place.
    for (const apart of [POLICE.spawnApart, POLICE.spawnApart / 2, 8]) {
      if (this.placeOnStreet(unit, player, POLICE.spawnMin, POLICE.spawnMax, apart, false)) return;
    }
  }

  /**
   * Places a unit on a street between `min` and `max` metres from the player, driving its way.
   * With `hidden`, only behind the player, where it gains the police nothing. False if there is
   * no such place.
   */
  private placeOnStreet(unit: Unit, player: VehicleState, min: number, max: number, apart: number, hidden: boolean): boolean {
    let best: { p: Point; heading: number; score: number } | null = null;
    const colliders = this.world.collidersNear(player.x, player.z);
    const ahead = { x: Math.sin(player.heading), z: -Math.cos(player.heading) };
    const v = velocityOf(player);
    const consider = (x: number, z: number, alongZ: boolean): void => {
      const centre = { x, z };
      const d = distance(centre, player);
      if (d < min || d > max) return;
      // Drive towards where the player is going to be, in the left lane of that direction.
      const to = alongZ ? player.z + v.z * 2 - z : player.x + v.x * 2 - x;
      const dir = to >= 0 ? 1 : -1;
      const heading = alongZ ? (dir > 0 ? Math.PI : 0) : (dir * Math.PI) / 2;
      const p = alongZ ? { x: x + dir * LANE_OFFSET, z } : { x, z: z - dir * LANE_OFFSET };
      const dPlaced = distance(p, player);
      if (dPlaced < min || dPlaced > max) return;
      if (this.squad.some((u) => u !== unit && distance(p, u.state) < apart)) return;
      const facing = ((p.x - player.x) * ahead.x + (p.z - player.z) * ahead.z) / dPlaced;
      let score = 0.4 * dPlaced + 0.3 * Math.abs(alongZ ? x - player.x : z - player.z) + between(this.random, 0, 15);
      // In front of the player: bad in plain sight, fine round a corner (the second car likes to cut in, the extra ones start behind).
      if (hidden && facing > -0.3) return;
      if (facing > -0.1) {
        const open = clearLine(player, p, colliders, 0);
        score += open ? 200 : unit.index === 1 ? -10 : 25 + 35 * Math.min(1, Math.floor(unit.index / 2));
      }
      if (!best || score < best.score) best = { p, heading, score };
    };
    const kx = Math.round(player.x / BLOCK);
    const kz = Math.round(player.z / BLOCK - 0.5);
    const lines = Math.ceil(max / BLOCK);
    for (let k = -lines; k <= lines; k += 1) {
      for (let along = -max; along <= max; along += 10) {
        const x = (kx + k) * BLOCK;
        const z = (kz + k + 0.5) * BLOCK;
        // Not inside a junction: a car there would face across the crossing street.
        const offZ = player.z + along;
        const offX = player.x + along;
        if (Math.abs(offZ / BLOCK - 0.5 - Math.round(offZ / BLOCK - 0.5)) * BLOCK > 12) consider(x, offZ, true);
        if (Math.abs(offX / BLOCK - Math.round(offX / BLOCK)) * BLOCK > 12) consider(offX, z, false);
      }
    }
    const chosen = best as { p: Point; heading: number; score: number } | null;
    if (!chosen) return false;
    unit.place({ ...chosen.p, heading: chosen.heading, speed: POLICE.spawnSpeed }, this.world);
    return true;
  }

  /** True when the player cannot be looking at the unit: it is well behind the car. */
  private behind(player: VehicleState, unit: Unit): boolean {
    return relative(player, unit.state).along < -12;
  }

  // ---------------------------------------------------------------- deciding

  /** Remembers the player's way through a block, so units can follow it in. */
  private dropCrumb(player: VehicleState): void {
    const p = { x: player.x, z: player.z };
    if (this.lastPlayer && distance(this.lastPlayer, p) > 15) this.crumbs = [];
    this.lastPlayer = p;
    if (inStreet(p)) {
      this.crumbs = [p];
      return;
    }
    const last = this.crumbs[this.crumbs.length - 1];
    if (last && distance(last, p) < POLICE.crumbSpacing) return;
    // Crossing its own track: forget the loop.
    const crossed = this.crumbs.findIndex((c) => distance(c, p) < POLICE.crumbSpacing * 0.8);
    if (crossed >= 0) this.crumbs.length = crossed + 1;
    this.crumbs.push(p);
    if (this.crumbs.length > POLICE.crumbMax) this.crumbs.shift();
  }

  /** Is the player still in contact with the police, or has it got away? */
  private assess(dt: number, player: VehicleState): void {
    this.chaseFor += dt;
    if (this.chaseFor > POLICE.graceTime) this.met = true;
    let working = 0;
    let seen = false;
    let found = false;
    let allLost = true;
    for (const unit of this.squad) {
      if (unit.wrecked) continue;
      working += 1;
      const d = distance(unit.state, player);
      unit.blindFor = unit.inSight ? 0 : unit.blindFor + dt;
      if (d < POLICE.blindDistance) {
        this.met = true;
        unit.met = true;
      }
      if (d < POLICE.blindDistance || (unit.inSight && d < POLICE.loseDistance)) seen = true;
      if (d < POLICE.nearDistance || (d < POLICE.foundDistance && unit.inSight)) found = true;
      const away = d > POLICE.loseDistance || (d > POLICE.blindDistance && unit.blindFor >= POLICE.blindTime);
      if (!away) allLost = false;
    }
    if (!this.lost && seen) {
      // Off the streets, the place it left them is as good as it gets.
      const entry = this.crumbs[0];
      this.lastKnown = inStreet(player) || !entry ? { x: player.x, z: player.z } : entry;
    }
    const before = this.lost;
    if (working === 0) this.lost = true;
    else if (this.lost) this.lost = !found;
    else this.lost = this.met && allLost;
    if (this.lost === before) return;
    for (const unit of this.squad) {
      // Forget the way to the player, or the search, and think again at once.
      unit.path = [];
      unit.routeIn = 0;
      unit.thinkIn = 0;
      unit.sees = false;
      unit.attacking = false;
      unit.goal = null;
    }
  }

  /** Ranks the working cars by distance and lets the nearest two in sight attack. */
  private assign(dt: number, player: VehicleState): void {
    this.assignIn -= dt;
    if (this.assignIn > 0 || this.lost) return;
    this.assignIn = POLICE.thinkTime;
    // Cars already attacking keep their place unless another is clearly nearer.
    const working = this.squad
      .filter((u) => !u.wrecked)
      .map((unit) => ({ unit, d: distance(unit.state, player) - (unit.attacking ? 12 : 0) }))
      .sort((a, b) => a.d - b.d);
    let attackers = 0;
    working.forEach(({ unit }, i) => {
      unit.rank = i;
      unit.attacking = unit.sees && attackers < POLICE.attackers;
      if (unit.attacking) attackers += 1;
    });
  }

  /** The next place to look: first where the player was last seen, then junctions around there. */
  private searchGoal(unit: Unit): Point {
    const reached = unit.goal !== null && distance(unit.state, unit.goal) < POLICE.searchReach;
    if (unit.goal && !reached && unit.goalFor < POLICE.searchGoalTime) return unit.goal;
    const first = unit.goal === null && unit.rank < 2;
    const kx = Math.round(this.lastKnown.x / BLOCK);
    const kz = Math.round(this.lastKnown.z / BLOCK - 0.5);
    let next = this.lastKnown;
    // Another junction than the one it is at; a few tries are always enough.
    for (let i = 0; !first && i < 8; i += 1) {
      next = {
        x: (kx + intBetween(this.random, -1, 1)) * BLOCK,
        z: (kz + intBetween(this.random, -1, 1) + 0.5) * BLOCK,
      };
      if (distance(next, unit.state) > POLICE.searchReach * 2) break;
    }
    unit.goal = next;
    unit.goalFor = 0;
    unit.routeIn = 0;
    return next;
  }

  /** Far out in the fog: move along the streets at a steady speed, with no city around to hit. */
  private glide(unit: Unit, dt: number, player: VehicleState): void {
    unit.gliding = true;
    unit.mode = this.lost ? "search" : "route";
    unit.goalFor += dt;
    unit.routeIn -= dt;
    unit.sees = false;
    unit.inSight = false;
    unit.touching = false;
    unit.reverseLeft = 0;
    unit.idleFor = 0;
    const goal = this.lost ? this.searchGoal(unit) : player;
    if (unit.routeIn <= 0 || unit.path.length < 2) {
      unit.routeIn = 1;
      unit.path = planRoute(unit.state, unit.state.heading, goal);
    }
    const speed = this.lost ? POLICE.searchSpeed : POLICE.topSpeed * 0.8;
    let left = speed * dt;
    let at = unit.path[0] ?? unit.state;
    let heading = unit.state.heading;
    const path = [...unit.path];
    while (path.length > 1 && left > 0) {
      const to = path[1] as Point;
      const length = distance(at, to);
      if (length > 1e-6) heading = Math.atan2(to.x - at.x, -(to.z - at.z));
      if (length <= left) {
        path.shift();
        at = to;
        left -= length;
      } else {
        at = { x: at.x + ((to.x - at.x) * left) / length, z: at.z + ((to.z - at.z) * left) / length };
        left = 0;
      }
    }
    path[0] = at;
    unit.path = path;
    unit.state = { x: at.x, z: at.z, heading, speed };
    unit.pose = LEVEL_POSE;
    unit.input = { ...NEUTRAL_INPUT, throttle: 0.3 };
  }

  /** Timers, mode and controls for this step. */
  private manage(unit: Unit, dt: number, player: VehicleState, playerWrecked: boolean): void {
    const d = distance(unit.state, player);
    if (!finite(unit.state)) this.spawn(unit, player);

    if (unit.wrecked) {
      unit.mode = "wrecked";
      unit.input = NEUTRAL_INPUT;
      return;
    }

    unit.cooldown = Math.max(0, unit.cooldown - dt);
    if (distance(unit.state, unit.anchor) > 12) {
      unit.anchor = unit.state;
      unit.idleFor = 0;
      unit.attempts = 0;
    } else {
      unit.idleFor += dt;
    }

    unit.goalFor += dt;
    unit.thinkIn -= dt;
    unit.routeIn -= dt;
    if (unit.thinkIn <= 0) {
      unit.thinkIn = POLICE.thinkTime;
      this.look(unit, player, d);
    }

    if (playerWrecked && unit.sees) {
      this.hold(unit, player, d);
      return;
    }
    if (!playerWrecked && !this.lost && unit.idleFor > POLICE.hopelessTime && d > 12) {
      const unseen = this.behind(player, unit) || !unit.inSight;
      const min = Math.max(POLICE.relocateMin, d);
      if (unseen && min < POLICE.relocateMax && this.placeOnStreet(unit, player, min, min + 50, POLICE.spawnApart / 2, true)) {
        return;
      }
      // Nowhere to go for now: ask again in a second.
      unit.idleFor = POLICE.hopelessTime - 1;
    }
    if (unit.reverseLeft > 0) {
      this.reverse(unit, dt);
      return;
    }

    if (unit.latch.leaning > POLICE.leanTime) {
      unit.latch.leaning = 0;
      unit.cooldown = Math.max(unit.cooldown, POLICE.cooldown / 2);
      if (Math.abs(player.speed) < POLICE.slowPlayer) this.startReverse(unit, steerTo(unit.state, player).bearing);
    }

    const order = !unit.sees
      ? this.route(unit, player)
      : unit.attacking
        ? this.attack(unit, player, d, dt)
        : this.support(unit, player, d);
    unit.mode = this.lost ? "search" : unit.attacking ? "attack" : "route";
    this.obey(unit, order, dt, player);
  }

  /** Can the unit drive straight at the player? Otherwise plan a way there. */
  private look(unit: Unit, player: VehicleState, d: number): void {
    const range = unit.sees ? POLICE.attackLeave : POLICE.attackRange;
    const colliders = this.world.collidersNear(unit.state.x, unit.state.z);
    const saw = unit.sees;
    // Right beside the player the line is always open (walls are the collision's business).
    unit.inSight = d < POLICE.loseDistance && clearLine(unit.state, player, colliders, 0);
    unit.sees = !this.lost && d < range && (d < 5 || clearLine(unit.state, player, colliders, POLICE.lineMargin));
    if (unit.sees) return;
    unit.attacking = false;
    if (saw) unit.routeIn = 0;
    if (unit.routeIn > 0 && unit.path.length > 1) return;
    unit.routeIn = POLICE.routeTime;
    unit.path = this.plan(unit, player, colliders);
  }

  private plan(unit: Unit, player: VehicleState, colliders: readonly Collider[]): Point[] {
    const here = unit.state;
    if (this.lost) return this.along(here, this.searchGoal(unit), colliders);
    // The player is inside a block: pick up its track at the latest point in plain sight.
    const offRoad = !inStreet(player);
    if (offRoad) {
      for (let i = this.crumbs.length - 1; i >= 0; i -= 1) {
        const c = this.crumbs[i] as Point;
        if (distance(c, here) < POLICE.attackRange && clearLine(here, c, colliders, POLICE.lineMargin)) {
          return [{ x: here.x, z: here.z }, ...this.crumbs.slice(i), { x: player.x, z: player.z }];
        }
      }
    }

    let goal: Point;
    if (offRoad) {
      const entry = this.crumbs[0];
      goal =
        entry && inStreet(entry)
          ? entry
          : (roadAccess(player, here, this.world.collidersNear(player.x, player.z), POLICE.lineMargin) ?? player);
    } else {
      // Head for where the player will be in a moment.
      const v = velocityOf(player);
      const t = clamp(distance(here, player) / POLICE.topSpeed, 0, 2);
      const ahead = { x: player.x + v.x * t, z: player.z + v.z * t };
      goal = this.cutOff(unit, player) ?? (inStreet(ahead) ? ahead : player);
    }
    return this.along(here, goal, colliders);
  }

  /** A junction ahead of a moving player, one street over, for the third and fourth car; null for the others. */
  private cutOff(unit: Unit, player: VehicleState): Point | null {
    const slot = unit.rank - POLICE.attackers;
    if (slot < 0 || slot >= POLICE.cutCars || Math.abs(player.speed) < POLICE.slowPlayer) return null;
    const v = velocityOf(player);
    const alongZ = Math.abs(v.z) >= Math.abs(v.x);
    const reach = POLICE.cutAhead;
    const side = slot === 0 ? BLOCK : -BLOCK;
    const x = player.x + (alongZ ? side : Math.sign(v.x) * reach);
    const z = player.z + (alongZ ? Math.sign(v.z) * reach : side);
    const junction = { x: Math.round(x / BLOCK) * BLOCK, z: (Math.round(z / BLOCK - 0.5) + 0.5) * BLOCK };
    // Already there: go and meet the player.
    return distance(unit.state, junction) < 30 ? null : junction;
  }

  /** The way from `here` to `goal` along the streets, first getting out of a block if inside one. */
  private along(here: VehicleState, goal: Point, colliders: readonly Collider[]): Point[] {
    if (inStreet(here)) return planRoute(here, here.heading, goal);
    // Inside a block without a line to the player: first back out to a street.
    const exit = roadAccess(here, goal, colliders, POLICE.lineMargin);
    if (!exit) return [{ x: here.x, z: here.z }, goal];
    const heading = Math.atan2(exit.x - here.x, -(exit.z - here.z));
    return [{ x: here.x, z: here.z }, ...planRoute(exit, heading, goal)];
  }

  private route(unit: Unit, player: VehicleState): Order {
    const guide = followPath(unit.state, unit.path);
    if (this.lost) {
      // Replans at once when it has reached its goal.
      this.searchGoal(unit);
      return { aim: guide.aim, speed: Math.min(POLICE.searchSpeed, guide.speedLimit) };
    }
    const far = distance(unit.state, player);
    const chase = Math.max(18, Math.abs(player.speed) + POLICE.overspeed + POLICE.overspeedPerMetre * far);
    return { aim: guide.aim, speed: Math.min(this.topOf(unit), chase, guide.speedLimit) };
  }

  /** In sight, but two others are attacking: follow at a distance, or stand by near a slow player. */
  private support(unit: Unit, player: VehicleState, d: number): Order {
    const v = velocityOf(player);
    const away = (v.x * (player.x - unit.state.x) + v.z * (player.z - unit.state.z)) / Math.max(d, 0.1);
    const gap = d - (POLICE.supportGap + POLICE.supportStep * Math.max(0, unit.rank - POLICE.attackers));
    const speed =
      Math.hypot(v.x, v.z) > POLICE.slowPlayer ? Math.max(0, away) + 0.6 * gap : gap > 0 ? Math.sqrt(2 * 5 * gap) : 0;
    return { aim: player, speed: speed < 1 ? 0 : Math.min(speed, this.topOf(unit)) };
  }

  /** A car's top speed now. */
  private topOf(unit: Unit): number {
    if (!unit.met && this.chaseFor < POLICE.openingTime) return POLICE.openingSpeed;
    return unit.rank < POLICE.attackers ? POLICE.topSpeed : POLICE.supportSpeed;
  }

  private attack(unit: Unit, player: VehicleState, d: number, dt: number): Order {
    const v = velocityOf(player);
    const playerSpeed = Math.hypot(v.x, v.z);
    const ux = (player.x - unit.state.x) / Math.max(d, 0.1);
    const uz = (player.z - unit.state.z) / Math.max(d, 0.1);
    /** How fast the player is running away along the line between the cars. */
    const away = v.x * ux + v.z * uz;

    if (unit.role === "swerver" && playerSpeed > POLICE.slowPlayer) {
      const alongside = this.swerve(unit, player, playerSpeed, dt);
      if (alongside) return alongside;
    }
    unit.swerveLeft = 0;

    if (unit.cooldown > 0 && playerSpeed > POLICE.slowPlayer) {
      return {
        aim: interceptPoint(unit.state, Math.abs(unit.state.speed), player, 1),
        speed: clamp(away + 0.6 * (d - POLICE.hangBack), 0, this.topOf(unit)),
      };
    }
    // Beside a slow player: wait for the next charge at a distance, leaving it a chance to get away.
    if (unit.cooldown > 0 && d < POLICE.hangBack + 3) return { aim: player, speed: 0 };
    const slowest = away < -3 ? POLICE.minChargeHeadOn : POLICE.minCharge;
    const speed = clamp(away + POLICE.overspeed + POLICE.overspeedPerMetre * d, slowest, this.topOf(unit));
    return { aim: interceptPoint(unit.state, Math.max(Math.abs(unit.state.speed), speed), player, 1.5), speed };
  }

  /** The swerver beside a moving player; null when it is not placed for it (then it charges). */
  private swerve(unit: Unit, player: VehicleState, playerSpeed: number, dt: number): Order | null {
    const at = relative(player, unit.state);
    const course = Math.cos(unit.state.heading - player.heading);
    // Only going the same way, and not from far in front.
    if (course < 0.3 || at.along > 14 || player.speed < 0) return null;
    const fx = Math.sin(player.heading);
    const fz = -Math.cos(player.heading);
    const beside = (along: number, side: number): Point => ({
      x: player.x + fx * along - fz * side,
      z: player.z + fz * along + fx * side,
    });

    if (unit.swerveLeft > 0) {
      unit.swerveLeft -= dt;
      if (unit.swerveLeft <= 0) unit.cooldown = POLICE.swerveCooldown;
      // Cut across the player's nose; the cars meet on the way.
      return {
        aim: beside(Math.max(5, playerSpeed * 0.45), -unit.side * 0.6),
        speed: clamp(playerSpeed + 0.5, 0, this.topOf(unit)),
        hard: true,
      };
    }

    // Keep the side it is on, once level; behind the player, take the side that is road.
    if (at.along < -4.5) {
      const roomAt = (side: number): boolean => {
        const p = beside(0, side * POLICE.sideGap);
        return this.world.groundAt(p.x, p.z) === "asphalt";
      };
      const now: 1 | -1 = at.side >= 0 ? 1 : -1;
      if (!roomAt(unit.side) || (Math.abs(at.side) > 1.5 && now !== unit.side)) {
        unit.side = roomAt(now) ? now : now === 1 ? -1 : 1;
      }
    } else if (Math.abs(at.side) > 1.2) {
      unit.side = at.side >= 0 ? 1 : -1;
    }

    const level = Math.abs(at.along - POLICE.sideAhead) < 1.3;
    const close = Math.abs(at.side) < POLICE.sideGap + 1.2;
    if (level && close && course > 0.9 && unit.cooldown <= 0) unit.swerveLeft = POLICE.swerveTime;
    const lead = clamp(playerSpeed * 0.55, 6, 17);
    const lag = POLICE.sideAhead - at.along;
    return {
      aim: beside(at.along + lead, unit.side * POLICE.sideGap),
      speed: clamp(playerSpeed + clamp(0.8 * lag, -5, POLICE.overspeed + POLICE.overspeedPerMetre * Math.abs(lag)), 0, this.topOf(unit)),
    };
  }

  /** Stand guard around a wrecked player. */
  private hold(unit: Unit, player: VehicleState, d: number): void {
    unit.mode = "hold";
    unit.reverseLeft = 0;
    unit.idleFor = 0;
    const gap = d - POLICE.holdDistance - POLICE.holdStep * Math.floor(unit.index / 2);
    // Stopped bumper to bumper: back away a little.
    if (d < POLICE.holdDistance - 2.5 && relative(unit.state, player).along > 0) {
      this.control(unit, -2, 0);
      return;
    }
    const speed = gap > 0 ? Math.min(12, Math.sqrt(2 * 5 * gap)) : 0;
    const s = steerTo(unit.state, player);
    // Within a metre or so of the stopping place, stay put.
    this.control(unit, speed < 1.5 ? 0 : Math.min(speed, s.speedLimit), s.steer);
  }

  // ---------------------------------------------------------------- driving

  /** Turns an order into pedals and wheel, and notices when the car is getting nowhere. */
  private obey(unit: Unit, order: Order, dt: number, player: VehicleState): void {
    let { aim, speed } = order;
    const state = unit.state;
    // The nearest other car ahead in the way: go round it if it is slow, else do not run into it.
    let nearest = Infinity;
    let inWay: { other: Unit; at: { along: number; side: number } } | null = null;
    for (const other of this.squad) {
      if (other === unit) continue;
      const at = relative(state, other.state);
      if (at.along > 1 && at.along < 14 && Math.abs(at.side) < 2.3 && at.along < nearest) {
        nearest = at.along;
        inWay = { other, at };
      }
    }
    if (inWay) {
      const { other, at } = inWay;
      if (distance(state, player) > 6) {
        const slower = other.state.speed < state.speed - 1 || other.wrecked;
        if (slower) {
          const swing = (at.side > 0 ? -1 : 1) * 3;
          aim = { x: aim.x + Math.cos(state.heading) * swing, z: aim.z + Math.sin(state.heading) * swing };
        }
        if (!other.wrecked && other.state.speed > 2) speed = Math.min(speed, other.state.speed + 0.8 * (at.along - 6));
      }
    }

    const s = steerTo(state, aim);
    const wanted = order.hard ? speed : Math.min(speed, s.speedLimit);
    // Facing the wrong way at speed: a handbrake turn.
    const flick = !order.hard && Math.abs(s.bearing) > 1.7 && state.speed > 6 && state.speed < 16;
    this.control(unit, wanted, s.steer, flick);

    const v = Math.abs(state.speed);
    // Waiting on purpose is not being stuck.
    if (order.speed < 1) unit.idleFor = 0;
    unit.slowFor = v < POLICE.stuckSpeed && order.speed > 1 ? unit.slowFor + dt : 0;
    // The aim is inside the turning circle and the player is not going anywhere: it would circle for ever.
    const slowPlayer = Math.abs(player.speed) < POLICE.slowPlayer;
    unit.circleFor = s.outOfReach && slowPlayer && unit.sees ? unit.circleFor + dt : 0;
    if (unit.slowFor > POLICE.stuckTime || unit.circleFor > POLICE.circleTime) this.startReverse(unit, s.bearing);
  }

  private startReverse(unit: Unit, bearing: number): void {
    // Each failed try backs out longer, and every third one swings the other way.
    unit.attempts += 1;
    const extra = Math.min(3, unit.attempts - 1) * 0.35;
    unit.reverseLeft = POLICE.reverseTime + extra;
    const flip = unit.attempts % 3 === 0 ? -1 : 1;
    // Reversing with the wheel turned away from the target swings the nose towards it.
    unit.reverseSteer = Math.abs(bearing) < 0.12 ? 0 : -Math.sign(bearing) * flip;
    if (unit.attempts > 2 && unit.reverseSteer === 0) unit.reverseSteer = unit.attempts % 2 === 0 ? 0.7 : -0.7;
    unit.slowFor = 0;
    unit.circleFor = 0;
  }

  private reverse(unit: Unit, dt: number): void {
    unit.mode = "recover";
    unit.reverseLeft -= dt;
    // Backed into something: enough, go forward again.
    const blocked = unit.touching && Math.abs(unit.state.speed) < 0.3;
    unit.slowFor = blocked ? unit.slowFor + dt : 0;
    if (unit.slowFor > 0.35) unit.reverseLeft = 0;
    if (unit.reverseLeft <= 0) {
      unit.reverseLeft = 0;
      unit.slowFor = 0;
    }
    this.control(unit, -POLICE.reverseSpeed, unit.reverseSteer);
  }

  /** Pedals for a wanted speed (negative reverses). The push itself is worked out in `drive`. */
  private control(unit: Unit, wanted: number, steer: number, handbrake = false): void {
    const v = unit.state.speed;
    const strongest = POLICE.accel * Math.max(0, 1 - Math.abs(v) / POLICE.accelFade);
    const a = clamp(POLICE.speedGain * (wanted - v), -POLICE.brake, wanted >= 0 ? strongest : POLICE.accel);
    const forwards = wanted >= 0;
    // Pushing is with the direction wanted; the rest is braking.
    const push = forwards ? Math.max(0, a) : Math.max(0, -a);
    const against = forwards ? v > 0 && a < 0 : v > 0.5;
    unit.gear = forwards ? 1 : -1;
    const braking = against ? Math.max(0, forwards ? -a : POLICE.brake) : 0;
    unit.input = {
      throttle: against ? 0 : clamp(push / POLICE.accel, 0, 1),
      brake: wanted === 0 && Math.abs(v) < 0.5 ? 1 : clamp(braking / GameConfig.vehicle.brakeDecel, 0, 1),
      steer: clamp(Number.isFinite(steer) ? steer : 0, -1, 1),
      handbrake,
    };
  }

  /** Physics, walls, posts and kerbs for one unit. */
  private drive(unit: Unit, index: number, dt: number, events: PoliceEvent[]): void {
    const before = unit.state;
    const power: EnginePower = unit.wrecked
      ? { push: 0, drag: POLICE.wreckDrag }
      : {
          // Enough extra to hold speed against drag, so the wanted speed is really reached.
          push: unit.gear * unit.input.throttle * (POLICE.accel + GameConfig.vehicle.dragCoefficient * before.speed ** 2),
          drag: 0,
        };
    const moved = stepVehicle(before, unit.input, dt, this.world.groundAt(before.x, before.z), power);
    const result = resolveCollisions(moved, this.world.collidersNear(moved.x, moved.z), unit.touching);
    if (result.hit && !unit.touching && result.what && result.impact >= DAMAGE_THRESHOLD) {
      events.push({
        kind: "crash",
        unit: index,
        impact: result.impact,
        part: result.part ?? "front",
        what: result.what,
        x: result.point?.x ?? result.state.x,
        z: result.point?.z ?? result.state.z,
        playerDamage: 0,
      });
    }
    unit.car.apply(result.damage * POLICE.worldDamage);
    if (result.knockedDown) {
      const dx = result.point ? result.point.x - result.state.x : Math.sin(before.heading);
      const dz = result.point ? result.point.z - result.state.z : -Math.cos(before.heading);
      const length = Math.hypot(dx, dz) || 1;
      this.world.knockDown(result.knockedDown, dx / length, dz / length);
    }
    unit.touching = result.hit;

    const ride = unit.suspension.step(result.state, dt, (x, z) => this.world.heightAt(x, z));
    unit.pose = { height: ride.height, pitch: ride.pitch, roll: ride.roll };
    const s = result.state.speed;
    unit.state =
      ride.speedLoss > 0
        ? { ...result.state, speed: Math.sign(s) * Math.max(0, Math.abs(s) - ride.speedLoss) }
        : result.state;
  }

  // ---------------------------------------------------------------- car against car

  private collideUnits(dt: number): void {
    for (let i = 0; i < this.squad.length; i += 1) {
      for (let k = i + 1; k < this.squad.length; k += 1) {
        const a = this.squad[i] as Unit;
        const b = this.squad[k] as Unit;
        const key = i * POLICE.maxCount + k;
        const near = Math.abs(a.state.x - b.state.x) < 6 && Math.abs(a.state.z - b.state.z) < 6;
        let latch = this.pairs.get(key);
        if (!latch) {
          if (!near) continue;
          latch = new ContactLatch();
          this.pairs.set(key, latch);
        }
        const hit = near ? collideCars(a.state, b.state) : null;
        const counts = latch.update(dt, hit);
        if (!hit || !finite(hit.a) || !finite(hit.b)) continue;
        a.state = hit.a;
        b.state = hit.b;
        if (counts) {
          const damage = POLICE.selfRamDamage * (hit.impact - POLICE.ramThreshold);
          a.car.apply(damage);
          b.car.apply(damage);
        }
      }
    }
  }

  private collidePlayer(
    unit: Unit,
    index: number,
    dt: number,
    player: VehicleState,
    playerWrecked: boolean,
    events: PoliceEvent[],
  ): VehicleState {
    const hit = collideCars(player, unit.state);
    const counts = unit.latch.update(dt, hit);
    if (!hit || !finite(hit.a) || !finite(hit.b)) return player;
    unit.state = hit.b;

    if (counts) {
      const over = hit.impact - POLICE.ramThreshold;
      const { bodyLength, bodyWidth } = GameConfig.vehicle;
      // Where they touched: the point of the player's body nearest the police car.
      const at = relative(player, unit.state);
      const along = clamp(at.along, -bodyLength / 2, bodyLength / 2);
      const side = clamp(at.side, -bodyWidth / 2, bodyWidth / 2);
      const fx = Math.sin(player.heading);
      const fz = -Math.cos(player.heading);
      events.push({
        kind: "ram",
        unit: index,
        impact: hit.impact,
        part: hit.partA,
        what: "car",
        x: player.x + fx * along - fz * side,
        z: player.z + fz * along + fx * side,
        playerDamage: playerWrecked ? 0 : Math.min(POLICE.maxRamDamage, POLICE.ramDamage * over),
      });
      unit.car.apply(POLICE.selfRamDamage * over);
      unit.cooldown = POLICE.cooldown;
      unit.swerveLeft = 0;
      unit.idleFor = 0;
      unit.attempts = 0;
      // Do not bulldoze a slow player along: back off for another run-up.
      if (Math.abs(player.speed) < POLICE.slowPlayer && !unit.wrecked) {
        this.startReverse(unit, steerTo(unit.state, player).bearing);
      }
    }

    // A player shoved into a wall is only moved back out here; its own next step deals with the crash.
    const out = resolveCollisions(hit.a, this.world.collidersNear(hit.a.x, hit.a.z), true);
    return out.hit ? { ...hit.a, x: out.state.x, z: out.state.z, heading: out.state.heading } : hit.a;
  }
}
