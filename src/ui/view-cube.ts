import * as THREE from "three";
import {
  CAMERA_DIRECTIONS,
  presetDirection,
  presetQuaternion,
  type CameraDirection,
  type UpMode,
} from "../camera/camera.js";

/** The six presets that look straight at a face of the cube. */
const FACES = ["front", "rear", "left", "right", "top", "bottom"] as const;
type FaceName = (typeof FACES)[number];

/** Edge length of the cube in CSS pixels. */
const SIZE = 64;

/** Pointer events the cube keeps from the canvas and the viewer underneath. */
const STOPPED_EVENTS = [
  "pointerdown",
  "pointerup",
  "mousedown",
  "mouseup",
  "dblclick",
  "contextmenu",
];

/**
 * Called with the direction a clicked face, edge or corner views from (from the
 * model's centre towards the camera, components -1, 0 or 1), and the preset view
 * of that direction if there is one ("front", "iso", ...).
 */
type PickHandler = (
  direction: THREE.Vector3,
  preset: CameraDirection | null,
) => void;

/** CSS has y pointing down; the cube's frame is the world's with y flipped. */
const FLIP_Y = new THREE.Matrix4().makeScale(1, -1, 1);

/** A matrix as a CSS matrix3d(), rounded so no number needs an exponent. */
function cssMatrix(m: THREE.Matrix4): string {
  const values = m.elements.map((v) => Math.round(v * 1e6) / 1e6 || 0);
  return `matrix3d(${values.join(",")})`;
}

/** A direction's key, e.g. "1,-1,0": the cells of one edge or corner share it. */
function directionKey(v: THREE.Vector3): string {
  return [v.x, v.y, v.z].map((c) => Math.round(c) || 0).join(",");
}

/**
 * A view cube in the corner of the CAD view: a cube that turns with the camera,
 * whose faces, edges and corners turn the camera to look from that side, edge or
 * corner. It is HTML (CSS 3D transforms) over the canvas rather than part of the
 * WebGL scene, so clicks find their face by plain DOM hit testing.
 *
 * Each face is a 3×3 grid of cells: the middle cell is the face, the side cells
 * the edges and the corner cells the corners. The cells of one edge or corner on
 * its two or three faces highlight together.
 */
class ViewCube {
  readonly element: HTMLDivElement;
  private body: HTMLDivElement;
  private up: UpMode | null = null;
  private lastTransform = "";
  private hoverKey: string | null = null;

  /**
   * @param label - the text on a face, by its preset name.
   * @param onPick - called when a face, edge or corner is clicked.
   */
  constructor(
    private label: (face: FaceName) => string,
    private onPick: PickHandler,
  ) {
    this.element = document.createElement("div");
    this.element.className = "tcv_view_cube";
    this.body = document.createElement("div");
    this.body.className = "tcv_view_cube_body";
    this.element.appendChild(this.body);

    // The cube sits over the canvas: its pointer events must not start a camera
    // drag, a pick or the context menu underneath.
    for (const type of STOPPED_EVENTS) {
      this.element.addEventListener(type, this._stop);
    }
    this.element.addEventListener("click", this._onClick);
    this.element.addEventListener("pointerover", this._onOver);
    this.element.addEventListener("pointerout", this._onOut);
  }

  /**
   * Build the faces for an up mode: which side is "front" and which way is up on
   * each face follows the preset views. Does nothing if the mode is unchanged.
   */
  setUpMode(up: UpMode): void {
    if (up === this.up) return;
    this.up = up;
    this.body.replaceChildren(...FACES.map((face) => this._face(up, face)));
  }

  /**
   * Turn the cube as the camera is turned.
   * @param quaternion - the camera's rotation.
   */
  update(quaternion: THREE.Quaternion): void {
    const view = new THREE.Matrix4().makeRotationFromQuaternion(
      quaternion.clone().invert(),
    );
    const transform = cssMatrix(FLIP_Y.clone().multiply(view).multiply(FLIP_Y));
    if (transform !== this.lastTransform) {
      this.body.style.transform = transform;
      this.lastTransform = transform;
    }
  }

