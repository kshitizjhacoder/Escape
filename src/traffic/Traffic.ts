import { type CarHit, collideCars } from "../physics/CarCollision";
import { type BodyPart, type Collider, resolveCollisions } from "../physics/Collision";
import { clearLine } from "../police/PoliceAI";
import type { VehicleState } from "../vehicle/VehiclePhysics";
import { BLOCK, ROAD_HALF_WIDTH } from "../world/CityLayout";
import { insideCity, RING_X, RING_Z } from "../world/CityLimits";
import type { Ground } from "../world/Ground";
import { between, hash3, intBetween, seededRandom } from "../world/Random";
import { GameConfig } from "../core/GameConfig";
import { type TrafficBody, type TrafficCarView, TRAFFIC_DESIGNS, type TrafficDesign } from "./TrafficDesigns";
import {
  BOX,
  conflicting,
  type Direction,
  forwardX,
  forwardZ,
  junctionKey,
  LANE,
  linkExists,
  linkKey,
  type MutablePoint,
  railPoint,
  rightX,
  rightZ,
  STOP_LINE,
  type Turn,
  turned,
  turnLength,
} from "./TrafficRoads";
import { type SlidingBody, slideStep, stopAtWalls } from "./TrafficSlide";

/**
 * The civilian cars that crowd the streets around the player.
 *
 * A car normally runs on the rails of `TrafficRoads`: it keeps its distance to the car in front,
 * signals and slows for turns, and asks each junction for leave to cross (first come, first
 * served, unless the ways do not meet or the street beyond is full). It brakes for the player,
 * the police and wrecks, and drives round what stands in its lane once the other lane is free.
 *
 * A car that is hit leaves its rails and slides (`TrafficSlide`). After a light bump it waits a
 * moment and drives on; after a hard one it stays where it stops, hazards flashing, until the
 * player is out of sight. Cars left far behind are put back on the streets ahead, in the fog or
 * round a corner. The look is somebody else's business: see `TrafficCarView`.
 */

export interface TrafficWorld {
  collidersNear(x: number, z: number): readonly Collider[];
  groundAt(x: number, z: number): Ground;
  heightAt(x: number, z: number): number;
}

export interface TrafficEvent {
  readonly kind: "player" | "police" | "traffic";
  /** The civilian car (its `id`) and its design. */
  readonly car: number;
  readonly design: number;
  /** Police index, or -1. */
  readonly unit: number;
  readonly impact: number;
  /** The part of the player's or police car hit; for "traffic", of the other civilian car. */
  readonly part: BodyPart;
  readonly x: number;
  readonly z: number;
  /** Health lost by the player's or police car; 0 for "traffic". */
  readonly damage: number;
}

export interface TrafficStep {
  readonly player: VehicleState;
  readonly police: readonly VehicleState[];
  readonly events: readonly TrafficEvent[];
}

export type TrafficCar = TrafficCarView & TrafficBody & { readonly id: number };

/** Traffic tuning. Metres, seconds, m/s and m/s². */
export const TRAFFIC = {
  count: 120,

  /** Most cars per lane of one block when placing: on the player's street, and on others. */
  ownStreetCars: 4,
  otherStreetCars: 3,
  /** Share of the cars put on the player's own street when there is room. */
  ownStreetShare: 0.5,
  /** Fresh traffic: how far out it reaches, kept clear around the player, and in its lane ahead. */
  startRadius: 235,
  clearRadius: 26,
  clearAhead: 35,

  /** New cars appear at least this far away: in plain sight ahead, behind the player, or hidden. */
  popAhead: 250,
  popBehind: 170,
  popHidden: 85,
  popMax: 330,
  /** Cars are taken away beyond `dropFar` in any case, and beyond `dropHidden` out of sight. */
  dropFar: 350,
  dropHidden: 235,
  /** The same behind a player faster than `dropSpeed`. */
  dropSpeed: 8,
  dropBehind: 200,
  dropBehindHidden: 110,
  /** Crashed or stuck this long: gone once out of sight and this far away. */
  dropStuckTime: 15,
  dropStuckHidden: 60,
  dropStuckOpen: 200,
  /** Beyond this cars prefer turns that bring them back to the player. */
  homeRadius: 130,
  /** Moving further than this in one step is a teleport. */
  jump: 20,

  /** Following: strongest push and comfortable braking, hardest braking, time gap, bumper gap. */
  accel: 2.6,
  brake: 3,
  maxBrake: 8.5,
  timeGap: 1.1,
  gap: 2.4,
  /** Kept from something standing in the way, so there is room to swing out. */
  swingGap: 8,
  /** Speed in left and right turns, and past a wreck. */
  leftSpeed: 4.6,
  rightSpeed: 5.8,
  passSpeed: 6,
  /** Turn signals go on this far before the junction. */
  signalAt: 45,
  /** How often a car looks around. */
  thinkTime: 0.1,

  /** Standing behind an obstacle this long before going round it, and room kept to it. */
  passAfter: 1.4,
  /** Blocked for longer than this, a driver takes smaller gaps in the oncoming traffic. */
  patience: 10,
  passRoom: 0.45,
  /** Steepest angle to the lane while swinging out (rad). */
  swing: 0.5,

  /** Pull over for a police car this close behind, faster than this; the speed meanwhile. */
  policeBehind: 45,
  policeSpeed: 9,
  yieldSpeed: 7,

  /** A change of speed (m/s) or a spin (rad/s) above this from one hit wrecks the car. */
  crashShove: 4.2,
  crashSpin: 1.7,
  /** So does a hit at this closing speed, however heavy the car is. */
  crashImpact: 11,
  /** Pause after a light bump. */
  bumpPause: 1.6,
  /** A new contact counts again after this long apart, and only above this impact. */
  rearmTime: 0.4,
  threshold: 1.5,
  /** Health lost per m/s of closing speed over `damageFrom`, and the most per hit. */
  damageFrom: 2.5,
  playerDamage: 1.5,
  maxPlayerDamage: 25,
  policeDamage: 0.4,
  maxPoliceDamage: 10,
  /** Police cars farther than this drive without collisions, and wrecks ignore walls (no city is built there). */
  physicsRadius: 190,
} as const;

/** Front of a waiting car, along the link. */
const LINE = BLOCK - STOP_LINE;
/** Room left between the cars waiting in a queue and the junction behind them. */
const QUEUE_GAP = 2.6;

/** Metres across per metre along while swinging out, on average. */
const SWING_SLOPE = Math.tan(TRAFFIC.swing) * 0.8;

type Mode = "drive" | "slide";

/** Going round something in the lane: how far to the right of it, and until where on the link. */
interface Pass {
  offset: number;
  end: number;
  /** Uses the other side of the street. */
  across: boolean;
}

class Car implements TrafficCar, SlidingBody {
  x = 0;
  z = 0;
  heading = 0;
  height = 0;
  speed = 0;
  steer = 0;
  braking = false;
  signal: -1 | 0 | 1 = 0;
  crashed = false;
  readonly length: number;
  readonly width: number;
  readonly half: number;

  mode: Mode = "drive";
  /** Sliding: velocity over the ground and turn rate. */
  vx = 0;
  vz = 0;
  spin = 0;
  /** Sliding: standing still for this long. */
  restFor = 0;

  /** On the rails: link, distance along it, the turn it was entered with and the next one. */
  i = 0;
  j = 0;
  d: Direction = 0;
  s = 0;
  entry: Turn = 0;
  exit: Turn = 0;
  /** Metres right of the rail, where it wants to be, and the angle to it. */
  offset = 0;
  want = 0;
  angle = 0;
  /** May cross the next junction. */
  granted = false;
  grantedAt = 0;
  askedAt = 0;
  /** Did the junction last refuse because of the cars crossing, not of the way being blocked? */
  queued = false;
  blockedWay = 0;

  /** What is in the way: metres from the bumper, its speed along the road, and is it standing? */
  hazard = Infinity;
  hazardSpeed = 0;
  hazardStands = false;
  /** Stopped behind something that stands in the way, for this long; not moving at all, for this long. */
  blockedFor = 0;
  stillFor = 0;
  pass: Pass | null = null;
  tryIn = 0;
  /** Metres left to reverse, to get room for swinging out. */
  backing = 0;
  yieldFor = 0;
  thinkIn = 0;

  constructor(
    readonly id: number,
    readonly design: number,
    readonly spec: TrafficDesign,
    readonly paint: number,
    /** The driver: cruising speed. */
    readonly cruise: number,
  ) {
    this.length = spec.length;
    this.width = spec.width;
    this.half = spec.length / 2;
  }

  /** On the other side of the street or half off its lane, so the lanes alone do not show it. */
  get straying(): boolean {
    return this.mode === "drive" && (this.offset > 0.7 || (this.pass !== null && this.pass.across));
  }
}

