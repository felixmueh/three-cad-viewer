/**
 * Group poses and the collision check: the renderer's side of joints in the
 * live viewer (ocp_viewer's Joints panel, `.scratch/viewer-joints/spec.md` in
 * cad_viewer).
 *
 * The host gives each group's pose as rigid moves from where it is as built
 * (the compare feature's `GroupMove`), and the viewer draws it there until the
 * poses change. Explode, the model's own animation and a move loop hold the
 * poses back while they run; a new model drops them. The collision check
 * reports pairs of parts whose faces cross now but not as built, among parts
 * posed differently from each other, and tints them red.
 */
import { describe, test, expect, afterEach, beforeEach, vi } from "vitest";
import * as THREE from "three";
import { setupViewer, cleanup } from "../helpers/setup.js";
import { loadExample } from "../helpers/snapshot.js";
import { CollisionIndex } from "../../src/scene/collisions.js";

let testContext = null;

beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "requestAnimationFrame",
      "cancelAnimationFrame",
      "performance",
    ],
  });
});

afterEach(() => {
  if (testContext) {
    cleanup(testContext);
    testContext = null;
  }
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// =============================================================================
// Models
// =============================================================================

const RED = "/ensemble/red box";
const GREEN = "/ensemble/green box";

async function setupBoxes(edit = (shapes) => shapes) {
  testContext = setupViewer();
  const { viewer, renderOptions, viewerOptions } = testContext;
  viewer.render(edit(await loadExample("boxes")), renderOptions, viewerOptions);
  return viewer;
}

/**
 * A UV sphere as a leaf part of one face: 2·segments·(rings−1) triangles.
 * Shared poles are fine for the renderer and the triangle tests.
 */
function sphere(name, center, radius, segments = 16, rings = 9) {
  const vertices = [];
  const normals = [];
  for (let r = 0; r <= rings; r++) {
    const theta = (Math.PI * r) / rings;
    for (let s = 0; s <= segments; s++) {
      const phi = (2 * Math.PI * s) / segments;
      const n = [
        Math.sin(theta) * Math.cos(phi),
        Math.sin(theta) * Math.sin(phi),
        Math.cos(theta),
      ];
      normals.push(...n);
      vertices.push(...n.map((v, i) => center[i] + radius * v));
    }
  }
  const triangles = [];
  const row = segments + 1;
  for (let r = 0; r < rings; r++) {
    for (let s = 0; s < segments; s++) {
      const a = r * row + s;
      const b = a + row;
      if (r > 0) triangles.push(a, b, a + 1);
      if (r < rings - 1) triangles.push(a + 1, b, b + 1);
    }
  }
  return {
    version: 3,
    id: `/Group/${name}`,
    type: "shapes",
    subtype: "solid",
    name,
    shape: {
      vertices,
      triangles,
      normals,
      edges: [],
      obj_vertices: [],
      face_types: [0],
      edge_types: [],
      triangles_per_face: [triangles.length / 3],
      segments_per_edge: [],
    },
    state: [1, 1],
    color: "#a0a0a0",
    alpha: 1.0,
    texture: null,
    loc: [
      [0, 0, 0],
      [0, 0, 0, 1],
    ],
    renderback: false,
    accuracy: null,
    bb: null,
  };
}

function model(parts) {
  return {
    version: 3,
    parts,
    loc: [
      [0, 0, 0],
      [0, 0, 0, 1],
    ],
    name: "Group",
    id: "/Group",
    normal_len: 0,
    bb: { xmin: -20, xmax: 20, ymin: -20, ymax: 20, zmin: -20, zmax: 20 },
  };
}

async function setupSpheres(parts) {
  testContext = setupViewer();
  const { viewer, renderOptions, viewerOptions } = testContext;
  viewer.render(model(parts), renderOptions, viewerOptions);
  return viewer;
}

/** A turn of `angle` degrees about Z through `center`. */
function turnZ(path, angle, center = [0, 0, 0]) {
  return { path, center, axis: [0, 0, 1], angle, offset: [0, 0, 0] };
}

function shift(path, offset) {
  return { path, center: [0, 0, 0], axis: [0, 0, 1], angle: 0, offset };
}

/** Where a point of the group (in its own frame as built) is drawn now. */
function drawnPoint(viewer, path, point) {
  const group = viewer.rendered.nestedGroup.groups[path];
  group.updateWorldMatrix(true, false);
  return group.localToWorld(new THREE.Vector3(...point)).toArray();
}

function expectNear(actual, expected) {
  actual.forEach((value, i) => expect(value).toBeCloseTo(expected[i], 4));
}

// =============================================================================
// Poses
// =============================================================================

describe("Group poses", () => {
  test("a pose stays drawn until changed, and null puts the group back", async () => {
    const viewer = await setupBoxes();
    const asBuilt = drawnPoint(viewer, RED, [1, 2, 3]);
    viewer.setGroupPoses([shift(RED, [0, 0, 10])]);
    vi.advanceTimersByTime(5000);
    expectNear(drawnPoint(viewer, RED, [1, 2, 3]), [
      asBuilt[0],
      asBuilt[1],
      asBuilt[2] + 10,
    ]);

    // Another pose replaces it, from as built, not from the last pose.
    viewer.setGroupPoses([shift(RED, [0, 0, 4])]);
    expect(drawnPoint(viewer, RED, [1, 2, 3])[2]).toBeCloseTo(asBuilt[2] + 4);
    viewer.setGroupPoses(null);
    expectNear(drawnPoint(viewer, RED, [1, 2, 3]), asBuilt);
    expect(viewer.getGroupPoses()).toBe(null);
  });

  test("moves of one path compose in list order, and nested groups compose like a joint chain", async () => {
    // The assembly turned and shifted, so model, parent and group frames all differ.
    const s = Math.SQRT1_2;
    const viewer = await setupBoxes((shapes) => {
      shapes.loc = [
        [1, 2, 3],
        [0, 0, s, s],
      ];
      shapes.parts[0].loc = [
        [4, 0, 0],
        [0, 0, 0, 1],
      ];
      return shapes;
    });
    const point = [2, 1, 0];
    const [x, y, z] = drawnPoint(viewer, RED, point);

    // The child joint (turn 90° about Z through (x0, y0)) first, then the
    // parent's (shift +5 in x): (x, y) -> (x0 - (y - y0), y0 + (x - x0)) + 5x.
    const [x0, y0] = [3, -1];
    const child = turnZ(RED, 90, [x0, y0, 0]);
    const parent = shift(RED, [5, 0, 0]);
    const expected = [x0 - (y - y0) + 5, y0 + (x - x0), z];
    viewer.setGroupPoses([child, parent]);
    expectNear(drawnPoint(viewer, RED, point), expected);

    // The same chain on the tree: the parent joint on the assembly, the child
    // joint on the box.
    viewer.setGroupPoses([
      { ...parent, path: "/ensemble" },
      { ...child, path: RED },
    ]);
    expectNear(drawnPoint(viewer, RED, point), expected);
  });

  test("setting a pose is cheap enough for every slider input", async () => {
    const viewer = await setupBoxes();
    vi.useRealTimers();
    const t0 = performance.now();
    for (let i = 0; i < 60; i++) {
      viewer.setGroupPoses([turnZ(RED, i), shift(GREEN, [0, i / 10, 0])]);
    }
    // Each call also draws a frame (with a mocked renderer here).
    expect((performance.now() - t0) / 60).toBeLessThan(16);
  });

  test("a label attached to a posed group is drawn with it, and picked points stay on the model", async () => {
    const viewer = await setupBoxes((shapes) => {
      shapes.annotations = {
        labels: [{ at: [0, 0, 0], text: "posed", group: RED }],
      };
      return shapes;
    });
    viewer.setGroupPoses([shift(RED, [0, 0, 10])]);
    expect(viewer.pointsOnModel()).toBe(true);
    const group = viewer.rendered.nestedGroup.groups[RED];
    expect(group.getWorldPosition(new THREE.Vector3()).z).toBeCloseTo(10);
  });

  test("explode holds the poses back from as built, and they return when it ends", async () => {
    const viewer = await setupBoxes();
    const asBuilt = drawnPoint(viewer, RED, [0, 0, 0]);
    const heard = [];
    viewer.setGroupPosesPauseListener((reason) => heard.push(reason));
    viewer.setGroupPoses([shift(RED, [0, 0, 10])]);

    viewer.setExplode(true);
    expect(viewer.groupPosesPausedBy()).toBe("explode");
    expectNear(drawnPoint(viewer, RED, [0, 0, 0]), asBuilt);
    viewer.controlAnimation("play");
    vi.advanceTimersByTime(500);

    // Poses set meanwhile wait for the end of explode.
    viewer.setGroupPoses([shift(RED, [0, 0, 7])]);
    viewer.setExplode(false);
    expect(viewer.groupPosesPausedBy()).toBe(null);
    expect(drawnPoint(viewer, RED, [0, 0, 0])[2]).toBeCloseTo(asBuilt[2] + 7);
    expect(heard).toEqual(["explode", null]);
  });

  test("a move loop holds the poses back and gives them back when stopped", async () => {
    const viewer = await setupBoxes();
    const asBuilt = drawnPoint(viewer, RED, [0, 0, 0]);
    viewer.setGroupPoses([shift(RED, [0, 0, 10])]);

    viewer.startMoves({ moves: [shift(GREEN, [0, 0, 5])] });
    expect(viewer.groupPosesPausedBy()).toBe("moves");
    expectNear(drawnPoint(viewer, RED, [0, 0, 0]), asBuilt);
    vi.advanceTimersByTime(1000);

    viewer.stopMoves();
    expect(viewer.groupPosesPausedBy()).toBe(null);
    expect(drawnPoint(viewer, RED, [0, 0, 0])[2]).toBeCloseTo(asBuilt[2] + 10);
  });

  test("the model's animation holds the poses back until stopped", async () => {
    const viewer = await setupBoxes();
    const asBuilt = drawnPoint(viewer, GREEN, [0, 0, 0]);
    viewer.addPositionTrack(
      GREEN,
      [0, 2],
      [
        [0, 0, 0],
        [5, 0, 0],
      ],
    );
    viewer.initAnimation(2, 1);
    viewer.setGroupPoses([shift(GREEN, [0, 0, 10])]);
    expect(drawnPoint(viewer, GREEN, [0, 0, 0])[2]).toBeCloseTo(
      asBuilt[2] + 10,
    );

    viewer.controlAnimation("play");
    expect(viewer.groupPosesPausedBy()).toBe("animation");
    vi.advanceTimersByTime(1000);
    viewer.update(true, false);
    // The animation's track runs from as built, not from the pose.
    expect(drawnPoint(viewer, GREEN, [0, 0, 0])[2]).toBeCloseTo(asBuilt[2]);

    viewer.controlAnimation("stop");
    expect(viewer.groupPosesPausedBy()).toBe(null);
    expectNear(drawnPoint(viewer, GREEN, [0, 0, 0]), [
      asBuilt[0],
      asBuilt[1],
      asBuilt[2] + 10,
    ]);
  });

  test("a new model drops the poses", async () => {
    const viewer = await setupBoxes();
    viewer.setGroupPoses([shift(RED, [0, 0, 10])]);
    viewer.clear();
    expect(viewer.getGroupPoses()).toBe(null);
    const { renderOptions, viewerOptions } = testContext;
    viewer.render(await loadExample("boxes"), renderOptions, viewerOptions);
    expect(viewer.getGroupPoses()).toBe(null);
    expect(drawnPoint(viewer, RED, [0, 0, 0])[2]).toBeCloseTo(0);
  });
});

// =============================================================================
// Collisions
// =============================================================================

describe("Collision check", () => {
  // An arm on a joint about Z through the origin, a fixed block in its way at
  // 90°, and a pin seated in a bush: their surfaces cross as built.
  const parts = () => [
    sphere("arm", [10, 0, 0], 2),
    sphere("arm cap", [10, 0, 3], 1.5), // rides on the arm, crosses it
    sphere("block", [0, 10, 0], 2),
    sphere("bush", [-10, 0, 0], 2),
    sphere("pin", [-10, 1.5, 0], 1),
  ];
  const ARM = "/Group/arm";
  const CAP = "/Group/arm cap";
  const BLOCK = "/Group/block";
  const PIN = "/Group/pin";

  test("as built, nothing collides", async () => {
    const viewer = await setupSpheres(parts());
    expect(viewer.checkCollisions()).toEqual([]);
  });

  test("a part turned into another is found and tinted, and untinted once clear", async () => {
    const viewer = await setupSpheres(parts());
    const arm = viewer.rendered.nestedGroup.groups[ARM];
    const own = arm.front.material.color.clone();
    viewer.setGroupPoses([turnZ(ARM, 80), turnZ(CAP, 80)]);
    expect(viewer.checkCollisions()).toEqual([[ARM, BLOCK]]);
    expect(arm.front.material.color.getHex()).toBe(0xe00000);

    viewer.setGroupPoses([turnZ(ARM, 40), turnZ(CAP, 40)]);
    expect(viewer.checkCollisions()).toEqual([]);
    expect(arm.front.material.color.equals(own)).toBe(true);
  });

  test("parts on one joint are never tested against each other", async () => {
    const viewer = await setupSpheres(parts());
    const crosses = vi.spyOn(CollisionIndex.prototype, "crosses");
    viewer.setGroupPoses([turnZ(ARM, 10), turnZ(CAP, 10)]);
    expect(viewer.checkCollisions()).toEqual([]);
    const tested = crosses.mock.calls.map(([a, , b]) => [a.path, b.path]);
    expect(tested).not.toContainEqual([ARM, CAP]);
    expect(tested).not.toContainEqual([CAP, ARM]);
  });

  test("a pair that touches as built is ignored when it moves", async () => {
    const viewer = await setupSpheres(parts());
    // The pin turns about the bush's axis: it still crosses the bush.
    viewer.setGroupPoses([turnZ(PIN, 30, [-10, 0, 0])]);
    expect(viewer.checkCollisions()).toEqual([]);
    viewer.setGroupPoses([turnZ(PIN, 30, [-10, 0, 0]), turnZ(ARM, 80)]);
    expect(viewer.checkCollisions()).toEqual([[ARM, BLOCK]]);
  });

  test("ignored parts and tint: false", async () => {
    const viewer = await setupSpheres(parts());
    viewer.setGroupPoses([turnZ(ARM, 80)]);
    expect(viewer.checkCollisions({ ignore: [BLOCK] })).toEqual([]);
    const block = viewer.rendered.nestedGroup.groups[BLOCK];
    const own = block.front.material.color.getHex();
    expect(viewer.checkCollisions({ tint: false })).toEqual([[ARM, BLOCK]]);
    expect(block.front.material.color.getHex()).toBe(own);
    viewer.checkCollisions();
    expect(block.front.material.color.getHex()).toBe(0xe00000);
    viewer.clearCollisionTint();
    expect(block.front.material.color.getHex()).toBe(own);
  });

  test("a tinted part keeps its tint through a hover highlight", async () => {
    const viewer = await setupSpheres(parts());
    viewer.setGroupPoses([turnZ(ARM, 80)]);
    viewer.checkCollisions();
    const block = viewer.rendered.nestedGroup.groups[BLOCK];
    block.highlight(true);
    expect(block.front.material.color.getHex()).not.toBe(0xe00000);
    block.highlight(false);
    expect(block.front.material.color.getHex()).toBe(0xe00000);
  });

  test("held-back poses collide with nothing", async () => {
    const viewer = await setupSpheres(parts());
    viewer.setGroupPoses([turnZ(ARM, 80)]);
    viewer.setExplode(true);
    expect(viewer.checkCollisions()).toEqual([]);
  });

  test("timing on ~10⁵ triangles in 40 parts", async () => {
    // Two rows of 20 spheres of 2 500 triangles each, 6 apart. The top row
    // slides on one joint half a spacing sideways and down, so each top
    // sphere comes between two bottom ones: boxes overlap from 2 down (near
    // misses, tested triangle by triangle), surfaces cross from about 2.9.
    const row = (name, y) =>
      Array.from({ length: 20 }, (_, i) =>
        sphere(`${name} ${i}`, [i * 5 - 50, y, 0], 2, 50, 26),
      );
    const top = row("top", 3);
    const viewer = await setupSpheres([...top, ...row("bottom", -3)]);
    const triangles = Object.values(viewer.rendered.nestedGroup.groups)
      .filter((g) => g.front)
      .reduce((n, g) => n + g.front.geometry.index.count / 3, 0);
    expect(triangles).toBe(100000);

    vi.useRealTimers();
    const pose = (down) =>
      viewer.setGroupPoses(
        top.map((p) => shift(`/Group/${p.name}`, [2.5, -down, 0])),
      );
    /** One check's time in ms and its pairs. */
    const timed = () => {
      const t = performance.now();
      const pairs = viewer.checkCollisions();
      return [performance.now() - t, pairs.length];
    };

    // The first check that reads geometry builds the BVHs it needs.
    pose(2.5);
    const [cold, nearMisses] = timed();
    expect(nearMisses).toBe(0);
    const times = [];
    let found = 0;
    for (let i = 0; i <= 30; i++) {
      pose(2 + i * 0.05);
      const [ms, pairs] = timed();
      times.push(ms);
      found = pairs;
    }
    // At 3.5 down every top sphere cuts into both its neighbours below,
    // the last one into the one it has.
    expect(found).toBe(19 * 2 + 1);
    times.sort((a, b) => a - b);
    const median = times[15];
    // Generous bound for slow machines; the ticket quotes the measured numbers.
    expect(median).toBeLessThan(100);
    process.stdout.write(
      `\n[collisions] ${triangles} triangles, 40 parts: first check ${cold.toFixed(1)} ms ` +
        `(BVHs built), then median ${median.toFixed(1)} ms, max ${times[30].toFixed(1)} ms ` +
        `over 31 poses; ${found} pairs at the last pose\n`,
    );
  });
});
