/**
 * Face-based section planes, the Sections tool of the toolbar, after the
 * section editor of the Mayo fork (mayo_spacemouse):
 *
 * - The cuts hold whatever the tab or tool (Studio renders without them): the
 *   renderer clips while a plane is on, and stops when none is.
 * - With the tool open (its window shows), a plain left click on a face adds a section plane
 *   through the clicked point, oriented by the face: the material behind the
 *   face is kept, the viewer's side is removed. A click on an existing cut moves
 *   that plane's handle to the clicked point instead. A drag still navigates.
 * - Each plane has a viewport handle (section-plane-handle.ts): drag the arrow to
 *   move the cut along its normal, drag the circular base onto a face to snap the
 *   cut there with its orientation kept; Escape cancels a drag.
 * - The window lists the planes ("Face 1", ...): on/off, exact position (slider and
 *   number with precision adapted to the model's size), reverse and remove.
 *   Closing it hides the handles and keeps the cuts.
 *
 * The viewer renders exactly three clip planes, so up to three planes can be on
 * at a time; a plane that is off holds no slot. Planes are written to the viewer
 * through its public clip API, so its state, caps, hatching and notifications
 * stay as they are. The planes the viewer shows are polled each frame: a change
 * from elsewhere (reset, Python, a new model) is adopted into the list.
 */
import * as THREE from "three";
import type { Viewer } from "../core/viewer.js";
import type { ClipIndex } from "../core/types.js";
import type { Translate } from "./i18n.js";
import { ObjectGroup } from "../scene/objectgroup.js";
import {
  pickSectionSurface,
  type SectionHit,
  type SectionTarget,
} from "../scene/section-picking.js";
import {
  SectionPlaneHandle,
  DRAG_THRESHOLD_PX,
} from "./section-plane-handle.js";

const SLOTS: readonly ClipIndex[] = [0, 1, 2];
const DEFAULT_NORMALS: readonly [number, number, number][] = [
  [-1, 0, 0],
  [0, -1, 0],
  [0, 0, -1],
];
const SLIDER_STEPS = 1000;
/**
 * The renderer clips in float32, so a plane exactly on a face (every plane a
 * click creates) clips that face at random pixels and lets the cap shine
 * through. The rendered plane therefore keeps this much more material (relative
 * to the model's diagonal); the plane's own geometry stays exact.
 */
const RENDER_MARGIN = 1e-5;

interface Geometry {
  /** Unit normal; the kept material lies on its side of the plane. */
  normal: THREE.Vector3;
  /** `normal · p` for every point p on the plane. */
  offset: number;
  /** Where the user works on the plane: the handle stands here. */
  workPoint: THREE.Vector3;
}

interface Row extends Geometry {
  number: number;
  slot: ClipIndex | null;
  enabled: boolean;
  handle: SectionPlaneHandle;
  snapshot: Geometry | null;
  /** Slider/number range of the displayed position, from the model's extent. */
  range: [number, number];
  element: HTMLElement;
  check: HTMLInputElement;
  label: HTMLElement;
  slider: HTMLInputElement;
  input: HTMLInputElement;
  reverse: HTMLButtonElement;
  remove: HTMLButtonElement;
}

/** Sign that makes the dominant normal component positive: the displayed
 * position of an axis plane is then its coordinate, for either orientation. */
function displaySign(normal: THREE.Vector3): number {
  const a = [normal.x, normal.y, normal.z];
  let k = 0;
  for (let i = 1; i < 3; i++) if (Math.abs(a[i]) > Math.abs(a[k])) k = i;
  return a[k] < 0 ? -1 : 1;
}

function cloneGeometry(g: Geometry): Geometry {
  return {
    normal: g.normal.clone(),
    offset: g.offset,
    workPoint: g.workPoint.clone(),
  };
}

function planeSignature(plane: THREE.Plane): string {
  const n = plane.normal;
  return `${n.x},${n.y},${n.z},${plane.constant}`;
}

export class SectionPlanes {
  private readonly viewer: Viewer;
  private readonly t: Translate;
  private readonly canvas: HTMLCanvasElement;
  private readonly cadView: HTMLElement;
  private readonly clipContainer: HTMLElement;
  private readonly panel: HTMLElement;
  private readonly list: HTMLElement;
  private readonly message: HTMLElement;
  private readonly overlay: SVGSVGElement;
  private readonly toast: HTMLElement;

