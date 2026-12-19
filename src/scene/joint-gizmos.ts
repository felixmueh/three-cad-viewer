import * as THREE from "three";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";

/*
 * Gizmos on a host's joints, and dragging joints in the view
 * (`Viewer.setJointGizmos`).
 *
 * The viewer knows nothing about joint chains: the host (ocp_viewer's Joints
 * panel) hands over each joint as it is drawn now (its axis through a point,
 * its kind, value and limits, the parts it moves directly) and hears back the
 * values a drag asks for. The host then poses the model (`setGroupPoses`) and
 * hands the gizmos over again, so the viewer never computes a pose itself.
 *
 * While gizmos are set, the view is "unlocked":
 * - a revolute joint shows a ring around its axis, with its limits as an arc
 *   and a tick at its value; a prismatic joint an arrow along its travel with
 *   a cross at its value;
 * - dragging a gizmo, or a part a joint moves, drives that joint; the camera
 *   does not move then; anywhere else the camera controls work as always;
 * - the usual picking (hover highlight, click to select, double-click) is off.
 */

// =============================================================================
// What the host hands over
// =============================================================================

type Vec3 = [number, number, number];

/** One joint as the host draws it now (`Viewer.setJointGizmos`). */
export interface JointGizmo {
  /** The joint's name, handed back in the callbacks and shown in the tooltip. */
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
   * through a child joint: grabbing one of them drives this joint, and the
   * gizmo is sized and placed by them.
   */
  parts: string[];
  /** Whether to draw a gizmo (default true); false: only its parts can be dragged (e.g. a geared follower). */
  handle?: boolean;
}

/** What the viewer tells the host during a drag. */
export interface JointGizmoCallbacks {
  /** A drag of `name` starts (a gizmo or one of its parts was grabbed). */
  onDragStart?: (name: string) => void;
  /** The drag asks for `value` (clamped to the limits): pose the model and set the gizmos again. */
  onDrag: (name: string, value: number) => void;
  /**
   * The drag ended: released, or `cancelled` by Escape, in which case
   * `onDrag` has just asked for the value from before the drag.
   */
  onDragEnd?: (name: string, cancelled: boolean) => void;
}

/** Where a joint's gizmo is on screen, for hosts and tests (`Viewer.jointGizmoHandles`). */
export interface JointGizmoHandle {
  name: string;
  /** Client (page) coordinates of the gizmo's mark for the value now; null without a gizmo. */
  handle: [number, number] | null;
  /** Client coordinates of the middle of the joint's parts (their anchor); null without parts. */
  anchor: [number, number] | null;
}

// =============================================================================
// The look
// =============================================================================

// One colour for every gizmo, rare in models (magenta), and lighter on hover.
// Collisions are red, the selection and agent marks blue and yellow.
const GIZMO_COLOR = 0xc2189b;
const GIZMO_HOVER_COLOR = 0xff4fd8;
// Line widths in screen pixels: the full turn thin and faint, the range the
// joint may move in thicker, the mark at the value thickest.
const RING_PX = 1.5;
const RANGE_PX = 3;
const MARK_PX = 4;
const HOVER_EXTRA_PX = 1.5;
// Above annotations (100000) and collision lines.
const RENDER_ORDER = 100100;
// A press this close to a gizmo (screen px) grabs it.
const PICK_PX = 8;
const CIRCLE_SEGMENTS = 96;

// =============================================================================
// Shape: where each gizmo goes
// =============================================================================

/**
 * The parts of one joint as drawn now: the middle of their boxes and the
 * boxes' corners, all rigid with the parts (each part's box in its own frame,
 * carried into the world by its transform), so a gizmo built from them does
 * not wobble as the parts turn.
 */
export interface JointExtent {
  anchor: THREE.Vector3;
  corners: THREE.Vector3[];
}

