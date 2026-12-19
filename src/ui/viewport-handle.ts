/**
 * The look and the small helpers shared by the handles drawn in an SVG overlay
 * above the canvas: the section planes' arrow (section-plane-handle.ts) and the
 * joints' arrow and arc (joint-handle.ts). One visual language: amber like
 * Mayo's handles, thin lines on a fine white halo, a constant size on screen
 * whatever the model's size or the zoom.
 */
import * as THREE from "three";

const SVG_NS = "http://www.w3.org/2000/svg";

/** Pointer travel (CSS px) that turns a press into a drag. */
export const DRAG_THRESHOLD_PX = 5;
/** Longest and shortest arrow (CSS px); near a viewport edge the shaft shortens. */
export const ARROW_LENGTH = 94;
export const MIN_ARROW_LENGTH = 26;
/** Radius of an arrow base's hit area (CSS px). */
export const BASE_HIT_RADIUS = 13;
/** Amber, the colour of Mayo's section handles, and lighter while hovered or dragged. */
export const HANDLE_COLOR = "rgb(226, 173, 65)";
export const HANDLE_COLOR_HOT = "rgb(240, 200, 110)";
/** The fill of a selected handle's base disc. */
export const HANDLE_FILL = "rgba(226, 173, 65, 0.35)";
/** Arrowhead: length along the shaft and half width (CSS px). */
export const TIP_LENGTH = 13;
export const TIP_HALF_WIDTH = 4.5;

/** The fine white halo under every line: readable on the model and the background alike. */
export const HALO_ATTRIBUTES = {
  stroke: "rgba(255,255,255,0.86)",
  "stroke-width": 3,
  "stroke-linecap": "round",
  "stroke-linejoin": "round",
  fill: "none",
} as const;
export const LINE_ATTRIBUTES = {
  "stroke-width": 1.25,
  "stroke-linecap": "round",
  "stroke-linejoin": "round",
} as const;

export function svg<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attributes: Record<string, string | number>,
): SVGElementTagNameMap[K] {
  const element = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attributes)) {
    element.setAttribute(key, String(value));
  }
  return element;
}

/** An overlay above the canvas that takes the pointer only on its hit shapes. */
export function createOverlay(className: string): SVGSVGElement {
  const overlay = svg("svg", {});
  overlay.classList.add(className);
  Object.assign(overlay.style, {
    position: "absolute",
    overflow: "visible",
    pointerEvents: "none",
    zIndex: "50",
  });
  return overlay;
}

/** Put the overlay exactly over the canvas (CSS px). */
export function fitOverlay(
  overlay: SVGSVGElement,
  canvas: HTMLCanvasElement,
): void {
  overlay.style.left = `${canvas.offsetLeft}px`;
  overlay.style.top = `${canvas.offsetTop}px`;
  overlay.setAttribute("width", String(canvas.clientWidth));
  overlay.setAttribute("height", String(canvas.clientHeight));
}

/** A camera that no longer follows the live one (for the duration of a drag). */
export function freezeCamera(camera: THREE.Camera): THREE.Camera {
  const frozen = camera.clone();
  frozen.matrixWorld.copy(camera.matrixWorld);
  frozen.matrixWorldInverse.copy(camera.matrixWorldInverse);
  frozen.projectionMatrix.copy(camera.projectionMatrix);
  frozen.projectionMatrixInverse.copy(camera.projectionMatrixInverse);
  frozen.matrixAutoUpdate = false;
  return frozen;
}

export function setLine(
  element: SVGLineElement,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): void {
  element.setAttribute("x1", x1.toFixed(2));
  element.setAttribute("y1", y1.toFixed(2));
  element.setAttribute("x2", x2.toFixed(2));
  element.setAttribute("y2", y2.toFixed(2));
}

/** The `points` of an arrowhead whose tip is at (x, y), pointing along the unit (dx, dy). */
export function tipPoints(
  x: number,
  y: number,
  dx: number,
  dy: number,
): string {
  const back = { x: x - dx * TIP_LENGTH, y: y - dy * TIP_LENGTH };
  const side = { x: -dy * TIP_HALF_WIDTH, y: dx * TIP_HALF_WIDTH };
  return [
    [x, y],
    [back.x + side.x, back.y + side.y],
    [back.x - side.x, back.y - side.y],
  ]
    .map((p) => p.map((v) => v.toFixed(2)).join(","))
    .join(" ");
}

/**
 * The arrow of a handle, drawn from its base at (0, 0) of the group it lives in
 * (the owner translates the group onto the anchor): a small circle as the base,
 * a short foot across it, the shaft and a filled tip. `arrowHit` and `baseHit`
 * are invisible but take the pointer; the owner listens on them.
 */
export class ArrowGlyph {
  readonly arrowHit: SVGLineElement;
  readonly baseHit: SVGCircleElement;
  private readonly shaftHalo: SVGLineElement;
  private readonly footHalo: SVGLineElement;
  private readonly baseHalo: SVGCircleElement;
  private readonly shaft: SVGLineElement;
  private readonly foot: SVGLineElement;
  private readonly base: SVGCircleElement;
  private readonly tip: SVGPolygonElement;

  /** `classPrefix` names the hit shapes `<prefix>_arrow` and `<prefix>_base`, for the CSS cursors. */
  constructor(group: SVGGElement, classPrefix: string) {
    this.shaftHalo = svg("line", HALO_ATTRIBUTES);
    this.footHalo = svg("line", HALO_ATTRIBUTES);
    this.baseHalo = svg("circle", { ...HALO_ATTRIBUTES, r: 6.5 });
    this.shaft = svg("line", LINE_ATTRIBUTES);
    this.foot = svg("line", LINE_ATTRIBUTES);
    this.base = svg("circle", { ...LINE_ATTRIBUTES, r: 6.5 });
    this.tip = svg("polygon", { stroke: "white", "stroke-width": 0.8 });
    // Invisible but hit-testable: only the handle itself takes the pointer, the
    // rest of the viewport stays free for picking and navigation.
    this.arrowHit = svg("line", {
      class: `${classPrefix}_arrow`,
      stroke: "transparent",
      "stroke-width": 12,
      "stroke-linecap": "round",
    });
    this.baseHit = svg("circle", {
      class: `${classPrefix}_base`,
      r: BASE_HIT_RADIUS,
      fill: "transparent",
    });
    group.append(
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
  }

  /** Draw the arrow along the unit screen direction `d`, `length` px long. */
  paint(
    d: { x: number; y: number },
    length: number,
    color: string,
    filledBase: boolean,
  ): void {
    const side = { x: -d.y, y: d.x };
    const L = length;
    for (const el of [this.shaftHalo, this.shaft]) {
      setLine(el, d.x * 13, d.y * 13, d.x * (L - 11), d.y * (L - 11));
    }
    setLine(this.arrowHit, d.x * 13, d.y * 13, d.x * L, d.y * L);
    for (const el of [this.footHalo, this.foot]) {
      setLine(el, -side.x * 11, -side.y * 11, side.x * 11, side.y * 11);
    }
    this.tip.setAttribute("points", tipPoints(d.x * L, d.y * L, d.x, d.y));
    this.tip.setAttribute("fill", color);
    for (const el of [this.shaft, this.foot, this.base]) {
      el.setAttribute("stroke", color);
    }
    this.base.setAttribute("fill", filledBase ? HANDLE_FILL : "transparent");
  }
}
