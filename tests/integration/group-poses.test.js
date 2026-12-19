/**
 * Group poses and the collision check: the renderer's side of joints in the
 * live viewer (ocp_viewer's Joints panel, `.scratch/viewer-joints/spec.md` in
 * cad_viewer).
 *
 * The host gives each group's pose as rigid moves from where it is as built
 * (the compare feature's `GroupMove`), and the viewer draws it there until the
 * poses change. Explode, the model's own animation and a move loop hold the
 * poses back while they run; a new model drops them. The collision check
 * reports pairs of parts that overlap now (deeper than a contact tolerance)
 * but not as built, among parts posed differently from each other, and marks
 * them: red lines where they cross, a light red tint on the parts.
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

/** The part's own colour moved 20 % toward the collision red. */
function tinted(own) {
  return own.clone().lerp(new THREE.Color(0xe00000), 0.2).getHex();
}

/** The collision lines in the scene, or undefined. */
function collisionLines(viewer) {
  return viewer.rendered.scene.getObjectByName("collisionLines");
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

  test("a part turned into another is found and marked, and unmarked once clear", async () => {
    const viewer = await setupSpheres(parts());
    const arm = viewer.rendered.nestedGroup.groups[ARM];
    const own = arm.front.material.color.clone();
    viewer.setGroupPoses([turnZ(ARM, 80), turnZ(CAP, 80)]);
    expect(viewer.checkCollisions()).toEqual([[ARM, BLOCK]]);
    expect(arm.front.material.color.getHex()).toBe(tinted(own));
    // Red lines where the faces cross: a hidden and a visible copy, with
    // segments.
    const lines = collisionLines(viewer);
    expect(lines.children).toHaveLength(2);
    for (const line of lines.children) {
      expect(line.geometry.attributes.instanceStart.count).toBeGreaterThan(0);
      expect(line.material.color.getHex()).toBe(0xe00000);
    }

    viewer.setGroupPoses([turnZ(ARM, 40), turnZ(CAP, 40)]);
    expect(viewer.checkCollisions()).toEqual([]);
    expect(arm.front.material.color.equals(own)).toBe(true);
    expect(collisionLines(viewer)).toBeUndefined();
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
    expect(collisionLines(viewer)).toBeUndefined();
    viewer.checkCollisions();
    expect(block.front.material.color.getHex()).toBe(
      tinted(new THREE.Color(own)),
    );
    expect(collisionLines(viewer)).toBeDefined();
    viewer.clearCollisionTint();
    expect(block.front.material.color.getHex()).toBe(own);
    expect(collisionLines(viewer)).toBeUndefined();
  });

  test("a tinted part keeps its tint through a hover highlight", async () => {
    const viewer = await setupSpheres(parts());
    viewer.setGroupPoses([turnZ(ARM, 80)]);
    viewer.checkCollisions();
    const block = viewer.rendered.nestedGroup.groups[BLOCK];
    const red = block.front.material.color.getHex();
    block.highlight(true);
    expect(block.front.material.color.getHex()).not.toBe(red);
    block.highlight(false);
    expect(block.front.material.color.getHex()).toBe(red);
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
    const timed = (options) => {
      const t = performance.now();
      const pairs = viewer.checkCollisions(options);
      return [performance.now() - t, pairs.length];
    };

    // The first check that reads geometry builds the BVHs it needs.
    pose(2.5);
    const [cold, nearMisses] = timed();
    expect(nearMisses).toBe(0);
    /** Median and max over 31 poses, and the pairs at the last. */
    const sweep = (options) => {
      const times = [];
      let found = 0;
      for (let i = 0; i <= 30; i++) {
        pose(2 + i * 0.05);
        const [ms, pairs] = timed(options);
        times.push(ms);
        found = pairs;
      }
      times.sort((a, b) => a - b);
      return { median: times[15], max: times[30], found };
    };
    // Only the pairs, then with the marks (every crossing visited for the
    // lines, and the lines built).
    const bare = sweep({ tint: false });
    const marked = sweep();
    // At 3.5 down every top sphere cuts into both its neighbours below,
    // the last one into the one it has.
    expect(bare.found).toBe(19 * 2 + 1);
    expect(marked.found).toBe(19 * 2 + 1);
    // Generous bound for slow machines; the ticket quotes the measured numbers.
    expect(marked.median).toBeLessThan(100);
    const ms = (x) => x.toFixed(1);
    process.stdout.write(
      `\n[collisions] ${triangles} triangles, 40 parts: first check ${ms(cold)} ms ` +
        `(BVHs built); over 31 poses, pairs only median ${ms(bare.median)} ms, ` +
        `max ${ms(bare.max)} ms; with marks median ${ms(marked.median)} ms, ` +
        `max ${ms(marked.max)} ms; ${bare.found} pairs at the last pose\n`,
    );
  });
});

