/**
 * `Viewer.setJointGizmos`: the view unlocked for dragging joints. A press on
 * a part a joint moves drives that joint (the host hears the values), not
 * the camera and not the picking; Escape asks for the value from before; a
 * press elsewhere is the controls' as before; null locks again.
 *
 * The GPU picker is mocked (it returns a face of box1 and a point), as in
 * status-point.test.js; the drag math itself is in
 * tests/unit/joint-gizmos.test.js.
 */
import { describe, test, expect, afterEach, vi } from "vitest";
import * as THREE from "three";
import { setupViewer, cleanup } from "../helpers/setup.js";
import { loadExample } from "../helpers/snapshot.js";
import { leafPath } from "../../src/rendering/id-picking.js";

let testContext = null;

afterEach(() => {
  if (testContext) {
    cleanup(testContext);
    testContext = null;
  }
  vi.restoreAllMocks();
});

/** box1 drawn, the canvas 100×100 px at the page's corner, the picker on its face (or `null`: background). */
async function setup() {
  testContext = setupViewer();
  const { viewer, renderOptions, viewerOptions } = testContext;
  viewer.render(await loadExample("box1"), renderOptions, viewerOptions);
  const canvas = viewer.renderer.domElement;
  vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue({
    left: 0,
    top: 0,
    right: 100,
    bottom: 100,
    width: 100,
    height: 100,
  });
  const face = [...viewer.rendered.nestedGroup.registry.entries()].find(
    (info) => info.topo === "face",
  );
  const picker = { hit: true };
  vi.spyOn(viewer.idPicker, "pickAt").mockImplementation(() =>
    picker.hit
      ? { id: face.id, info: face, point: new THREE.Vector3(1, -2.5, 0.1) }
      : null,
  );
  return { viewer, canvas, picker, path: leafPath(face) };
}

function pointer(target, type, x, y) {
  target.dispatchEvent(
    new PointerEvent(type, {
      clientX: x,
      clientY: y,
      button: 0,
      buttons: type === "pointerup" ? 0 : 1,
      pointerId: 1,
      bubbles: true,
    }),
  );
}

function hinge(path, overrides = {}) {
  return {
    name: "hinge",
    kind: "revolute",
    axis: [0, 0, 1],
    origin: [0, 0, 0],
    value: 10,
    limits: [-90, 90],
    parts: [path],
    ...overrides,
  };
}

function recorder() {
  const calls = [];
  return {
    calls,
    callbacks: {
      onDragStart: (name) => calls.push(["start", name]),
      onDrag: (name, value) => calls.push(["drag", name, value]),
      onDragEnd: (name, cancelled) => calls.push(["end", name, cancelled]),
    },
  };
}

