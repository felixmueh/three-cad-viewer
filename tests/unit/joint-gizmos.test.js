/**
 * The geometry and drag math of joint gizmos (`src/scene/joint-gizmos.ts`):
 * where a gizmo goes, which gizmo a press grabs, and which joint value a
 * mouse position means. Pure functions on a real three.js camera; the
 * viewer's wiring is in tests/integration/joint-gizmos.test.js.
 */
import { describe, test, expect } from "vitest";
import * as THREE from "three";
import {
  gizmoShape,
  gizmoLines,
  pickGizmo,
  beginDrag,
  dragValue,
  toScreen,
} from "../../src/scene/joint-gizmos.js";

const SIZE = { width: 400, height: 400 };

/** An orthographic camera at `position` looking at the origin, 200 units across. */
function camera(position, up = [0, 1, 0]) {
  const cam = new THREE.OrthographicCamera(-100, 100, 100, -100, 0.1, 1000);
  cam.position.set(...position);
  cam.up.set(...up);
  cam.lookAt(0, 0, 0);
  cam.updateMatrixWorld();
  cam.updateProjectionMatrix();
  return cam;
}

/** A box's corners and middle, as the viewer hands them over. */
function extent(min, max) {
  const corners = [];
  for (const x of [min[0], max[0]])
    for (const y of [min[1], max[1]])
      for (const z of [min[2], max[2]])
        corners.push(new THREE.Vector3(x, y, z));
  const anchor = new THREE.Vector3(...min)
    .add(new THREE.Vector3(...max))
    .multiplyScalar(0.5);
  return { anchor, corners };
}

function revolute(overrides = {}) {
  return {
    name: "pitch",
    kind: "revolute",
    axis: [0, 0, 1],
    origin: [0, 0, 0],
    value: 0,
    limits: [-90, 90],
    parts: ["/a/arm"],
    ...overrides,
  };
}

function screenOf(point, cam) {
  return toScreen(new THREE.Vector3(...point), cam, SIZE);
}

// =============================================================================
// Shape
// =============================================================================

describe("gizmo shape", () => {
  test("a ring sits on the axis level with its parts, sized to their reach, its zero toward them", () => {
    // An arm from the axis out to x = 40, at heights 10..14.
    const shape = gizmoShape(revolute(), extent([0, -2, 10], [40, 2, 14]), 100);
    expect(shape.center.toArray()).toEqual([0, 0, 12]);
    // Reach: the far corner (40, ±2) → √1604 ≈ 40.05; the ring at 0.65 of it.
    expect(shape.radius).toBeCloseTo(0.65 * Math.hypot(40, 2), 6);
    expect(shape.zero.toArray().map((v) => Math.round(v * 1e6) / 1e6)).toEqual([
      1, 0, 0,
    ]);
  });

  test("the ring keeps between 6 % and 60 % of the model's radius", () => {
    const tiny = gizmoShape(
      revolute(),
      extent([0, 0, 0], [0.1, 0.1, 0.1]),
      100,
    );
    expect(tiny.radius).toBeCloseTo(6);
    const long = gizmoShape(revolute(), extent([0, 0, 0], [500, 1, 1]), 100);
    expect(long.radius).toBeCloseTo(60);
  });

  test("a prismatic gizmo marks the parts' middle", () => {
    const shape = gizmoShape(
      {
        ...revolute(),
        kind: "prismatic",
        origin: null,
        axis: [2, 0, 0],
        value: 3,
        limits: [-5, 10],
      },
      extent([0, 0, 0], [4, 4, 4]),
      100,
    );
    expect(shape.center.toArray()).toEqual([2, 2, 2]);
    expect(shape.axis.toArray()).toEqual([1, 0, 0]);
  });
});