// =============================================================================
// Contact is not collision
// =============================================================================

/**
 * The contact fixtures are built along the axes and then tilted by this: in
 * axis-aligned coordinates a flush face lies exactly at z = 0 and stays exactly
 * coplanar however it turns, which hides the float rounding that real models
 * (faces at any angle) show.
 */
const TILT = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.4, -0.7, 0.3));

/** A point or direction of the axis-aligned fixture, tilted. */
function tilted(v) {
  return new THREE.Vector3(...v).applyQuaternion(TILT).toArray();
}

/** A turn of `angle` degrees about the fixture's `axis` through `center`. */
function turnTilted(path, angle, center, axis = [0, 0, 1]) {
  return {
    path,
    center: tilted(center),
    axis: tilted(axis),
    angle,
    offset: [0, 0, 0],
  };
}

/**
 * A leaf part from faces, each `{ vertices, normals, triangles }` with its own
 * vertices (as ocp tessellates: flat faces carry their face normal, curved
 * faces their surface normals), tilted by {@link TILT}.
 */
function meshPart(name, faces) {
  const vertices = [];
  const normals = [];
  const triangles = [];
  const tiltAll = (values) => {
    const out = [];
    for (let i = 0; i < values.length; i += 3) {
      out.push(...tilted(values.slice(i, i + 3)));
    }
    return out;
  };
  for (const face of faces) {
    const base = vertices.length / 3;
    vertices.push(...tiltAll(face.vertices));
    normals.push(...tiltAll(face.normals));
    triangles.push(...face.triangles.map((v) => v + base));
  }
  const part = sphere(name, [0, 0, 0], 1);
  part.shape = {
    ...part.shape,
    vertices,
    normals,
    triangles,
    face_types: faces.map(() => 0),
    triangles_per_face: faces.map((face) => face.triangles.length / 3),
  };
  return part;
}

/** An axis-aligned box from corner `min` to corner `max`, a face per side. */
function box(name, min, max) {
  const faces = [];
  for (let axis = 0; axis < 3; axis++) {
    for (const side of [0, 1]) {
      const [u, v] = [(axis + 1) % 3, (axis + 2) % 3];
      const corner = (cu, cv) => {
        const p = [0, 0, 0];
        p[axis] = side ? max[axis] : min[axis];
        p[u] = cu ? max[u] : min[u];
        p[v] = cv ? max[v] : min[v];
        return p;
      };
      const normal = [0, 0, 0];
      normal[axis] = side ? 1 : -1;
      // Wound outward (counter-clockwise seen from outside).
      const quad = side
        ? [corner(0, 0), corner(1, 0), corner(1, 1), corner(0, 1)]
        : [corner(0, 0), corner(0, 1), corner(1, 1), corner(1, 0)];
      faces.push({
        vertices: quad.flat(),
        normals: [normal, normal, normal, normal].flat(),
        triangles: [0, 1, 2, 0, 2, 3],
      });
    }
  }
  return meshPart(name, faces);
}

/**
 * A tube along Z from `z0` to `z1` about (cx, cy): outer radius `outer`,
 * inner radius `inner` (0 for a solid cylinder), `n` facets starting at angle
 * `phase`. The cylinders carry radial normals, as a curved face does.
 */