/** A gizmo's geometry in world (= model) coordinates. */
export interface GizmoShape {
  name: string;
  kind: "revolute" | "prismatic";
  /** Unit axis. */
  axis: THREE.Vector3;
  /** Revolute: the ring's centre on the axis. Prismatic: the parts' anchor (the mark). */
  center: THREE.Vector3;
  /** Revolute: the ring's radius. Prismatic: the size of the arrowheads and the mark. */
  radius: number;
  /** Unit vector perpendicular to the axis: the direction of the value now on the ring. */
  zero: THREE.Vector3;
  value: number;
  limits: [number, number];
  /** Whether a gizmo is drawn and can be grabbed. */
  handle: boolean;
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
 * Where a joint's gizmo goes, from the joint as drawn and its parts.
 *
 * - Revolute: the ring's centre is the point of the axis nearest the parts'
 *   middle (it does not move as the joint turns), its radius 0.65 of the
 *   parts' reach from the axis, so the ring sits across the parts it turns
 *   and reads as theirs; kept between 6 % and 60 % of the model's radius, so
 *   a tiny part still gets a ring one can grab and a long arm no hoop around
 *   the whole model. The value now points from the centre toward the parts.
 * - Prismatic: the mark sits at the parts' middle; the travel runs along the
 *   axis from where the limits would put it.
 *
 * Without parts (none found in the model), the ring centres on `origin` with
 * the smallest size. `modelRadius` is the model's bounding-sphere radius.
 */
export function gizmoShape(
  gizmo: JointGizmo,
  extent: JointExtent | null,
  modelRadius: number,
): GizmoShape {
  const axis = new THREE.Vector3(...gizmo.axis);
  if (axis.lengthSq() === 0) axis.set(0, 0, 1);
  axis.normalize();
  const size = Math.max(modelRadius, 1e-6);
  const handle = gizmo.handle !== false;
  const base = {
    name: gizmo.name,
    kind: gizmo.kind,
    axis,
    value: gizmo.value,
    limits: gizmo.limits,
    handle,
  };

  if (gizmo.kind === "prismatic") {
    const center =
      extent?.anchor.clone() ??
      new THREE.Vector3(...(gizmo.origin ?? [0, 0, 0]));
    return { ...base, center, radius: 0.04 * size, zero: perpendicular(axis) };
  }

  const origin = new THREE.Vector3(...(gizmo.origin ?? [0, 0, 0]));
  const anchor = extent?.anchor ?? origin;
  const center = origin
    .clone()
    .addScaledVector(axis, anchor.clone().sub(origin).dot(axis));
  let reach = 0;
  for (const corner of extent?.corners ?? []) {
    reach = Math.max(reach, flatten(corner.clone().sub(center), axis).length());
  }
  const radius = Math.min(0.6 * size, Math.max(0.06 * size, 0.65 * reach));
  const toward = flatten(anchor.clone().sub(center), axis);
  const zero =
    toward.length() > 1e-6 * size ? toward.normalize() : perpendicular(axis);
  return { ...base, center, radius, zero };
}

/** The point at `degrees` from the value now on a revolute gizmo's ring of radius `radius`. */
function ringPoint(
  shape: GizmoShape,
  degrees: number,
  radius: number = shape.radius,
): THREE.Vector3 {
  // Turning `zero` about the axis by θ (right hand): zero·cos θ + (axis × zero)·sin θ.
  const theta = THREE.MathUtils.degToRad(degrees);
  const side = shape.axis.clone().cross(shape.zero);
  return shape.center
    .clone()
    .addScaledVector(shape.zero, radius * Math.cos(theta))
    .addScaledVector(side, radius * Math.sin(theta));
}

/** Line segments (6 numbers each), in three widths: the thin full turn or track, the range, the mark. */
export interface GizmoLines {
  thin: number[];
  range: number[];
  mark: number[];
}

/**
 * The lines of a gizmo. Revolute: the full turn (thin), the arc between the
 * limits (thicker; the whole turn when they span 360° or more), short caps
 * across the ring at both limits, and a longer mark across the ring at the
 * value now. Prismatic: the travel between the limits with arrowheads at
 * both ends, and a cross at the value now.
 */
export function gizmoLines(shape: GizmoShape): GizmoLines {
  const lines: GizmoLines = { thin: [], range: [], mark: [] };
  const push = (into: number[], a: THREE.Vector3, b: THREE.Vector3): void => {
    into.push(a.x, a.y, a.z, b.x, b.y, b.z);
  };
  const [lo, hi] = shape.limits;

  if (shape.kind === "revolute") {
    const arc = (into: number[], from: number, to: number): void => {
      const steps = Math.max(
        2,
        Math.ceil((Math.abs(to - from) / 360) * CIRCLE_SEGMENTS),
      );
      let previous = ringPoint(shape, from);
      for (let i = 1; i <= steps; i++) {
        const next = ringPoint(shape, from + ((to - from) * i) / steps);
        push(into, previous, next);
        previous = next;
      }
    };
    const across = (
      into: number[],
      at: number,
      inner: number,
      outer: number,
    ): void => {
      push(
        into,
        ringPoint(shape, at, shape.radius * inner),
        ringPoint(shape, at, shape.radius * outer),
      );
    };
    const full = hi - lo >= 360;
    if (full) {
      arc(lines.range, 0, 360);
    } else {
      arc(lines.thin, 0, 360);
      // The limits relative to the value now, which sits at `zero`.
      arc(lines.range, lo - shape.value, hi - shape.value);
      across(lines.range, lo - shape.value, 0.9, 1.1);
      across(lines.range, hi - shape.value, 0.9, 1.1);
    }
    across(lines.mark, 0, 0.78, 1.22);
    return lines;
  }

  // Prismatic: the travel, where the limits put the parts' middle.
  const at = (value: number): THREE.Vector3 =>
    shape.center.clone().addScaledVector(shape.axis, value - shape.value);
  const start = at(lo);
  const end = at(hi);
  push(lines.range, start, end);
  const side = shape.zero;
  const other = shape.axis.clone().cross(side);
  const size = shape.radius;
  // Arrowheads pointing out of the travel, in two planes so they read from any side.
  for (const [tip, sign] of [
    [end, 1],
    [start, -1],
  ] as const) {
    for (const across of [side, other]) {
      for (const flank of [1, -1]) {
        const back = tip
          .clone()
          .addScaledVector(shape.axis, -sign * size)
          .addScaledVector(across, flank * size * 0.5);
        push(lines.range, tip, back);
      }
    }
  }
  for (const across of [side, other]) {
    push(
      lines.mark,
      shape.center.clone().addScaledVector(across, -size * 0.8),
      shape.center.clone().addScaledVector(across, size * 0.8),
    );
  }
  return lines;
}

// =============================================================================
// Screen: grabbing a gizmo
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

/**
 * The gizmo line nearest the canvas point (x, y) within {@link PICK_PX},
 * measured on screen, and the world point there; null when none is near.
 * Lines are thin, so they are picked on screen rather than by a ray in 3D.
 * Revolute gizmos are grabbed by their ring, prismatic ones by their travel.
 */
export function pickGizmo(
  shapes: GizmoShape[],
  x: number,
  y: number,
  camera: THREE.Camera,
  size: ScreenSize,
): { shape: GizmoShape; point: THREE.Vector3 } | null {
  const cursor = new THREE.Vector2(x, y);
  let best: {
    shape: GizmoShape;
    point: THREE.Vector3;
    distance: number;
  } | null = null;
  for (const shape of shapes) {
    if (!shape.handle) continue;
    const lines = gizmoLines(shape);
    const segments = [...lines.thin, ...lines.range, ...lines.mark];
    for (let i = 0; i < segments.length; i += 6) {
      const a = new THREE.Vector3(
        segments[i],
        segments[i + 1],
        segments[i + 2],
      );
      const b = new THREE.Vector3(
        segments[i + 3],
        segments[i + 4],
        segments[i + 5],
      );
      const sa = toScreen(a, camera, size);
      const sb = toScreen(b, camera, size);
      if (sa === null || sb === null) continue;
      const along = sb.clone().sub(sa);
      const t =
        along.lengthSq() === 0
          ? 0
          : THREE.MathUtils.clamp(
              cursor.clone().sub(sa).dot(along) / along.lengthSq(),
              0,
              1,
            );
      const distance = sa.clone().addScaledVector(along, t).distanceTo(cursor);
      if (distance <= PICK_PX && (best === null || distance < best.distance)) {
        // Linear on screen is not linear in perspective, but over a segment of
        // a few pixels the difference does not matter.
        best = { shape, point: a.clone().lerp(b, t), distance };
      }
    }
  }
  return best === null ? null : { shape: best.shape, point: best.point };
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
  shape: GizmoShape;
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
function angleAround(shape: GizmoShape, point: THREE.Vector3): number {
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
  shape: GizmoShape,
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
  shape: GizmoShape,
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
  const small = Math.max(shape.radius, 1e-6) * 1e-3;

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
// The controller: drawing, hover, pointer and keys
// =============================================================================

/** What {@link JointGizmoController} needs from the viewer. */
export interface JointGizmoHost {
  readonly canvas: HTMLCanvasElement;
  camera(): THREE.Camera;
  /** The scene to draw into; null before a model. */
  scene(): THREE.Scene | null;
  /** The model's bounding-sphere radius, to size the gizmos. */
  modelRadius(): number;
  /** The parts at `paths` as drawn now; null when none is in the model. */
  extentOf(paths: string[]): JointExtent | null;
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

/**
 * The gizmos and the drag interaction while a host has set gizmos. Listens on
 * the canvas's parent in the capture phase, so a press it takes (on a gizmo or
 * a part a joint moves) never reaches the camera controls or the picking;
 * other presses pass untouched. During a drag it follows the pointer on
 * `window` (also outside the canvas) and takes Escape.
 */
export class JointGizmoController {
  private readonly host: JointGizmoHost;
  private gizmos: JointGizmo[] = [];
  private shapes: GizmoShape[] = [];
  private callbacks: JointGizmoCallbacks | null = null;
  private readonly group = new THREE.Group();
  /** The joint whose gizmo is highlighted: hovered (gizmo or part) or dragged. */
  private hovered: string | null = null;
  private drag: { joint: JointDrag; pointerId: number } | null = null;
  private readonly tooltip: HTMLDivElement;
  private hoverQueued = false;
  private lastPointer: { x: number; y: number; inside: boolean } = {
    x: 0,
    y: 0,
    inside: false,
  };
  private suspended = false;
  private readonly listenOn: HTMLElement;

  constructor(host: JointGizmoHost) {
    this.host = host;
    this.group.name = "jointGizmos";
    this.listenOn = host.canvas.parentElement ?? host.canvas;
    this.tooltip = document.createElement("div");
    this.tooltip.className = "tcv_joint_tooltip";
    Object.assign(this.tooltip.style, {
      position: "absolute",
      display: "none",
      pointerEvents: "none",
      zIndex: "30",
      padding: "2px 6px",
      borderRadius: "4px",
      background: "rgba(30, 30, 30, 0.85)",
      color: "#fff",
      font: "12px system-ui, sans-serif",
      whiteSpace: "nowrap",
    });
    this.listenOn.appendChild(this.tooltip);
    this.listenOn.addEventListener("pointerdown", this.onPointerDown, true);
    host.canvas.addEventListener("pointermove", this.onHoverMove);
    host.canvas.addEventListener("pointerleave", this.onHoverLeave);
  }

  /** Take the gizmos as the host draws them now; keep the callbacks unless new ones are given. */
  set(gizmos: JointGizmo[], callbacks?: JointGizmoCallbacks): void {
    this.gizmos = gizmos;
    if (callbacks !== undefined) this.callbacks = callbacks;
    this.rebuild();
    if (this.drag !== null) this.showTooltip(this.drag.joint.shape.name);
    this.host.render();
  }

  get current(): JointGizmo[] {
    return this.gizmos;
  }

  /** Where each gizmo's value mark and the middle of its parts are, in client coordinates. */
  handles(): JointGizmoHandle[] {
    const rect = this.host.canvas.getBoundingClientRect();
    const size = { width: rect.width, height: rect.height };
    const camera = this.host.camera();
    camera.updateMatrixWorld();
    const client = (point: THREE.Vector3): [number, number] | null => {
      const on = toScreen(point, camera, size);
      return on === null ? null : [rect.left + on.x, rect.top + on.y];
    };
    return this.shapes.map((shape, i) => {
      const extent = this.host.extentOf(this.gizmos[i].parts);
      const mark =
        shape.kind === "revolute" ? ringPoint(shape, 0) : shape.center;
      return {
        name: shape.name,
        handle: shape.handle ? client(mark) : null,
        anchor: extent === null ? null : client(extent.anchor),
      };
    });
  }

  /**
   * Before every frame: hide the gizmos and give picking back while dragging
   * is blocked (explode, an animation, a move loop, Studio), and the reverse
   * when it ends. A drag under way when it starts ends.
   */
  beforeRender(): void {
    const blocked = this.host.blocked() !== null;
    this.group.visible = !blocked;
    if (blocked && this.drag !== null) this.endDrag(false);
    if (blocked) this.hideTooltip();
    this.setSuspended(!blocked);
    const scene = this.host.scene();
    if (scene !== null && this.group.parent !== scene) scene.add(this.group);
  }

  /** Remove the gizmos and listeners and give picking back; a drag under way ends (not cancelled). */
  dispose(): void {
    if (this.drag !== null) this.endDrag(false);
    this.listenOn.removeEventListener("pointerdown", this.onPointerDown, true);
    this.host.canvas.removeEventListener("pointermove", this.onHoverMove);
    this.host.canvas.removeEventListener("pointerleave", this.onHoverLeave);
    this.clearLines();
    this.group.removeFromParent();
    this.tooltip.remove();
    this.host.canvas.style.cursor = "";
    this.setSuspended(false);
  }

  // ---------------------------------------------------------------------------
  // Drawing
  // ---------------------------------------------------------------------------

  private rebuild(): void {
    this.clearLines();
    const radius = this.host.modelRadius();
    this.shapes = this.gizmos.map((gizmo) =>
      gizmoShape(gizmo, this.host.extentOf(gizmo.parts), radius),
    );
    for (const shape of this.shapes) {
      if (!shape.handle) continue;
      const lit = shape.name === this.hovered;
      const lines = gizmoLines(shape);
      const extra = lit ? HOVER_EXTRA_PX : 0;
      const color = lit ? GIZMO_HOVER_COLOR : GIZMO_COLOR;
      for (const [segments, width, opacity] of [
        [lines.thin, RING_PX, 0.4],
        [lines.range, RANGE_PX, 0.9],
        [lines.mark, MARK_PX, 1],
      ] as const) {
        if (segments.length === 0) continue;
        const geometry = new LineSegmentsGeometry();
        geometry.setPositions(new Float32Array(segments));
        // Drawn over the model: a ring passes through the parts it turns,
        // and a gizmo half hidden in them is hard to grab.
        const line = new LineSegments2(
          geometry,
          new LineMaterial({
            color,
            linewidth: width + extra,
            transparent: true,
            // Hovered, brighter, but the range still stands out from the full turn.
            opacity: lit ? Math.min(1, opacity + 0.25) : opacity,
            depthTest: false,
            depthWrite: false,
          }),
        );
        line.name = `jointGizmo:${shape.name}`;
        line.renderOrder = RENDER_ORDER;
        line.frustumCulled = false;
        this.group.add(line);
      }
    }
    const scene = this.host.scene();
    if (scene !== null && this.group.parent !== scene) scene.add(this.group);
  }

  private clearLines(): void {
    for (const child of [...this.group.children]) {
      const line = child as LineSegments2;
      line.geometry.dispose();
      (line.material as THREE.Material).dispose();
      child.removeFromParent();
    }
  }

  private setHovered(name: string | null): void {
    if (name === this.hovered) return;
    this.hovered = name;
    this.rebuild();
    this.host.render();
  }

  private setSuspended(flag: boolean): void {
    if (flag === this.suspended) return;
    this.suspended = flag;
    this.host.suspendPicking(flag);
  }

  private showTooltip(name: string): void {
    const gizmo = this.gizmos.find((entry) => entry.name === name);
    if (gizmo === undefined) return this.hideTooltip();
    const unit = gizmo.kind === "prismatic" ? " mm" : "°";
    const value = Number(gizmo.value.toFixed(1)) || 0;
    this.tooltip.textContent = `${gizmo.name} ${value}${unit}`;
    const rect = this.host.canvas.getBoundingClientRect();
    const parent = this.listenOn.getBoundingClientRect();
    this.tooltip.style.left = `${this.lastPointer.x - parent.left + 14}px`;
    this.tooltip.style.top = `${this.lastPointer.y - parent.top + 16}px`;
    this.tooltip.style.display = rect.width > 0 ? "block" : "none";
  }

  private hideTooltip(): void {
    this.tooltip.style.display = "none";
  }

  // ---------------------------------------------------------------------------
  // What is under the pointer
  // ---------------------------------------------------------------------------

  /**
   * The joint a press at a client point would drive, and the grabbed world
   * point: a gizmo first (it is drawn over the parts), else the deepest
   * joint whose parts contain the visible part there (the longest path of
   * any joint's parts that is the part's path or one of its groups). Null
   * over a fixed part or the background.
   */
  private targetAt(
    clientX: number,
    clientY: number,
  ): { shape: GizmoShape; point: THREE.Vector3 } | null {
    const rect = this.host.canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    if (x < 0 || y < 0 || x > rect.width || y > rect.height) return null;
    const size = { width: rect.width, height: rect.height };
    const camera = this.host.camera();
    camera.updateMatrixWorld();
    const onGizmo = pickGizmo(this.shapes, x, y, camera, size);
    if (onGizmo !== null) return onGizmo;

    const part = this.host.pickPart(clientX, clientY);
    if (part === null) return null;
    let found: { index: number; depth: number } | null = null;
    this.gizmos.forEach((gizmo, index) => {
      for (const path of gizmo.parts) {
        const inside = part.path === path || part.path.startsWith(`${path}/`);
        if (inside && (found === null || path.length > found.depth)) {
          found = { index, depth: path.length };
        }
      }
    });
    if (found === null) return null;
    const shape = this.shapes[(found as { index: number }).index];
    // Without a point from the GPU: where the ray passes the parts' middle.
    let point = part.point;
    if (point === null) {
      const extent = this.host.extentOf(
        this.gizmos[(found as { index: number }).index].parts,
      );
      const middle = extent?.anchor ?? shape.center;
      const ray = rayAt(x, y, camera, size);
      point = ray.closestPointToPoint(middle, new THREE.Vector3());
    }
    return { shape, point };
  }

  private onHoverMove = (event: PointerEvent): void => {
    this.lastPointer = { x: event.clientX, y: event.clientY, inside: true };
    if (this.drag !== null || event.buttons !== 0 || this.hoverQueued) return;
    this.hoverQueued = true;
    requestAnimationFrame(() => {
      this.hoverQueued = false;
      this.updateHover();
    });
  };

  private onHoverLeave = (): void => {
    this.lastPointer.inside = false;
    if (this.drag !== null) return;
    this.updateHover();
  };

  private updateHover(): void {
    if (this.drag !== null) return;
    const target =
      this.lastPointer.inside && this.host.blocked() === null
        ? this.targetAt(this.lastPointer.x, this.lastPointer.y)
        : null;
    this.host.canvas.style.cursor = target === null ? "" : "grab";
    if (target === null) this.hideTooltip();
    else this.showTooltip(target.shape.name);
    this.setHovered(target?.shape.name ?? null);
  }

  // ---------------------------------------------------------------------------
  // Dragging
  // ---------------------------------------------------------------------------

  private onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0 || this.drag !== null) return;
    if (event.target !== this.host.canvas) return;
    if (this.host.blocked() !== null || this.callbacks === null) return;
    const target = this.targetAt(event.clientX, event.clientY);
    if (target === null) return; // the camera controls take it
    // Ours: neither the controls nor the picking see this press, and no
    // mousedown follows it (which the select tools listen to).
    event.preventDefault();
    event.stopPropagation();
    const rect = this.host.canvas.getBoundingClientRect();
    this.lastPointer = { x: event.clientX, y: event.clientY, inside: true };
    this.drag = {
      joint: beginDrag(
        target.shape,
        target.point,
        event.clientX - rect.left,
        event.clientY - rect.top,
        this.host.camera(),
        { width: rect.width, height: rect.height },
      ),
      pointerId: event.pointerId,
    };
    window.addEventListener("pointermove", this.onDragMove, true);
    window.addEventListener("pointerup", this.onDragUp, true);
    window.addEventListener("pointercancel", this.onDragUp, true);
    window.addEventListener("keydown", this.onDragKey, true);
    this.host.canvas.style.cursor = "grabbing";
    this.setHovered(target.shape.name);
    this.showTooltip(target.shape.name);
    this.callbacks.onDragStart?.(target.shape.name);
  };

  private onDragMove = (event: PointerEvent): void => {
    const drag = this.drag;
    if (drag === null || event.pointerId !== drag.pointerId) return;
    event.stopPropagation();
    this.lastPointer = { x: event.clientX, y: event.clientY, inside: true };
    const rect = this.host.canvas.getBoundingClientRect();
    const camera = this.host.camera();
    camera.updateMatrixWorld();
    const value = dragValue(
      drag.joint,
      event.clientX - rect.left,
      event.clientY - rect.top,
      camera,
      { width: rect.width, height: rect.height },
    );
    this.callbacks?.onDrag(drag.joint.shape.name, value);
    this.showTooltip(drag.joint.shape.name);
  };

  private onDragUp = (event: PointerEvent): void => {
    if (this.drag === null || event.pointerId !== this.drag.pointerId) return;
    event.stopPropagation();
    this.endDrag(false);
  };

  private onDragKey = (event: KeyboardEvent): void => {
    if (event.key !== "Escape" || this.drag === null) return;
    // Not the viewer's Escape (stop the animation, clear the selection).
    event.preventDefault();
    event.stopPropagation();
    this.endDrag(true);
  };

  /** End the drag; `cancelled` asks the host for the value from before it first. */
  private endDrag(cancelled: boolean): void {
    const drag = this.drag;
    if (drag === null) return;
    this.drag = null;
    window.removeEventListener("pointermove", this.onDragMove, true);
    window.removeEventListener("pointerup", this.onDragUp, true);
    window.removeEventListener("pointercancel", this.onDragUp, true);
    window.removeEventListener("keydown", this.onDragKey, true);
    const name = drag.joint.shape.name;
    if (cancelled) this.callbacks?.onDrag(name, drag.joint.startValue);
    this.callbacks?.onDragEnd?.(name, cancelled);
    this.updateHover();
  }
}
