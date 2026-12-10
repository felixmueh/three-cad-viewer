/**
 * The viewport handle of one section plane: a constant-size arrow standing on the
 * plane at the user's working point, drawn in an SVG overlay above the canvas.
 *
 * - Dragging the arrow moves the plane along its normal. The plane follows the
 *   cursor: the new position is the point of the normal axis closest to the ray
 *   under the cursor, computed with the camera frozen at the start of the drag.
 * - Dragging the circular base onto a face snaps the plane there; the owner picks
 *   the surface and keeps the plane's orientation.
 * - Escape cancels a drag; the owner restores its exact snapshot.
 *
 * The handle owns projection and gestures only; the section geometry belongs to
 * its owner (see section-planes.ts), which it reaches through {@link HandleEvents}.
 */
import * as THREE from "three";
import { worldPerPixel } from "../rendering/clip-style.js";

const SVG_NS = "http://www.w3.org/2000/svg";

/** Pointer travel (CSS px) that turns a press into a drag. */
export const DRAG_THRESHOLD_PX = 5;
/** Radius of the base's hit area (CSS px). */
const BASE_RADIUS = 13;
/** Longest and shortest arrow (CSS px); near a viewport edge the shaft shortens. */
const ARROW_LENGTH = 94;
const MIN_ARROW_LENGTH = 26;
const EDGE_MARGIN = 10;
/** Amber, the color of Mayo's section handles. */
const HANDLE_COLOR = "rgb(226, 173, 65)";
const HANDLE_COLOR_HOT = "rgb(240, 200, 110)";

export interface HandleEvents {
  /** The handle was pressed: make its plane the selected one. */
  activated(): void;
  /** A drag starts: snapshot the plane. */
  editStarted(): void;
  /** Escape or a lost drag: restore the snapshot exactly. */
  editCancelled(): void;
  /** Arrow drag: the plane's new offset (`normal · point` for points on it). */
  offsetRequested(offset: number): void;
  /** Base drag: the cursor is over (clientX, clientY); snap if a face is there. */
  baseMoved(clientX: number, clientY: number): void;
  /** Base dropped at (clientX, clientY): snap there, or restore if nothing is hit. */
  baseDropped(clientX: number, clientY: number): void;
}

interface Drag {
  pointerId: number;
  base: boolean;
  moved: boolean;
  cancelled: boolean;
  startX: number;
  startY: number;
  camera: THREE.Camera;
  anchor: THREE.Vector3;
  normal: THREE.Vector3;
  offset: number;
  parameter: number;
  direction: { x: number; y: number };
  faceOn: boolean;
  unitsPerPixel: number;
}

function svg<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attributes: Record<string, string | number>,
): SVGElementTagNameMap[K] {
  const element = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attributes)) {
    element.setAttribute(key, String(value));
  }
  return element;
}

/** A camera that no longer follows the live one (for the duration of a drag). */
function freezeCamera(camera: THREE.Camera): THREE.Camera {
  const frozen = camera.clone();
  frozen.matrixWorld.copy(camera.matrixWorld);
  frozen.matrixWorldInverse.copy(camera.matrixWorldInverse);
  frozen.projectionMatrix.copy(camera.projectionMatrix);
  frozen.projectionMatrixInverse.copy(camera.projectionMatrixInverse);
  frozen.matrixAutoUpdate = false;
  return frozen;
}

function cameraDirection(camera: THREE.Camera): THREE.Vector3 {
  const e = camera.matrixWorld.elements;
  return new THREE.Vector3(-e[8], -e[9], -e[10]).normalize();
}

function cameraPosition(camera: THREE.Camera): THREE.Vector3 {
  return new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
}

export class SectionPlaneHandle {
  readonly group: SVGGElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly getCamera: () => THREE.Camera | null;
  private readonly events: HandleEvents;
  private readonly shaftHalo: SVGLineElement;
  private readonly footHalo: SVGLineElement;
  private readonly baseHalo: SVGCircleElement;
  private readonly shaft: SVGLineElement;
  private readonly foot: SVGLineElement;
  private readonly base: SVGCircleElement;
  private readonly tip: SVGPolygonElement;
  private readonly arrowHit: SVGLineElement;
  private readonly baseHit: SVGCircleElement;
  private readonly title: SVGTitleElement;

