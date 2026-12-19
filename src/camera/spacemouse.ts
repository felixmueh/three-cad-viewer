/**
 * SpaceMouse navigation through 3Dconnexion's navlib web protocol.
 *
 * 3Dconnexion's browser client (3dconnexion.min.js, which Onshape uses) speaks
 * WAMP v1 over a TLS websocket to a local driver: 3DxWare's nl-proxy, or on
 * Linux spacenav-ws (https://github.com/RmStorm/spacenav-ws) on top of
 * spacenavd. The driver does the navigation: for every device sample it reads
 * the view from the client (`self:read` of `view.affine`, `view.extents`,
 * `pivot.position`, ...), computes the new camera, writes it back
 * (`self:update`) and commits it by setting `transaction` to 0. The client only
 * answers those calls from its camera and renders once per committed update.
 * It answers the commit once that frame is drawn, as 3Dconnexion's own clients
 * do by rendering inside the commit, so the driver runs one cycle per frame.
 *
 * The view as the driver sees it:
 * - `view.affine`: the camera-to-world matrix, 16 numbers in column-major
 *   order, columns right, up, backward and eye. That is three.js's
 *   `camera.matrixWorld.elements`.
 * - `view.extents`: the orthographic view box in camera coordinates,
 *   `[left, bottom, -far, right, top, -near]`. Orthographic zoom scales it.
 * - `view.frustum`: the perspective frustum at the near plane,
 *   `[left, right, bottom, top, near, far]`. Perspective zoom moves the eye.
 * - `pivot.position`: the world point that rotations turn around.
 */

import * as THREE from "three";
import type { Camera } from "./camera.js";
import type { Controls } from "./controls.js";
import { logger } from "../utils/logger.js";

/** What the SpaceMouse client needs from the viewer. */
interface SpaceMouseHost {
  /** The camera and controls of the shown model, `null` while none is shown. */
  getView(): { camera: Camera; controls: Controls } | null;
  /** The box around the visible objects, `null` when nothing is visible. */
  getVisibleBox(): THREE.Box3 | null;
  /** The model point under the centre of the canvas, `null` over background. */
  pickCenter(): THREE.Vector3 | null;
  /** Draw a frame after the camera has moved. */
  render(): void;
}

interface SpaceMouseOptions {
  /** The driver's websocket, 3DxWare's and spacenav-ws's default if not given. */
  url?: string;
  /**
   * The application name the driver sees. spacenav-ws only drives the clients
   * it knows: Onshape and 3Dconnexion's three.js sample. The viewer answers the
   * protocol as that sample does, so it introduces itself as the sample.
   */
  name?: string;
}

const DEFAULT_URL = "wss://127.51.68.120:8181/";
const DEFAULT_NAME = "WebThreeJS Sample";
/** The 3dconnexion.min.js version whose protocol this client speaks. */
const CLIENT_VERSION = "0.6.0";

// WAMP v1 message types
const WELCOME = 0;
const PREFIX = 1;
const CALL = 2;
const CALLRESULT = 3;
const CALLERROR = 4;
const SUBSCRIBE = 5;
const EVENT = 8;

/** Reconnect back-off after the driver went away or was not running. */
const RETRY_MIN_MS = 2000;
const RETRY_MAX_MS = 60000;

const _matrix = new THREE.Matrix4();
const _position = new THREE.Vector3();
const _quaternion = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _forward = new THREE.Vector3();
const _offset = new THREE.Vector3();
const _corner = new THREE.Vector3();

type PendingCall = {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
};

function isNumbers(value: unknown, length: number): value is number[] {
  return (
    Array.isArray(value) &&
    value.length === length &&
    value.every((v) => typeof v === "number" && Number.isFinite(v))
  );
}

/** Whether `point` projects into the canvas of `camera`. */
function inView(point: THREE.Vector3, camera: THREE.Camera): boolean {
  _corner.copy(point).project(camera);
  return (
    Math.abs(_corner.x) <= 1 &&
    Math.abs(_corner.y) <= 1 &&
    Math.abs(_corner.z) <= 1
  );
}

/** Whether all of `box` projects into the canvas of `camera`. */
function boxInView(box: THREE.Box3, camera: THREE.Camera): boolean {
  for (let i = 0; i < 8; i++) {
    _offset.set(
      i & 1 ? box.max.x : box.min.x,
      i & 2 ? box.max.y : box.min.y,
      i & 4 ? box.max.z : box.min.z,
    );
    if (!inView(_offset, camera)) return false;
  }
  return true;
}