/** Something to brake for or drive round, as a box with a velocity. */
interface Hazard {
  x: number;
  z: number;
  fx: number;
  fz: number;
  hl: number;
  hw: number;
  vx: number;
  vz: number;
  /** The civilian car it is, or null for the player and the police. */
  car: Car | null;
}

/** Leave to cross a junction. */
interface Grant {
  readonly car: Car;
  readonly d: Direction;
  readonly turn: Turn;
  readonly alone: boolean;
}

/** A car that has waited long to go round something: the others stop short of this point for it. */
interface Plea extends MutablePoint {
  readonly car: Car;
  readonly d: Direction;
  readonly expires: number;
}

interface Junction {
  readonly grants: Grant[];
  readonly waiting: Car[];
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const wrap = (a: number): number => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));

function finite(s: VehicleState): boolean {
  return (
    Number.isFinite(s.x) &&
    Number.isFinite(s.z) &&
    Number.isFinite(s.heading) &&
    Number.isFinite(s.speed) &&
    Number.isFinite(s.slide ?? 0) &&
    Number.isFinite(s.spin ?? 0) &&
    Number.isFinite(s.yawRate ?? 0)
  );
}

/** Scratch points, so that nothing is allocated per car and step. */
const P: MutablePoint = { x: 0, z: 0 };
const Q: MutablePoint = { x: 0, z: 0 };
const ONCOMING: Hazard = { x: 0, z: 0, fx: 0, fz: 0, hl: 0, hw: 0, vx: 0, vz: 0, car: null };

export class Traffic {
  private readonly list: Car[] = [];
  private random: () => number;
  private readonly lanes = new Map<number, Car[]>();
  private readonly junctions = new Map<number, Junction>();
  /** Hazards of this step: the first `hazardCount` of a reused list. */
  private readonly hazards: Hazard[] = [];
  private hazardCount = 0;
  private pleas: Plea[] = [];
  private time = 0;
  private checkNext = 0;
  private last: MutablePoint | null = null;
  /** When each pair last touched, and whether that contact has been counted: [car, other]. */
  private readonly contacts = new Map<number, { at: number; counted: boolean }>();
  /** The player's place and way, for the choice of routes and places. */
  private readonly me = { x: 0, z: 0, fx: 0, fz: -1, speed: 0 };

  constructor(
    private readonly world: TrafficWorld,
    private readonly seed: number,
    count: number = TRAFFIC.count,
  ) {
    const n = Number.isFinite(count) ? clamp(Math.round(count), 0, 400) : TRAFFIC.count;
    const random = seededRandom(hash3(seed, 0x7a11, 1));
    for (let id = 0; id < n; id += 1) {
      const design = pickDesign(random());
      const spec = TRAFFIC_DESIGNS[design] as TrafficDesign;
      this.list.push(new Car(id, design, spec, random(), spec.cruise * between(random, 0.88, 1.12)));
    }
    this.random = random;
    this.reset({ x: GameConfig.world.spawnX, z: 0, heading: 0, speed: 0 });
  }

  /** Every civilian car; always the same objects, moved about. */
  get cars(): readonly TrafficCar[] {
    return this.list;
  }

  /** Fresh traffic around the player. */
  reset(player: VehicleState): void {
    this.random = seededRandom(hash3(this.seed, 0x7a11, 2));
    this.lanes.clear();
    this.junctions.clear();
    this.contacts.clear();
    this.hazardCount = 0;
    this.pleas = [];
    this.time = 0;
    this.checkNext = 0;
    if (finite(player)) {
      this.watch(player);
      this.last = { x: player.x, z: player.z };
    }
    this.populate(this.list);
  }

  /** One physics step, after the player's and the police's own steps. */
  step(dt: number, player: VehicleState, police: readonly VehicleState[]): TrafficStep {
    const events: TrafficEvent[] = [];
    if (!Number.isFinite(dt) || dt <= 0 || !finite(player)) return { player, police, events };
    const h = Math.min(dt, 0.05);
    this.time += h;
    this.watch(player);

    // Put somewhere else at once: keep the cars that are near there, bring the rest.
    if (this.last && Math.hypot(player.x - this.last.x, player.z - this.last.z) > TRAFFIC.jump) {
      const far = this.list.filter((c) => this.away(c) > TRAFFIC.startRadius);
      for (const car of far) this.leaveRoad(car);
      this.populate(far);
    }
    this.last = { x: player.x, z: player.z };

    this.findHazards(player, police);
    for (const car of this.list) {
      if (car.mode === "slide") this.slide(car, h);
      else this.drive(car, h, police);
    }
    const next = this.collide(player, police, events);
    this.recycle();
    return { ...next, events };
  }

  private away(p: MutablePoint): number {
    return Math.hypot(p.x - this.me.x, p.z - this.me.z);
  }

  private watch(player: VehicleState): void {
    this.me.x = player.x;
    this.me.z = player.z;
    this.me.fx = Math.sin(player.heading);
    this.me.fz = -Math.cos(player.heading);
    this.me.speed = Math.abs(player.speed);
  }

  // ---------------------------------------------------------------- places

  /** Places cars around the player as if the traffic had always been there. */
  private populate(cars: readonly Car[]): void {
    for (const car of cars) this.leaveRoad(car);
    for (const car of cars) {
      let placed = false;
      // Fuller streets, then farther ones, if there is no room (few streets in a corner of the city).
      for (let k = 0; k < 90 && !placed; k += 1) {
        const crowd = k < 60 ? 0 : 1;
        const radius = TRAFFIC.startRadius + (k < 30 ? 0 : k < 60 ? 80 : 160);
        placed = this.tryPlace(car, crowd, (d) => {
          if (d > radius || d < TRAFFIC.clearRadius) return false;
          const ahead = (Q.x - this.me.x) * this.me.fx + (Q.z - this.me.z) * this.me.fz;
          const side = Math.abs((Q.x - this.me.x) * this.me.fz - (Q.z - this.me.z) * this.me.fx);
          return !(ahead > 0 && ahead < TRAFFIC.clearAhead && side < 3);
        });
      }
      // A last resort: queue up somewhere, however far.
      for (let ring = 4; ring < 40 && !placed; ring += 1) placed = this.tryPlace(car, 6, (d) => d > TRAFFIC.clearRadius, ring);
    }
  }

  /**
   * Puts the car on a random lane near the player if `fits` accepts the distance (the place is
   * in `Q`) and the lane has room there. `crowd`: this many cars per lane more than usual.
   */
  private tryPlace(car: Car, crowd: number, fits: (distance: number) => boolean, reach = 3): boolean {
    const random = this.random;
    const px = clamp(this.me.x, -RING_X, RING_X);
    const pz = clamp(this.me.z, -RING_Z, RING_Z);
    const ci = Math.round(px / BLOCK);
    const cj = Math.round(pz / BLOCK - 0.5);
    const alongZ = Math.abs(this.me.fz) >= Math.abs(this.me.fx);
    const own = random() < TRAFFIC.ownStreetShare;
    let d = intBetween(random, 0, 3) as Direction;
    if (own) d = ((alongZ ? 0 : 1) + (random() < 0.5 ? 0 : 2)) as Direction;
    let i = ci + intBetween(random, -reach - 1, reach + 1);
    let j = cj + intBetween(random, -reach - 1, reach + 1);
    if (own && alongZ) i = ci;
    else if (own) j = cj;
    if (!linkExists(i, j, d)) return false;
    const s = between(random, BOX + car.half + 1, LINE - car.half - 1);
    railPoint(i, j, d, 0, 0, s, Q);
    if (!fits(this.away(Q))) return false;

    const mine = d % 2 === 0 ? i === ci && alongZ : j === cj && !alongZ;
    const room = (mine ? TRAFFIC.ownStreetCars : TRAFFIC.otherStreetCars) + crowd;
    const lane = this.lanes.get(linkKey(i, j, d));
    // Slow enough to stop at the junction, and behind the next car.
    let speed = Math.min(car.cruise * 0.9, Math.sqrt(2 * TRAFFIC.brake * 0.8 * Math.max(0, LINE - car.half - s)));
    if (lane) {
      if (lane.length >= room) return false;
      for (const other of lane) {
        const gap = Math.abs(other.s - s) - other.half - car.half;
        if (gap < 8) return false;
        if (other.s > s) speed = Math.min(speed, Math.max(0, other.speed) + Math.sqrt(2 * (gap - 7)));
      }
      for (const other of lane) {
        const gap = s - other.s - other.half - car.half;
        if (gap > 0 && gap < 10 + Math.max(0, other.speed ** 2 - speed ** 2) / (2 * TRAFFIC.brake)) return false;
      }
    }
    // Not on the tail of a car that is just turning off this lane, or in front of one coming in.
    for (const other of this.list) {
      if (other === car || other.mode !== "drive" || other.s - other.half > BOX + 4) continue;
      if (Math.hypot(other.x - Q.x, other.z - Q.z) < other.half + car.half + 8) return false;
    }
    // Not on top of a wreck, the police or anybody else off the rails.
    for (let k = 0; k < this.hazardCount; k += 1) {
      const hz = this.hazards[k] as Hazard;
      if (hz.car !== car && Math.hypot(hz.x - Q.x, hz.z - Q.z) < 16 + car.half) return false;
    }

    this.leaveRoad(car);
    car.mode = "drive";
    car.crashed = false;
    car.i = i;
    car.j = j;
    car.d = d;
    car.s = s;
    car.entry = 0;
    car.offset = 0;
    car.want = 0;
    car.angle = 0;
    car.steer = 0;
    car.height = 0;
    car.vx = 0;
    car.vz = 0;
    car.spin = 0;
    car.speed = speed;
    car.heading = d * (Math.PI / 2);
    this.fresh(car);
    car.thinkIn = random() * TRAFFIC.thinkTime;
    this.joinLane(car);
    this.chooseTurn(car);
    this.pose(car);
    return true;
  }

