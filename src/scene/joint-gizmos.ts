import * as THREE from "three";
import { JointHandle } from "../ui/joint-handle.js";
import { DRAG_THRESHOLD_PX, freezeCamera } from "../ui/viewport-handle.js";

/*
 * Dragging a host's joints in the view (`Viewer.setJointGizmos`).
 *
 * The viewer knows nothing about joint chains: the host (ocp_viewer's Joints
 * panel) hands over each joint as it is drawn now (its axis through a point,
 * its kind, value and limits, the parts it moves directly) and hears back the
 * values a drag asks for. The host then poses the model (`setGroupPoses`) and
 * hands the joints over again, so the viewer never computes a pose itself.
 *
 * While joints are set, the view is "unlocked":
 * - a click on a part a joint moves selects that joint: its parts are lit
 *   with the hover tint and its handle shows where the part was clicked (a
 *   prismatic joint the section planes' arrow along its travel, a revolute
 *   one a short arc around its axis; see ../ui/joint-handle.ts). A click on
 *   another jointed part selects that joint, one on a fixed part or the
 *   background selects none. Only the selected joint has a handle;
 * - dragging the handle, or pressing on a jointed part and moving past a few
 *   pixels, drives that joint (and selects it); the camera is frozen for the
 *   drag. Anywhere else the camera controls work as always;
 * - the usual picking (hover highlight, click to select, double-click) is off.
 */

// =============================================================================
// What the host hands over
// =============================================================================

type Vec3 = [number, number, number];

/** One joint as the host draws it now (`Viewer.setJointGizmos`). */
export interface JointGizmo {
  /** The joint's name, handed back in the callbacks and shown in the handle's label. */
  name: string;
  kind: "revolute" | "prismatic";
  /** Direction of the axis (revolute) or of travel (prismatic), as drawn now. */
  axis: Vec3;
  /** A point on the axis as drawn now; revolute joints need it, prismatic ones ignore it. */
  origin: Vec3 | null;
  /** The joint's value now: degrees (revolute) or model units (prismatic). */
  value: number;
  /** Lowest and highest value; drags are clamped to them. */
  limits: [number, number];
  /**
   * The tree paths (leaf or group) of the parts this joint moves directly, not
   * through a child joint: grabbing one of them drives this joint, and they
   * are lit while it is selected.
   */
  parts: string[];
  /** Whether the joint has a handle (default true); false: only its parts can be dragged (e.g. a geared follower). */
  handle?: boolean;
  /**
   * The joint a click on this joint's parts selects (default: this one): a
   * follower names its leader, whose handle then shows. A drag on the parts
   * still drives this joint.
   */
  leader?: string;
  /**
   * A prismatic joint's prismatic parent to drag together with it: pressing
   * on this joint's parts and dragging moves both, the grabbed point
   * following the mouse in the plane of the two axes. Its handle still
   * drives this joint alone.
   */
  dragWith?: string;
  /**
   * An ancestor joint that a press on this joint's parts drives and selects
   * instead of this one (e.g. a motor's flip, dragged as the slides that
   * carry it). This joint is then moved by its handle, from the host.
   */
  dragAs?: string;
}

/** What the viewer tells the host. */
export interface JointGizmoCallbacks {
  /** A drag of `name` starts (its handle or one of its parts was dragged past a few pixels). */
  onDragStart?: (name: string) => void;
  /** The drag asks for `value` (clamped to the limits): pose the model and set the joints again. */
  onDrag: (name: string, value: number) => void;
  /**
   * The drag ended: released, or `cancelled` by Escape, in which case
   * `onDrag` has just asked for the value from before the drag.
   */
  onDragEnd?: (name: string, cancelled: boolean) => void;
  /** The selected joint changed (a click in the view, `selectJointGizmo`, or the joint went away); null: none. */
  onSelect?: (name: string | null) => void;
}

/** Where a joint is on screen, for hosts and tests (`Viewer.jointGizmoHandles`). */
export interface JointGizmoHandle {
  name: string;
  /** Whether this joint is the selected one. */
  selected: boolean;
  /** Client (page) coordinates of a point on the joint's handle to press; null unless it is selected and shown. */
  handle: [number, number] | null;
  /** Client coordinates of the middle of the joint's parts; null without parts. */
  anchor: [number, number] | null;
}

// =============================================================================
// Shape: a joint's axis, placed for a handle or a drag
// =============================================================================

/**
 * The parts of one joint as drawn now: the middle of their boxes and the
 * boxes' corners, all rigid with the parts (each part's box in its own frame,
 * carried into the world by its transform).
 */