  private normal = new THREE.Vector3(0, 0, 1);
  private anchor = new THREE.Vector3();
  private active = false;
  private selected = false;
  private hovered = false;
  private visible = false;
  private direction = { x: 0, y: -1 };
  private arrowLength = ARROW_LENGTH;
  private faceOn = false;
  private drag: Drag | null = null;

  constructor(
    overlay: SVGSVGElement,
    canvas: HTMLCanvasElement,
    getCamera: () => THREE.Camera | null,
    events: HandleEvents,
  ) {
    this.canvas = canvas;
    this.getCamera = getCamera;
    this.events = events;
    this.group = svg("g", { class: "tcv_section_handle" });
    this.title = svg("title", {});
    // A fine white halo keeps the thin lines readable on the model and the
    // background alike.
    const halo = {
      stroke: "rgba(255,255,255,0.86)",
      "stroke-width": 3,
      "stroke-linecap": "round",
      fill: "none",
    };
    this.shaftHalo = svg("line", halo);
    this.footHalo = svg("line", halo);
    this.baseHalo = svg("circle", { ...halo, r: 6.5 });
    const line = { "stroke-width": 1.25, "stroke-linecap": "round" };
    this.shaft = svg("line", line);
    this.foot = svg("line", line);
    this.base = svg("circle", { ...line, r: 6.5 });
    this.tip = svg("polygon", { stroke: "white", "stroke-width": 0.8 });
    // Invisible but hit-testable: only the handle itself takes the pointer, the
    // rest of the viewport stays free for picking and navigation.
    this.arrowHit = svg("line", {
      class: "tcv_section_handle_arrow",
      stroke: "transparent",
      "stroke-width": 12,
      "stroke-linecap": "round",
    });
    this.baseHit = svg("circle", {
      class: "tcv_section_handle_base",
      r: BASE_RADIUS,
      fill: "transparent",
    });
    this.group.append(
      this.title,
      this.shaftHalo,
      this.footHalo,
      this.baseHalo,
      this.shaft,
      this.foot,
      this.base,
      this.tip,
      this.arrowHit,
      this.baseHit,
    );
    const targets: SVGElement[] = [this.arrowHit, this.baseHit];
    for (const target of targets) {
      target.addEventListener("pointerdown", this.onPointerDown);
      target.addEventListener("pointermove", this.onPointerMove);
      target.addEventListener("pointerup", this.onPointerUp);
      target.addEventListener("pointercancel", this.onLostCapture);
      target.addEventListener("lostpointercapture", this.onLostCapture);
      target.addEventListener("pointerenter", () => this.setHovered(true));
      target.addEventListener("pointerleave", () => this.setHovered(false));
    }
    this.group.style.display = "none";
    overlay.append(this.group);
    this.paint();
  }

  setLabel(label: string, tooltip: string): void {
    this.title.textContent = `${label}: ${tooltip}`;
  }

  /** Place the handle: the plane's normal, and the working point it stands on. */
  setGeometry(
    normal: THREE.Vector3,
    offset: number,
    workPoint: THREE.Vector3,
  ): void {
    this.normal.copy(normal);
    this.anchor
      .copy(workPoint)
      .addScaledVector(normal, offset - normal.dot(workPoint));
  }

  setActive(on: boolean): void {
    this.active = on;
    if (!on) this.finishDrag(false);
  }

  setSelected(on: boolean): void {
    if (this.selected === on) return;
    this.selected = on;
    this.paint();
  }

  get dragging(): boolean {
    return this.drag !== null;
  }

  dispose(): void {
    this.finishDrag(false);
    this.group.remove();
  }