  /** Forgets what the car was up to. */
  private fresh(car: Car): void {
    car.granted = false;
    car.queued = false;
    car.blockedWay = 0;
    car.hazard = Infinity;
    car.hazardStands = false;
    car.blockedFor = 0;
    car.stillFor = 0;
    car.restFor = 0;
    car.pass = null;
    car.tryIn = 0;
    car.backing = 0;
    car.yieldFor = 0;
    car.thinkIn = 0;
    car.signal = 0;
    car.braking = false;
  }

  /** Is there an open line between the player and the point? Only the buildings near the player count. */
  private inSight(p: MutablePoint): boolean {
    return clearLine(this.me, p, this.world.collidersNear(this.me.x, this.me.z), 0);
  }

  /** Looks at two cars per step; those no longer needed go to a new place out of the player's sight. */
  private recycle(): void {
    const n = this.list.length;
    for (let k = 0; k < Math.min(2, n); k += 1) {
      this.checkNext = (this.checkNext + 1) % n;
      const car = this.list[this.checkNext] as Car;
      if (!this.expendable(car)) continue;
      const { me } = this;
      const fits = (d: number): boolean => {
        if (d < TRAFFIC.popHidden || d > TRAFFIC.popMax) return false;
        const ahead = (Q.x - me.x) * me.fx + (Q.z - me.z) * me.fz;
        const open = ahead > -0.2 * d ? TRAFFIC.popAhead : TRAFFIC.popBehind;
        // No use behind a player driving away.
        if (me.speed > TRAFFIC.dropSpeed && ahead < -0.3 * d) return false;
        return d > open || !this.inSight(Q);
      };
      for (let tries = 0; tries < 10; tries += 1) if (this.tryPlace(car, 0, fits)) break;
    }
  }

  private expendable(car: Car): boolean {
    const d = this.away(car);
    if (d < TRAFFIC.dropStuckHidden) return false;
    if (d > TRAFFIC.dropFar) return true;
    const stuck = (car.mode === "slide" ? car.restFor : car.stillFor) > TRAFFIC.dropStuckTime;
    const ahead = (car.x - this.me.x) * this.me.fx + (car.z - this.me.z) * this.me.fz;
    const behind = this.me.speed > TRAFFIC.dropSpeed && ahead < -0.3 * d;
    if (behind && d > TRAFFIC.dropBehind) return true;
    if (stuck && ahead < 0 && d > TRAFFIC.dropStuckOpen) return true;
    const hidden = stuck ? TRAFFIC.dropStuckHidden : behind ? TRAFFIC.dropBehindHidden : TRAFFIC.dropHidden;
    return d > hidden && !this.inSight(car);
  }

  // ---------------------------------------------------------------- lanes and junctions

  private joinLane(car: Car): void {
    const key = linkKey(car.i, car.j, car.d);
    const lane = this.lanes.get(key);
    if (lane) lane.push(car);
    else this.lanes.set(key, [car]);
  }

  private leaveLane(car: Car): void {
    const key = linkKey(car.i, car.j, car.d);
    const lane = this.lanes.get(key);
    const at = lane ? lane.indexOf(car) : -1;
    if (!lane || at < 0) return;
    lane.splice(at, 1);
    if (lane.length === 0) this.lanes.delete(key);
  }

  /** Off the rails: out of its lane, and out of the junctions at both ends of it. */
  private leaveRoad(car: Car): void {
    this.leaveLane(car);
    this.release(car, car.i, car.j);
    this.release(car, car.i + forwardX(car.d), car.j + forwardZ(car.d));
    car.granted = false;
  }

  private release(car: Car, i: number, j: number): void {
    const key = junctionKey(i, j);
    const junction = this.junctions.get(key);
    if (!junction) return;
    for (let k = junction.grants.length - 1; k >= 0; k -= 1) {
      if ((junction.grants[k] as Grant).car === car) junction.grants.splice(k, 1);
    }
    const at = junction.waiting.indexOf(car);
    if (at >= 0) junction.waiting.splice(at, 1);
    if (junction.grants.length === 0 && junction.waiting.length === 0) this.junctions.delete(key);
  }

  /** Picks the way at the end of the link: mostly straight on, and back to the player when far out. */
  private chooseTurn(car: Car, not?: Turn): void {
    const i = car.i + forwardX(car.d);
    const j = car.j + forwardZ(car.d);
    const x = i * BLOCK;
    const z = (j + 0.5) * BLOCK;
    const far = Math.hypot(x - this.me.x, z - this.me.z) > TRAFFIC.homeRadius;
    const long = car.length > 7;
    let total = 0;
    const weight = (turn: Turn): number => {
      const d = turned(car.d, turn);
      if (!linkExists(i, j, d)) return 0;
      let w = turn === 0 ? (long ? 8 : 3) : 1;
      if (far) {
        const homeward = (this.me.x - x) * forwardX(d) + (this.me.z - z) * forwardZ(d);
        w *= homeward > 0 ? 4 : 0.5;
      }
      // Rather not where it is full, or where the way was just found blocked.
      w /= 1 + (this.lanes.get(linkKey(i, j, d))?.length ?? 0) ** 2 / 4;
      return turn === not ? w * 0.001 : w;
    };
    const weights = [weight(-1), weight(0), weight(1)] as const;
    for (const w of weights) total += w;
    let roll = this.random() * total;
    let chosen: Turn = 0;
    for (const turn of [-1, 0, 1] as const) {
      const w = weights[turn + 1] as number;
      if (w <= 0) continue;
      chosen = turn;
      roll -= w;
      if (roll < 0) break;
    }
    car.exit = chosen;
  }

  /** Is a car in front of it on the link that has no leave to cross yet? */
  private waitsBehind(car: Car): boolean {
    const lane = this.lanes.get(linkKey(car.i, car.j, car.d));
    return lane !== undefined && lane.some((o) => o !== car && !o.granted && (o.s > car.s || (o.s === car.s && o.id > car.id)));
  }

  /** Metres to the next car behind on the same link. */
  private roomBehind(car: Car): number {
    let room = Infinity;
    for (const other of this.lanes.get(linkKey(car.i, car.j, car.d)) ?? []) {
      if (other !== car && other.s <= car.s) room = Math.min(room, car.s - other.s - car.half - other.half);
    }
    return room;
  }

  /** Asks for leave to cross the junction ahead. */
  private ask(car: Car, alone: boolean): void {
    const i = car.i + forwardX(car.d);
    const j = car.j + forwardZ(car.d);
    const key = junctionKey(i, j);
    let junction = this.junctions.get(key);
    if (!junction) {
      junction = { grants: [], waiting: [] };
      this.junctions.set(key, junction);
    }
    if (!junction.waiting.includes(car)) {
      junction.waiting.push(car);
      car.askedAt = this.time;
      car.queued = false;
    }
    if (!this.mayCross(car, i, j, junction, alone)) return;
    car.granted = true;
    car.grantedAt = this.time;
    car.blockedWay = 0;
    junction.waiting.splice(junction.waiting.indexOf(car), 1);
    junction.grants.push({ car, d: car.d, turn: car.exit, alone });
  }