export interface JointExtent {
  anchor: THREE.Vector3;
  corners: THREE.Vector3[];
}

/** A joint's axis placed at a point of interest (the handle's anchor, or a grab). */
export interface JointShape {
  name: string;
  kind: "revolute" | "prismatic";
  /** Unit axis. */
  axis: THREE.Vector3;
  /** Revolute: the point of the axis level with the anchor. Prismatic: the anchor. */
  center: THREE.Vector3;
  /** Unit vector perpendicular to the axis: from the axis toward the anchor (revolute). */
  zero: THREE.Vector3;
  value: number;
  limits: [number, number];
}

/** Any unit vector perpendicular to the unit vector `axis`. */
function perpendicular(axis: THREE.Vector3): THREE.Vector3 {
  const helper =
    Math.abs(axis.x) < 0.9
      ? new THREE.Vector3(1, 0, 0)
      : new THREE.Vector3(0, 1, 0);
  return helper.cross(axis).normalize();
}

/** `v` without its component along the unit vector `axis`. */
function flatten(v: THREE.Vector3, axis: THREE.Vector3): THREE.Vector3 {
  return v.clone().addScaledVector(axis, -v.dot(axis));
}

/**
 * `gizmo`'s axis placed at the world point `anchor` (where its part was
 * clicked or grabbed): a revolute joint's centre is the point of its axis
 * level with the anchor, its zero the direction from there to the anchor; a
 * prismatic joint's centre is the anchor itself.
 */
export function jointShape(
  gizmo: JointGizmo,
  anchor: THREE.Vector3,
): JointShape {
  const axis = new THREE.Vector3(...gizmo.axis);
  if (axis.lengthSq() === 0) axis.set(0, 0, 1);
  axis.normalize();
  const base = {
    name: gizmo.name,
    kind: gizmo.kind,
    axis,
    value: gizmo.value,
    limits: gizmo.limits,
  };
  if (gizmo.kind === "prismatic" || gizmo.origin === null) {
    return { ...base, center: anchor.clone(), zero: perpendicular(axis) };
  }
  const origin = new THREE.Vector3(...gizmo.origin);
  const center = origin
    .clone()
    .addScaledVector(axis, anchor.clone().sub(origin).dot(axis));
  const toward = flatten(anchor.clone().sub(center), axis);
  const zero =
    toward.lengthSq() > 1e-18 ? toward.normalize() : perpendicular(axis);
  return { ...base, center, zero };
}

// =============================================================================
// Screen helpers
// =============================================================================

/** Canvas size in CSS pixels, for projecting to and from the screen. */
export interface ScreenSize {
  width: number;
  height: number;
}

/** A world point on the canvas (CSS px from its top left); null behind the camera. */
export function toScreen(
  point: THREE.Vector3,
  camera: THREE.Camera,
  size: ScreenSize,
): THREE.Vector2 | null {
  const ndc = point.clone().project(camera);
  if (!(ndc.z >= -1 && ndc.z <= 1)) return null;
  return new THREE.Vector2(
    ((ndc.x + 1) / 2) * size.width,
    ((1 - ndc.y) / 2) * size.height,
  );
}

/** The camera ray through a canvas point. */
export function rayAt(
  x: number,
  y: number,
  camera: THREE.Camera,
  size: ScreenSize,
): THREE.Ray {
  const raycaster = new THREE.Raycaster();
  raycaster.setFromCamera(
    new THREE.Vector2((x / size.width) * 2 - 1, 1 - (y / size.height) * 2),
    camera,
  );
  return raycaster.ray;
}

// =============================================================================
// Drag: from the mouse to a joint value
// =============================================================================

/**
 * A drag in progress. The joint's shape is frozen at the start: a joint's own
 * motion does not move its axis, and nothing else moves during the drag.
 *
 * **Revolute**, two ways:
 * - *on the plane* through the grab point normal to the axis: the value is
 *   the angle the mouse point on that plane sweeps around the axis, counted
 *   on past ±180° (unwrapped), so a drag can go round several times and come
 *   back. Exact: the grabbed point stays under the mouse.
 * - *on screen*, when that plane is seen nearly edge-on (the axis lies
 *   across the view, within ~15° of the screen plane) or the grab point is
 *   on the axis (a few pixels from it on screen): the mouse's motion along
 *   the screen direction the grabbed point would move in, divided by how
 *   many pixels it moves per radian (at least 20, so a grab near the axis
 *   is not wild).
 *
 * The ticket said "fall back to screen-space when the axis points at the
 * camera"; but then the plane faces the camera, the best case, and the edge-on
 * plane is the degenerate one, so that is when this falls back.
 *
 * **Prismatic**: the point of the axis line through the grab point nearest
 * the mouse ray; on screen (pixels along the axis's screen direction) when
 * the axis points within ~14° of the view direction.
 */