describe("gizmo lines", () => {
  test("revolute: the mark crosses the ring at the value now, the range ends at the limits", () => {
    const shape = gizmoShape(
      revolute({ value: 30, limits: [0, 90] }),
      extent([0, 0, 0], [40, 0, 0]),
      100,
    );
    const lines = gizmoLines(shape);
    const r = shape.radius;
    // The mark: radial at `zero` (+x), from 0.78 r to 1.22 r.
    expect(lines.mark.map((v) => Math.round(v * 1e6) / 1e6)).toEqual(
      [0.78 * r, 0, 0, 1.22 * r, 0, 0].map((v) => Math.round(v * 1e6) / 1e6),
    );
    // The range arc starts at lo − value = −30° and ends at hi − value = +60°.
    const first = new THREE.Vector3(...lines.range.slice(0, 3));
    expect(THREE.MathUtils.radToDeg(Math.atan2(first.y, first.x))).toBeCloseTo(
      -30,
    );
    expect(lines.thin.length).toBeGreaterThan(0);
  });

  test("revolute with limits of a full turn or more: the range is the whole ring, no thin ring", () => {
    const shape = gizmoShape(revolute({ limits: [-180, 180] }), null, 100);
    expect(gizmoLines(shape).thin).toEqual([]);
  });

  test("prismatic: the travel runs from the low to the high limit", () => {
    const shape = gizmoShape(
      {
        ...revolute(),
        kind: "prismatic",
        origin: null,
        axis: [1, 0, 0],
        value: 2,
        limits: [-5, 10],
      },
      extent([0, 0, 0], [0, 0, 0]),
      100,
    );
    const travel = gizmoLines(shape).range.slice(0, 6);
    expect(travel).toEqual([-7, 0, 0, 8, 0, 0]);
  });
});

// =============================================================================
// Grabbing
// =============================================================================

describe("picking a gizmo on screen", () => {
  const cam = camera([0, 0, 100]);
  const shape = gizmoShape(revolute(), extent([0, 0, 0], [40, 0, 0]), 100);

  test("a press within 8 px of a gizmo line grabs it, at the line's point there", () => {
    const at = screenOf([shape.radius, 0, 0], cam);
    const hit = pickGizmo([shape], at.x + 5, at.y, cam, SIZE);
    expect(hit?.shape.name).toBe("pitch");
    // 5 px is 2.5 units here; the mark across the ring passes right under the press.
    expect(hit.point.x).toBeCloseTo(shape.radius + 2.5, 6);
  });

  test("a press further off grabs nothing; nor does a gizmo without a handle", () => {
    const at = screenOf([shape.radius, 0, 0], cam);
    expect(pickGizmo([shape], at.x + 20, at.y + 20, cam, SIZE)).toBeNull();
    expect(
      pickGizmo([{ ...shape, handle: false }], at.x, at.y, cam, SIZE),
    ).toBeNull();
  });
});

// =============================================================================
// Dragging
// =============================================================================

