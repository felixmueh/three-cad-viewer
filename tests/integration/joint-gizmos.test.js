/**
 * `Viewer.setJointGizmos`: the view unlocked for dragging joints. A click on
 * a part a joint moves selects that joint (its parts lit, its handle shown in
 * the SVG overlay); dragging the part or the handle drives the joint (the
 * host hears the values), not the camera and not the picking; Escape asks
 * for the value from before; a press elsewhere is the controls' as before
 * and a click there deselects; null locks again.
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
  // jsdom lays nothing out: the canvas's size for the handle's overlay.
  Object.defineProperty(canvas, "clientWidth", {
    value: 100,
    configurable: true,
  });
  Object.defineProperty(canvas, "clientHeight", {
    value: 100,
    configurable: true,
  });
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
      onSelect: (name) => calls.push(["select", name]),
    },
  };
}

/** A press and release without moving: a click. */
function click(canvas, x, y) {
  pointer(canvas, "pointerdown", x, y);
  pointer(window, "pointerup", x, y);
}

function overlay(viewer) {
  return viewer.renderer.domElement.parentElement.querySelector(
    ".tcv_joint_overlay",
  );
}

function shown(element) {
  for (let e = element; e !== null && e.tagName !== "DIV"; e = e.parentNode) {
    if (e.style?.display === "none") return false;
  }
  return true;
}

/** The ids the hover tint is on (the selected joint's parts while unlocked). */
function lit(viewer) {
  return viewer.rendered.nestedGroup.highlight.saveHover().ids;
}