export interface JointDrag {
  shape: JointShape;
  startValue: number;
  mode: "plane" | "screen";
  grab: THREE.Vector3;
  start: THREE.Vector2;
  /** Plane mode: the angle (rad) or offset at the start, and the unwrapped angle so far. */
  startMeasure: number;
  lastAngle: number;
  turned: number;
  /** Screen mode: canvas pixels the grab point moves per radian (revolute) or per unit (prismatic). */
  perUnit: THREE.Vector2;
}

const EDGE_ON = 0.25; // |axis · ray| below this: the plane is nearly edge-on (~15°)
const ALONG_VIEW = 0.06; // 1 − (axis · ray)² below this: the axis is nearly along the view (~14°)
const MIN_PX_PER_RADIAN = 20;

function wrapAngle(angle: number): number {
  return angle - 2 * Math.PI * Math.round(angle / (2 * Math.PI));
}

/** The angle (rad) of `point` around the axis, from the shape's zero direction. */
function angleAround(shape: JointShape, point: THREE.Vector3): number {
  const radial = flatten(point.clone().sub(shape.center), shape.axis);
  const side = shape.axis.clone().cross(shape.zero);
  return Math.atan2(radial.dot(side), radial.dot(shape.zero));
}

/** The mouse ray's point on the plane through `grab` normal to the axis; null when parallel. */
function onPlane(drag: JointDrag, ray: THREE.Ray): THREE.Vector3 | null {
  const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(
    drag.shape.axis,
    drag.grab,
  );
  return ray.intersectPlane(plane, new THREE.Vector3());
}

/** Offset along the axis line through `grab` of its point nearest the ray. */
function alongAxis(
  shape: JointShape,
  grab: THREE.Vector3,
  ray: THREE.Ray,
): number {
  const a = shape.axis;
  const d = ray.direction;
  const w0 = grab.clone().sub(ray.origin);
  const b = a.dot(d);
  const denominator = 1 - b * b;
  return denominator < 1e-9 ? 0 : (b * d.dot(w0) - a.dot(w0)) / denominator;
}

/**
 * Start dragging `shape`'s joint from the world point `grab`, pressed at the
 * canvas point (x, y).
 */
export function beginDrag(
  shape: JointShape,
  grab: THREE.Vector3,
  x: number,
  y: number,
  camera: THREE.Camera,
  size: ScreenSize,
): JointDrag {
  const ray = rayAt(x, y, camera, size);
  const drag: JointDrag = {
    shape,
    startValue: shape.value,
    mode: "plane",
    grab: grab.clone(),
    start: new THREE.Vector2(x, y),
    startMeasure: 0,
    lastAngle: 0,
    turned: 0,
    perUnit: new THREE.Vector2(),
  };
  const screen = toScreen(grab, camera, size);
  // How the grab point moves on screen for a unit step along `direction` (world).
  const screenStep = (
    direction: THREE.Vector3,
    step: number,
  ): THREE.Vector2 => {
    const moved = toScreen(
      grab.clone().addScaledVector(direction, step),
      camera,
      size,
    );
    if (screen === null || moved === null) return new THREE.Vector2();
    return moved.sub(screen).divideScalar(step);
  };
  // A step small enough to be linear on screen, large enough to be exact in floats.
  const small =
    1e-4 *
    Math.max(
      grab.distanceTo(
        new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld),
      ),
      1e-6,
    );

  if (shape.kind === "revolute") {
    const radial = flatten(grab.clone().sub(shape.center), shape.axis);
    // The grabbed point's motion per radian: tangent × radius.
    const tangent = shape.axis.clone().cross(radial);
    const perRadian =
      tangent.length() > 0
        ? screenStep(tangent.normalize(), small).multiplyScalar(radial.length())
        : new THREE.Vector2();
    const edgeOn = Math.abs(shape.axis.dot(ray.direction)) < EDGE_ON;
    const onAxis = perRadian.length() < 4; // px per radian: the grab is a few px from the axis on screen
    if (edgeOn || onAxis) {
      drag.mode = "screen";
      if (perRadian.length() < MIN_PX_PER_RADIAN) {
        // On the axis: turn with the motion across the axis's screen line.
        const across = shape.axis
          .clone()
          .cross(camera.getWorldDirection(new THREE.Vector3()));
        const direction =
          across.lengthSq() > 0
            ? screenStep(across.normalize(), small)
            : new THREE.Vector2(1, 0);
        if (direction.lengthSq() === 0) direction.set(1, 0);
        drag.perUnit = direction.normalize().multiplyScalar(MIN_PX_PER_RADIAN);
      } else {
        drag.perUnit = perRadian;
      }
    } else {
      const point = onPlane(drag, ray) ?? grab;
      drag.startMeasure = angleAround(shape, point);
      drag.lastAngle = drag.startMeasure;
    }
    return drag;
  }

  const b = shape.axis.dot(ray.direction);
  if (1 - b * b < ALONG_VIEW) {
    drag.mode = "screen";
    // Pixels per unit of model across the screen at the grab point.
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
    const scale = Math.max(screenStep(right, small).length(), 1e-9);
    const direction = screenStep(shape.axis, small);
    if (direction.length() < 0.3 * scale) {
      // Straight at the camera: drag up for more.
      drag.perUnit =
        direction.length() < 1e-9
          ? new THREE.Vector2(0, -0.3 * scale)
          : direction.normalize().multiplyScalar(0.3 * scale);
    } else {
      drag.perUnit = direction;
    }
  } else {
    drag.startMeasure = alongAxis(shape, grab, ray);
  }
  return drag;
}