  private mayCross(car: Car, i: number, j: number, junction: Junction, alone: boolean): boolean {
    car.queued = false;
    const out = turned(car.d, car.exit);

    // Room for the whole car beyond the junction, behind those already on their way there.
    let rear = LINE;
    let coming = 0;
    const lane = this.lanes.get(linkKey(i, j, out));
    if (lane) {
      for (const other of lane) {
        if (other.s < BOX) coming += other.length + QUEUE_GAP;
        else {
          // Nobody closes up behind a car that waits to go round something.
          const extra = other.blockedFor > 0.3 ? TRAFFIC.swingGap - QUEUE_GAP + 0.5 : 0;
          rear = Math.min(rear, other.s - other.half - extra + (other.speed * other.speed) / 6);
        }
      }
    }
    for (const g of junction.grants) {
      if (g.car.granted && turned(g.d, g.turn) === out) coming += g.car.length + QUEUE_GAP;
    }
    if (rear - BOX - coming < car.length + QUEUE_GAP) {
      // The street beyond is full; after some seconds the driver takes another one.
      car.blockedWay += TRAFFIC.thinkTime / 4;
      return false;
    }

    // Nothing standing on the way, nobody racing across it. Alone it may drive round.
    if (!alone && this.obstructed(car, i, j)) {
      car.blockedWay += TRAFFIC.thinkTime;
      return false;
    }
    if (this.racing(car, i, j)) return false;

    car.queued = true;
    for (const g of junction.grants) {
      if (g.car === car) continue;
      // Turning side by side is too tight for a bus.
      const bothSwing = g.turn !== 0 && car.exit !== 0 && Math.max(g.car.length, car.length) > 7;
      if (!alone && !g.alone && g.d === car.d && g.turn === car.exit) continue;
      if (alone || g.alone || g.d === car.d || conflicting(g.d, g.turn, car.d, car.exit) || bothSwing) {
        // Stuck in the junction: those behind whose way is free need not wait for this one's turn.
        if (g.car.stillFor > 3) car.queued = false;
        return false;
      }
    }
    // First come, first served among those that could go.
    for (const other of junction.waiting) {
      if (other === car || !other.queued || other.d === car.d) continue;
      if (other.askedAt >= car.askedAt || other.speed > 6) continue;
      if (alone || conflicting(other.d, other.exit, car.d, car.exit)) return false;
    }
    return true;
  }

  /** Does something stand on the car's way through the junction, or right behind it? */
  private obstructed(car: Car, i: number, j: number): boolean {
    const x = i * BLOCK;
    const z = (j + 0.5) * BLOCK;
    const length = turnLength(car.exit);
    for (let k = 0; k < this.hazardCount; k += 1) {
      const hz = this.hazards[k] as Hazard;
      if (hz.car === car || Math.hypot(hz.vx, hz.vz) > 1.5) continue;
      if (Math.abs(hz.x - x) > 34 || Math.abs(hz.z - z) > 34) continue;
      for (let u = 0; u <= length + car.length + 4; u += 1.5) {
        railPoint(car.i, car.j, car.d, 0, car.exit, BLOCK - BOX + u, P);
        if (touches(hz, P.x, P.z, car.width / 2 + 0.25)) return true;
      }
    }
    return false;
  }

  /** Is the player or a police car about to shoot across the junction? */
  private racing(car: Car, i: number, j: number): boolean {
    const x = i * BLOCK;
    const z = (j + 0.5) * BLOCK;
    for (let k = 0; k < this.hazardCount; k += 1) {
      const hz = this.hazards[k] as Hazard;
      if (hz.car) continue;
      const v = Math.hypot(hz.vx, hz.vz);
      const dx = x - hz.x;
      const dz = z - hz.z;
      if (v < 7 || dx * dx + dz * dz > 80 * 80) continue;
      // Those coming the same way are simply behind or in front.
      if ((hz.vx * forwardX(car.d) + hz.vz * forwardZ(car.d)) / v > 0.7) continue;
      const along = (dx * hz.vx + dz * hz.vz) / v;
      const side = Math.abs(dx * hz.vz - dz * hz.vx) / v;
      if (side < 7 && along > -6 && along < v * 2) return true;
    }
    return false;
  }

  // ---------------------------------------------------------------- looking

  /** Lists what the cars on the rails cannot know from their lanes alone. */
  private findHazards(player: VehicleState, police: readonly VehicleState[]): void {
    const { bodyLength, bodyWidth } = GameConfig.vehicle;
    this.hazardCount = 0;
    this.addHazard(player, player.heading, bodyLength, bodyWidth, null);
    for (const unit of police) if (finite(unit)) this.addHazard(unit, unit.heading, bodyLength, bodyWidth, null);
    for (const car of this.list) {
      if (car.mode === "slide" || car.straying) this.addHazard(car, car.heading, car.length, car.width, car);
    }
  }

  private addHazard(at: VehicleState | Car, heading: number, length: number, width: number, car: Car | null): void {
    let hz = this.hazards[this.hazardCount];
    if (!hz) {
      hz = { x: 0, z: 0, fx: 0, fz: 0, hl: 0, hw: 0, vx: 0, vz: 0, car: null };
      this.hazards.push(hz);
    }
    this.hazardCount += 1;
    this.fill(hz, at, heading, length, width, car);
  }

  private fill(hz: Hazard, at: VehicleState | Car, heading: number, length: number, width: number, car: Car | null): void {
    hz.x = at.x;
    hz.z = at.z;
    hz.fx = Math.sin(heading);
    hz.fz = -Math.cos(heading);
    hz.hl = length / 2;
    hz.hw = width / 2;
    if (car && car.mode === "slide") {
      hz.vx = car.vx;
      hz.vz = car.vz;
    } else {
      hz.vx = hz.fx * at.speed;
      hz.vz = hz.fz * at.speed;
    }
    hz.car = car;
  }

  /** Every tenth of a second: what is in the way, the junction ahead, police behind. */
  private think(car: Car, police: readonly VehicleState[]): void {
    const v = Math.max(0, car.speed);
    this.scan(car, 10 + v + (v * v) / 7);

    // Leave a gap for somebody coming the other way who has been stuck for long.
    for (const plea of this.pleas) {
      if (plea.expires < this.time || plea.d !== ((car.d + 2) & 3) || car.stillFor > 8) continue;
      const dx = plea.x - car.x;
      const dz = plea.z - car.z;
      const gap = dx * forwardX(car.d) + dz * forwardZ(car.d) - car.half;
      if (Math.abs(dx * rightX(car.d) + dz * rightZ(car.d)) > 2 * LANE + 1.5) continue;
      if (gap < 0.5 + (v * v) / 8 || gap > 60 || gap > car.hazard) continue;
      car.hazard = gap;
      car.hazardSpeed = 0;
      car.hazardStands = false;
    }

    // The junction ahead.
    const line = LINE - car.half - car.s;
    const first = !this.waitsBehind(car);
    if (car.granted && car.s + car.half < LINE + 1 && (!first || (car.stillFor > 1 && this.time - car.grantedAt > 3))) {
      car.pass = null;
      // Cannot use its leave: somebody else may go.
      this.release(car, car.i + forwardX(car.d), car.j + forwardZ(car.d));
      car.granted = false;
    }
    if (!car.granted && !car.pass && first && line > -BOX && line < 7 + v * 0.7 + (v * v) / (1.5 * TRAFFIC.brake)) {
      // The way is blocked for good: another one.
      if (car.blockedWay > 1.5) {
        car.blockedWay = 0;
        this.release(car, car.i + forwardX(car.d), car.j + forwardZ(car.d));
        this.chooseTurn(car, car.exit);
      }
      this.ask(car, false);
    } else {
      // Not at the front of its queue: it keeps nobody else waiting.
      car.queued = false;
    }

    // Police coming up from behind: to the kerb.
    const fx = Math.sin(car.heading);
    const fz = -Math.cos(car.heading);
    for (const unit of police) {
      const dx = unit.x - car.x;
      const dz = unit.z - car.z;
      const along = dx * fx + dz * fz;
      if (along > -4 || along < -TRAFFIC.policeBehind || Math.abs(dz * fx - dx * fz) > 5) continue;
      if (unit.speed * Math.cos(unit.heading - car.heading) > TRAFFIC.policeSpeed) car.yieldFor = 1.2;
    }
    const roomToYield = (line > 16 || car.exit === 0) && (car.s > BOX + 2 || car.entry === 0);
    if (!car.pass) car.want = car.yieldFor > 0 && roomToYield ? -(ROAD_HALF_WIDTH - LANE - car.width / 2 - 0.2) : 0;

    // Something came to stand in the way since it got leave to cross, or since it swung out: start over.
    if (car.blockedFor > TRAFFIC.passAfter && car.backing <= 0) {
      if (car.granted && car.s + car.half < LINE + 1) {
        this.release(car, car.i + forwardX(car.d), car.j + forwardZ(car.d));
        car.granted = false;
        this.chooseTurn(car, car.exit);
      }
      car.pass = null;
    }
    // Stopped behind something that stands there: round it.
    if (car.blockedFor > TRAFFIC.passAfter && !car.pass && car.backing <= 0 && car.tryIn <= 0) {
      car.tryIn = 0.5;
      this.tryPass(car);
    }
  }