function tube(name, [cx, cy], inner, outer, z0, z1, n = 32, phase = 0) {
  const angle = (k) => phase + (2 * Math.PI * k) / n;
  const ring = (r, z) =>
    Array.from({ length: n }, (_, k) => [
      cx + r * Math.cos(angle(k)),
      cy + r * Math.sin(angle(k)),
      z,
    ]);
  const radial = (sign) =>
    Array.from({ length: n }, (_, k) => [
      sign * Math.cos(angle(k)),
      sign * Math.sin(angle(k)),
      0,
    ]);
  const side = (r, sign) => {
    const triangles = [];
    for (let k = 0; k < n; k++) {
      const k1 = (k + 1) % n;
      const quad = [k, k1, n + k1, n + k];
      if (sign < 0) quad.reverse();
      triangles.push(quad[0], quad[1], quad[2], quad[0], quad[2], quad[3]);
    }
    return {
      vertices: [...ring(r, z0), ...ring(r, z1)].flat(),
      normals: [...radial(sign), ...radial(sign)].flat(),
      triangles,
    };
  };
  const cap = (z, up) => {
    const normal = [0, 0, up ? 1 : -1];
    const triangles = [];
    let vertices;
    if (inner > 0) {
      vertices = [...ring(inner, z), ...ring(outer, z)];
      for (let k = 0; k < n; k++) {
        const k1 = (k + 1) % n;
        const quad = [k, n + k, n + k1, k1];
        if (!up) quad.reverse();
        triangles.push(quad[0], quad[1], quad[2], quad[0], quad[2], quad[3]);
      }
    } else {
      vertices = [[cx, cy, z], ...ring(outer, z)];
      for (let k = 0; k < n; k++) {
        const t = [0, 1 + ((k + 1) % n), 1 + k];
        triangles.push(...(up ? t.reverse() : t));
      }
    }
    return {
      vertices: vertices.flat(),
      normals: vertices.map(() => normal).flat(),
      triangles,
    };
  };
  const faces = [side(outer, 1), cap(z0, false), cap(z1, true)];
  if (inner > 0) faces.push(side(inner, -1));
  return meshPart(name, faces);
}

/** A turn of `angle` degrees about the fixture's X through `center`. */
function turnX(path, angle, center) {
  return turnTilted(path, angle, center, [1, 0, 0]);
}

/** A shift of the fixture by `offset`. */
function shiftTilted(path, offset) {
  return shift(path, tilted(offset));
}