/**
 * A drag of two prismatic joints at once ({@link JointGizmo.dragWith}): the
 * mouse ray's point on the plane through the grab point spanned by both
 * axes, its move from the start split into steps along each axis.
 */
export interface PlaneDrag {
  own: JointShape;
  partner: JointShape;
  normal: THREE.Vector3;
  grab: THREE.Vector3;
  start: THREE.Vector3;
}

function onPlaneThrough(
  normal: THREE.Vector3,
  point: THREE.Vector3,
  ray: THREE.Ray,
): THREE.Vector3 | null {
  const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, point);
  return ray.intersectPlane(plane, new THREE.Vector3());
}

/**
 * Start dragging `own` and `partner` together from `grab`; null when their
 * axes are parallel or their plane is seen nearly edge-on (then a drag of
 * `own` alone is the sensible one).
 */
export function beginPlaneDrag(
  own: JointShape,
  partner: JointShape,
  grab: THREE.Vector3,
  x: number,
  y: number,
  camera: THREE.Camera,
  size: ScreenSize,
): PlaneDrag | null {
  const normal = own.axis.clone().cross(partner.axis);
  if (normal.lengthSq() < 1e-6) return null;
  normal.normalize();
  const ray = rayAt(x, y, camera, size);
  if (Math.abs(normal.dot(ray.direction)) < EDGE_ON) return null;
  const start = onPlaneThrough(normal, grab, ray);
  if (start === null) return null;
  return { own, partner, normal, grab: grab.clone(), start };
}

/** [own value, partner value] for the mouse at the canvas point (x, y), each clamped to its limits. */
export function planeDragValues(
  drag: PlaneDrag,
  x: number,
  y: number,
  camera: THREE.Camera,
  size: ScreenSize,
): [number, number] {
  const point =
    onPlaneThrough(drag.normal, drag.grab, rayAt(x, y, camera, size)) ??
    drag.start.clone();
  const moved = point.sub(drag.start);
  const a = drag.own.axis;
  const b = drag.partner.axis;
  const ab = a.dot(b);
  const along = moved.dot(a);
  const across = moved.dot(b);
  const determinant = 1 - ab * ab;
  const ownStep = (along - ab * across) / determinant;
  const partnerStep = (across - ab * along) / determinant;
  return [
    THREE.MathUtils.clamp(drag.own.value + ownStep, ...drag.own.limits),
    THREE.MathUtils.clamp(
      drag.partner.value + partnerStep,
      ...drag.partner.limits,
    ),
  ];
}

/** The joint value for the mouse at the canvas point (x, y), clamped to the limits. */
export function dragValue(
  drag: JointDrag,
  x: number,
  y: number,
  camera: THREE.Camera,
  size: ScreenSize,
): number {
  const { shape } = drag;
  const [lo, hi] = shape.limits;
  let change: number;
  if (drag.mode === "screen") {
    const moved = new THREE.Vector2(x, y).sub(drag.start);
    const perUnit = drag.perUnit;
    const units =
      perUnit.lengthSq() === 0 ? 0 : moved.dot(perUnit) / perUnit.lengthSq();
    change =
      shape.kind === "revolute" ? THREE.MathUtils.radToDeg(units) : units;
  } else if (shape.kind === "revolute") {
    const point = onPlane(drag, rayAt(x, y, camera, size));
    if (point !== null) {
      const angle = angleAround(shape, point);
      drag.turned += wrapAngle(angle - drag.lastAngle);
      drag.lastAngle = angle;
    }
    change = THREE.MathUtils.radToDeg(drag.turned);
  } else {
    change =
      alongAxis(shape, drag.grab, rayAt(x, y, camera, size)) -
      drag.startMeasure;
  }
  return THREE.MathUtils.clamp(drag.startValue + change, lo, hi);
}