  /** Re-project the handle for the current camera and canvas size (CSS px). */
  layout(camera: THREE.Camera, width: number, height: number): void {
    const anchor = this.project(camera, this.anchor, width, height);
    const inFront =
      camera instanceof THREE.OrthographicCamera ||
      this.anchor
        .clone()
        .sub(cameraPosition(camera))
        .dot(cameraDirection(camera)) > 0;
    const valid =
      inFront &&
      Number.isFinite(anchor.x) &&
      Number.isFinite(anchor.y) &&
      anchor.x > -BASE_RADIUS * 4 &&
      anchor.x < width + BASE_RADIUS * 4 &&
      anchor.y > -BASE_RADIUS * 4 &&
      anchor.y < height + BASE_RADIUS * 4;
    // A handle being dragged stays, even if its anchor leaves the view.
    this.visible = this.active && (valid || this.drag !== null);
    this.group.style.display = this.visible ? "" : "none";
    if (!this.visible) return;

    // The arrow points into the removed half-space (against the normal). That is
    // a drawing choice only: it does not change which material is kept.
    const scale = worldPerPixel(camera, this.anchor, height) * height;
    const tipPoint = this.anchor
      .clone()
      .addScaledVector(this.normal, -0.01 * scale);
    const projected = this.project(camera, tipPoint, width, height);
    const dx = projected.x - anchor.x;
    const dy = projected.y - anchor.y;
    const length = Math.hypot(dx, dy);
    // Seen face-on the normal has no screen direction: draw a diagonal arrow,
    // distinct from axis handles in the standard views, and drag it in screen space.
    this.faceOn = !(length >= height * 0.001);
    this.direction = this.faceOn
      ? { x: -Math.SQRT1_2, y: Math.SQRT1_2 }
      : { x: dx / length, y: dy / length };

    // Keep the tip reachable when the working point is near a viewport edge; the
    // base stays on the geometry, only the shaft shortens.
    let available = ARROW_LENGTH;
    const d = this.direction;
    if (d.x > 1e-6)
      available = Math.min(available, (width - EDGE_MARGIN - anchor.x) / d.x);
    else if (d.x < -1e-6)
      available = Math.min(available, (EDGE_MARGIN - anchor.x) / d.x);
    if (d.y > 1e-6)
      available = Math.min(available, (height - EDGE_MARGIN - anchor.y) / d.y);
    else if (d.y < -1e-6)
      available = Math.min(available, (EDGE_MARGIN - anchor.y) / d.y);
    this.arrowLength = Math.min(
      ARROW_LENGTH,
      Math.max(MIN_ARROW_LENGTH, available),
    );

    this.group.setAttribute(
      "transform",
      `translate(${anchor.x.toFixed(2)} ${anchor.y.toFixed(2)})`,
    );
    this.paint();
  }

  private project(
    camera: THREE.Camera,
    point: THREE.Vector3,
    width: number,
    height: number,
  ): { x: number; y: number } {
    const ndc = point.clone().project(camera);
    return { x: ((ndc.x + 1) * width) / 2, y: ((1 - ndc.y) * height) / 2 };
  }

  private setHovered(on: boolean): void {
    this.hovered = on;
    this.paint();
  }

  private paint(): void {
    const color = this.hovered || this.drag ? HANDLE_COLOR_HOT : HANDLE_COLOR;
    const d = this.direction;
    const side = { x: -d.y, y: d.x };
    const L = this.arrowLength;
    const setLine = (
      el: SVGLineElement,
      x1: number,
      y1: number,
      x2: number,
      y2: number,
    ) => {
      el.setAttribute("x1", x1.toFixed(2));
      el.setAttribute("y1", y1.toFixed(2));
      el.setAttribute("x2", x2.toFixed(2));
      el.setAttribute("y2", y2.toFixed(2));
    };
    for (const el of [this.shaftHalo, this.shaft]) {
      setLine(el, d.x * 13, d.y * 13, d.x * (L - 11), d.y * (L - 11));
    }
    setLine(this.arrowHit, d.x * 13, d.y * 13, d.x * L, d.y * L);
    for (const el of [this.footHalo, this.foot]) {
      setLine(el, -side.x * 11, -side.y * 11, side.x * 11, side.y * 11);
    }
    const tip = [
      [d.x * L, d.y * L],
      [d.x * (L - 13) + side.x * 4.5, d.y * (L - 13) + side.y * 4.5],
      [d.x * (L - 13) - side.x * 4.5, d.y * (L - 13) - side.y * 4.5],
    ];
    this.tip.setAttribute(
      "points",
      tip.map((p) => p.map((v) => v.toFixed(2)).join(",")).join(" "),
    );
    this.tip.setAttribute("fill", color);
    for (const el of [this.shaft, this.foot, this.base]) {
      el.setAttribute("stroke", color);
    }
    this.base.setAttribute(
      "fill",
      this.selected ? "rgba(226, 173, 65, 0.35)" : "transparent",
    );
  }

  // --- Gestures ---