  /** Finds the nearest thing within `reach` metres on the car's way. */
  private scan(car: Car, reach: number): void {
    car.hazard = Infinity;
    car.hazardSpeed = 0;
    car.hazardStands = false;
    const near = reach + car.half + 7;
    const straight =
      (car.entry === 0 || car.s > BOX) && (car.exit === 0 || car.s + car.half + reach < BLOCK - BOX);
    for (let k = 0; k < this.hazardCount; k += 1) {
      const hz = this.hazards[k] as Hazard;
      if (hz.car === car || Math.abs(hz.x - car.x) > near || Math.abs(hz.z - car.z) > near) continue;
      // Cars leaving this lane are followed as ever.
      if (hz.car && hz.car.mode === "drive" && hz.car.d === car.d) continue;
      if (straight) this.scanStraight(car, hz, reach);
      else this.scanTurn(car, hz, reach);
    }
    if (!straight || !car.straying) return;
    // On the wrong side itself: the cars coming there matter too.
    for (const other of this.list) {
      if (other.mode !== "drive" || other.d !== ((car.d + 2) & 3) || other.straying) continue;
      if (Math.abs(other.x - car.x) > near || Math.abs(other.z - car.z) > near) continue;
      this.fill(ONCOMING, other, other.heading, other.length, other.width, other);
      this.scanStraight(car, ONCOMING, reach);
    }
  }

  private scanStraight(car: Car, hz: Hazard, reach: number): void {
    const { d } = car;
    const fx = forwardX(d);
    const fz = forwardZ(d);
    const rx = rightX(d);
    const rz = rightZ(d);
    railPoint(car.i, car.j, d, 0, 0, car.s, P);
    const dx = hz.x - P.x;
    const dz = hz.z - P.z;
    const along = dx * fx + dz * fz;
    if (along < 0) {
      // Still beside a car on the wrong side: stay at the kerb until it is past.
      if (car.yieldFor > 0 && hz.car && along > -car.half - hz.hl - 2) car.yieldFor = Math.max(car.yieldFor, 0.3);
      return;
    }
    const c = Math.abs(hz.fx * fx + hz.fz * fz);
    const n = Math.abs(hz.fx * rx + hz.fz * rz);
    const reachAlong = c * hz.hl + n * hz.hw;
    const reachAcross = n * hz.hl + c * hz.hw;
    const gap = along - reachAlong - car.half;
    if (gap > reach || gap >= car.hazard) return;
    const side = dx * rx + dz * rz;
    const ahead = hz.vx * fx + hz.vz * fz;
    const across = hz.vx * rx + hz.vz * rz;
    // Where the car itself will be across the lane when it gets there, and the other one soon.
    const near = this.offsetAt(car, gap);
    const far = this.offsetAt(car, along + reachAlong);
    const drift = clamp(gap / Math.max(3, car.speed), 0, 0.8) * across;
    const half = car.width / 2 + reachAcross + (car.pass ? 0.15 : 0.25);
    const left = side + Math.min(0, drift) - Math.max(near, far);
    const right = side + Math.max(0, drift) - Math.min(near, far);
    // (A car going round something, or somebody racing down the wrong side.)
    const wrongWay = ahead < -4 || (hz.car !== null && hz.car.mode === "drive" && ahead < 0.5 && Math.abs(across) < 1);
    if (wrongWay && left < half + 0.6 && right > -half - 0.6 && !car.pass) {
      // Coming the wrong way: make room as well as braking.
      car.yieldFor = Math.max(car.yieldFor, 1);
    }
    if (left > half || right < -half) return;
    car.hazard = gap;
    car.hazardSpeed = Math.abs(across) > 2 ? Math.min(ahead, 2) : ahead;
    car.hazardStands = Math.hypot(hz.vx, hz.vz) < 0.6;
  }

  private scanTurn(car: Car, hz: Hazard, reach: number): void {
    const margin = car.width / 2 + 0.2;
    for (let u = car.half - 1; u < reach + car.half; u += 1.5) {
      railPoint(car.i, car.j, car.d, car.entry, car.exit, car.s + u, P);
      if (!touches(hz, P.x, P.z, margin)) continue;
      const gap = u - car.half - 0.5;
      if (gap >= car.hazard) return;
      car.hazard = gap;
      car.hazardSpeed = clamp(hz.vx * Math.sin(car.heading) - hz.vz * Math.cos(car.heading), 0, 6);
      car.hazardStands = Math.hypot(hz.vx, hz.vz) < 0.6;
      return;
    }
  }

  /** Does the way round keep clear of a car in the same lane, `gap` metres ahead? */
  private clearOf(car: Car, other: Car, gap: number): boolean {
    // (One that stopped while swinging out stands at an angle.)
    const room = (car.width + other.width) / 2 + 0.15 + Math.abs(Math.sin(other.angle)) * other.half;
    const near = other.offset - this.offsetAt(car, gap);
    const far = other.offset - this.offsetAt(car, gap + car.length + other.length);
    return Math.abs(near) > room && Math.abs(far) > room && near > 0 === far > 0;
  }

  /** Offset from the rail once the car has driven `u` metres on, on its way to where it wants to be. */
  private offsetAt(car: Car, u: number): number {
    const change = car.want - car.offset;
    const most = Math.max(0, u - 1.5) * SWING_SLOPE;
    return car.offset + clamp(change, -most, most);
  }

  // ---------------------------------------------------------------- going round

  /** Plans a way round what stands in the lane, on the side with the smaller detour. */
  private tryPass(car: Car): void {
    if (car.s < BOX && car.entry !== 0) return;
    if (car.s > BLOCK - BOX && car.exit !== 0) return;
    const { d } = car;
    const fx = forwardX(d);
    const fz = forwardZ(d);
    const rx = rightX(d);
    const rz = rightZ(d);
    railPoint(car.i, car.j, d, 0, 0, car.s, Q);
    const ox = Q.x;
    const oz = Q.z;

    // Everything standing ahead, as spans along and across the lane.
    const spans: { from: number; to: number; left: number; right: number }[] = [];
    const add = (x: number, z: number, hfx: number, hfz: number, hl: number, hw: number): void => {
      const along = (x - ox) * fx + (z - oz) * fz;
      const side = (x - ox) * rx + (z - oz) * rz;
      if (along < 0 || along > 70 || Math.abs(side - LANE) > ROAD_HALF_WIDTH + 3) return;
      const c = Math.abs(hfx * fx + hfz * fz);
      const n = Math.abs(hfx * rx + hfz * rz);
      const a = c * hl + n * hw;
      const w = n * hl + c * hw;
      spans.push({ from: along - a, to: along + a, left: side - w, right: side + w });
    };
    for (let k = 0; k < this.hazardCount; k += 1) {
      const hz = this.hazards[k] as Hazard;
      if (hz.car !== car && Math.hypot(hz.vx, hz.vz) < 1) add(hz.x, hz.z, hz.fx, hz.fz, hz.hl, hz.hw);
    }
    const lane = this.lanes.get(linkKey(car.i, car.j, d)) ?? [];
    for (const other of lane) {
      if (other !== car && other.s > car.s && other.blockedFor > 1 && !other.straying) {
        add(other.x, other.z, Math.sin(other.heading), -Math.cos(other.heading), other.half, other.width / 2);
      }
    }
    if (spans.length === 0) return;
    spans.sort((a, b) => a.from - b.from);
    // Those so close behind each other that the car cannot pull in between.
    const space = car.length + 9;
    const first = spans.find((p) => p.left < car.width / 2 + 0.2 && p.right > -car.width / 2 - 0.2);
    if (!first) return;
    let end = first.to;
    const group = spans.filter((p) => {
      if (p.to < first.from - 3 || p.from > end + space) return false;
      end = Math.max(end, p.to);
      return true;
    });

    const w = car.width / 2 + TRAFFIC.passRoom;
    const kerb = ROAD_HALF_WIDTH - car.width / 2 - 0.12;
    let best: number | null = null;
    for (const p of group) {
      for (const offset of [p.left - w, p.right + w]) {
        // Offsets are from the lane's middle, which is LANE left of the street's.
        if (Math.abs(offset - LANE) > kerb) continue;
        if (group.some((o) => offset - w < o.right - 0.01 && offset + w > o.left + 0.01)) continue;
        if (best === null || Math.abs(offset) < Math.abs(best)) best = offset;
      }
    }
    if (best === null) return;

    // Room to swing out: back up a little if there is not enough and nobody is behind.
    const shift = Math.abs(best - car.offset);
    const needed = 1.7 + shift / SWING_SLOPE + (car.length > 7 ? 3 : 0);
    const room = first.from - car.half;
    if (room < needed) {
      const back = needed - room + 0.3;
      this.backUp(car, back);
      return;
    }

    const across = best + car.width / 2 > LANE - 0.2;
    const finish = end + car.half + 1.5;
    const until = finish + shift * 2;
    if (across && !this.otherLaneFree(car, until)) {
      // After a while those coming leave a gap for it.
      if (car.blockedFor > TRAFFIC.patience) {
        this.pleas = this.pleas.filter((p) => p.car !== car && p.expires > this.time);
        this.pleas.push({ car, x: ox + fx * until, z: oz + fz * until, d, expires: this.time + 0.8 });
      }
      return;
    }
    // Back in its lane behind the next car there.
    for (const other of lane) {
      const at = other.s - car.s;
      if (at > end - other.half && at - other.half < end + car.length + 5 && other.speed < 3) return;
    }
    // Past the end of the block: straight on only, and with the junction to itself.
    if (car.s + finish + car.half + 3 > LINE) {
      const i = car.i + forwardX(d);
      const j = car.j + forwardZ(d);
      if (!linkExists(i, j, d)) return;
      if (car.granted && car.exit !== 0) return;
      if (!car.granted) {
        this.release(car, i, j);
        car.exit = 0;
        this.ask(car, true);
        if (!car.granted) return;
      }
    }
    car.pass = { offset: best, end: car.s + finish, across };
    car.want = best;
    car.blockedFor = 0;
    car.stillFor = 0;
  }