// =============================================================================
// The controller: selection, the handle, pointer and keys
// =============================================================================

/** What {@link JointGizmoController} needs from the viewer. */
export interface JointGizmoHost {
  readonly canvas: HTMLCanvasElement;
  camera(): THREE.Camera;
  /** The parts at `paths` as drawn now; null when none is in the model. */
  extentOf(paths: string[]): JointExtent | null;
  /** The world matrix of the first part at `paths` (it moves with the joint); null when none. */
  frameOf(paths: string[]): THREE.Matrix4 | null;
  /** Light the parts at `paths` (the selected joint's), or none. */
  highlightParts(paths: string[] | null): void;
  /** The visible part (leaf path) under a client point, and the point on it if the GPU says. */
  pickPart(
    clientX: number,
    clientY: number,
  ): { path: string; point: THREE.Vector3 | null } | null;
  /** Why dragging is off now (explode, the model's animation, a move loop, Studio); null when on. */
  blocked(): string | null;
  /** Turn the viewer's usual picking (hover, select, double-click) off or back on. */
  suspendPicking(flag: boolean): void;
  /** Draw a frame. */
  render(): void;
}

/** The selected joint, and where its handle stands: in the frame of its first part, so it moves with it. */
interface Selection {
  name: string;
  /** The clicked point in the part's frame; null: the middle of the joint's parts. */
  local: THREE.Vector3 | null;
}

/**
 * A left press the controller took (on the handle or a jointed part) or
 * watches (anywhere else, to deselect on a click). Below
 * {@link DRAG_THRESHOLD_PX} of travel it is a click; past it, a drag of
 * `driven`, with the camera frozen at the press.
 */
interface Press {
  pointerId: number;
  startX: number;
  startY: number;
  /** The joint a drag drives; null: a press on a fixed part or the background (a click deselects). */
  driven: string | null;
  /** What a click selects; undefined: leave the selection as it is (a press on the handle). */
  select: Selection | null | undefined;
  grab: THREE.Vector3 | null;
  camera: THREE.Camera;
  size: ScreenSize;
  drag: JointDrag | null;
  /** A drag of the driven joint together with its `dragWith` partner; null: the driven joint alone. */
  plane: PlaneDrag | null;
}

/**
 * The selection, the handle and the drag interaction while a host has set
 * joints. Listens on the canvas's parent in the capture phase, so a press it
 * takes (on a part a joint moves) never reaches the camera controls or the
 * picking; other presses pass untouched. The handle takes its own presses
 * (it lies over the canvas). During a press it follows the pointer on
 * `window` (also outside the canvas) and takes Escape.
 */
export class JointGizmoController {
  private readonly host: JointGizmoHost;
  private gizmos: JointGizmo[] = [];
  private callbacks: JointGizmoCallbacks | null = null;
  private readonly handle: JointHandle;
  private selected: Selection | null = null;
  /** The pointer is on the handle. */
  private hot = false;
  private press: Press | null = null;
  private blockedNow = false;
  private suspended = false;
  private hoverQueued = false;
  private lastPointer: { x: number; y: number; inside: boolean } = {
    x: 0,
    y: 0,
    inside: false,
  };
  private readonly listenOn: HTMLElement;

  constructor(host: JointGizmoHost) {
    this.host = host;
    this.listenOn = host.canvas.parentElement ?? host.canvas;
    this.handle = new JointHandle(this.listenOn, host.canvas, {
      pressed: (event, grab) => this.onHandlePressed(event, grab),
      hovered: (on) => {
        this.hot = on;
        this.layout();
      },
    });
    this.listenOn.addEventListener("pointerdown", this.onPointerDown, true);
    host.canvas.addEventListener("pointermove", this.onHoverMove);
    host.canvas.addEventListener("pointerleave", this.onHoverLeave);
  }

  /** Take the joints as the host draws them now; keep the callbacks unless new ones are given. */
  set(gizmos: JointGizmo[], callbacks?: JointGizmoCallbacks): void {
    this.gizmos = gizmos;
    if (callbacks !== undefined) this.callbacks = callbacks;
    if (
      this.selected !== null &&
      this.gizmoNamed(this.selected.name) === null
    ) {
      this.select(null);
    }
    this.layout();
    this.host.render();
  }

