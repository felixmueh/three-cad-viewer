/**
 * SpaceMouse: the navlib client as a driver (spacenav-ws, 3DxWare) sees it,
 * over a fake websocket.
 */
import { describe, test, expect, afterEach, vi } from "vitest";
import * as THREE from "three";
import { setupViewer, cleanup } from "../helpers/setup.js";
import { loadExample } from "../helpers/snapshot.js";

const CALL = 2;
const CALLRESULT = 3;
const CALLERROR = 4;
const SUBSCRIBE = 5;
const EVENT = 8;

class FakeSocket {
  static OPEN = 1;
  static sockets = [];

  constructor(url, protocol) {
    this.url = url;
    this.protocol = protocol;
    this.readyState = FakeSocket.OPEN;
    this.sent = [];
    FakeSocket.sockets.push(this);
  }

  send(data) {
    this.sent.push(JSON.parse(data));
  }

  close() {
    this.readyState = 3;
    this.onclose?.();
  }

  deliver(message) {
    this.onmessage({ data: JSON.stringify(message) });
  }
}

let testContext = null;

afterEach(() => {
  if (testContext) {
    cleanup(testContext);
    testContext = null;
  }
  FakeSocket.sockets = [];
  vi.unstubAllGlobals();
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));

/** A viewer showing the boxes, connected to a fake driver through the handshake. */
async function connect(viewerOptions = {}) {
  vi.stubGlobal("WebSocket", FakeSocket);
  testContext = setupViewer();
  const { viewer, renderOptions, viewerOptions: options } = testContext;
  viewer.render(await loadExample("boxes"), renderOptions, {
    ...options,
    ...viewerOptions,
  });
  viewer.setSpaceMouse(true);
  const socket = FakeSocket.sockets.at(-1);

  socket.deliver([0, "session", 1, "fake driver"]);
  const mouse = socket.sent.at(-1);
  socket.deliver([CALLRESULT, mouse[1], { connexion: "mouse0" }]);
  await flush();
  const controller = socket.sent.at(-1);
  socket.deliver([CALLRESULT, controller[1], { instance: "controller0" }]);
  await flush();
  return { viewer, socket, mouse, controller };
}

let callCount = 0;

/** A call of the driver; returns the client's answer, [type, id, ...]. */
function driver(socket, method, ...args) {
  const id = `driver.${++callCount}`;
  socket.deliver([EVENT, "topic", [CALL, id, method, "", ...args]]);
  return socket.sent.find((m) => m[1] === id);
}

const read = (socket, property) => driver(socket, "self:read", property);
const write = (socket, property, value) =>
  driver(socket, "self:update", property, value);

describe("handshake", () => {
  test("creates a mouse and a controller, subscribes and reports focus", async () => {
    const { socket, mouse, controller } = await connect();
    expect(socket.url).toBe("wss://127.51.68.120:8181/");
    expect(socket.protocol).toBe("wamp");
    expect(socket.sent.slice(0, 2)).toEqual([
      [1, "3dx_rpc", "wss://127.51.68.120/3dconnexion#"],
      [1, "3dconnexion", "wss://127.51.68.120/3dconnexion"],
    ]);
    expect(mouse.slice(2)).toEqual([
      "3dx_rpc:create",
      "3dconnexion:3dmouse",
      "0.6.0",
    ]);
    expect(controller.slice(2)).toEqual([
      "3dx_rpc:create",
      "3dconnexion:3dcontroller",
      "mouse0",
      { version: 0, name: "WebThreeJS Sample" },
    ]);
    const topic = "3dconnexion:3dcontroller/controller0";
    expect(socket.sent).toContainEqual([SUBSCRIBE, topic]);
    const focus = socket.sent.at(-1);
    expect(focus[2]).toBe("3dx_rpc:update");
    expect(focus[3]).toBe(topic);
    expect(focus[4]).toHaveProperty("focus");
  });

  test("window focus and blur are reported to the driver", async () => {
    const { socket } = await connect();
    window.dispatchEvent(new Event("blur"));
    expect(socket.sent.at(-1)[4]).toEqual({ focus: false });
    window.dispatchEvent(new Event("focus"));
    expect(socket.sent.at(-1)[4]).toEqual({ focus: true });
  });

  test("dispose closes the socket and does not reconnect", async () => {
    const { viewer, socket } = await connect();
    viewer.setSpaceMouse(false);
    expect(socket.readyState).toBe(3);
    window.dispatchEvent(new Event("focus"));
    expect(FakeSocket.sockets.length).toBe(1);
  });
});