describe("joint gizmos", () => {
  test("locked (none set), a left press picks as before: the status line shows the point", async () => {
    const { viewer, canvas } = await setup();
    expect(viewer.getJointGizmos()).toBeNull();
    pointer(canvas, "pointerdown", 50, 50);
    expect(viewer.display.statusLine.textContent).toMatch(/^Point:/);
  });

  test("unlocked, gizmo lines are in the scene and a press on a jointed part drags its joint", async () => {
    const { viewer, canvas, path } = await setup();
    const { calls, callbacks } = recorder();
    viewer.setJointGizmos([hinge(path)], callbacks);
    expect(
      viewer.rendered.scene.getObjectByName("jointGizmos").children.length,
    ).toBeGreaterThan(0);
    const camera = viewer.rendered.camera.getPosition().clone();

    pointer(canvas, "pointerdown", 50, 50);
    expect(calls).toEqual([["start", "hinge"]]);
    // No picking: no point in the status line.
    expect(viewer.display.statusLine.textContent).not.toMatch(/^Point:/);
    pointer(window, "pointermove", 70, 40);
    pointer(window, "pointerup", 70, 40);

    const drags = calls.filter((call) => call[0] === "drag");
    expect(drags.length).toBe(1);
    expect(drags[0][2]).not.toBe(10);
    expect(drags[0][2]).toBeGreaterThanOrEqual(-90);
    expect(drags[0][2]).toBeLessThanOrEqual(90);
    expect(calls.at(-1)).toEqual(["end", "hinge", false]);
    // The camera did not move: the controls never saw the press.
    expect(viewer.rendered.camera.getPosition().distanceTo(camera)).toBe(0);
    expect(viewer.rendered.controls.isInteracting()).toBe(false);
  });

  test("Escape during a drag asks for the value from before, then ends it cancelled", async () => {
    const { viewer, canvas, path } = await setup();
    const { calls, callbacks } = recorder();
    viewer.setJointGizmos([hinge(path)], callbacks);
    pointer(canvas, "pointerdown", 50, 50);
    pointer(window, "pointermove", 80, 30);
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(calls.slice(-2)).toEqual([
      ["drag", "hinge", 10],
      ["end", "hinge", true],
    ]);
    // Over: further moves drive nothing.
    const count = calls.length;
    pointer(window, "pointermove", 20, 20);
    expect(calls.length).toBe(count);
  });

  test("a press on a part no joint moves, or the background, starts no drag", async () => {
    const { viewer, canvas, picker } = await setup();
    const { calls, callbacks } = recorder();
    viewer.setJointGizmos(
      [hinge("/somewhere/else", { handle: false })],
      callbacks,
    );
    pointer(canvas, "pointerdown", 50, 50);
    picker.hit = false;
    pointer(canvas, "pointerdown", 50, 50);
    expect(calls).toEqual([]);
  });

  test("the deepest joint whose parts hold the pressed part is driven", async () => {
    const { viewer, canvas, path } = await setup();
    const group = path.slice(0, path.lastIndexOf("/"));
    const { calls, callbacks } = recorder();
    viewer.setJointGizmos(
      [
        hinge(path, { name: "child" }),
        hinge(group, { name: "parent", parts: [group] }),
      ],
      callbacks,
    );
    pointer(canvas, "pointerdown", 50, 50);
    expect(calls[0]).toEqual(["start", "child"]);
  });

  test("handles say where each gizmo's mark and its parts are on the page", async () => {
    const { viewer, path } = await setup();
    viewer.setJointGizmos(
      [hinge(path), hinge(path, { name: "follower", handle: false })],
      recorder().callbacks,
    );
    const [hinged, follower] = viewer.jointGizmoHandles();
    expect(hinged.name).toBe("hinge");
    expect(hinged.handle).toHaveLength(2);
    expect(hinged.anchor).toHaveLength(2);
    expect(follower.handle).toBeNull();
  });

  test("null locks again: no gizmos, picking back", async () => {
    const { viewer, canvas, path } = await setup();
    const { calls, callbacks } = recorder();
    viewer.setJointGizmos([hinge(path)], callbacks);
    viewer.setJointGizmos(null);
    expect(viewer.getJointGizmos()).toBeNull();
    expect(
      viewer.rendered.scene.getObjectByName("jointGizmos"),
    ).toBeUndefined();
    pointer(canvas, "pointerdown", 50, 50);
    expect(calls).toEqual([]);
    expect(viewer.display.statusLine.textContent).toMatch(/^Point:/);
  });

  test("explode hides the gizmos and turns dragging off", async () => {
    const { viewer, canvas, path } = await setup();
    const { calls, callbacks } = recorder();
    viewer.setJointGizmos([hinge(path)], callbacks);
    viewer.state.set("animationMode", "explode");
    viewer.update(true, false);
    expect(viewer.rendered.scene.getObjectByName("jointGizmos").visible).toBe(
      false,
    );
    pointer(canvas, "pointerdown", 50, 50);
    expect(calls).toEqual([]);
  });

  test("a new model locks", async () => {
    const { viewer, path } = await setup();
    viewer.setJointGizmos([hinge(path)], recorder().callbacks);
    viewer.clear();
    expect(viewer.getJointGizmos()).toBeNull();
  });
});