  get current(): JointGizmo[] {
    return this.gizmos;
  }

  get selectedName(): string | null {
    return this.selected?.name ?? null;
  }

  /** Select the joint `name` (its handle at the middle of its parts), or none. */
  selectJoint(name: string | null): void {
    this.select(
      name !== null && this.gizmoNamed(name) !== null
        ? { name, local: null }
        : null,
    );
  }

  /** Where each joint's handle (if selected) and the middle of its parts are, in client coordinates. */
  handles(): JointGizmoHandle[] {
    const rect = this.host.canvas.getBoundingClientRect();
    const size = { width: rect.width, height: rect.height };
    const camera = this.host.camera();
    camera.updateMatrixWorld();
    this.layout();
    const press = this.handle.pressPoint;
    return this.gizmos.map((gizmo) => {
      const extent = this.host.extentOf(gizmo.parts);
      const on = extent === null ? null : toScreen(extent.anchor, camera, size);
      const selected = gizmo.name === this.selected?.name;
      return {
        name: gizmo.name,
        selected,
        handle:
          selected && press !== null
            ? [rect.left + press.x, rect.top + press.y]
            : null,
        anchor: on === null ? null : [rect.left + on.x, rect.top + on.y],
      };
    });
  }

  /**
   * Before every frame: while dragging is blocked (explode, an animation, a
   * move loop, Studio), hide the handle and the lit parts and give picking
   * back, and the reverse when it ends; a drag under way when it starts
   * ends. Otherwise follow the camera with the handle.
   */
  beforeRender(): void {
    const blocked = this.host.blocked() !== null;
    if (blocked !== this.blockedNow) {
      this.blockedNow = blocked;
      if (blocked && this.press !== null) this.endPress(false);
      this.highlight();
    }
    this.setSuspended(!blocked);
    this.layout();
  }

  /** Remove the handle and listeners, unlight the parts and give picking back; a drag under way ends (not cancelled). */
  dispose(): void {
    if (this.press !== null) this.endPress(false);
    this.listenOn.removeEventListener("pointerdown", this.onPointerDown, true);
    this.host.canvas.removeEventListener("pointermove", this.onHoverMove);
    this.host.canvas.removeEventListener("pointerleave", this.onHoverLeave);
    this.handle.dispose();
    this.host.highlightParts(null);
    this.host.canvas.style.cursor = "";
    this.setSuspended(false);
  }

  // ---------------------------------------------------------------------------
  // Selection and the handle
  // ---------------------------------------------------------------------------

  private gizmoNamed(name: string): JointGizmo | null {
    return this.gizmos.find((gizmo) => gizmo.name === name) ?? null;
  }

  private select(selection: Selection | null): void {
    const before = this.selected?.name ?? null;
    this.selected = selection;
    this.highlight();
    this.layout();
    this.host.render();
    const after = selection?.name ?? null;
    if (after !== before) this.callbacks?.onSelect?.(after);
  }

  private highlight(): void {
    const gizmo =
      this.selected === null ? null : this.gizmoNamed(this.selected.name);
    this.host.highlightParts(
      gizmo === null || this.blockedNow ? null : gizmo.parts,
    );
  }

  /** The world point the selected joint's handle stands on now. */
  private anchorOf(gizmo: JointGizmo, selection: Selection): THREE.Vector3 {
    if (selection.local !== null) {
      const frame = this.host.frameOf(gizmo.parts);
      if (frame !== null) return selection.local.clone().applyMatrix4(frame);
    }
    const extent = this.host.extentOf(gizmo.parts);
    return (
      extent?.anchor.clone() ??
      new THREE.Vector3(...(gizmo.origin ?? [0, 0, 0]))
    );
  }

  /** Draw the selected joint's handle for the camera now, or hide it. */
  private layout(): void {
    const gizmo =
      this.selected === null ? null : this.gizmoNamed(this.selected.name);
    if (
      gizmo === null ||
      this.selected === null ||
      gizmo.handle === false ||
      this.blockedNow
    ) {
      this.handle.hide();
      return;
    }
    const shape = jointShape(gizmo, this.anchorOf(gizmo, this.selected));
    const unit = gizmo.kind === "prismatic" ? " mm" : "°";
    const value = Number(gizmo.value.toFixed(1)) || 0;
    this.handle.layout(
      shape,
      this.host.camera(),
      `${gizmo.name} ${value}${unit}`,
      this.hot || this.press?.drag != null,
    );
  }

  private setSuspended(flag: boolean): void {
    if (flag === this.suspended) return;
    this.suspended = flag;
    this.host.suspendPicking(flag);
  }