  private rows: Row[] = [];
  private selected: Row | null = null;
  /** The planes as last written or adopted, per slot; a difference is external. */
  private seen: string[] = ["", "", ""];
  private seenRendered: unknown = null;
  private cameraSignature = "";
  private frame = 0;
  /** The tool is open: handles shown, clicks on faces taken. */
  private active = false;
  private disposed = false;
  private pending: { event: PointerEvent; x: number; y: number } | null = null;
  private replaying = false;
  private snapQueued: { row: Row; x: number; y: number } | null = null;
  private toastTimer = 0;
  private readonly resetButton: HTMLElement | null;

  constructor(
    viewer: Viewer,
    t: Translate,
    cadView: HTMLElement,
    clipContainer: HTMLElement,
    canvas: HTMLCanvasElement,
    resetButton: HTMLElement | null,
  ) {
    this.viewer = viewer;
    this.t = t;
    this.cadView = cadView;
    this.clipContainer = clipContainer;
    this.canvas = canvas;

    // The face list replaces the three fixed X/Y/Z rows of the clip controls.
    clipContainer.classList.add("tcv_section_mode");
    this.panel = document.createElement("div");
    this.panel.className = "tcv_section_planes";
    const hint = document.createElement("div");
    hint.className = "tcv_section_hint tcv_label";
    hint.textContent = t("clip.sections.hint");
    this.list = document.createElement("div");
    this.list.className = "tcv_section_list tcv_mac-scrollbar";
    this.message = document.createElement("div");
    this.message.className = "tcv_section_message tcv_label";
    this.panel.append(hint, this.list, this.message);
    clipContainer.prepend(this.panel);

    this.overlay = document.createElementNS(
      "http://www.w3.org/2000/svg",
      "svg",
    );
    this.overlay.classList.add("tcv_section_overlay");
    this.toast = document.createElement("div");
    this.toast.className = "tcv_section_toast";
    cadView.append(this.overlay, this.toast);

    // Capture phase on the canvas's parent: a plain click is ours before the
    // camera controls and the pickers see it.
    cadView.addEventListener("pointerdown", this.onPointerDown, true);
    cadView.addEventListener("pointermove", this.onPointerMove, true);
    cadView.addEventListener("pointerup", this.onPointerUp, true);
    cadView.addEventListener("pointercancel", this.dropPending, true);
    window.addEventListener("blur", this.dropPending);
    // The window's reset also drops the planes that are off.
    this.resetButton = resetButton;
    resetButton?.addEventListener("click", this.clear);

    // Polled while the viewer lives, the tool open or not: the cuts must follow
    // planes set from elsewhere (Python, reset, a new model) either way.
    this.frame = requestAnimationFrame(this.tick);
  }