  /** Reverses `metres`, and the queue behind it too if need be. False if there is no room. */
  private backUp(car: Car, metres: number, depth = 0): boolean {
    if (depth > 5 || car.pass || Math.abs(car.speed) > 0.6 || car.s - car.half - metres < BOX || !this.freeBehind(car, metres)) return false;
    const room = this.roomBehind(car) - 1.5;
    if (room < metres) {
      const behind = this.lanes
        .get(linkKey(car.i, car.j, car.d))
        ?.filter((o) => o !== car && o.s <= car.s)
        .reduce((a, b) => (a.s > b.s ? a : b));
      if (!behind || !this.backUp(behind, metres - room + 0.5, depth + 1)) return false;
    }
    car.backing = Math.max(car.backing, metres);
    car.pass = null;
    return true;
  }

  private freeBehind(car: Car, back: number): boolean {
    const fx = Math.sin(car.heading);
    const fz = -Math.cos(car.heading);
    for (let k = 0; k < this.hazardCount; k += 1) {
      const hz = this.hazards[k] as Hazard;
      if (hz.car === car) continue;
      const along = (hz.x - car.x) * fx + (hz.z - car.z) * fz;
      const side = Math.abs((hz.z - car.z) * fx - (hz.x - car.x) * fz);
      if (along < 0 && along > -car.half - hz.hl - back - 1.5 && side < 3) return false;
    }
    return true;
  }

  /** Nobody coming on the other side of the street until the car is back on its own. */
  private otherLaneFree(car: Car, until: number): boolean {
    const { d } = car;
    const fx = forwardX(d);
    const fz = forwardZ(d);
    const ox = Q.x;
    const oz = Q.z;
    // Those coming brake as well; after a long wait the driver counts on it more.
    const waited = car.blockedFor / TRAFFIC.patience;
    const seconds = (1 + until / (TRAFFIC.passSpeed * 1.5)) * (waited > 2 ? 0.25 : waited > 1 ? 0.5 : 1);
    const free = (x: number, z: number, vx: number, vz: number, half: number): boolean => {
      const along = (x - ox) * fx + (z - oz) * fz;
      const side = (x - ox) * rightX(d) + (z - oz) * rightZ(d);
      if (side < LANE || side > LANE + ROAD_HALF_WIDTH) return true;
      const v = vx * fx + vz * fz;
      return along < -half || v > 1 || along - half + v * seconds > until + 2;
    };
    for (const o of this.list) {
      if (o === car || o.mode === "slide") continue;
      if (Math.abs(o.x - car.x) > 140 || Math.abs(o.z - car.z) > 140) continue;
      if (!free(o.x, o.z, Math.sin(o.heading) * o.speed, -Math.cos(o.heading) * o.speed, o.half)) return false;
    }
    for (let k = 0; k < this.hazardCount; k += 1) {
      const hz = this.hazards[k] as Hazard;
      // Standing ones have been planned round already.
      if (!hz.car && Math.hypot(hz.vx, hz.vz) > 1 && !free(hz.x, hz.z, hz.vx, hz.vz, hz.hl)) return false;
    }
    return true;
  }

  // ---------------------------------------------------------------- driving

  /** One step of a car on its rails. */
  private drive(car: Car, dt: number, police: readonly VehicleState[]): void {
    car.yieldFor = Math.max(0, car.yieldFor - dt);
    car.tryIn = Math.max(0, car.tryIn - dt);
    car.thinkIn -= dt;
    if (car.thinkIn <= 0) {
      car.thinkIn += TRAFFIC.thinkTime;
      this.think(car, police);
    } else if (car.hazard !== Infinity) {
      car.hazard += (car.hazardSpeed - car.speed) * dt;
    }

    const acceleration = this.pedals(car, dt);
    const before = car.speed;
    if (car.backing > 0 && (this.roomBehind(car) < 1.2 || !this.freeBehind(car, 0))) {
      car.backing = 0;
      car.speed = 0;
      car.tryIn = 2;
    } else if (car.backing > 0) {
      car.speed = Math.max(-1.6, before - 1.5 * dt);
      car.backing += car.speed * dt;
      if (car.backing <= 0) {
        car.backing = 0;
        car.speed = 0;
        car.blockedFor = TRAFFIC.passAfter + 0.1;
        car.tryIn = 0;
      }
    } else {
      car.speed = before < 0 ? Math.min(0, before + 3 * dt) : Math.max(0, before + acceleration * dt);
    }
    car.braking = car.backing <= 0 && (acceleration < -0.9 || car.speed < 0.25);
    car.stillFor = Math.abs(car.speed) < 0.25 ? car.stillFor + dt : 0;

    const step = car.speed * dt;
    this.steerTo(car, step, dt);
    car.s += step * Math.cos(car.angle);
    if (car.pass && car.s > car.pass.end) {
      car.pass = null;
      car.want = 0;
    }
    // Clear of the junction behind.
    if (car.entry !== 0 || car.s < 2 * BOX + car.length) {
      if (car.s - car.half > ROAD_HALF_WIDTH + 0.5) {
        this.release(car, car.i, car.j);
        if (car.s - car.half > BOX + 2) car.entry = 0;
      }
    }
    if (car.s >= BLOCK - BOX && car.granted) this.enterNext(car);
    this.pose(car, dt);

    const line = LINE - car.half - car.s;
    car.signal =
      car.pass || car.want > 0.5
        ? car.offset < car.want - 0.6 ? 1 : -1
        : car.yieldFor > 0 && car.want < -0.5
          ? -1
          : car.s < BOX && car.entry !== 0
            ? car.entry
            : line < TRAFFIC.signalAt
              ? car.exit
              : 0;
  }

  /** The middle of the car goes into the junction: from here on it counts on the next link. */
  private enterNext(car: Car): void {
    this.leaveLane(car);
    const { exit } = car;
    car.i += forwardX(car.d);
    car.j += forwardZ(car.d);
    const before = car.s;
    car.s = BOX - turnLength(exit) + (before - (BLOCK - BOX));
    if (car.pass) car.pass.end += car.s - before;
    car.d = turned(car.d, exit);
    car.entry = exit;
    car.granted = false;
    car.blockedWay = 0;
    this.joinLane(car);
    this.chooseTurn(car);
  }