  /** Show or hide the cube. */
  setVisible(flag: boolean): void {
    this.element.style.display = flag ? "" : "none";
  }

  dispose(): void {
    for (const type of STOPPED_EVENTS) {
      this.element.removeEventListener(type, this._stop);
    }
    this.element.removeEventListener("click", this._onClick);
    this.element.removeEventListener("pointerover", this._onOver);
    this.element.removeEventListener("pointerout", this._onOut);
    this.element.remove();
  }

  /** The preset view that looks from `direction`, if any. */
  private _preset(direction: THREE.Vector3): CameraDirection | null {
    const unit = direction.clone().normalize();
    for (const dir of CAMERA_DIRECTIONS) {
      if (presetDirection(this.up!, dir).distanceTo(unit) < 1e-6) return dir;
    }
    return null;
  }

  /**
   * One face: placed so that, seen in its preset view, its label is upright and
   * its cells' directions match the screen (right cells view from screen right).
   */
  private _face(up: UpMode, face: FaceName): HTMLDivElement {
    const normal = presetDirection(up, face).round();
    const rotation = presetQuaternion(up, face);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(rotation).round();
    const upward = new THREE.Vector3(0, 1, 0).applyQuaternion(rotation).round();

    // The element's x runs right, its y down and its z out of the face.
    const offset = normal.clone().multiplyScalar(SIZE / 2);
    const placement = new THREE.Matrix4()
      .makeBasis(right, upward.clone().negate(), normal)
      .setPosition(offset);
    const el = document.createElement("div");
    el.className = `tcv_view_cube_face tcv_view_cube_${face}`;
    el.style.width = `${SIZE}px`;
    el.style.height = `${SIZE}px`;
    el.style.left = `${-SIZE / 2}px`;
    el.style.top = `${-SIZE / 2}px`;
    el.style.transform = cssMatrix(FLIP_Y.clone().multiply(placement));

    const text = document.createElement("span");
    text.className = "tcv_view_cube_label";
    text.textContent = this.label(face);
    el.appendChild(text);

    for (const row of [1, 0, -1]) {
      for (const col of [-1, 0, 1]) {
        const direction = normal
          .clone()
          .addScaledVector(right, col)
          .addScaledVector(upward, row);
        const cell = document.createElement("div");
        const kind =
          row === 0 && col === 0
            ? "face"
            : row === 0 || col === 0
              ? "edge"
              : "corner";
        cell.className = `tcv_view_cube_cell tcv_view_cube_cell_${kind}`;
        cell.dataset.direction = directionKey(direction);
        el.appendChild(cell);
      }
    }
    return el;
  }

  private _cellKey(e: Event): string | null {
    const target = e.target;
    if (!(target instanceof HTMLElement)) return null;
    return target.dataset.direction ?? null;
  }

  private _highlight(key: string | null): void {
    if (key === this.hoverKey) return;
    for (const cell of this.body.querySelectorAll(".tcv_view_cube_hover")) {
      cell.classList.remove("tcv_view_cube_hover");
    }
    this.hoverKey = key;
    if (key === null) return;
    for (const cell of this.body.querySelectorAll(
      `[data-direction="${key}"]`,
    )) {
      cell.classList.add("tcv_view_cube_hover");
    }
  }

  private _stop = (e: Event): void => {
    e.stopPropagation();
    if (e.type === "contextmenu") e.preventDefault();
  };

  private _onClick = (e: Event): void => {
    e.stopPropagation();
    const key = this._cellKey(e);
    if (key === null || this.up === null) return;
    const direction = new THREE.Vector3(...key.split(",").map(Number));
    this.onPick(direction, this._preset(direction));
  };

  private _onOver = (e: Event): void => {
    this._highlight(this._cellKey(e));
  };

  // The next cell's pointerover follows at once and highlights it again.
  private _onOut = (): void => {
    this._highlight(null);
  };
}

export { ViewCube, FACES as VIEW_CUBE_FACES };
export type { FaceName as ViewCubeFace };
