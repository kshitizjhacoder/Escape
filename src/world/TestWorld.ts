import * as THREE from "three";

/** Length of the straight test road in metres. It runs along Z through the origin. */
const ROAD_LENGTH = 400;
const ROAD_WIDTH = 12;

/** Small seeded random generator, so the roadside looks the same on every load. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

/**
 * Flat test world for the vertical slice: ground, a marked road along Z, roadside trees
 * and marker posts (so speed is easy to judge and the mirrors have something to show),
 * and light. No collisions yet.
 */
export function buildTestWorld(scene: THREE.Scene): void {
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(ROAD_LENGTH, ROAD_LENGTH),
    new THREE.MeshLambertMaterial({ color: 0x4f7a3a }),
  );
  ground.rotation.x = -Math.PI / 2;
  scene.add(ground);

  const road = new THREE.Mesh(
    new THREE.PlaneGeometry(ROAD_WIDTH, ROAD_LENGTH),
    new THREE.MeshLambertMaterial({ color: 0x333333 }),
  );
  road.rotation.x = -Math.PI / 2;
  road.position.y = 0.01;
  scene.add(road);

  addRoadMarkings(scene);
  addRoadside(scene);

  // Sun plus sky light. The sky light lifts the shaded cockpit faces so they are not black.
  const sun = new THREE.DirectionalLight(0xffffff, 0.9);
  sun.position.set(20, 40, 10);
  scene.add(sun);
  scene.add(new THREE.HemisphereLight(0xcfe3ff, 0x4a5a3a, 0.7));
  scene.add(new THREE.AmbientLight(0xffffff, 0.15));
}

/** White edge lines and a dashed centre line (3 m dashes every 9 m). */
function addRoadMarkings(scene: THREE.Scene): void {
  const white = new THREE.MeshBasicMaterial({ color: 0xd8d8d0 });

  for (const x of [-ROAD_WIDTH / 2 + 0.3, ROAD_WIDTH / 2 - 0.3]) {
    const edge = new THREE.Mesh(new THREE.PlaneGeometry(0.15, ROAD_LENGTH), white);
    edge.rotation.x = -Math.PI / 2;
    edge.position.set(x, 0.02, 0);
    scene.add(edge);
  }

  const dashCount = Math.floor(ROAD_LENGTH / 9);
  const dashes = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.15, 3), white, dashCount);
  const matrix = new THREE.Matrix4();
  const flat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
  const scale = new THREE.Vector3(1, 1, 1);
  for (let i = 0; i < dashCount; i += 1) {
    const z = -ROAD_LENGTH / 2 + 4.5 + i * 9;
    matrix.compose(new THREE.Vector3(0, 0.02, z), flat, scale);
    dashes.setMatrixAt(i, matrix);
  }
  scene.add(dashes);
}

/** Low-poly trees and red-and-white marker posts along both sides of the road. */
function addRoadside(scene: THREE.Scene): void {
  const random = seededRandom(7);
  const treeCount = 120;
  const trunks = new THREE.InstancedMesh(
    new THREE.CylinderGeometry(0.15, 0.2, 1.6, 6),
    new THREE.MeshLambertMaterial({ color: 0x5a3f2a }),
    treeCount,
  );
  const crowns = new THREE.InstancedMesh(
    new THREE.ConeGeometry(1.4, 3.6, 7),
    new THREE.MeshLambertMaterial({ color: 0x2f5d2a }),
    treeCount,
  );
  const matrix = new THREE.Matrix4();
  const rotation = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  for (let i = 0; i < treeCount; i += 1) {
    const sideSign = i % 2 === 0 ? -1 : 1;
    const x = sideSign * (ROAD_WIDTH / 2 + 4 + random() * 30);
    const z = -ROAD_LENGTH / 2 + random() * ROAD_LENGTH;
    const size = 0.8 + random() * 0.6;
    rotation.setFromAxisAngle(up, random() * Math.PI * 2);
    const scale = new THREE.Vector3(size, size, size);
    matrix.compose(new THREE.Vector3(x, 0.8 * size, z), rotation, scale);
    trunks.setMatrixAt(i, matrix);
    matrix.compose(new THREE.Vector3(x, (1.6 + 1.8) * size, z), rotation, scale);
    crowns.setMatrixAt(i, matrix);
  }
  scene.add(trunks, crowns);

  // Marker posts every 25 m on both road edges.
  const postsPerSide = Math.floor(ROAD_LENGTH / 25);
  const posts = new THREE.InstancedMesh(
    new THREE.BoxGeometry(0.12, 1.0, 0.12),
    new THREE.MeshLambertMaterial({ color: 0xe8e8e8 }),
    postsPerSide * 2,
  );
  const caps = new THREE.InstancedMesh(
    new THREE.BoxGeometry(0.13, 0.15, 0.13),
    new THREE.MeshLambertMaterial({ color: 0xc0392b }),
    postsPerSide * 2,
  );
  const identity = new THREE.Quaternion();
  const unit = new THREE.Vector3(1, 1, 1);
  let index = 0;
  for (const x of [-ROAD_WIDTH / 2 - 0.6, ROAD_WIDTH / 2 + 0.6]) {
    for (let i = 0; i < postsPerSide; i += 1) {
      const z = -ROAD_LENGTH / 2 + 12.5 + i * 25;
      matrix.compose(new THREE.Vector3(x, 0.5, z), identity, unit);
      posts.setMatrixAt(index, matrix);
      matrix.compose(new THREE.Vector3(x, 0.92, z), identity, unit);
      caps.setMatrixAt(index, matrix);
      index += 1;
    }
  }
  scene.add(posts, caps);
}