describe("Collision check: contact is not collision", () => {
  const PLATE = "/Group/plate";
  const TOP = "/Group/top";
  // Flush faces as real models have them: a float rounding apart (or into
  // each other), as two parts placed by different transforms come out.
  // Tested as drawn, such a pair reads as not touching as built, and as
  // crossing once one turns.
  const FLUSH = 1e-7;
  // Radii a rounding apart: a float32 step at 5 is ~5e-7.
  const ROUND = 2e-6;

  test("flush faces sliding on each other are no collision", async () => {
    // A block standing on a plate, turned about the plate's normal through
    // the shared face.
    const viewer = await setupSpheres([
      box("plate", [-10, -10, -2], [10, 10, 0]),
      box("top", [-3, -3, FLUSH], [3, 3, 4]),
    ]);
    for (const angle of [0.001, 1, 20, 45, 90]) {
      viewer.setGroupPoses([turnTilted(TOP, angle, [0, 0, 0])]);
      expect(viewer.checkCollisions()).toEqual([]);
    }
    // Slid along the face, off the plate's edge and back: still contact.
    viewer.setGroupPoses([shiftTilted(TOP, [8, 3, 0])]);
    expect(viewer.checkCollisions()).toEqual([]);
  });

  test("a washer seated on a face turns without colliding", async () => {
    // The washer on the plate, a shaft through it standing on the plate too;
    // the washer turns on its joint, the shaft on another.
    const viewer = await setupSpheres([
      box("plate", [-10, -10, -2], [10, 10, 0]),
      tube("washer", [2, 1], 3 + ROUND, 6, FLUSH, 1, 48),
      tube("shaft", [2, 1], 0, 3 - ROUND, -FLUSH, 8, 48),
    ]);
    for (const angle of [0.3, 3.75, 17, 45, 90]) {
      viewer.setGroupPoses([
        turnTilted("/Group/washer", angle, [2, 1, 0]),
        turnTilted("/Group/shaft", -angle / 2, [2, 1, 0]),
      ]);
      expect(viewer.checkCollisions()).toEqual([]);
    }
  });

  test("a shaft turning in a bore of its own radius is no collision", async () => {
    // Facets of the same count and phase as built; turned by half a facet,
    // each shaft vertex pokes out through the bore's facets by the chord sag
    // (5 · (1 − cos(π/32)) ≈ 0.024).
    const viewer = await setupSpheres([
      tube("housing", [0, 0], 5, 9, 0, 6),
      tube("shaft", [0, 0], 0, 5 - ROUND, -3, 9),
    ]);
    for (const angle of [180 / 32, 3, 100]) {
      viewer.setGroupPoses([turnTilted("/Group/shaft", angle, [0, 0, 0])]);
      expect(viewer.checkCollisions()).toEqual([]);
    }
  });

  test("a true penetration is still found, a dip within the tolerance not", async () => {
    // The block on the plate tipped about X through its middle: one bottom
    // edge digs into the plate.
    const viewer = await setupSpheres([
      box("plate", [-10, -10, -2], [10, 10, 0]),
      box("top", [-3, -3, 0], [3, 3, 4]),
    ]);
    // The model's diagonal is ~29: the tolerance is the floor, 0.05, so
    // overlaps deeper than 0.1 count. Tipped about the bottom edge's
    // neighbour (0, 3, 0): the far edge rises, nothing digs in.
    viewer.setGroupPoses([turnX(TOP, -10, [0, 3, 0])]);
    expect(viewer.checkCollisions()).toEqual([]);
    // Tipped about a line 0.5 above the bottom: the low edge dips by
    // 3 · sin θ − 0.5 · (1 − cos θ).
    const dip = (deg) => {
      const t = (deg * Math.PI) / 180;
      return 3 * Math.sin(t) - 0.5 * (1 - Math.cos(t));
    };
    viewer.setGroupPoses([turnX(TOP, 0.5, [0, 0, 0.5])]);
    expect(dip(0.5)).toBeLessThan(0.05);
    expect(viewer.checkCollisions()).toEqual([]);
    viewer.setGroupPoses([turnX(TOP, 6, [0, 0, 0.5])]);
    expect(dip(6)).toBeGreaterThan(0.3);
    expect(viewer.checkCollisions()).toEqual([[PLATE, TOP]]);
    expect(collisionLines(viewer)).toBeDefined();
  });

  test("a shaft pushed sideways into its bore wall is found", async () => {
    // Touching as built (same radius) no longer reads as overlapping as
    // built, so leaving the axis is reported.
    const viewer = await setupSpheres([
      tube("housing", [0, 0], 5, 9, 0, 6),
      tube("shaft", [0, 0], 0, 5, -3, 9),
    ]);
    viewer.setGroupPoses([shiftTilted("/Group/shaft", [0.5, 0, 0])]);
    expect(viewer.checkCollisions()).toEqual([
      ["/Group/housing", "/Group/shaft"],
    ]);
  });

  test("the tolerance can be set", async () => {
    const viewer = await setupSpheres([
      box("plate", [-10, -10, -2], [10, 10, 0]),
      box("top", [-3, -3, 0], [3, 3, 4]),
    ]);
    viewer.setGroupPoses([turnX(TOP, 6, [0, 0, 0.5])]);
    expect(viewer.checkCollisions({ tolerance: 1 })).toEqual([]);
    expect(viewer.checkCollisions({ tolerance: 0.05 })).toEqual([
      [PLATE, TOP],
    ]);
  });
});