  /** Acceleration wanted: the least of what the road, the car in front, the junction and hazards allow. */
  private pedals(car: Car, dt: number): number {
    const v = Math.max(0, car.speed);
    let top = car.cruise;
    if (car.pass || car.offset > 0.7) top = Math.min(top, TRAFFIC.passSpeed);
    if (car.yieldFor > 0) top = Math.min(top, TRAFFIC.yieldSpeed);
    const slowest = (turn: Turn): number => (turn < 0 ? TRAFFIC.leftSpeed : TRAFFIC.rightSpeed) * (car.length > 7 ? 0.8 : 1);
    if (car.entry !== 0 && car.s < BOX) top = Math.min(top, slowest(car.entry));
    if (car.exit !== 0) {
      const u = Math.max(0, BLOCK - BOX - car.half * 0.5 - car.s);
      top = Math.min(top, Math.sqrt(slowest(car.exit) ** 2 + 2 * 2 * u));
    }
    let a = v > top ? Math.max(-TRAFFIC.brake * 1.3, -2.5 * (v - top)) : TRAFFIC.accel * (1 - (v / top) ** 4);

    // The car in front, on this link or the next.
    const lane = this.lanes.get(linkKey(car.i, car.j, car.d));
    let front: Car | null = null;
    let gap = Infinity;
    if (lane) {
      for (const other of lane) {
        if (other === car || other.s < car.s || (other.s === car.s && other.id < car.id)) continue;
        // Going round a broken-down queue: only those beyond it count.
        const g = other.s - car.s - other.half - car.half;
        if (car.pass && other.s < car.pass.end && Math.abs(other.speed) < 0.3 && this.clearOf(car, other, g)) continue;
        if (g < gap) {
          gap = g;
          front = other;
        }
      }
    }
    const i = car.i + forwardX(car.d);
    const j = car.j + forwardZ(car.d);
    if (!front && !car.granted && car.s > BLOCK / 2) {
      // Somebody from this lane still on the way into the junction: its rear may be on this link.
      for (const { car: other, d, turn } of this.junctions.get(junctionKey(i, j))?.grants ?? []) {
        if (d !== car.d || other.granted || other.mode !== "drive") continue;
        const g = BLOCK - BOX + other.s - BOX + turnLength(turn) - car.s - other.half - car.half;
        if (g < gap) {
          gap = g;
          front = other;
        }
      }
    }
    if (!front && car.granted) {
      const next = this.lanes.get(linkKey(i, j, turned(car.d, car.exit)));
      const s = BOX - turnLength(car.exit) + (car.s - (BLOCK - BOX));
      if (next) {
        for (const other of next) {
          const g = other.s - s - other.half - car.half;
          if (g < gap) {
            gap = g;
            front = other;
          }
        }
      }
    }
    let blocked = false;
    if (front) {
      // Behind somebody who cannot go on: room to swing out later.
      const keep = front.blockedFor > 0.3 && gap > TRAFFIC.gap * 2 ? TRAFFIC.swingGap : TRAFFIC.gap;
      a = Math.min(a, follow(v, gap, Math.max(0, front.speed), keep));
      blocked = front.blockedFor > 1.5 && gap < TRAFFIC.swingGap + 3;
    }
    if (!car.granted) a = Math.min(a, follow(v, LINE - car.half - car.s, 0, 0.35));
    if (car.hazard !== Infinity) {
      const swing = car.hazardStands && !car.pass ? TRAFFIC.swingGap + (car.length > 7 ? 5 : 0) : 2.5;
      // Somebody coming closer: less room than it looks.
      const room = car.hazard + Math.min(0, car.hazardSpeed) * 0.8;
      a = Math.min(a, follow(v, room, Math.max(0, car.hazardSpeed), swing));
      if (car.hazardStands && car.hazard < swing + 4) blocked = true;
    }
    car.blockedFor = blocked && v < 0.7 ? car.blockedFor + dt : v > 1 ? 0 : car.blockedFor;
    return Math.max(-TRAFFIC.maxBrake, a);
  }

  /** Moves across the lane towards `want`, as the front wheels allow. */
  private steerTo(car: Car, step: number, dt: number): void {
    if (car.offset === car.want && car.angle === 0) return;
    const error = car.want - car.offset;
    const gain = 0.75 / (1 + Math.max(0, car.speed) * 0.15);
    // Gently at speed, and a long car must not swing its nose out over the centre line.
    let steepest = Math.min(TRAFFIC.swing, 2.4 / Math.max(1, car.speed), (Math.abs(error) + 0.4) / car.half);
    const target = step < 0 ? 0 : clamp(error * gain, -steepest, steepest);
    // Unless it has to get out of its lane, its tail stays in it as well.
    if (!car.pass) steepest = Math.min(steepest, 0.4 / car.half);
    const most = Math.min((Math.abs(step) * 0.7) / car.spec.wheelbase, (6 * dt) / Math.max(1, car.speed));
    car.angle += clamp(target - car.angle, -most, most);
    car.offset += Math.sin(car.angle) * step;
    if (Math.abs(error) < 0.02 && Math.abs(car.angle) < 0.01 && dt > 0) {
      car.offset = car.want;
      car.angle = 0;
    }
  }

  /** Position and heading from the rails: both axles on the rail, then the offset and the angle to it. */
  private pose(car: Car, dt: number = GameConfig.physicsStep): void {
    const half = car.spec.wheelbase / 2;
    const { i, j, d, s, entry } = car;
    const exit = car.exit;
    let heading: number;
    if ((entry === 0 || s - half >= BOX) && (exit === 0 || s + half <= BLOCK - BOX)) {
      railPoint(i, j, d, 0, 0, s, P);
      heading = d * (Math.PI / 2);
    } else {
      railPoint(i, j, d, entry, exit, s - half, Q);
      const rearX = Q.x;
      const rearZ = Q.z;
      railPoint(i, j, d, entry, exit, s + half, P);
      heading = Math.atan2(P.x - rearX, -(P.z - rearZ));
      P.x = (P.x + rearX) / 2;
      P.z = (P.z + rearZ) / 2;
    }
    if (car.offset !== 0) {
      P.x += Math.cos(heading) * car.offset;
      P.z += Math.sin(heading) * car.offset;
    }
    const turn = wrap(heading + car.angle - car.heading);
    // The front wheels follow from how fast the car turns.
    if (Math.abs(car.speed) > 0.3) {
      const target = clamp((turn * car.spec.wheelbase) / (car.speed * dt) / 0.55, -1, 1);
      car.steer += (target - car.steer) * 0.12;
    }
    car.x = P.x;
    car.z = P.z;
    car.heading += turn;
    if (car.height !== 0) car.height = Math.abs(car.height) < 0.005 ? 0 : car.height * 0.85;
  }

  // ---------------------------------------------------------------- crashes

  /** One step of a car that was hit. */
  private slide(car: Car, dt: number): void {
    if (car.vx !== 0 || car.vz !== 0 || car.spin !== 0) {
      car.restFor = 0;
      slideStep(car, dt);
      if (this.away(car) < TRAFFIC.physicsRadius) {
        const hit = stopAtWalls(car, car.length, car.width, this.world.collidersNear(car.x, car.z));
        if (hit > TRAFFIC.crashShove) car.crashed = true;
      }
      if (!insideCity(car.x, car.z, car.width / 2)) {
        const x = clamp(car.x, -RING_X - ROAD_HALF_WIDTH, RING_X + ROAD_HALF_WIDTH);
        const z = clamp(car.z, -RING_Z - ROAD_HALF_WIDTH, RING_Z + ROAD_HALF_WIDTH);
        if (x !== car.x) car.vx = 0;
        if (z !== car.z) car.vz = 0;
        car.x = x;
        car.z = z;
      }
      const ground = this.world.heightAt(car.x, car.z);
      car.height += (ground - car.height) * Math.min(1, dt * 12);
      car.steer *= 0.97;
      car.speed = car.vx * Math.sin(car.heading) - car.vz * Math.cos(car.heading);
      car.braking = !car.crashed;
      return;
    }
    car.speed = 0;
    car.restFor += dt;
    if (car.crashed || car.restFor < TRAFFIC.bumpPause) return;
    const jammed = this.jammed(car);
    if (!jammed && this.driveOn(car)) return;
    // Cannot get back into its lane by itself; the driver gives up after a while.
    car.restFor = 0;
    if (jammed !== "player") car.tryIn += 1;
    if (car.tryIn > 4) car.crashed = true;
  }

  /** Is the bumped car still up against another car, not behind it? */
  private jammed(car: Car): "player" | "car" | null {
    const state = this.stateOf(car);
    for (let k = 0; k < this.hazardCount; k += 1) {
      const hz = this.hazards[k] as Hazard;
      if (hz.car === car || Math.abs(hz.x - car.x) > 12 || Math.abs(hz.z - car.z) > 12) continue;
      if ((hz.x - car.x) * Math.sin(car.heading) - (hz.z - car.z) * Math.cos(car.heading) < -car.half / 2) continue;
      const other: VehicleState = { x: hz.x, z: hz.z, heading: Math.atan2(hz.fx, -hz.fz), speed: 0 };
      const size = { length: 2 * hz.hl + 0.4, width: 2 * hz.hw + 0.2 };
      if (collideCars(state, other, 1, size, car)) return hz.car ? "car" : "player";
    }
    return null;
  }

  /** After a light bump: back onto the rails, if the car still stands roughly in its lane. */
  private driveOn(car: Car): boolean {
    const d = (((Math.round(car.heading / (Math.PI / 2)) % 4) + 4) & 3) as Direction;
    const angle = wrap(car.heading - d * (Math.PI / 2));
    if (Math.abs(angle) > 0.6) return false;
    // The street it is on, and where along it.
    const alongZ = d % 2 === 0;
    const i0 = Math.round(car.x / BLOCK);
    const j0 = Math.round(car.z / BLOCK - 0.5);
    const x = car.x - i0 * BLOCK;
    const z = car.z - (j0 + 0.5) * BLOCK;
    const offset = (alongZ ? x * rightX(d) : z * rightZ(d)) + LANE;
    if (Math.abs(offset) > 2.6) return false;
    let s = alongZ ? z * forwardZ(d) : x * forwardX(d);
    let i = i0;
    let j = j0;
    if (s < -BOX + 0.5 || (s < 0 && !linkExists(i0, j0, d))) {
      i -= forwardX(d);
      j -= forwardZ(d);
      s += BLOCK;
    }
    if (!linkExists(i, j, d)) return false;
    // Over the line without leave, or in the middle of a junction: only if that is free.
    const inBox = s - car.half < BOX;
    const junction = this.junctions.get(junctionKey(i, j));
    if (inBox && junction && junction.grants.length > 0) return false;
    if (s + car.half > LINE + 1.5) return false;
    const lane = this.lanes.get(linkKey(i, j, d));
    if (lane?.some((o) => Math.abs(o.s - s) < o.half + car.half + 0.8)) return false;

    this.fresh(car);
    car.mode = "drive";
    car.i = i;
    car.j = j;
    car.d = d;
    car.s = s;
    car.entry = 0;
    car.offset = offset;
    car.angle = angle;
    car.want = 0;
    car.speed = 0;
    this.joinLane(car);
    this.chooseTurn(car);
    if (inBox) {
      const crossing = junction ?? { grants: [], waiting: [] };
      crossing.grants.push({ car, d, turn: 0, alone: true });
      this.junctions.set(junctionKey(i, j), crossing);
    }
    this.pose(car);
    return true;
  }