/**
 * A navlib client: connects to the local SpaceMouse driver and lets it move the
 * camera. It reconnects when the driver goes away, and tells the driver whether
 * this page has the focus, so that only the focused page moves.
 *
 * @internal - created by {@link Viewer.setSpaceMouse}
 */
class SpaceMouse {
  private _host: SpaceMouseHost;
  private _url: string;
  private _name: string;
  private _socket: WebSocket | null = null;
  private _calls = new Map<string, PendingCall>();
  private _callCount = 0;
  /** The controller topic once the handshake is done. */
  private _controller: string | null = null;
  /** The pivot of the current gesture, chosen at its first read. */
  private _pivot: THREE.Vector3 | null = null;
  private _frame: number | null = null;
  /** The driver's commits (call ids) the pending frame answers once drawn. */
  private _commits: string[] = [];
  /** The controls a gesture is moving, see {@link _setMotion}. */
  private _motionControls: Controls | null = null;
  private _retryMs = RETRY_MIN_MS;
  private _retryTimer: ReturnType<typeof setTimeout> | null = null;
  private _disposed = false;

  constructor(host: SpaceMouseHost, options: SpaceMouseOptions = {}) {
    this._host = host;
    this._url = options.url ?? DEFAULT_URL;
    this._name = options.name ?? DEFAULT_NAME;
    window.addEventListener("focus", this._onFocus);
    window.addEventListener("blur", this._onBlur);
    this._connect();
  }

  /** Whether the driver has accepted this page as a client. */
  get connected(): boolean {
    return this._controller !== null;
  }

  /** Disconnect for good. */
  dispose(): void {
    this._disposed = true;
    window.removeEventListener("focus", this._onFocus);
    window.removeEventListener("blur", this._onBlur);
    if (this._retryTimer !== null) clearTimeout(this._retryTimer);
    this._setMotion(false);
    if (this._frame !== null) cancelAnimationFrame(this._frame);
    const socket = this._socket;
    this._socket = null;
    this._controller = null;
    socket?.close();
  }

  // ---------------------------------------------------------------------------
  // Connection
  // ---------------------------------------------------------------------------

  private _connect(): void {
    this._retryTimer = null;
    const socket = new WebSocket(this._url, "wamp");
    this._socket = socket;
    socket.onmessage = (event) => {
      if (socket === this._socket) this._receive(event.data);
    };
    socket.onclose = () => this._closed(socket);
  }

  private _closed(socket: WebSocket): void {
    if (socket !== this._socket) return;
    if (this._controller !== null) logger.info("SpaceMouse disconnected");
    this._socket = null;
    this._controller = null;
    this._calls.clear();
    this._commits = [];
    this._pivot = null;
    // A driver that goes away mid-gesture never ends it.
    this._setMotion(false);
    if (this._disposed) return;
    this._retryTimer = setTimeout(() => this._connect(), this._retryMs);
    this._retryMs = Math.min(2 * this._retryMs, RETRY_MAX_MS);
  }

  private _onFocus = (): void => {
    // A driver started after the page connects now rather than after the back-off.
    if (this._socket === null && !this._disposed) {
      if (this._retryTimer !== null) clearTimeout(this._retryTimer);
      this._connect();
    }
    this._sendFocus(true);
  };

  private _onBlur = (): void => {
    this._sendFocus(false);
  };

  private _sendFocus(focus: boolean): void {
    if (this._controller === null) return;
    this._call("3dx_rpc:update", this._controller, { focus }).catch(() => {});
  }

  /** Create a mouse and a controller on the driver, and subscribe to its calls. */
  private async _handshake(): Promise<void> {
    // The CURIE prefixes 3dconnexion.min.js declares; the driver resolves the
    // procedure and topic names below with them.
    this._send([PREFIX, "3dx_rpc", "wss://127.51.68.120/3dconnexion#"]);
    this._send([PREFIX, "3dconnexion", "wss://127.51.68.120/3dconnexion"]);
    const mouse = (await this._call(
      "3dx_rpc:create",
      "3dconnexion:3dmouse",
      CLIENT_VERSION,
    )) as { connexion: string };
    const controller = (await this._call(
      "3dx_rpc:create",
      "3dconnexion:3dcontroller",
      mouse.connexion,
      { version: 0, name: this._name },
    )) as { instance: string | number };
    const topic = `3dconnexion:3dcontroller/${controller.instance}`;
    this._send([SUBSCRIBE, topic]);
    this._controller = topic;
    this._retryMs = RETRY_MIN_MS;
    logger.info(`SpaceMouse connected to ${this._url}`);
    this._sendFocus(document.hasFocus());
  }