describe("reads", () => {
  test("the camera, the projection and the pivot", async () => {
    const { viewer, socket } = await connect();
    const cam = viewer.rendered.camera.getCamera();
    cam.updateMatrixWorld();

    expect(read(socket, "view.perspective")).toEqual([
      CALLRESULT,
      expect.any(String),
      false,
    ]);
    const affine = read(socket, "view.affine")[2];
    expect(affine).toEqual(cam.matrixWorld.toArray());
    // Columns: right, up, backward, eye.
    const eye = new THREE.Vector3().fromArray(affine, 12);
    expect(eye.distanceTo(cam.position)).toBeCloseTo(0);
    const back = new THREE.Vector3().fromArray(affine, 8);
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion);
    expect(back.dot(forward)).toBeCloseTo(-1);

    const [l, b, minusFar, r, t, minusNear] = read(socket, "view.extents")[2];
    expect(r - l).toBeCloseTo((cam.right - cam.left) / cam.zoom);
    expect(t - b).toBeCloseTo((cam.top - cam.bottom) / cam.zoom);
    expect(minusFar).toBe(-cam.far);
    expect(minusNear).toBe(-cam.near);

    const [fl, fr, fb, ft, near, far] = read(socket, "view.frustum")[2];
    const p = viewer.rendered.camera.pCamera;
    expect([near, far]).toEqual([p.near, p.far]);
    expect(Math.atan(ft / near) * 2).toBeCloseTo(
      THREE.MathUtils.degToRad(p.fov),
    );
    expect((fr - fl) / (ft - fb)).toBeCloseTo(p.aspect);

    // The whole model is in view: its centre.
    const pivot = read(socket, "pivot.position")[2];
    expect(pivot).toEqual(viewer.bbox.center());

    expect(read(socket, "no.such.property")[0]).toBe(CALLERROR);
  });

  test("the pivot is the model point at the view centre when zoomed in", async () => {
    const { viewer, socket } = await connect();
    viewer.rendered.camera.setZoom(50);
    const hit = new THREE.Vector3(1, 2, 3);
    const pointAt = vi
      .spyOn(viewer.pickingController, "pointAt")
      .mockReturnValue(hit);
    write(socket, "motion", true);
    expect(read(socket, "pivot.position")[2]).toEqual([1, 2, 3]);
    expect(pointAt).toHaveBeenCalledTimes(1);
    // Kept for the gesture.
    read(socket, "pivot.position");
    expect(pointAt).toHaveBeenCalledTimes(1);
  });
});