  private stateOf(car: Car): VehicleState {
    const fx = Math.sin(car.heading);
    const fz = -Math.cos(car.heading);
    const sliding = car.mode === "slide";
    const vx = sliding ? car.vx : fx * car.speed;
    const vz = sliding ? car.vz : fz * car.speed;
    return {
      x: car.x,
      z: car.z,
      heading: car.heading,
      speed: vx * fx + vz * fz,
      slide: -vx * fz + vz * fx,
      yawRate: sliding ? car.spin : 0,
      spin: sliding ? car.spin : 0,
      // Speed and slide are those of its middle.
      pivot: 0,
    };
  }

  /** The car after a hit: off its rails, and wrecked if the hit was hard. */
  private knock(car: Car, before: VehicleState, after: VehicleState, impact: number): void {
    const fx = Math.sin(after.heading);
    const fz = -Math.cos(after.heading);
    const slide = after.slide ?? 0;
    const vx = fx * after.speed - fz * slide;
    const vz = fz * after.speed + fx * slide;
    const was = before.slide ?? 0;
    const shove = Math.hypot(vx - (fx * before.speed - fz * was), vz - (fz * before.speed + fx * was));
    if (car.mode === "drive") {
      this.leaveRoad(car);
      car.mode = "slide";
      car.pass = null;
      car.signal = 0;
      car.tryIn = 0;
    }
    car.x = after.x;
    car.z = after.z;
    car.vx = vx;
    car.vz = vz;
    car.spin = after.yawRate ?? 0;
    // Leaning on a standing wreck does not make it a new one.
    if (shove > 0.05) car.restFor = 0;
    if (shove > TRAFFIC.crashShove || impact > TRAFFIC.crashImpact || Math.abs(car.spin) > TRAFFIC.crashSpin) car.crashed = true;
    if (car.crashed) car.braking = false;
  }

  /** True the first time two cars touch hard enough; again only after they were apart. */
  private counts(key: number, impact: number): boolean {
    const known = this.contacts.get(key);
    const contact = known ?? { at: -Infinity, counted: false };
    if (!known) this.contacts.set(key, contact);
    if (this.time - contact.at > TRAFFIC.rearmTime) contact.counted = false;
    contact.at = this.time;
    if (contact.counted || impact <= TRAFFIC.threshold) return false;
    contact.counted = true;
    return true;
  }

  /** The player and the police against the traffic, then the sliding cars against the others. */
  private collide(
    player: VehicleState,
    police: readonly VehicleState[],
    events: TrafficEvent[],
  ): { player: VehicleState; police: readonly VehicleState[] } {
    const others = this.list.length;
    if (this.contacts.size > 2000) this.contacts.clear();
    let moved: VehicleState[] | null = null;
    let me = player;
    for (let unit = -1; unit < police.length; unit += 1) {
      const start = unit < 0 ? player : (police[unit] as VehicleState);
      if (!finite(start) || (unit >= 0 && this.away(start) > TRAFFIC.physicsRadius)) continue;
      let state = start;
      for (const car of this.list) {
        const reach = car.half + 3.4;
        if (Math.abs(car.x - state.x) > reach || Math.abs(car.z - state.z) > reach) continue;
        const own = this.stateOf(car);
        const hit = collideCars(state, own, car.spec.mass, car);
        if (!hit || !finite(hit.a) || !finite(hit.b)) continue;
        const key = car.id * 1024 + others + 1 + unit;
        if (this.counts(key, hit.impact)) events.push(this.eventOf(car, unit, hit, state));
        this.knock(car, own, hit.b, hit.impact);
        state = hit.a;
      }
      if (state === start) continue;
      // Shoved into a wall: only moved back out here, its own next step deals with the crash.
      const out = resolveCollisions(state, this.world.collidersNear(state.x, state.z), true);
      if (out.hit) state = { ...state, x: out.state.x, z: out.state.z, heading: out.state.heading };
      if (unit < 0) {
        me = state;
      } else {
        moved ??= [...police];
        moved[unit] = state;
      }
    }

    for (const a of this.list) {
      if (a.mode !== "slide") continue;
      for (const b of this.list) {
        if (a === b || (b.mode === "slide" && b.id < a.id)) continue;
        const reach = a.half + b.half + 0.6;
        if (Math.abs(a.x - b.x) > reach || Math.abs(a.z - b.z) > reach) continue;
        const sa = this.stateOf(a);
        const sb = this.stateOf(b);
        const hit = collideCars(sa, sb, b.spec.mass / a.spec.mass, b, a);
        if (!hit || !finite(hit.a) || !finite(hit.b)) continue;
        if (this.counts(Math.min(a.id, b.id) * 1024 + Math.max(a.id, b.id), hit.impact)) {
          events.push({
            kind: "traffic",
            car: a.id,
            design: a.design,
            unit: -1,
            impact: hit.impact,
            part: hit.partB,
            x: (a.x + b.x) / 2,
            z: (a.z + b.z) / 2,
            damage: 0,
          });
        }
        this.knock(a, sa, hit.a, hit.impact);
        this.knock(b, sb, hit.b, hit.impact);
      }
    }
    return { player: me, police: moved ?? police };
  }

  private eventOf(car: Car, unit: number, hit: CarHit, state: VehicleState): TrafficEvent {
    const { bodyLength, bodyWidth } = GameConfig.vehicle;
    // Where they touched: the point of the body nearest the other car.
    const fx = Math.sin(state.heading);
    const fz = -Math.cos(state.heading);
    const dx = car.x - state.x;
    const dz = car.z - state.z;
    const along = clamp(dx * fx + dz * fz, -bodyLength / 2, bodyLength / 2);
    const side = clamp(-dx * fz + dz * fx, -bodyWidth / 2, bodyWidth / 2);
    // A heavy car gives way less, so it hurts more.
    const weight = Math.min(1.3, (2 * car.spec.mass) / (1 + car.spec.mass));
    const over = Math.max(0, hit.impact - TRAFFIC.damageFrom) * weight;
    const damage =
      unit < 0
        ? Math.min(TRAFFIC.maxPlayerDamage, TRAFFIC.playerDamage * over)
        : Math.min(TRAFFIC.maxPoliceDamage, TRAFFIC.policeDamage * over);
    return {
      kind: unit < 0 ? "player" : "police",
      car: car.id,
      design: car.design,
      unit,
      impact: hit.impact,
      part: hit.partA,
      x: state.x + fx * along - fz * side,
      z: state.z + fz * along + fx * side,
      damage,
    };
  }
}

/** Is the point within `margin` metres of the hazard's box? */
function touches(hz: Hazard, x: number, z: number, margin: number): boolean {
  const dx = x - hz.x;
  const dz = z - hz.z;
  return Math.abs(dx * hz.fx + dz * hz.fz) < hz.hl + margin && Math.abs(dz * hz.fx - dx * hz.fz) < hz.hw + margin;
}

/**
 * Acceleration for keeping `keep` metres and the time gap behind something `gap` metres ahead
 * driving at `front` (the intelligent driver model, without its part for the free road).
 */
function follow(v: number, gap: number, front: number, keep: number): number {
  const g = Math.max(0.05, gap);
  const wanted = keep + Math.max(0, v * TRAFFIC.timeGap + (v * (v - front)) / (2 * Math.sqrt(TRAFFIC.accel * TRAFFIC.brake)));
  return TRAFFIC.accel * (1 - (wanted / g) ** 2);
}

/** A design by its share of the traffic, for a roll from 0 to 1. */
function pickDesign(roll: number): number {
  const total = TRAFFIC_DESIGNS.reduce((sum, d) => sum + d.share, 0);
  let left = roll * total;
  for (let i = 0; i < TRAFFIC_DESIGNS.length; i += 1) {
    left -= (TRAFFIC_DESIGNS[i] as TrafficDesign).share;
    if (left < 0) return i;
  }
  return TRAFFIC_DESIGNS.length - 1;
}