  /** Whether the tool is open. */
  get editing(): boolean {
    return this.active;
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.frame);
    this.setEditing(false);
    for (const row of this.rows) row.handle.dispose();
    this.rows = [];
    this.cadView.removeEventListener("pointerdown", this.onPointerDown, true);
    this.cadView.removeEventListener("pointermove", this.onPointerMove, true);
    this.cadView.removeEventListener("pointerup", this.onPointerUp, true);
    this.cadView.removeEventListener("pointercancel", this.dropPending, true);
    window.removeEventListener("blur", this.dropPending);
    this.resetButton?.removeEventListener("click", this.clear);
    this.overlay.remove();
    this.toast.remove();
    this.panel.remove();
    this.clipContainer.classList.remove("tcv_section_mode");
  }

  // ---------------------------------------------------------------------------
  // Viewer access
  // ---------------------------------------------------------------------------

  private get ready(): boolean {
    return this.viewer.ready;
  }

  private clipPlane(slot: ClipIndex): THREE.Plane {
    return this.viewer.rendered.clipping.clipPlanes[slot];
  }

  private camera(): THREE.Camera | null {
    return this.ready ? this.viewer.rendered.camera.getCamera() : null;
  }

  /** Extent of `normal · p` over the model's bounding box. */
  private extent(normal: THREE.Vector3): [number, number] {
    const box = this.viewer.bbox;
    if (box === null || box.isEmpty()) return [-1, 1];
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < 8; i++) {
      const v = normal.dot(
        new THREE.Vector3(
          i & 1 ? box.max.x : box.min.x,
          i & 2 ? box.max.y : box.min.y,
          i & 4 ? box.max.z : box.min.z,
        ),
      );
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
    return [lo, hi];
  }

  private modelSize(): number {
    const box = this.viewer.bbox;
    if (box === null || box.isEmpty()) return 1;
    return Math.max(box.min.distanceTo(box.max), 1e-12);
  }

  /** Write a plane into a viewer slot; `orient` also sets its normal (costlier). */
  private writeSlot(slot: ClipIndex, g: Geometry, orient: boolean): void {
    const center = this.viewer.rendered.clipping.clipPlanes[slot].center;
    const c = new THREE.Vector3(center[0], center[1], center[2]);
    // The viewer's slider value is the distance of the center from the plane.
    const offset = g.offset - RENDER_MARGIN * this.modelSize();
    const value = g.normal.dot(c) - offset;
    if (orient) {
      this.viewer.setClipNormal(
        slot,
        [g.normal.x, g.normal.y, g.normal.z],
        value,
      );
    } else {
      this.viewer.setClipSlider(slot, value);
    }
    this.seen[slot] = planeSignature(this.clipPlane(slot));
  }

  /** Return a slot to the viewer's default: axis normal, cutting nothing. */
  private parkSlot(slot: ClipIndex): void {
    this.viewer.setClipNormal(
      slot,
      [...DEFAULT_NORMALS[slot]],
      this.viewer.gridSize / 2,
    );
    this.seen[slot] = planeSignature(this.clipPlane(slot));
  }

  private freeSlot(): ClipIndex | null {
    for (const slot of SLOTS) {
      if (!this.rows.some((r) => r.slot === slot)) return slot;
    }
    return null;
  }

  // ---------------------------------------------------------------------------
  // Activation and the per-frame poll
  // ---------------------------------------------------------------------------

  /** Open or close the tool: its handles and clicks; the cuts stay. */
  setEditing(on: boolean): void {
    if (this.active === on) return;
    this.active = on;
    this.dropPending();
    this.snapQueued = null;
    if (on) {
      this.reconcile();
    } else {
      for (const row of this.rows) row.handle.setActive(false);
      this.overlay.style.display = "none";
    }
    this.layoutHandles(true);
  }

  /**
   * Clip while a plane is on, outside Studio; otherwise render whole. A render
   * turns clipping off, so this runs every frame and acts on a difference.
   */
  applyClipping(): void {
    if (!this.ready) return;
    const on =
      this.rows.some((r) => r.slot !== null) &&
      this.viewer.state.get("activeTab") !== "studio";
    const clipping = this.viewer.rendered.clipping;
    if (
      this.viewer.renderer.localClippingEnabled === on &&
      clipping.planesVisible === on &&
      this.viewer.rendered.nestedGroup.backVisible === on
    ) {
      return;
    }
    clipping.setVisible(on);
    this.viewer.rendered.nestedGroup.setBackVisible(on);
    this.viewer.setLocalClipping(on);
  }

  private tick = (): void => {
    if (this.disposed) return;
    this.frame = requestAnimationFrame(this.tick);
    if (!this.ready) {
      this.overlay.style.display = "none";
      return;
    }
    if (this.planesChanged()) this.reconcile();
    this.applyClipping();
    if (!this.active) return;
    this.overlay.style.display = "";
    if (this.snapQueued !== null) {
      const { row, x, y } = this.snapQueued;
      this.snapQueued = null;
      this.snapBase(row, x, y, false);
    }
    this.layoutHandles(false);
  };

  private planesChanged(): boolean {
    if (this.viewer.rendered !== this.seenRendered) return true;
    return SLOTS.some(
      (s) => planeSignature(this.clipPlane(s)) !== this.seen[s],
    );
  }

  /**
   * Bring the list in line with the planes the viewer shows. A plane that differs
   * from what this editor last wrote was set elsewhere: a slot that cuts the
   * model becomes (or updates) a row, one that cuts nothing ends its row.
   */
  private reconcile(): void {
    if (!this.ready) return;
    this.seenRendered = this.viewer.rendered;
    for (const slot of SLOTS) {
      const plane = this.clipPlane(slot);
      const signature = planeSignature(plane);
      if (signature === this.seen[slot]) continue;
      this.seen[slot] = signature;
      const row = this.rows.find((r) => r.slot === slot) ?? null;
      const normal = plane.normal.clone().normalize();
      const offset = -plane.constant / plane.normal.length();
      const cuts = offset > this.extent(normal)[0] + 1e-9 * this.modelSize();
      if (row !== null && row.handle.dragging) continue;
      if (!cuts) {
        if (row !== null) this.removeRow(row, false);
        continue;
      }
      if (row !== null) {
        row.normal.copy(normal);
        row.offset = offset;
        this.syncRow(row);
      } else {
        this.addRow(
          { normal, offset, workPoint: this.defaultWorkPoint(normal, offset) },
          slot,
        );
      }
    }
    for (const row of this.rows) this.syncRow(row);
    this.layoutHandles(true);
  }

  /** The model's center projected onto the plane. */
  private defaultWorkPoint(
    normal: THREE.Vector3,
    offset: number,
  ): THREE.Vector3 {
    const box = this.viewer.bbox;
    const center =
      box && !box.isEmpty()
        ? box.getCenter(new THREE.Vector3())
        : new THREE.Vector3();
    return center.addScaledVector(normal, offset - normal.dot(center));
  }

  private layoutHandles(force: boolean): void {
    const camera = this.camera();
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    if (camera === null || width === 0 || height === 0) return;
    camera.updateMatrixWorld();
    const signature =
      camera.matrixWorld.elements.join(",") +
      camera.projectionMatrix.elements.join(",") +
      `${width}x${height},${this.canvas.offsetLeft},${this.canvas.offsetTop}`;
    if (!force && signature === this.cameraSignature) return;
    this.cameraSignature = signature;
    this.overlay.style.left = `${this.canvas.offsetLeft}px`;
    this.overlay.style.top = `${this.canvas.offsetTop}px`;
    this.overlay.setAttribute("width", String(width));
    this.overlay.setAttribute("height", String(height));
    for (const row of this.rows) {
      row.handle.setActive(this.active && row.enabled && row.slot !== null);
      row.handle.setSelected(row === this.selected);
      row.handle.setGeometry(row.normal, row.offset, row.workPoint);
      row.handle.layout(camera, width, height);
    }
  }

  // ---------------------------------------------------------------------------
  // Rows
  // ---------------------------------------------------------------------------

  private addRow(g: Geometry, slot: ClipIndex | null): Row {
    let number = 1;
    while (this.rows.some((r) => r.number === number)) number++;
    const label = this.t("clip.sections.face", { number });

    const element = document.createElement("div");
    element.className = "tcv_section_row";
    const head = document.createElement("div");
    const check = document.createElement("input");
    check.type = "checkbox";
    check.className = "tcv_check";
    check.checked = true;
    const name = document.createElement("span");
    name.className = "tcv_label tcv_section_name";
    name.textContent = label;
    const reverse = document.createElement("button");
    reverse.className = "tcv_btn tcv_small_btn tcv_section_button";
    reverse.textContent = this.t("clip.sections.reverse.label");
    reverse.title = this.t("clip.sections.reverse.tooltip");
    const remove = document.createElement("button");
    remove.className = "tcv_btn tcv_small_btn tcv_section_button";
    remove.textContent = this.t("clip.sections.remove.label");
    remove.title = this.t("clip.sections.remove.tooltip");
    head.append(check, name, reverse, remove);
    const body = document.createElement("div");
    const slider = document.createElement("input");
    slider.type = "range";
    slider.className = "tcv_clip_slider";
    slider.min = "0";
    slider.max = String(SLIDER_STEPS);
    const input = document.createElement("input");
    input.className = "tcv_clip_input tcv_section_input";
    input.inputMode = "decimal";
    input.title = this.t("clip.sections.position");
    body.append(slider, input);
    element.append(head, body);
    this.list.append(element);

    const handle = new SectionPlaneHandle(
      this.overlay,
      this.canvas,
      () => this.camera(),
      {
        activated: () => this.select(row),
        editStarted: () => {
          row.snapshot = cloneGeometry(row);
        },
        editCancelled: () => this.restore(row),
        offsetRequested: (offset) => this.setOffset(row, offset),
        baseMoved: (x, y) => {
          // One pick per frame: raycasting can be slow on large models.
          this.snapQueued = { row, x, y };
        },
        baseDropped: (x, y) => {
          this.snapQueued = null;
          this.snapBase(row, x, y, true);
        },
      },
    );
    handle.setLabel(label, this.t("clip.sections.handle"));

    const row: Row = {
      ...cloneGeometry(g),
      number,
      slot,
      enabled: true,
      handle,
      snapshot: null,
      range: [0, 1],
      element,
      check,
      label: name,
      slider,
      input,
      reverse,
      remove,
    };
    this.rows.push(row);

    check.addEventListener("change", () => this.setEnabled(row, check.checked));
    reverse.addEventListener("click", () => {
      row.normal.negate();
      row.offset = -row.offset;
      if (row.slot !== null) this.writeSlot(row.slot, row, true);
      this.select(row);
      this.syncRow(row);
    });
    remove.addEventListener("click", () => this.removeRow(row, true));
    slider.addEventListener("input", () => {
      const [lo, hi] = row.range;
      const position = lo + ((hi - lo) * Number(slider.value)) / SLIDER_STEPS;
      this.setOffset(row, displaySign(row.normal) * position);
    });
    input.addEventListener("change", () => this.inputChanged(row));
    // Show the stored value in the row's precision once editing ends.
    input.addEventListener("blur", () => this.syncRow(row));
    input.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
      e.preventDefault();
      const step = (row.range[1] - row.range[0]) / 100;
      const position = displaySign(row.normal) * row.offset;
      const next = position + (e.key === "ArrowUp" ? step : -step);
      this.setOffset(row, displaySign(row.normal) * next);
    });
    element.addEventListener("pointerdown", () => this.select(row));

    this.syncRow(row);
    return row;
  }

  /** Forget every plane; the viewer's own reset returns the slots to default. */
  private clear = (): void => {
    for (const row of [...this.rows]) this.removeRow(row, false);
  };

  private removeRow(row: Row, park: boolean): void {
    const index = this.rows.indexOf(row);
    if (index < 0) return;
    this.rows.splice(index, 1);
    row.handle.dispose();
    row.element.remove();
    if (park && row.slot !== null) this.parkSlot(row.slot);
    if (this.selected === row) this.selected = null;
    this.layoutHandles(true);
  }

  private setEnabled(row: Row, on: boolean): void {
    if (on && row.slot === null) {
      const slot = this.freeSlot();
      if (slot === null) {
        row.check.checked = false;
        this.showLimit();
        return;
      }
      row.slot = slot;
      row.enabled = true;
      this.writeSlot(slot, row, true);
      this.select(row);
    } else if (!on && row.slot !== null) {
      // An inactive plane keeps its row and geometry, but frees its slot.
      const slot = row.slot;
      row.slot = null;
      row.enabled = false;
      this.parkSlot(slot);
    }
    this.syncRow(row);
    this.layoutHandles(true);
  }

  private select(row: Row): void {
    // The selected handle is drawn on top of the others.
    if (this.selected !== row && !row.handle.dragging) {
      this.overlay.append(row.handle.group);
    }
    this.selected = row;
    for (const r of this.rows) {
      r.element.classList.toggle("tcv_section_selected", r === row);
    }
    this.layoutHandles(true);
  }

  /** Move a plane along its normal; geometry keeps full precision. */
  private setOffset(row: Row, offset: number): void {
    if (!Number.isFinite(offset)) return;
    const s = displaySign(row.normal);
    const [lo, hi] = row.range;
    row.offset = s * Math.min(hi, Math.max(lo, s * offset));
    if (row.slot !== null) this.writeSlot(row.slot, row, false);
    this.select(row);
    this.syncRow(row);
  }

  private inputChanged(row: Row): void {
    const value = parseFloat(row.input.value.replace(",", "."));
    if (Number.isFinite(value)) {
      this.setOffset(row, displaySign(row.normal) * value);
    } else {
      this.syncRow(row);
    }
  }

  /** Restore the exact snapshot: no value passes through a rounded control. */
  private restore(row: Row): void {
    const snapshot = row.snapshot;
    if (snapshot === null) return;
    row.normal.copy(snapshot.normal);
    row.offset = snapshot.offset;
    row.workPoint.copy(snapshot.workPoint);
    if (row.slot !== null) this.writeSlot(row.slot, row, false);
    this.syncRow(row);
    this.layoutHandles(true);
  }

  /**
   * Update a row's controls from its geometry. The range is the model's extent
   * along the normal plus 1 %, widened to include the plane; the number shows
   * enough decimals for a 1 % step of that range, so thin models stay exact.
   */
  private syncRow(row: Row): void {
    const s = displaySign(row.normal);
    const [lo, hi] = this.extent(row.normal);
    const gap = (hi - lo) * 0.01;
    const a = s * (lo - gap);
    const b = s * (hi + gap);
    const position = s * row.offset;
    row.range = [Math.min(a, b, position), Math.max(a, b, position)];
    const span = row.range[1] - row.range[0];
    const decimals =
      span > 0 ? Math.min(12, Math.max(2, Math.ceil(2 - Math.log10(span)))) : 2;
    if (document.activeElement !== row.input) {
      row.input.value = position.toFixed(decimals);
    }
    row.slider.value = String(
      span > 0
        ? Math.round((SLIDER_STEPS * (position - row.range[0])) / span)
        : 0,
    );
    row.check.checked = row.enabled;
    for (const control of [row.slider, row.input, row.reverse]) {
      control.disabled = !row.enabled;
    }
  }

  private showLimit(clientX?: number, clientY?: number): void {
    const text = this.t("clip.sections.limit", { count: SLOTS.length });
    this.message.textContent = text;
    if (clientX !== undefined && clientY !== undefined) {
      const rect = this.cadView.getBoundingClientRect();
      this.toast.textContent = text;
      this.toast.style.left = `${clientX - rect.left + 12}px`;
      this.toast.style.top = `${clientY - rect.top + 12}px`;
      this.toast.style.display = "block";
    }
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.toast.style.display = "none";
      this.message.textContent = "";
    }, 2000);
  }

  // ---------------------------------------------------------------------------
  // Picking
  // ---------------------------------------------------------------------------

  private pick(
    clientX: number,
    clientY: number,
    ignore: THREE.Plane | null,
  ): SectionHit | null {
    const camera = this.camera();
    if (camera === null) return null;
    const rect = this.canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    if (x < 0 || y < 0 || x > rect.width || y > rect.height) return null;
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(
      new THREE.Vector2((2 * x) / rect.width - 1, 1 - (2 * y) / rect.height),
      camera,
    );
    const targets: SectionTarget[] = [];
    const groups = this.viewer.rendered.nestedGroup.groups;
    for (const path in groups) {
      const group = groups[path];
      if (!(group instanceof ObjectGroup) || group.front === null) continue;
      const front = group.front;
      if (!front.material.visible) continue;
      let visible = true;
      front.traverseAncestors((a) => {
        if (!a.visible) visible = false;
      });
      if (!visible || !front.visible) continue;
      targets.push({ mesh: front, solid: group.subtype === "solid" });
    }
    const slots = SLOTS.filter((s) =>
      this.rows.some((r) => r.slot === s && r.enabled),
    );
    const planes = SLOTS.map((s) => this.clipPlane(s));
    return pickSectionSurface(
      raycaster.ray,
      targets,
      {
        planes,
        intersection: this.viewer.state.get("clipIntersection") === true,
        caps: slots.length > 0 && this.viewer.rendered.clipping.planesVisible,
      },
      ignore,
    );
  }

  /** A click on a face: a new plane there, or the existing cut's handle moves there. */
  private addPlaneAt(hit: SectionHit, clientX: number, clientY: number): void {
    // A click on a cut (its cap, or the face it lies on) moves its handle there.
    const tolerance = 1e-6 * this.modelSize();
    for (const row of this.rows) {
      if (!row.enabled || row.slot === null) continue;
      const onCap = hit.cap !== null && hit.cap === this.clipPlane(row.slot);
      const onPlane =
        Math.abs(row.normal.dot(hit.point) - row.offset) < tolerance &&
        row.normal.dot(hit.normal) > 1 - 1e-9;
      if (onCap || onPlane) {
        row.workPoint
          .copy(hit.point)
          .addScaledVector(row.normal, row.offset - row.normal.dot(hit.point));
        this.select(row);
        return;
      }
    }
    const slot = this.freeSlot();
    if (slot === null) {
      this.showLimit(clientX, clientY);
      return;
    }
    const g: Geometry = {
      normal: hit.normal.clone(),
      offset: hit.normal.dot(hit.point),
      workPoint: hit.point.clone(),
    };
    const row = this.addRow(g, slot);
    this.writeSlot(slot, row, true);
    this.select(row);
  }

  /** Base drag: snap the plane to the face under the cursor, orientation kept. */
  private snapBase(
    row: Row,
    clientX: number,
    clientY: number,
    finished: boolean,
  ): void {
    const ignore = row.slot !== null ? this.clipPlane(row.slot) : null;
    const hit = this.pick(clientX, clientY, ignore);
    if (hit !== null && row.snapshot !== null) {
      row.normal.copy(row.snapshot.normal);
      row.offset = row.normal.dot(hit.point);
      row.workPoint.copy(hit.point);
      if (row.slot !== null) this.writeSlot(row.slot, row, false);
      this.syncRow(row);
      this.layoutHandles(true);
    } else if (finished) {
      this.restore(row);
    }
  }

  // ---------------------------------------------------------------------------
  // Clicks on the model
  // ---------------------------------------------------------------------------

  private clickable(e: PointerEvent): boolean {
    return (
      this.active &&
      this.ready &&
      e.target === this.canvas &&
      e.button === 0 &&
      !e.ctrlKey &&
      !e.shiftKey &&
      !e.altKey &&
      !e.metaKey &&
      this.viewer.cadTools.enabledTool === null
    );
  }

  /** Hold a plain left press until it turns out to be a click or a drag. */
  private onPointerDown = (e: PointerEvent): void => {
    if (this.replaying) return;
    if (this.pending !== null) this.replayPress();
    if (!this.clickable(e)) return;
    e.stopImmediatePropagation();
    this.pending = { event: e, x: e.clientX, y: e.clientY };
  };

  /** Past the drag threshold the press goes to the camera controls after all. */
  private onPointerMove = (e: PointerEvent): void => {
    const pending = this.pending;
    if (pending === null || e.pointerId !== pending.event.pointerId) return;
    if (
      Math.hypot(e.clientX - pending.x, e.clientY - pending.y) <
      DRAG_THRESHOLD_PX
    ) {
      e.stopImmediatePropagation();
      return;
    }
    this.replayPress();
  };

  private onPointerUp = (e: PointerEvent): void => {
    const pending = this.pending;
    if (pending === null || e.pointerId !== pending.event.pointerId) return;
    this.pending = null;
    e.stopImmediatePropagation();
    const hit = this.pick(e.clientX, e.clientY, null);
    if (hit !== null) this.addPlaneAt(hit, e.clientX, e.clientY);
  };

  /** An interrupted click (focus loss, cancelled pointer) must not fire later. */
  private dropPending = (): void => {
    this.pending = null;
  };

  private replayPress(): void {
    const pending = this.pending;
    if (pending === null) return;
    this.pending = null;
    const e = pending.event;
    const press = new PointerEvent("pointerdown", {
      bubbles: true,
      cancelable: true,
      composed: true,
      clientX: e.clientX,
      clientY: e.clientY,
      screenX: e.screenX,
      screenY: e.screenY,
      button: e.button,
      buttons: e.buttons,
      pointerId: e.pointerId,
      pointerType: e.pointerType,
      isPrimary: e.isPrimary,
      width: e.width,
      height: e.height,
      pressure: e.pressure,
    });
    this.replaying = true;
    try {
      this.canvas.dispatchEvent(press);
    } finally {
      this.replaying = false;
    }
  }
}