describe("joint gizmos", () => {
  test("locked (none set), a left press picks as before: the status line shows the point", async () => {
    const { viewer, canvas } = await setup();
    expect(viewer.getJointGizmos()).toBeNull();
    pointer(canvas, "pointerdown", 50, 50);
    expect(viewer.display.statusLine.textContent).toMatch(/^Point:/);
  });

  test("unlocked, no handle shows until a click on a jointed part selects its joint", async () => {
    const { viewer, canvas, path } = await setup();
    const { calls, callbacks } = recorder();
    viewer.setJointGizmos([hinge(path)], callbacks);
    expect(shown(overlay(viewer))).toBe(false);
    expect(viewer.jointGizmoHandles()[0]).toMatchObject({
      name: "hinge",
      selected: false,
      handle: null,
    });
    expect(lit(viewer)).toEqual([]);

    click(canvas, 50, 50);
    // A click selects: no drag, no picking.
    expect(calls).toEqual([["select", "hinge"]]);
    expect(viewer.display.statusLine.textContent).not.toMatch(/^Point:/);
    expect(viewer.getSelectedJointGizmo()).toBe("hinge");
    const [handle] = viewer.jointGizmoHandles();
    expect(handle.selected).toBe(true);
    expect(handle.handle).toHaveLength(2);
    // Its parts take the hover tint; the revolute handle (an arc) shows.
    expect(lit(viewer).length).toBeGreaterThan(0);
    expect(shown(overlay(viewer).querySelector(".tcv_joint_handle_arc"))).toBe(
      true,
    );
    expect(
      shown(overlay(viewer).querySelector(".tcv_joint_handle_arrow")),
    ).toBe(false);
  });

  test("a click on the background deselects; a drag there orbits and keeps the selection", async () => {
    const { viewer, canvas, picker, path } = await setup();
    const { calls, callbacks } = recorder();
    viewer.setJointGizmos([hinge(path)], callbacks);
    click(canvas, 50, 50);
    picker.hit = false;
    pointer(canvas, "pointerdown", 50, 50);
    pointer(window, "pointerup", 80, 80);
    expect(viewer.getSelectedJointGizmo()).toBe("hinge");
    click(canvas, 50, 50);
    expect(calls).toEqual([
      ["select", "hinge"],
      ["select", null],
    ]);
    expect(viewer.getSelectedJointGizmo()).toBeNull();
    expect(lit(viewer)).toEqual([]);
    expect(shown(overlay(viewer))).toBe(false);
  });

  test("a press on a jointed part that moves past a few pixels drags its joint and selects it", async () => {
    const { viewer, canvas, path } = await setup();
    const { calls, callbacks } = recorder();
    viewer.setJointGizmos([hinge(path)], callbacks);
    const camera = viewer.rendered.camera.getPosition().clone();

    pointer(canvas, "pointerdown", 50, 50);
    // Below the threshold nothing happens yet.
    pointer(window, "pointermove", 52, 51);
    expect(calls).toEqual([]);
    pointer(window, "pointermove", 70, 40);
    pointer(window, "pointerup", 70, 40);

    expect(calls[0]).toEqual(["select", "hinge"]);
    expect(calls[1]).toEqual(["start", "hinge"]);
    const drags = calls.filter((call) => call[0] === "drag");
    expect(drags.length).toBe(1);
    expect(drags[0][2]).not.toBe(10);
    expect(drags[0][2]).toBeGreaterThanOrEqual(-90);
    expect(drags[0][2]).toBeLessThanOrEqual(90);
    expect(calls.at(-1)).toEqual(["end", "hinge", false]);
    // No picking, and the camera did not move: the controls never saw the press.
    expect(viewer.display.statusLine.textContent).not.toMatch(/^Point:/);
    expect(viewer.rendered.camera.getPosition().distanceTo(camera)).toBe(0);
    expect(viewer.rendered.controls.isInteracting()).toBe(false);
  });

  test("dragging the revolute handle turns its joint", async () => {
    const { viewer, canvas, path } = await setup();
    const { calls, callbacks } = recorder();
    viewer.setJointGizmos([hinge(path)], callbacks);
    click(canvas, 50, 50);
    const [x, y] = viewer.jointGizmoHandles()[0].handle;
    pointer(
      overlay(viewer).querySelector(".tcv_joint_handle_arc"),
      "pointerdown",
      x,
      y,
    );
    pointer(window, "pointermove", x + 15, y + 15);
    pointer(window, "pointerup", x + 15, y + 15);
    expect(calls.slice(1, 2)).toEqual([["start", "hinge"]]);
    const drags = calls.filter((call) => call[0] === "drag");
    expect(drags.length).toBe(1);
    expect(drags[0][2]).not.toBe(10);
    expect(calls.at(-1)).toEqual(["end", "hinge", false]);
    // Still the selected joint; a click on the handle changes nothing.
    expect(viewer.getSelectedJointGizmo()).toBe("hinge");
  });

  test("a prismatic joint's handle is the arrow; dragging it slides the joint", async () => {
    const { viewer, canvas, path } = await setup();
    const { calls, callbacks } = recorder();
    const slide = hinge(path, {
      name: "slide",
      kind: "prismatic",
      origin: null,
      axis: [1, 0, 0],
      value: 0,
      limits: [-1000, 1000],
    });
    viewer.setJointGizmos([slide], callbacks);
    click(canvas, 50, 50);
    const arrow = overlay(viewer).querySelector(".tcv_joint_handle_arrow");
    expect(shown(arrow)).toBe(true);
    expect(shown(overlay(viewer).querySelector(".tcv_joint_handle_arc"))).toBe(
      false,
    );
    const [x, y] = viewer.jointGizmoHandles()[0].handle;
    pointer(arrow, "pointerdown", x, y);
    pointer(window, "pointermove", x + 20, y);
    pointer(window, "pointermove", x - 20, y);
    pointer(window, "pointerup", x - 20, y);
    const drags = calls.filter((call) => call[0] === "drag").map((c) => c[2]);
    expect(drags.length).toBe(2);
    // Opposite ways along the axis.
    expect(Math.sign(drags[0])).toBe(-Math.sign(drags[1]));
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

  test("a press on a part no joint moves, or the background, starts no drag and selects nothing", async () => {
    const { viewer, canvas, picker } = await setup();
    const { calls, callbacks } = recorder();
    viewer.setJointGizmos(
      [hinge("/somewhere/else", { handle: false })],
      callbacks,
    );
    pointer(canvas, "pointerdown", 50, 50);
    pointer(window, "pointermove", 80, 80);
    pointer(window, "pointerup", 80, 80);
    picker.hit = false;
    click(canvas, 50, 50);
    expect(calls).toEqual([]);
  });

  test("a follower's part selects its leader, and a drag on it drives the follower", async () => {
    const { viewer, canvas, path } = await setup();
    const { calls, callbacks } = recorder();
    viewer.setJointGizmos(
      [
        hinge("/elsewhere", { name: "leader" }),
        hinge(path, { name: "idler", handle: false, leader: "leader" }),
      ],
      callbacks,
    );
    click(canvas, 50, 50);
    expect(viewer.getSelectedJointGizmo()).toBe("leader");
    pointer(canvas, "pointerdown", 50, 50);
    pointer(window, "pointermove", 70, 40);
    pointer(window, "pointerup", 70, 40);
    expect(calls.filter((c) => c[0] === "start")).toEqual([["start", "idler"]]);
  });

  test("a press on the parts of a joint with dragAs selects and drives that joint instead", async () => {
    const { viewer, canvas, path } = await setup();
    const { calls, callbacks } = recorder();
    viewer.setJointGizmos(
      [
        hinge("/elsewhere", { name: "carrier" }),
        hinge(path, { name: "flip", dragAs: "carrier" }),
      ],
      callbacks,
    );
    pointer(canvas, "pointerdown", 50, 50);
    pointer(window, "pointermove", 70, 40);
    pointer(window, "pointerup", 70, 40);
    expect(
      calls.filter((c) => c[0] !== "drag").map((c) => c.slice(0, 2)),
    ).toEqual([
      ["select", "carrier"],
      ["start", "carrier"],
      ["end", "carrier"],
    ]);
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
    pointer(window, "pointermove", 70, 40);
    expect(calls.slice(0, 2)).toEqual([
      ["select", "child"],
      ["start", "child"],
    ]);
  });

  test("the host selects a joint; the selection survives new values and goes with its joint", async () => {
    const { viewer, path } = await setup();
    const { calls, callbacks } = recorder();
    viewer.setJointGizmos([hinge(path)], callbacks);
    viewer.selectJointGizmo("hinge");
    expect(viewer.jointGizmoHandles()[0].handle).toHaveLength(2);
    viewer.setJointGizmos([hinge(path, { value: 20 })]);
    expect(viewer.getSelectedJointGizmo()).toBe("hinge");
    viewer.setJointGizmos([hinge(path, { name: "other" })]);
    expect(viewer.getSelectedJointGizmo()).toBeNull();
    viewer.selectJointGizmo("nonesuch");
    expect(viewer.getSelectedJointGizmo()).toBeNull();
    expect(calls).toEqual([
      ["select", "hinge"],
      ["select", null],
    ]);
  });

  test("a joint without a handle selected lights its parts but shows no handle", async () => {
    const { viewer, path } = await setup();
    viewer.setJointGizmos(
      [hinge(path, { handle: false })],
      recorder().callbacks,
    );
    viewer.selectJointGizmo("hinge");
    expect(lit(viewer).length).toBeGreaterThan(0);
    expect(viewer.jointGizmoHandles()[0].handle).toBeNull();
  });

  test("null locks again: no handle, no lit parts, picking back", async () => {
    const { viewer, canvas, path } = await setup();
    const { calls, callbacks } = recorder();
    viewer.setJointGizmos([hinge(path)], callbacks);
    click(canvas, 50, 50);
    calls.length = 0;
    viewer.setJointGizmos(null);
    expect(viewer.getJointGizmos()).toBeNull();
    expect(overlay(viewer)).toBeNull();
    expect(lit(viewer)).toEqual([]);
    pointer(canvas, "pointerdown", 50, 50);
    expect(calls).toEqual([]);
    expect(viewer.display.statusLine.textContent).toMatch(/^Point:/);
  });

  test("explode hides the handle and the lit parts and turns dragging off", async () => {
    const { viewer, canvas, path } = await setup();
    const { calls, callbacks } = recorder();
    viewer.setJointGizmos([hinge(path)], callbacks);
    click(canvas, 50, 50);
    calls.length = 0;
    viewer.state.set("animationMode", "explode");
    viewer.update(true, false);
    expect(shown(overlay(viewer))).toBe(false);
    expect(lit(viewer)).toEqual([]);
    pointer(canvas, "pointerdown", 50, 50);
    pointer(window, "pointermove", 80, 80);
    expect(calls).toEqual([]);
  });

  test("a new model locks", async () => {
    const { viewer, path } = await setup();
    viewer.setJointGizmos([hinge(path)], recorder().callbacks);
    viewer.clear();
    expect(viewer.getJointGizmos()).toBeNull();
  });
});