  /** Parameter along the frozen normal axis of the point closest to the cursor ray. */
  private axisParameter(drag: Drag, clientX: number, clientY: number): number {
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      (2 * (clientX - rect.left)) / rect.width - 1,
      1 - (2 * (clientY - rect.top)) / rect.height,
    );
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, drag.camera);
    const ray = raycaster.ray;
    const separation = drag.anchor.clone().sub(ray.origin);
    const dot = drag.normal.dot(ray.direction);
    const denominator = 1 - dot * dot;
    return denominator > 1e-8
      ? (dot * ray.direction.dot(separation) - drag.normal.dot(separation)) /
          denominator
      : 0;
  }

  private onPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0 || e.ctrlKey || e.shiftKey || e.altKey || e.metaKey) {
      return;
    }
    if (!(e.currentTarget instanceof SVGElement)) return;
    e.preventDefault();
    e.stopPropagation();
    this.events.activated();

    const camera = this.getCamera();
    if (camera === null) return;
    const rect = this.canvas.getBoundingClientRect();
    const frozen = freezeCamera(camera);
    const unitsPerPixel = worldPerPixel(frozen, this.anchor, rect.height);
    const drag: Drag = {
      pointerId: e.pointerId,
      base: e.currentTarget === this.baseHit,
      moved: false,
      cancelled: false,
      startX: e.clientX,
      startY: e.clientY,
      camera: frozen,
      anchor: this.anchor.clone(),
      normal: this.normal.clone(),
      offset: this.normal.dot(this.anchor),
      parameter: 0,
      direction: { ...this.direction },
      faceOn: this.faceOn,
      unitsPerPixel,
    };
    drag.parameter = this.axisParameter(drag, e.clientX, e.clientY);
    this.drag = drag;
    this.events.editStarted();
    e.currentTarget.setPointerCapture(e.pointerId);
    window.addEventListener("keydown", this.onKeyDown, true);
    this.group.classList.add("tcv_section_handle_dragging");
    this.paint();
  };

  private onPointerMove = (e: PointerEvent): void => {
    const drag = this.drag;
    if (drag === null || e.pointerId !== drag.pointerId) return;
    e.stopPropagation();
    if (drag.cancelled) return;
    const travel = Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY);
    if (drag.base) {
      // A click on the base must not move the cut: snap only after a real drag.
      if (!drag.moved && travel < DRAG_THRESHOLD_PX) return;
      drag.moved = true;
      this.events.baseMoved(e.clientX, e.clientY);
      return;
    }
    drag.moved = true;
    // Face-on the arrow points against the normal, as a projected arrow does:
    // dragging towards its tip lowers the offset.
    const offset = drag.faceOn
      ? -(
          (e.clientX - drag.startX) * drag.direction.x +
          (e.clientY - drag.startY) * drag.direction.y
        ) * drag.unitsPerPixel
      : this.axisParameter(drag, e.clientX, e.clientY) - drag.parameter;
    this.events.offsetRequested(drag.offset + offset);
  };

  private onPointerUp = (e: PointerEvent): void => {
    const drag = this.drag;
    if (drag === null || e.pointerId !== drag.pointerId) return;
    e.stopPropagation();
    if (!drag.cancelled) {
      if (drag.base) {
        const travel = Math.hypot(
          e.clientX - drag.startX,
          e.clientY - drag.startY,
        );
        if (drag.moved || travel >= DRAG_THRESHOLD_PX) {
          this.events.baseDropped(e.clientX, e.clientY);
        }
      } else {
        this.onPointerMove(e);
      }
    }
    this.finishDrag(true);
  };

  /** The pointer went away without a release (another window, a touch cancel). */
  private onLostCapture = (e: PointerEvent): void => {
    if (this.drag !== null && e.pointerId === this.drag.pointerId) {
      this.finishDrag(false);
    }
  };

  private onKeyDown = (e: KeyboardEvent): void => {
    if (this.drag === null || e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    // Keep the capture until the release, so it is not taken as a click.
    this.cancelDrag();
  };

  private cancelDrag(): void {
    if (this.drag === null || this.drag.cancelled) return;
    this.drag.cancelled = true;
    this.events.editCancelled();
    this.paint();
  }

  private finishDrag(committed: boolean): void {
    const drag = this.drag;
    if (drag === null) return;
    if (!committed) this.cancelDrag();
    this.drag = null;
    window.removeEventListener("keydown", this.onKeyDown, true);
    for (const target of [this.arrowHit, this.baseHit]) {
      if (target.hasPointerCapture(drag.pointerId)) {
        target.releasePointerCapture(drag.pointerId);
      }
    }
    this.group.classList.remove("tcv_section_handle_dragging");
    this.paint();
  }
}
