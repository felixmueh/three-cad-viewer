/**
 * The geometry and drag math of dragging joints (`src/scene/joint-gizmos.ts`):
 * where a joint's axis is placed for its handle or a grab, and which joint
 * value a mouse position means. Pure functions on a real three.js camera; the
 * viewer's wiring and the handle are in tests/integration/joint-gizmos.test.js.
 */
import { describe, test, expect } from "vitest";
import * as THREE from "three";
import {
  jointShape,
  beginDrag,
  dragValue,
  beginPlaneDrag,
  planeDragValues,
  toScreen,
} from "../../src/scene/joint-gizmos.js";

const SIZE = { width: 400, height: 400 };
/** The distance of a grab from the axis in the revolute drags. */
const R = 26;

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

describe("joint shape", () => {
  test("revolute: the centre is the axis point level with the anchor, the zero toward it", () => {
    const shape = jointShape(
      revolute({ axis: [0, 0, 2], origin: [1, 1, 0] }),
      new THREE.Vector3(11, 1, 12),
    );
    expect(shape.axis.toArray()).toEqual([0, 0, 1]);
    expect(shape.center.toArray()).toEqual([1, 1, 12]);
    expect(shape.zero.toArray()).toEqual([1, 0, 0]);
    expect(shape.value).toBe(0);
    expect(shape.limits).toEqual([-90, 90]);
  });

  test("revolute anchored on its axis: some direction across the axis", () => {
    const shape = jointShape(revolute(), new THREE.Vector3(0, 0, 5));
    expect(shape.center.toArray()).toEqual([0, 0, 5]);
    expect(shape.zero.length()).toBeCloseTo(1);
    expect(shape.zero.dot(shape.axis)).toBeCloseTo(0);
  });

  test("prismatic: the centre is the anchor itself", () => {
    const shape = jointShape(
      revolute({ kind: "prismatic", origin: null, axis: [3, 0, 0] }),
      new THREE.Vector3(4, 5, 6),
    );
    expect(shape.center.toArray()).toEqual([4, 5, 6]);
    expect(shape.axis.toArray()).toEqual([1, 0, 0]);
  });
});

// =============================================================================
// Dragging
// =============================================================================

describe("dragging a revolute joint", () => {
  test("the grabbed point follows the mouse around the axis, counted on past 180°", () => {
    const cam = camera([0, 0, 100]); // looking down the axis: the plane faces the camera
    const shape = jointShape(
      revolute({ limits: [-400, 400] }),
      new THREE.Vector3(R, 0, 0),
    );
    const r = R;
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
    const shape = jointShape(
      revolute({ limits: [-30, 45] }),
      new THREE.Vector3(R, 0, 0),
    );
    const r = R;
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
    const shape = jointShape(
      revolute({ value: 0 }),
      new THREE.Vector3(R, 0, 0),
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
    const shape = jointShape(revolute(), new THREE.Vector3(R, 0, 0));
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
    jointShape(
      {
        ...revolute(),
        kind: "prismatic",
        origin: null,
        axis: [1, 0, 0],
        value: 0,
        limits: [-20, 20],
        ...overrides,
      },
      new THREE.Vector3(0, 0, 0),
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

describe("dragging two slides together", () => {
  const slide = (name, axis, limits = [-50, 50]) =>
    jointShape(
      {
        ...revolute(),
        name,
        kind: "prismatic",
        origin: null,
        axis,
        value: 0,
        limits,
      },
      new THREE.Vector3(0, 0, 0),
    );

  test("the grabbed point follows the mouse in the plane of both axes", () => {
    const cam = camera([30, -100, 40], [0, 0, 1]);
    const grab = new THREE.Vector3(0, 0, 0);
    const start = screenOf([0, 0, 0], cam);
    const drag = beginPlaneDrag(
      slide("height", [0, 0, 1]),
      slide("x", [1, 0, 0]),
      grab,
      start.x,
      start.y,
      cam,
      SIZE,
    );
    const to = screenOf([7, 0, -4], cam);
    const [height, x] = planeDragValues(drag, to.x, to.y, cam, SIZE);
    expect([height, x].map((v) => Number(v.toFixed(3)))).toEqual([-4, 7]);
  });

  test("each value is clamped to its own limits", () => {
    const cam = camera([0, -100, 0], [0, 0, 1]);
    const start = screenOf([0, 0, 0], cam);
    const drag = beginPlaneDrag(
      slide("height", [0, 0, 1], [0, 10]),
      slide("x", [1, 0, 0]),
      new THREE.Vector3(0, 0, 0),
      start.x,
      start.y,
      cam,
      SIZE,
    );
    const to = screenOf([20, 0, 80], cam);
    const values = planeDragValues(drag, to.x, to.y, cam, SIZE);
    expect(values.map((v) => Number(v.toFixed(3)))).toEqual([10, 20]);
  });

  test("a plane seen edge-on gives no plane drag", () => {
    const cam = camera([0, 0, 100]); // looking down -z, across the x-z plane
    const start = screenOf([0, 0, 0], cam);
    const drag = beginPlaneDrag(
      slide("height", [0, 0, 1]),
      slide("x", [1, 0, 0]),
      new THREE.Vector3(0, 0, 0),
      start.x,
      start.y,
      cam,
      SIZE,
    );
    expect(drag).toBeNull();
  });
});