describe("writes", () => {
  test("view.affine moves the camera, keeps the target in sight and renders on commit", async () => {
    const { viewer, socket } = await connect();
    const cam = viewer.rendered.camera.getCamera();
    const update = vi.spyOn(viewer, "update");
    write(socket, "motion", true);
    const pivot = new THREE.Vector3().fromArray(
      read(socket, "pivot.position")[2],
    );

    // Turn the camera by 30 degrees about the world z axis through the pivot.
    const turn = new THREE.Matrix4()
      .makeTranslation(pivot.x, pivot.y, pivot.z)
      .multiply(new THREE.Matrix4().makeRotationZ(Math.PI / 6))
      .multiply(
        new THREE.Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z),
      );
    cam.updateMatrixWorld();
    const moved = turn.clone().multiply(cam.matrixWorld);
    expect(write(socket, "view.affine", moved.toArray())[0]).toBe(CALLRESULT);

    cam.updateMatrixWorld();
    for (let i = 0; i < 16; i++) {
      expect(cam.matrixWorld.elements[i]).toBeCloseTo(moved.elements[i]);
    }
    // The target is on the line of sight, at the pivot's depth.
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion);
    const target = viewer.rendered.controls.getTarget();
    const toTarget = target.clone().sub(cam.position);
    expect(toTarget.clone().cross(forward).length()).toBeCloseTo(0);
    expect(toTarget.dot(forward)).toBeCloseTo(
      pivot.clone().sub(cam.position).dot(forward),
    );

    expect(update).not.toHaveBeenCalled();
    write(socket, "transaction", 0);
    write(socket, "transaction", 0);
    await frame();
    expect(update).toHaveBeenCalledTimes(1);
  });

  // Answered at once, a slow frame would let the driver run several cycles
  // while it waits, and the frames would show uneven steps of motion.
  test("a commit is answered once its frame is drawn", async () => {
    const { viewer, socket } = await connect();
    const drawn = [];
    vi.spyOn(viewer, "update").mockImplementation(() =>
      drawn.push(socket.sent.length),
    );
    expect(write(socket, "transaction", 0)).toBeUndefined();
    expect(write(socket, "transaction", 0)).toBeUndefined();
    const answersBefore = socket.sent.length;
    await frame();
    expect(drawn).toEqual([answersBefore]);
    const answers = socket.sent.slice(answersBefore);
    expect(answers.map((m) => m[0])).toEqual([CALLRESULT, CALLRESULT]);
    expect(answers.map((m) => m[1])).toEqual([
      `driver.${callCount - 1}`,
      `driver.${callCount}`,
    ]);
  });

  test("view.extents zooms the orthographic camera", async () => {
    const { viewer, socket } = await connect();
    const cam = viewer.rendered.camera.getCamera();
    const zoom = cam.zoom;
    const [l, b, f, r, t, n] = read(socket, "view.extents")[2];
    write(socket, "view.extents", [l / 2, b / 2, f, r / 2, t / 2, n]);
    expect(cam.zoom).toBeCloseTo(2 * zoom);
    expect(viewer.rendered.camera.getZoom()).toBeCloseTo(2 * zoom);
  });

  test("a malformed write is an error, not a broken camera", async () => {
    const { viewer, socket } = await connect();
    const position = viewer.rendered.camera.getPosition().clone();
    expect(write(socket, "view.affine", [1, 2, 3])[0]).toBe(CALLERROR);
    expect(viewer.rendered.camera.getPosition()).toEqual(position);
  });
});

describe("gestures", () => {
  // Hover picking re-renders the id buffer and reads it back from the GPU on
  // every frame the camera moved; a drag skips it, and a gesture has to as well.
  test("pause hover picking, as a drag does, and pick once at their end", async () => {
    const { viewer, socket } = await connect();
    const hover = vi.spyOn(viewer.pickingController, "handleIdHover");
    write(socket, "motion", true);
    write(socket, "transaction", 0);
    await frame();
    write(socket, "transaction", 0);
    await frame();
    expect(hover).not.toHaveBeenCalled();
    write(socket, "motion", false);
    await frame();
    expect(hover).toHaveBeenCalledTimes(1);
  });

  test.each([
    ["the driver goes away", (viewer, socket) => socket.close()],
    ["the SpaceMouse is turned off", (viewer) => viewer.setSpaceMouse(false)],
  ])("end when %s mid-gesture", async (_, stop) => {
    const { viewer, socket } = await connect();
    write(socket, "motion", true);
    stop(viewer, socket);
    expect(viewer.rendered.controls.isInteracting()).toBe(false);
  });
});
