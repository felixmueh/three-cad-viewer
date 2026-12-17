/**
 * Moves: groups of the model glide between where a move came from and where
 * they are drawn, back and forth with a pause at each end, until the host stops
 * it (ocp_viewer's compare diff, which shows parts that only moved).
 *
 * The host gives each group's move as a rigid transform in model coordinates:
 * turned by an angle about an axis through a centre point, then shifted. The
 * renderer knows nothing of versions; it plays the loop without the animation
 * controls, renders only while something moves, and puts every group back when
 * it stops.
 *
 * Time is faked (timers, frames and the clock), so a loop of several seconds takes
 * no time and the poses on the way can be read.
 */
import { describe, test, expect, afterEach, beforeEach, vi } from "vitest";
import * as THREE from "three";
import { setupViewer, cleanup } from "../helpers/setup.js";
import { loadExample } from "../helpers/snapshot.js";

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
});

const RED = "/ensemble/red box";
const GREEN = "/ensemble/green box";

async function setup(edit = (shapes) => shapes) {
  testContext = setupViewer();
  const { viewer, renderOptions, viewerOptions } = testContext;
  viewer.render(edit(await loadExample("boxes")), renderOptions, viewerOptions);
  return viewer;
}

/**
 * Where the group's origin is in model coordinates, in a frame drawn now (the
 * last frame of the render loop may be up to a display frame old).
 */
function worldPosition(viewer, path) {
  viewer.update(true, false);
  const group = viewer.rendered.nestedGroup.groups[path];
  group.updateWorldMatrix(true, false);
  return group.getWorldPosition(new THREE.Vector3()).toArray();
}

/** A move that shifted the group 10 up; it came from 10 below where it is drawn. */
function shift(path) {
  return {
    path,
    center: [0, 0, 0],
    axis: [0, 0, 1],
    angle: 0,
    offset: [0, 0, 10],
  };
}

/** A move that turned the group 30° about Z through the origin. */
function turn(path) {
  return {
    path,
    center: [0, 0, 0],
    axis: [0, 0, 1],
    angle: 30,
    offset: [0, 0, 0],
  };
}

/** How many times the scene is drawn in `ms` of faked time. */
function rendersIn(viewer, ms) {
  const render = vi.spyOn(viewer.renderer, "render");
  render.mockClear();
  vi.advanceTimersByTime(ms);
  const count = render.mock.calls.length;
  render.mockRestore();
  return count;
}

/**
 * Where the annotation overlay draws its labels, in screen pixels by text; null
 * when it has nothing new to draw. The test renderer draws nothing, so the
 * overlay is drawn by hand with the camera.
 */
function labelsOnScreen(viewer) {
  const overlay = viewer.rendered.scene.getObjectByName("annotationOverlay");
  const renderer = {
    getViewport: (v) => v.set(0, 0, 800, 600),
    getPixelRatio: () => 1,
  };
  const fillText = overlay.ctx.fillText;
  fillText.mockClear();
  overlay.onBeforeRender(
    renderer,
    viewer.rendered.scene,
    viewer.rendered.camera.getCamera(),
  );
  if (fillText.mock.calls.length === 0) return null;
  return Object.fromEntries(
    fillText.mock.calls.map(([text, x, y]) => [text, [x, y]]),
  );
}

/** Press a key on the viewer's container (the viewer has focus). */
function press(viewer, key) {
  viewer.display.container.dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
  );
}

function expectNear(actual, expected) {
  actual.forEach((value, i) => expect(value).toBeCloseTo(expected[i], 4));
}