  private _send(message: unknown[]): void {
    if (this._socket?.readyState === WebSocket.OPEN) {
      this._socket.send(JSON.stringify(message));
    }
  }

  private _call(procedure: string, ...args: unknown[]): Promise<unknown> {
    const id = `tcv.${++this._callCount}`;
    return new Promise((resolve, reject) => {
      this._calls.set(id, { resolve, reject });
      this._send([CALL, id, procedure, ...args]);
    });
  }

  private _receive(data: unknown): void {
    let message: unknown;
    try {
      message = JSON.parse(String(data));
    } catch {
      return;
    }
    if (!Array.isArray(message)) return;
    switch (message[0]) {
      case WELCOME:
        this._handshake().catch((error: unknown) => {
          logger.warn("SpaceMouse handshake failed:", error);
          this._socket?.close();
        });
        break;
      case CALLRESULT:
      case CALLERROR: {
        const call = this._calls.get(message[1]);
        this._calls.delete(message[1]);
        if (message[0] === CALLRESULT) {
          call?.resolve(message[2]);
        } else {
          call?.reject(new Error(`${message[2]}: ${message[3]}`));
        }
        break;
      }
      case EVENT:
        this._driverCall(message[2]);
        break;
    }
  }

  /** A call of the driver, which arrives as an event `[CALL, id, method, "", ...args]`. */
  private _driverCall(call: unknown): void {
    if (!Array.isArray(call) || call[0] !== CALL) return;
    const [, id, method, , property, value] = call;
    try {
      let result: unknown = null;
      if (method === "self:read") {
        result = this._read(property);
      } else if (method === "self:update") {
        this._update(property, value);
        // A commit is answered once its frame is drawn. Answered at once, the
        // driver's next cycles would run while the frame waits, and a slow
        // frame (a large assembly) would show one, two or three cycles of
        // motion each: the view stutters. Waiting makes the driver integrate
        // the time between frames, as a mouse drag does.
        if (property === "transaction" && value === 0 && this._frame !== null) {
          this._commits.push(id);
          return;
        }
      } else {
        throw new Error(`${method} unknown method`);
      }
      this._send([CALLRESULT, id, result]);
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      this._send([CALLERROR, id, `${method}#generic`, text]);
    }
  }

  // ---------------------------------------------------------------------------
  // The view, as the driver reads and writes it
  // ---------------------------------------------------------------------------

  private _read(property: string): unknown {
    const view = this._host.getView();
    if (view === null) {
      // Nothing shown: a camera that does not move. The driver gives up on the
      // missing pivot rather than on an error in the camera reads.
      if (property === "view.perspective") return false;
      if (property === "view.affine") return _matrix.identity().toArray();
      throw new Error(`${property} unavailable, nothing is shown`);
    }
    const camera = view.camera;
    switch (property) {
      case "view.affine": {
        const cam = camera.getCamera();
        cam.updateMatrixWorld();
        return cam.matrixWorld.toArray();
      }
      case "view.perspective":
        return !camera.ortho;
      case "view.extents": {
        const o = camera.oCamera;
        const z = o.zoom;
        return [
          o.left / z,
          o.bottom / z,
          -o.far,
          o.right / z,
          o.top / z,
          -o.near,
        ];
      }
      case "view.frustum": {
        const p = camera.pCamera;
        const top =
          (p.near * Math.tan(THREE.MathUtils.DEG2RAD * 0.5 * p.fov)) / p.zoom;
        const right = top * p.aspect;
        return [-right, right, -top, top, p.near, p.far];
      }
      case "view.fov":
        return THREE.MathUtils.DEG2RAD * camera.pCamera.fov;
      case "view.target":
        return view.controls.getTarget().toArray();
      case "view.rotatable":
        return true;
      case "model.extents": {
        const box = this._host.getVisibleBox();
        if (box === null) throw new Error("model.extents: nothing is visible");
        return [...box.min.toArray(), ...box.max.toArray()];
      }
      case "pivot.position":
        this._pivot ??= this._choosePivot(view.camera, view.controls);
        return this._pivot.toArray();
      case "selection.empty":
        return true;
      default:
        throw new Error(`${property} unknown property`);
    }
  }

