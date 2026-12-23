/**
 * The ten kinds of civilian car. Sizes in metres; `mass` compared with the player's car. The
 * simulation (Traffic.ts) uses the sizes, the look is in TrafficModels.ts.
 */
export interface TrafficDesign {
  readonly id: string;
  readonly length: number;
  readonly width: number;
  readonly height: number;
  readonly wheelbase: number;
  readonly mass: number;
  /** How common it is, against the others. */
  readonly share: number;
  /** Cruising speed in m/s. */
  readonly cruise: number;
}

export const TRAFFIC_DESIGNS: readonly TrafficDesign[] = [
  { id: "micro", length: 2.9, width: 1.55, height: 1.5, wheelbase: 1.9, mass: 0.7, share: 1.2, cruise: 11 },
  { id: "hatchback", length: 3.8, width: 1.72, height: 1.48, wheelbase: 2.45, mass: 0.9, share: 2, cruise: 12.5 },
  { id: "sedan", length: 4.5, width: 1.8, height: 1.43, wheelbase: 2.7, mass: 1.1, share: 2, cruise: 13 },
  { id: "estate", length: 4.7, width: 1.8, height: 1.5, wheelbase: 2.75, mass: 1.2, share: 1.2, cruise: 12.5 },
  { id: "sports", length: 4.2, width: 1.88, height: 1.2, wheelbase: 2.5, mass: 1, share: 0.7, cruise: 15 },
  { id: "suv", length: 4.7, width: 1.95, height: 1.8, wheelbase: 2.8, mass: 1.6, share: 1.5, cruise: 12.5 },
  { id: "taxi", length: 4.6, width: 1.82, height: 1.65, wheelbase: 2.75, mass: 1.2, share: 1.4, cruise: 13.5 },
  { id: "pickup", length: 5.3, width: 1.95, height: 1.85, wheelbase: 3.3, mass: 1.7, share: 1, cruise: 12 },
  { id: "van", length: 5.4, width: 2.0, height: 2.4, wheelbase: 3.4, mass: 2, share: 0.9, cruise: 11.5 },
  { id: "bus", length: 9.5, width: 2.45, height: 3.0, wheelbase: 5.2, mass: 6, share: 0.4, cruise: 10 },
];

/** What the renderer needs to know about one car. */
export interface TrafficCarView {
  /** Index into TRAFFIC_DESIGNS. */
  readonly design: number;
  /** 0 to 1: picks the paint. */
  readonly paint: number;
  readonly x: number;
  readonly z: number;
  readonly heading: number;
  /** Height above the flat road and tilt, as BodyPose. */
  readonly height: number;
  /** Forward speed in m/s. */
  readonly speed: number;
  /** -1 left to 1 right. */
  readonly steer: number;
  readonly braking: boolean;
  /** Turn signal: -1 left, 1 right, 0 off. A crashed car flashes both. */
  readonly signal: -1 | 0 | 1;
  readonly crashed: boolean;
}

/** A car as an obstacle, for the police to drive round. */
export interface TrafficBody {
  readonly x: number;
  readonly z: number;
  readonly heading: number;
  readonly speed: number;
  readonly length: number;
  readonly width: number;
}