describe("dragging a revolute joint", () => {
  test("the grabbed point follows the mouse around the axis, counted on past 180°", () => {
    const cam = camera([0, 0, 100]); // looking down the axis: the plane faces the camera
    const shape = gizmoShape(
      revolute({ limits: [-400, 400] }),
      extent([0, 0, 0], [40, 0, 0]),
      100,
    );
    const r = shape.radius;
    const start = screenOf([r, 0, 0], cam);
    const drag = beginDrag(
      shape,
      new THREE.Vector3(r, 0, 0),
      start.x,
      start.y,
      cam,
      SIZE,
    );
    expect(drag.mode).toBe("plane");
    const at = (deg) => {
      const t = THREE.MathUtils.degToRad(deg);
      const s = screenOf([r * Math.cos(t), r * Math.sin(t), 0], cam);
      return dragValue(drag, s.x, s.y, cam, SIZE);
    };
    expect(at(90)).toBeCloseTo(90); // right hand about +z
    expect(at(170)).toBeCloseTo(170);
    expect(at(-100)).toBeCloseTo(260); // on past 180, not back to −100
    expect(at(0)).toBeCloseTo(360);
  });

  test("values are clamped to the limits, and coming back unclamps", () => {
    const cam = camera([0, 0, 100]);
    const shape = gizmoShape(
      revolute({ limits: [-30, 45] }),
      extent([0, 0, 0], [40, 0, 0]),
      100,
    );
    const r = shape.radius;
    const start = screenOf([r, 0, 0], cam);
    const drag = beginDrag(
      shape,
      new THREE.Vector3(r, 0, 0),
      start.x,
      start.y,
      cam,
      SIZE,
    );
    const at = (deg) => {
      const t = THREE.MathUtils.degToRad(deg);
      const s = screenOf([r * Math.cos(t), r * Math.sin(t), 0], cam);
      return dragValue(drag, s.x, s.y, cam, SIZE);
    };
    expect(at(80)).toBe(45);
    expect(at(-60)).toBe(-30);
    expect(at(10)).toBeCloseTo(10);
  });

  test("an axis across the view falls back to the mouse's motion on screen", () => {
    // Axis z, camera on +y looking at the origin: the plane normal to z is edge-on.
    const cam = camera([0, 100, 0], [0, 0, 1]);
    const shape = gizmoShape(
      revolute({ value: 0 }),
      extent([0, 0, 0], [40, 0, 0]),
      100,
    );
    const grab = new THREE.Vector3(30, 0, 0);
    const start = screenOf(grab.toArray(), cam);
    const drag = beginDrag(shape, grab, start.x, start.y, cam, SIZE);
    expect(drag.mode).toBe("screen");
    // A turn by +θ moves (30, 0, 0) toward +y, i.e. toward the camera: no motion
    // on screen. The fallback then uses the direction across the axis's line.
    const left = dragValue(drag, start.x - 40, start.y, cam, SIZE);
    const right = dragValue(drag, start.x + 40, start.y, cam, SIZE);
    expect(Math.sign(left)).toBe(-Math.sign(right));
    expect(Math.abs(right)).toBeGreaterThan(10);
  });

  test("a grab on the axis turns with the motion across it on screen", () => {
    const cam = camera([0, 0, 100]);
    const shape = gizmoShape(revolute(), extent([0, 0, 0], [40, 0, 0]), 100);
    const grab = new THREE.Vector3(0, 0, 0);
    const start = screenOf([0, 0, 0], cam);
    const drag = beginDrag(shape, grab, start.x, start.y, cam, SIZE);
    expect(drag.mode).toBe("screen");
    // 20 px per radian: 20 px ≈ 57°.
    expect(
      Math.abs(dragValue(drag, start.x + 20, start.y, cam, SIZE)),
    ).toBeCloseTo(57.3, 0);
  });
});

describe("dragging a prismatic joint", () => {
  const prismatic = (overrides = {}) =>
    gizmoShape(
      {
        ...revolute(),
        kind: "prismatic",
        origin: null,
        axis: [1, 0, 0],
        value: 0,
        limits: [-20, 20],
        ...overrides,
      },
      extent([0, 0, 0], [0, 0, 0]),
      100,
    );

  test("the drag projected onto the axis, clamped", () => {
    const cam = camera([30, 40, 100]);
    const shape = prismatic();
    const grab = new THREE.Vector3(0, 0, 0);
    const start = screenOf([0, 0, 0], cam);
    const drag = beginDrag(shape, grab, start.x, start.y, cam, SIZE);
    expect(drag.mode).toBe("plane");
    const to = screenOf([7, 0, 0], cam);
    expect(dragValue(drag, to.x, to.y, cam, SIZE)).toBeCloseTo(7, 4);
    // Off the axis's line on screen: only the part along it counts.
    const beside = screenOf([7, 5, 0], cam);
    expect(dragValue(drag, beside.x, beside.y, cam, SIZE)).toBeGreaterThan(5);
    const far = screenOf([90, 0, 0], cam);
    expect(dragValue(drag, far.x, far.y, cam, SIZE)).toBe(20);
  });

  test("an axis along the view falls back to screen motion", () => {
    const cam = camera([100, 0, 0], [0, 0, 1]); // looking down −x, the axis
    const shape = prismatic();
    const start = screenOf([0, 0, 0], cam);
    const drag = beginDrag(
      shape,
      new THREE.Vector3(0, 0, 0),
      start.x,
      start.y,
      cam,
      SIZE,
    );
    expect(drag.mode).toBe("screen");
    const up = dragValue(drag, start.x, start.y - 30, cam, SIZE);
    const down = dragValue(drag, start.x, start.y + 30, cam, SIZE);
    expect(up).toBeGreaterThan(0);
    expect(down).toBeLessThan(0);
  });
});