  // ---------------------------------------------------------------------------
  // What is under the pointer
  // ---------------------------------------------------------------------------

  /**
   * The joint whose parts hold the visible part at a client point (the
   * deepest: the longest of any joint's paths that is the part's path or one
   * of its groups), and the world point there. Null over a fixed part or the
   * background.
   */
  private jointAt(
    clientX: number,
    clientY: number,
  ): { gizmo: JointGizmo; point: THREE.Vector3 } | null {
    const rect = this.host.canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    if (x < 0 || y < 0 || x > rect.width || y > rect.height) return null;
    const part = this.host.pickPart(clientX, clientY);
    if (part === null) return null;
    let found: JointGizmo | null = null;
    let depth = -1;
    for (const gizmo of this.gizmos) {
      for (const path of gizmo.parts) {
        const inside = part.path === path || part.path.startsWith(`${path}/`);
        if (inside && path.length > depth) {
          found = gizmo;
          depth = path.length;
        }
      }
    }
    if (found === null) return null;
    // Without a point from the GPU: where the ray passes the parts' middle.
    let point = part.point;
    if (point === null) {
      const camera = this.host.camera();
      camera.updateMatrixWorld();
      const middle =
        this.host.extentOf(found.parts)?.anchor ??
        new THREE.Vector3(...(found.origin ?? [0, 0, 0]));
      point = rayAt(x, y, camera, rect).closestPointToPoint(
        middle,
        new THREE.Vector3(),
      );
    }
    return { gizmo: found, point };
  }

  private onHoverMove = (event: PointerEvent): void => {
    this.lastPointer = { x: event.clientX, y: event.clientY, inside: true };
    if (this.press !== null || event.buttons !== 0 || this.hoverQueued) return;
    this.hoverQueued = true;
    requestAnimationFrame(() => {
      this.hoverQueued = false;
      this.updateHover();
    });
  };

  private onHoverLeave = (): void => {
    this.lastPointer.inside = false;
    if (this.press === null) this.updateHover();
  };

  /** Over a part a joint moves, the cursor says it can be grabbed. */
  private updateHover(): void {
    if (this.press !== null) return;
    const over =
      this.lastPointer.inside &&
      !this.blockedNow &&
      this.jointAt(this.lastPointer.x, this.lastPointer.y) !== null;
    this.host.canvas.style.cursor = over ? "grab" : "";
  }

  // ---------------------------------------------------------------------------
  // Presses: click to select, drag to move
  // ---------------------------------------------------------------------------