  private _update(property: string, value: unknown): void {
    const view = this._host.getView();
    switch (property) {
      case "view.affine":
        if (view === null) return;
        if (!isNumbers(value, 16))
          throw new Error("view.affine needs 16 numbers");
        this._setAffine(view.camera, view.controls, value);
        break;
      case "view.extents":
        if (view === null) return;
        if (!isNumbers(value, 6))
          throw new Error("view.extents needs 6 numbers");
        this._setExtents(view.camera, value);
        break;
      case "pivot.position":
        // 3DxWare picks its own pivot and tells the client.
        if (isNumbers(value, 3)) this._pivot = new THREE.Vector3(...value);
        break;
      case "motion":
        // A gesture starts or ends; the next one chooses its pivot anew.
        this._pivot = null;
        this._setMotion(value === true);
        break;
      case "transaction":
        if (value === 0) this._requestRender();
        break;
      // Anything else (pivot.visible, hit.* ...) is a hint this client ignores.
    }
  }

  private _setAffine(
    camera: Camera,
    controls: Controls,
    affine: number[],
  ): void {
    const cam = camera.getCamera();
    const target = controls.getTarget();
    _forward.set(0, 0, -1).applyQuaternion(cam.quaternion);
    const targetDepth = _offset.subVectors(target, cam.position).dot(_forward);

    _matrix.fromArray(affine).decompose(_position, _quaternion, _scale);
    cam.position.copy(_position);
    cam.quaternion.copy(_quaternion).normalize();
    cam.updateMatrixWorld();

    // The controls turn the camera around their target and keep it on the line
    // of sight. Put it there again, at the depth of the pivot, the point the
    // user is looking at; at the old depth when the eye has passed the pivot.
    _forward.set(0, 0, -1).applyQuaternion(cam.quaternion);
    const near = camera.pCamera.near;
    let depth =
      this._pivot === null
        ? targetDepth
        : _offset.subVectors(this._pivot, cam.position).dot(_forward);
    if (!(depth > near)) depth = Math.max(targetDepth, near);
    controls.setTarget(
      _offset.copy(cam.position).addScaledVector(_forward, depth),
    );

    // Trackball controls without holroyd mode turn the camera's up vector with
    // it, and reset the camera to it on every update.
    const inner = controls.controls;
    if ("holroyd" in inner && !inner.holroyd) {
      cam.up.set(0, 1, 0).applyQuaternion(cam.quaternion);
    }
  }

  private _setExtents(camera: Camera, extents: number[]): void {
    if (!camera.ortho) return;
    const width = extents[3] - extents[0];
    if (!(width > 0)) return;
    const o = camera.oCamera;
    o.zoom = (o.right - o.left) / width;
    o.updateProjectionMatrix();
  }

  /**
   * The pivot of a gesture, as 3Dconnexion's drivers choose it: the centre of
   * the visible objects while all of them are in view, otherwise the model
   * point at the centre of the view, otherwise the centre of the visible
   * objects if that is on screen, and as the last resort the controls' target.
   */
  private _choosePivot(camera: Camera, controls: Controls): THREE.Vector3 {
    const cam = camera.getCamera();
    cam.updateMatrixWorld();
    const box = this._host.getVisibleBox();
    const center = box?.getCenter(new THREE.Vector3()) ?? null;
    if (box !== null && boxInView(box, cam)) return center!;
    const hit = this._host.pickCenter();
    if (hit !== null) return hit;
    if (center !== null && inView(center, cam)) return center;
    return controls.getTarget().clone();
  }

  /**
   * Tell the controls whether a gesture is moving the camera, so the viewer
   * treats it like a drag and pauses hover picking. Without that, every frame
   * of a gesture re-renders the id buffer and stalls on reading it back, with
   * the cursor anywhere over the canvas, and more so over the model.
   */
  private _setMotion(active: boolean): void {
    if (this._motionControls !== null) {
      this._motionControls.setDeviceMotion(false);
      this._motionControls = null;
      // The hover highlight is the one from before the gesture; one frame
      // picks what the cursor rests on now, as the next mouse move would.
      this._requestRender();
    }
    if (!active) return;
    const view = this._host.getView();
    if (view === null) return;
    view.controls.setDeviceMotion(true);
    this._motionControls = view.controls;
  }

  /**
   * Render once per frame, however many updates the driver commits, and answer
   * the commits after it (also when the render throws, or the driver hangs).
   */
  private _requestRender(): void {
    if (this._frame !== null) return;
    this._frame = requestAnimationFrame(() => {
      this._frame = null;
      const commits = this._commits;
      this._commits = [];
      try {
        this._host.render();
      } finally {
        for (const id of commits) this._send([CALLRESULT, id, null]);
      }
    });
  }
}

export { SpaceMouse };
export type { SpaceMouseHost, SpaceMouseOptions };