describe("Moves", () => {
  test("a shifted group glides to where it came from, pauses, and glides back", async () => {
    const viewer = await setup();
    const rest = worldPosition(viewer, RED);
    viewer.startMoves({
      moves: [
        {
          path: RED,
          center: [0, 0, 0],
          axis: [0, 0, 1],
          angle: 0,
          offset: [0, 0, 10],
        },
      ],
    });

    // Halfway through the first leg (2.2 s): eased, so exactly halfway.
    vi.advanceTimersByTime(1100);
    expectNear(worldPosition(viewer, RED), [rest[0], rest[1], rest[2] - 5]);
    // At the place it came from, and still there through the 1 s pause.
    vi.advanceTimersByTime(1100 + 900);
    expectNear(worldPosition(viewer, RED), [rest[0], rest[1], rest[2] - 10]);
    // Back where it is drawn after the second leg.
    vi.advanceTimersByTime(100 + 2200);
    expectNear(worldPosition(viewer, RED), rest);
  });

  test("a turned and shifted group turns about its centre, in model coordinates under a turned parent", async () => {
    // The assembly turned 90° about Z and the red box shifted in it, so the
    // group's frame is neither the model's nor its parent's.
    const s = Math.SQRT1_2;
    const viewer = await setup((shapes) => {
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
    const group = viewer.rendered.nestedGroup.groups[RED];
    /** Where a point of the box (in its own frame) is in model coordinates. */
    const pointOfBox = () => {
      viewer.update(true, false);
      group.updateWorldMatrix(true, false);
      return group.localToWorld(new THREE.Vector3(2, 1, 0)).toArray();
    };
    const [qx, qy, qz] = pointOfBox();
    const center = [1, 6, 0];
    viewer.startMoves({
      moves: [
        { path: RED, center, axis: [0, 0, 2], angle: 90, offset: [3, 0, -2] },
      ],
    });

    // At the place it came from: the move undone, i.e. shifted back by the
    // offset, then turned back 90° about Z through the centre, (x, y) -> (y, -x).
    vi.advanceTimersByTime(2200 + 500);
    const [dx, dy] = [qx - 3 - center[0], qy - center[1]];
    expectNear(pointOfBox(), [center[0] + dy, center[1] - dx, qz + 2]);
  });

  test("stopping puts every group back where it is drawn, and nothing is rendered after", async () => {
    const viewer = await setup();
    const group = viewer.rendered.nestedGroup.groups[GREEN];
    const position = group.position.clone();
    const quaternion = group.quaternion.clone();
    viewer.startMoves({ moves: [shift(RED), turn(GREEN)] });
    vi.advanceTimersByTime(1000);
    expect(group.quaternion.equals(quaternion)).toBe(false);

    viewer.stopMoves();
    expect(group.position.equals(position)).toBe(true);
    expect(group.quaternion.equals(quaternion)).toBe(true);
    expect(viewer.hasMoves()).toBe(false);
    vi.advanceTimersByTime(100); // the loop's last render, 50 ms after it stops
    expect(rendersIn(viewer, 5000)).toBe(0);
    expect(viewer.hasAnimationLoop).toBe(false);
  });

  test("renders while the groups move, not while they rest at either end", async () => {
    const viewer = await setup();
    viewer.startMoves({ moves: [shift(RED)] });
    expect(rendersIn(viewer, 2000)).toBeGreaterThan(60);
    // Into the pause at the place they came from (2.2 s to 3.2 s)
    vi.advanceTimersByTime(300);
    expect(rendersIn(viewer, 800)).toBe(0);
    vi.advanceTimersByTime(200);
    // Moving back (3.2 s to 5.4 s), then the pause where they are drawn
    expect(rendersIn(viewer, 2000)).toBeGreaterThan(60);
    vi.advanceTimersByTime(300);
    expect(rendersIn(viewer, 700)).toBe(0);
    // and round again
    vi.advanceTimersByTime(300);
    expect(rendersIn(viewer, 1000)).toBeGreaterThan(30);
  });

  test("shows no animation controls", async () => {
    const viewer = await setup();
    viewer.startMoves({ moves: [shift(RED)] });
    vi.advanceTimersByTime(500);
    expect(viewer.state.get("animationMode")).toBe("none");
    expect(viewer.display.cadAnim.style.display).toBe("none");
  });

  test("Space and Escape leave the loop alone", async () => {
    const viewer = await setup();
    viewer.startMoves({ moves: [shift(RED)] });
    press(viewer, " ");
    press(viewer, "Escape");
    vi.advanceTimersByTime(1100);
    expect(viewer.hasMoves()).toBe(true);
    expect(worldPosition(viewer, RED)[2]).toBeLessThan(-4);
  });

  test("explode ends the loop with the groups back in place, and tells the host", async () => {
    const viewer = await setup();
    const onStop = vi.fn();
    const rest = worldPosition(viewer, RED);
    viewer.startMoves({ moves: [shift(RED)], onStop });
    vi.advanceTimersByTime(1100);

    viewer.setExplode(true);
    expect(viewer.hasMoves()).toBe(false);
    expect(onStop).toHaveBeenCalledWith("explode");
    expect(viewer.state.get("animationMode")).toBe("explode");
    // Explode starts from the drawn places: undone, it puts the box there.
    viewer.setExplode(false);
    expectNear(worldPosition(viewer, RED), rest);
  });

  test("starting the loop turns explode off", async () => {
    const viewer = await setup();
    const rest = worldPosition(viewer, RED);
    viewer.setExplode(true);
    viewer.controlAnimation("play");
    vi.advanceTimersByTime(500);

    viewer.startMoves({ moves: [shift(RED)] });
    expect(viewer.state.get("animationMode")).toBe("none");
    viewer.stopMoves();
    expectNear(worldPosition(viewer, RED), rest);
  });

  test("the model's animation and the loop end each other", async () => {
    const viewer = await setup();
    const onStop = vi.fn();
    const rest = worldPosition(viewer, GREEN);
    viewer.addPositionTrack(
      GREEN,
      [0, 2],
      [
        [0, 0, 0],
        [5, 0, 0],
      ],
    );
    viewer.initAnimation(2, 1);
    viewer.startMoves({ moves: [turn(GREEN)], onStop });
    vi.advanceTimersByTime(1000);

    // Space plays the model's animation: the loop ends, nothing told by the host
    press(viewer, " ");
    expect(viewer.hasMoves()).toBe(false);
    expect(onStop).toHaveBeenCalledWith("animation");
    vi.advanceTimersByTime(500);

    // and the loop stops the played animation, its parts back in place first
    viewer.startMoves({ moves: [shift(RED)] });
    expect(viewer.clipAction.isRunning()).toBe(false);
    expectNear(worldPosition(viewer, GREEN), rest);
  });

  test("a new model ends the loop and tells the host", async () => {
    const viewer = await setup();
    const onStop = vi.fn();
    viewer.startMoves({ moves: [shift(RED)], onStop });
    viewer.clear();
    expect(viewer.hasMoves()).toBe(false);
    expect(onStop).toHaveBeenCalledWith("model");
  });

  test("picked points are not on the model while the loop plays", async () => {
    const viewer = await setup();
    viewer.startMoves({ moves: [shift(RED)] });
    expect(viewer.pointsOnModel()).toBe(false);
    viewer.stopMoves();
    expect(viewer.pointsOnModel()).toBe(true);
  });

  test("a label attached to a group travels with it", async () => {
    const viewer = await setup((shapes) => {
      shapes.annotations = {
        labels: [
          { at: [0, 0, 0], text: "moving", group: RED },
          { at: [0, 0, -10], text: "fixed" },
        ],
      };
      return shapes;
    });
    const atRest = labelsOnScreen(viewer);
    expect(atRest.moving).not.toEqual(atRest.fixed);

    viewer.startMoves({ moves: [shift(RED)] });
    vi.advanceTimersByTime(2200 + 500); // resting 10 below where it is drawn
    viewer.update(true, false);
    const { moving } = labelsOnScreen(viewer);
    expect(moving[0]).toBeCloseTo(atRest.fixed[0], 3);
    expect(moving[1]).toBeCloseTo(atRest.fixed[1], 3);
  });

  test("a move's label note shows after its group's labels while the loop plays", async () => {
    const viewer = await setup((shapes) => {
      shapes.annotations = {
        labels: [
          { at: [0, 0, 0], text: "Δz +0.10", group: RED },
          { at: [0, 0, -10], text: "fixed" },
        ],
      };
      return shapes;
    });
    viewer.startMoves({ moves: [{ ...shift(RED), labelNote: "(shown ×10)" }] });
    vi.advanceTimersByTime(500);
    viewer.update(true, false);
    expect(Object.keys(labelsOnScreen(viewer)).sort()).toEqual([
      "fixed",
      "Δz +0.10 (shown ×10)",
    ]);

    viewer.stopMoves();
    expect(Object.keys(labelsOnScreen(viewer)).sort()).toEqual([
      "fixed",
      "Δz +0.10",
    ]);
  });
});