  private onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0 || this.press !== null) return;
    if (event.ctrlKey || event.shiftKey || event.altKey || event.metaKey)
      return;
    if (event.target !== this.host.canvas) return;
    if (
      this.blockedNow ||
      this.host.blocked() !== null ||
      this.callbacks === null
    ) {
      return;
    }
    const found = this.jointAt(event.clientX, event.clientY);
    const proxy =
      found?.gizmo.dragAs === undefined
        ? null
        : this.gizmoNamed(found.gizmo.dragAs);
    const target =
      found === null || proxy === null ? found : { ...found, gizmo: proxy };
    if (target === null) {
      // Not ours: the camera controls take it. A click (no drag) here
      // deselects, so watch it without taking it.
      if (this.selected !== null) this.startPress(event, null, null, null);
      return;
    }
    // Ours: neither the controls nor the picking see this press, and no
    // mousedown follows it (which the select tools listen to).
    event.preventDefault();
    event.stopPropagation();
    // A follower's part selects its leader, whose handle is the one to use.
    const shown = this.gizmoNamed(target.gizmo.leader ?? target.gizmo.name);
    let select: Selection | null = null;
    if (shown !== null) {
      const frame =
        shown === target.gizmo ? this.host.frameOf(shown.parts) : null;
      select = {
        name: shown.name,
        local:
          frame === null
            ? null
            : target.point.clone().applyMatrix4(frame.clone().invert()),
      };
    }
    this.startPress(event, target.gizmo.name, target.point, select);
  };

  private onHandlePressed(event: PointerEvent, grab: THREE.Vector3): void {
    if (
      this.press !== null ||
      this.selected === null ||
      this.callbacks === null
    )
      return;
    if (this.blockedNow) return;
    this.startPress(event, this.selected.name, grab, undefined);
  }

  private startPress(
    event: PointerEvent,
    driven: string | null,
    grab: THREE.Vector3 | null,
    select: Selection | null | undefined,
  ): void {
    const rect = this.host.canvas.getBoundingClientRect();
    const camera = this.host.camera();
    camera.updateMatrixWorld();
    this.press = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      driven,
      select,
      grab,
      camera: freezeCamera(camera),
      size: { width: rect.width, height: rect.height },
      drag: null,
      plane: null,
    };
    this.lastPointer = { x: event.clientX, y: event.clientY, inside: true };
    window.addEventListener("pointermove", this.onPressMove, true);
    window.addEventListener("pointerup", this.onPressUp, true);
    window.addEventListener("pointercancel", this.onPressCancel, true);
    if (driven !== null)
      window.addEventListener("keydown", this.onPressKey, true);
  }

  private onPressMove = (event: PointerEvent): void => {
    const press = this.press;
    if (press === null || event.pointerId !== press.pointerId) return;
    if (press.driven === null) return; // the controls' press: only watched
    event.stopPropagation();
    this.lastPointer = { x: event.clientX, y: event.clientY, inside: true };
    const rect = this.host.canvas.getBoundingClientRect();
    if (press.drag === null) {
      const travel = Math.hypot(
        event.clientX - press.startX,
        event.clientY - press.startY,
      );
      if (travel < DRAG_THRESHOLD_PX) return;
      const gizmo = this.gizmoNamed(press.driven);
      if (gizmo === null || press.grab === null) return this.endPress(false);
      // The drag starts where the press was, so nothing jumps by the threshold.
      press.drag = beginDrag(
        jointShape(gizmo, press.grab),
        press.grab,
        press.startX - rect.left,
        press.startY - rect.top,
        press.camera,
        press.size,
      );
      const partner =
        gizmo.dragWith === undefined ? null : this.gizmoNamed(gizmo.dragWith);
      // A press on a part (not the handle) drags the partner too.
      if (
        partner !== null &&
        press.select !== undefined &&
        gizmo.kind === "prismatic" &&
        partner.kind === "prismatic"
      ) {
        press.plane = beginPlaneDrag(
          jointShape(gizmo, press.grab),
          jointShape(partner, press.grab),
          press.grab,
          press.startX - rect.left,
          press.startY - rect.top,
          press.camera,
          press.size,
        );
      }
      if (press.select !== undefined) this.select(press.select);
      this.host.canvas.style.cursor = "grabbing";
      this.callbacks?.onDragStart?.(press.driven);
    }
    if (press.plane !== null) {
      const [own, partner] = planeDragValues(
        press.plane,
        event.clientX - rect.left,
        event.clientY - rect.top,
        press.camera,
        press.size,
      );
      this.callbacks?.onDrag(press.plane.partner.name, partner);
      this.callbacks?.onDrag(press.driven, own);
      this.layout();
      return;
    }
    const value = dragValue(
      press.drag,
      event.clientX - rect.left,
      event.clientY - rect.top,
      press.camera,
      press.size,
    );
    this.callbacks?.onDrag(press.driven, value);
    this.layout();
  };

  private onPressUp = (event: PointerEvent): void => {
    const press = this.press;
    if (press === null || event.pointerId !== press.pointerId) return;
    const travel = Math.hypot(
      event.clientX - press.startX,
      event.clientY - press.startY,
    );
    if (press.driven !== null) event.stopPropagation();
    if (press.drag === null && travel < DRAG_THRESHOLD_PX) {
      // A click: select what was clicked (nothing, off the joints).
      if (press.select !== undefined) this.select(press.select);
    }
    this.endPress(false);
  };

  private onPressCancel = (event: PointerEvent): void => {
    if (this.press !== null && event.pointerId === this.press.pointerId) {
      this.endPress(false);
    }
  };

  private onPressKey = (event: KeyboardEvent): void => {
    if (event.key !== "Escape" || this.press?.drag == null) return;
    // Not the viewer's Escape (stop the animation, clear the selection).
    event.preventDefault();
    event.stopPropagation();
    this.endPress(true);
  };

  /** End the press; a drag under way ends, `cancelled` asking the host for the value from before it first. */
  private endPress(cancelled: boolean): void {
    const press = this.press;
    if (press === null) return;
    this.press = null;
    window.removeEventListener("pointermove", this.onPressMove, true);
    window.removeEventListener("pointerup", this.onPressUp, true);
    window.removeEventListener("pointercancel", this.onPressCancel, true);
    window.removeEventListener("keydown", this.onPressKey, true);
    if (press.drag !== null && press.driven !== null) {
      if (cancelled && press.plane !== null)
        this.callbacks?.onDrag(
          press.plane.partner.name,
          press.plane.partner.value,
        );
      if (cancelled)
        this.callbacks?.onDrag(press.driven, press.drag.startValue);
      this.callbacks?.onDragEnd?.(press.driven, cancelled);
    }
    this.updateHover();
    this.layout();
  }
}
