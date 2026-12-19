/**
 * The handle of the selected joint (joint-gizmos.ts), drawn in an SVG overlay
 * above the canvas in the section planes' visual language
 * (viewport-handle.ts): amber, thin lines on a white halo, a constant size on
 * screen.
 *
 * - Prismatic: the section planes' arrow, standing on the joint's part where
 *   it was clicked and pointing along the travel (toward higher values).
 * - Revolute: a short arc of a circle around the axis, at the height of the
 *   click, with arrowheads at both ends, and a small disc where the axis is.
 *   The arc's middle points at the clicked spot, so the arc turns with the
 *   part as the joint turns; its radius on screen is constant.
 *
 * While the handle is hovered or dragged it lights up and shows the joint's
 * value in a small label and its limits faintly: the travel along the axis
 * with ticks at its ends, or the arc between the limits with ticks.
 *
 * This class only draws and reports presses; the owner (the controller in
 * joint-gizmos.ts) drags, through {@link JointHandleEvents}.
 */
import * as THREE from "three";
import { worldPerPixel } from "../rendering/clip-style.js";
import {
  ARROW_LENGTH,
  ArrowGlyph,
  HALO_ATTRIBUTES,
  HANDLE_COLOR,
  HANDLE_COLOR_HOT,
  HANDLE_FILL,
  LINE_ATTRIBUTES,
  MIN_ARROW_LENGTH,
  TIP_LENGTH,
  createOverlay,
  fitOverlay,
  setLine,
  svg,
  tipPoints,
} from "./viewport-handle.js";

/** What the handle needs of a joint: its axis through a point, its value and limits. */
export interface JointHandleShape {
  kind: "revolute" | "prismatic";
  /** Unit axis. */
  axis: THREE.Vector3;
  /** Revolute: the point of the axis level with the anchor. Prismatic: the anchor. */
  center: THREE.Vector3;
  /** Unit vector perpendicular to the axis, from the axis toward the anchor (revolute). */
  zero: THREE.Vector3;
  value: number;
  limits: [number, number];
}

export interface JointHandleEvents {
  /** A left press on the handle, at `grab` (the world point of the handle there). */
  pressed(event: PointerEvent, grab: THREE.Vector3): void;
  /** The pointer came onto (true) or left (false) the handle. */
  hovered(on: boolean): void;
}

/** Radius of the revolute arc (CSS px): a bit shorter than the section arrow. */
const ARC_RADIUS = 62;
/** Half the angle the arc spans (degrees). */
const ARC_HALF_ANGLE = 55;
const ARC_SAMPLES = 40;
/** Radius of the disc on the axis, and half the length of the axis stub through it (CSS px). */
const AXIS_DISC_RADIUS = 4;
const AXIS_STUB = 11;
/** The limits (and the travel) are drawn this faint. */
const LIMITS_OPACITY = 0.55;
/** Half the length of the ticks at the limits (CSS px). */
const LIMIT_TICK = 5;
const EDGE_MARGIN = 10;

type Screen = { x: number; y: number };

export class JointHandle {
  readonly overlay: SVGSVGElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly events: JointHandleEvents;

  // Prismatic: the section planes' arrow in its own group, translated onto the anchor.
  private readonly arrowGroup: SVGGElement;
  private readonly arrow: ArrowGlyph;
  // Revolute: drawn in canvas coordinates, projected each layout.
  private readonly arcGroup: SVGGElement;
  private readonly arcHalo: SVGPolylineElement;
  private readonly arc: SVGPolylineElement;
  private readonly tips: [SVGPolygonElement, SVGPolygonElement];
  private readonly stubHalo: SVGLineElement;
  private readonly stub: SVGLineElement;
  private readonly spokeHalo: SVGLineElement;
  private readonly spoke: SVGLineElement;
  private readonly discHalo: SVGCircleElement;
  private readonly disc: SVGCircleElement;
  private readonly arcHit: SVGPolylineElement;
  // Both: the limits and the value, while hovered or dragged.
  private readonly limits: SVGGElement;
  private readonly label: SVGTextElement;

  private kind: "revolute" | "prismatic" | null = null;
  /** The world points of the arc as last laid out (revolute), to find the grabbed one. */
  private arcWorld: THREE.Vector3[] = [];
  private arcScreen: Screen[] = [];
  private anchorWorld = new THREE.Vector3();
  /** Where a test or host presses to grab the handle (canvas px); null while hidden. */
  private pressAt: Screen | null = null;

  constructor(
    parent: HTMLElement,
    canvas: HTMLCanvasElement,
    events: JointHandleEvents,
  ) {
    this.canvas = canvas;
    this.events = events;
    this.overlay = createOverlay("tcv_joint_overlay");
    this.limits = svg("g", { opacity: LIMITS_OPACITY });

    this.arrowGroup = svg("g", { class: "tcv_joint_handle" });
    this.arrow = new ArrowGlyph(this.arrowGroup, "tcv_joint_handle");

    this.arcGroup = svg("g", { class: "tcv_joint_handle" });
    this.arcHalo = svg("polyline", HALO_ATTRIBUTES);
    this.arc = svg("polyline", { ...LINE_ATTRIBUTES, fill: "none" });
    this.tips = [
      svg("polygon", { stroke: "white", "stroke-width": 0.8 }),
      svg("polygon", { stroke: "white", "stroke-width": 0.8 }),
    ];
    this.stubHalo = svg("line", HALO_ATTRIBUTES);
    this.stub = svg("line", LINE_ATTRIBUTES);
    // A faint dashed radius from the axis to the arc ties the two together,
    // as the section arrow's shaft ties its tip to its base.
    this.spokeHalo = svg("line", {
      ...HALO_ATTRIBUTES,
      "stroke-width": 2.5,
      opacity: 0.7,
    });
    this.spoke = svg("line", {
      "stroke-width": 1,
      "stroke-dasharray": "2 3",
      opacity: 0.9,
    });
    this.discHalo = svg("circle", { ...HALO_ATTRIBUTES, r: AXIS_DISC_RADIUS });
    this.disc = svg("circle", { ...LINE_ATTRIBUTES, r: AXIS_DISC_RADIUS });
    this.arcHit = svg("polyline", {
      class: "tcv_joint_handle_arc",
      stroke: "transparent",
      "stroke-width": 14,
      "stroke-linecap": "round",
      fill: "none",
    });
    this.arcGroup.append(
      this.spokeHalo,
      this.spoke,
      this.stubHalo,
      this.discHalo,
      this.arcHalo,
      this.stub,
      this.disc,
      this.arc,
      ...this.tips,
      this.arcHit,
    );

    this.label = svg("text", {
      class: "tcv_joint_label",
      "font-size": 11,
      "font-family": "system-ui, sans-serif",
      fill: "rgb(60, 45, 15)",
      stroke: "rgba(255,255,255,0.9)",
      "stroke-width": 3,
      "paint-order": "stroke",
      "dominant-baseline": "middle",
    });
    this.overlay.append(
      this.limits,
      this.arcGroup,
      this.arrowGroup,
      this.label,
    );

    for (const target of [
      this.arrow.arrowHit,
      this.arrow.baseHit,
      this.arcHit,
    ] as SVGElement[]) {
      target.addEventListener("pointerdown", this.onPointerDown);
      target.addEventListener("pointerenter", () => this.events.hovered(true));
      target.addEventListener("pointerleave", () => this.events.hovered(false));
    }
    this.hide();
    parent.append(this.overlay);
  }

  dispose(): void {
    this.overlay.remove();
  }

  hide(): void {
    this.overlay.style.display = "none";
    this.pressAt = null;
    this.kind = null;
  }

  /** Canvas point (CSS px) on the handle to press it; null while hidden. */
  get pressPoint(): Screen | null {
    return this.pressAt === null ? null : { ...this.pressAt };
  }

  /**
   * Draw the handle for `shape` as seen by `camera`; `label` is the joint's
   * name and value, `hot` lights it and shows the label and the limits.
   */
  layout(
    shape: JointHandleShape,
    camera: THREE.Camera,
    label: string,
    hot: boolean,
  ): void {
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    camera.updateMatrixWorld();
    const center = project(camera, shape.center, width, height);
    if (center === null || width === 0 || height === 0) return this.hide();
    fitOverlay(this.overlay, this.canvas);
    this.overlay.style.display = "";
    this.kind = shape.kind;
    const color = hot ? HANDLE_COLOR_HOT : HANDLE_COLOR;
    this.limits.replaceChildren();
    const unitsPerPixel = worldPerPixel(camera, shape.center, height);
    const labelAt =
      shape.kind === "prismatic"
        ? this.layoutArrow(shape, camera, center, width, height, color, hot)
        : this.layoutArc(shape, camera, center, unitsPerPixel, color, hot);
    this.arrowGroup.style.display = shape.kind === "prismatic" ? "" : "none";
    this.arcGroup.style.display = shape.kind === "revolute" ? "" : "none";

    this.label.style.display = hot ? "" : "none";
    if (hot) {
      this.label.textContent = label;
      // Beside the handle, on the side away from the base, and kept in view.
      const right = labelAt.direction.x >= -0.2;
      this.label.setAttribute("text-anchor", right ? "start" : "end");
      const x = THREE.MathUtils.clamp(labelAt.point.x, 4, width - 4);
      const y = THREE.MathUtils.clamp(labelAt.point.y, 8, height - 8);
      this.label.setAttribute("x", x.toFixed(1));
      this.label.setAttribute("y", y.toFixed(1));
    }
  }

  /** The prismatic arrow; returns where its label goes. */
  private layoutArrow(
    shape: JointHandleShape,
    camera: THREE.Camera,
    anchor: Screen,
    width: number,
    height: number,
    color: string,
    hot: boolean,
  ): { point: Screen; direction: Screen } {
    this.anchorWorld.copy(shape.center);
    // The axis's direction on screen; seen end-on, straight up, the way the
    // drag's screen fallback reads a drag (up for more).
    const unitsPerPixel = worldPerPixel(camera, shape.center, height);
    const ahead = project(
      camera,
      shape.center.clone().addScaledVector(shape.axis, 10 * unitsPerPixel),
      width,
      height,
    );
    let d: Screen = { x: 0, y: -1 };
    if (ahead !== null) {
      const dx = ahead.x - anchor.x;
      const dy = ahead.y - anchor.y;
      const length = Math.hypot(dx, dy);
      if (length > 1) d = { x: dx / length, y: dy / length };
    }
    // As the section arrow: the shaft shortens near a viewport edge.
    let available = ARROW_LENGTH;
    if (d.x > 1e-6)
      available = Math.min(available, (width - EDGE_MARGIN - anchor.x) / d.x);
    else if (d.x < -1e-6)
      available = Math.min(available, (EDGE_MARGIN - anchor.x) / d.x);
    if (d.y > 1e-6)
      available = Math.min(available, (height - EDGE_MARGIN - anchor.y) / d.y);
    else if (d.y < -1e-6)
      available = Math.min(available, (EDGE_MARGIN - anchor.y) / d.y);
    const length = Math.min(
      ARROW_LENGTH,
      Math.max(MIN_ARROW_LENGTH, available),
    );
    this.arrowGroup.setAttribute(
      "transform",
      `translate(${anchor.x.toFixed(2)} ${anchor.y.toFixed(2)})`,
    );
    this.arrow.paint(d, length, color, true);
    this.pressAt = {
      x: anchor.x + d.x * length * 0.6,
      y: anchor.y + d.y * length * 0.6,
    };

    if (hot) {
      // The travel between the limits, along the axis through the anchor.
      const [lo, hi] = shape.limits;
      const at = (value: number): Screen | null =>
        project(
          camera,
          shape.center.clone().addScaledVector(shape.axis, value - shape.value),
          width,
          height,
        );
      const start = at(lo);
      const end = at(hi);
      if (start !== null && end !== null) {
        this.limitLine(start, end, color);
        for (const p of [start, end]) {
          this.limitLine(
            { x: p.x - d.y * LIMIT_TICK, y: p.y + d.x * LIMIT_TICK },
            { x: p.x + d.y * LIMIT_TICK, y: p.y - d.x * LIMIT_TICK },
            color,
          );
        }
      }
    }
    return {
      point: {
        x: anchor.x + d.x * (length + 8) + (d.x >= -0.2 ? 2 : -2),
        y: anchor.y + d.y * (length + 8),
      },
      direction: d,
    };
  }

  /** The revolute arc; returns where its label goes. */
  private layoutArc(
    shape: JointHandleShape,
    camera: THREE.Camera,
    center: Screen,
    unitsPerPixel: number,
    color: string,
    hot: boolean,
  ): { point: Screen; direction: Screen } {
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    const radius = ARC_RADIUS * unitsPerPixel;
    const pointAt = (degrees: number, zero: THREE.Vector3): THREE.Vector3 => {
      const theta = THREE.MathUtils.degToRad(degrees);
      const across = shape.axis.clone().cross(zero);
      return shape.center
        .clone()
        .addScaledVector(zero, radius * Math.cos(theta))
        .addScaledVector(across, radius * Math.sin(theta));
    };
    const sample = (zero: THREE.Vector3): THREE.Vector3[] =>
      Array.from({ length: ARC_SAMPLES + 1 }, (_, i) =>
        pointAt(-ARC_HALF_ANGLE + (2 * ARC_HALF_ANGLE * i) / ARC_SAMPLES, zero),
      );
    const onScreen = (points: THREE.Vector3[]): Screen[] =>
      points.map((p) => project(camera, p, width, height) ?? center);
    const chord = (points: Screen[]): number =>
      Math.hypot(
        points[0].x - points[points.length - 1].x,
        points[0].y - points[points.length - 1].y,
      );

    // The arc's middle points at the clicked spot. Seen from where that
    // stretch of the circle is foreshortened to a stub (it points at or away
    // from the camera), the arc moves round to the side that faces the camera,
    // which is the longest on screen; the drag works the same either way.
    let world = sample(shape.zero);
    let screen = onScreen(world);
    const full =
      2 * ARC_RADIUS * Math.sin(THREE.MathUtils.degToRad(ARC_HALF_ANGLE));
    if (chord(screen) < 0.45 * full) {
      const toCamera = new THREE.Vector3()
        .setFromMatrixPosition(camera.matrixWorld)
        .sub(shape.center);
      if (camera instanceof THREE.OrthographicCamera) {
        camera.getWorldDirection(toCamera).negate();
      }
      const facing = toCamera.addScaledVector(
        shape.axis,
        -toCamera.dot(shape.axis),
      );
      if (facing.lengthSq() > 1e-12) {
        const candidate = sample(facing.normalize());
        const candidateScreen = onScreen(candidate);
        if (chord(candidateScreen) > chord(screen)) {
          world = candidate;
          screen = candidateScreen;
        }
      }
    }
    this.arcWorld = world;
    this.arcScreen = screen;

    // The arc, trimmed at both ends under the arrowheads.
    const trimmed = trim(screen, TIP_LENGTH - 2);
    const points = trimmed
      .map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`)
      .join(" ");
    for (const el of [this.arcHalo, this.arc])
      el.setAttribute("points", points);
    this.arcHit.setAttribute(
      "points",
      screen.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(" "),
    );
    this.arc.setAttribute("stroke", color);
    const ends: [Screen, Screen][] = [
      [screen[0], screen[2]],
      [screen[screen.length - 1], screen[screen.length - 3]],
    ];
    ends.forEach(([tip, before], i) => {
      const dx = tip.x - before.x;
      const dy = tip.y - before.y;
      const length = Math.hypot(dx, dy) || 1;
      this.tips[i].setAttribute(
        "points",
        tipPoints(tip.x, tip.y, dx / length, dy / length),
      );
      this.tips[i].setAttribute("fill", color);
    });

    // The disc where the axis is, and a short stub along it.
    for (const el of [this.disc, this.discHalo]) {
      el.setAttribute("cx", center.x.toFixed(2));
      el.setAttribute("cy", center.y.toFixed(2));
    }
    this.disc.setAttribute("stroke", color);
    this.disc.setAttribute("fill", HANDLE_FILL);
    const along = project(
      camera,
      shape.center.clone().addScaledVector(shape.axis, 10 * unitsPerPixel),
      width,
      height,
    );
    let stub = { x: 0, y: 0 };
    if (along !== null) {
      const dx = along.x - center.x;
      const dy = along.y - center.y;
      const length = Math.hypot(dx, dy);
      // Seen nearly end-on the stub would be a dot: the disc says enough.
      if (length > 3)
        stub = { x: (dx / length) * AXIS_STUB, y: (dy / length) * AXIS_STUB };
    }
    for (const el of [this.stub, this.stubHalo]) {
      setLine(
        el,
        center.x - stub.x,
        center.y - stub.y,
        center.x + stub.x,
        center.y + stub.y,
      );
    }
    this.stub.setAttribute("stroke", color);
    const middle = screen[ARC_SAMPLES / 2];
    this.pressAt = { ...middle };
    const spoke = { x: middle.x - center.x, y: middle.y - center.y };
    const spokeLength = Math.hypot(spoke.x, spoke.y);
    const gap = AXIS_DISC_RADIUS + 2;
    for (const el of [this.spoke, this.spokeHalo]) {
      el.style.display = spokeLength > 2 * gap ? "" : "none";
      if (spokeLength > 2 * gap) {
        setLine(
          el,
          center.x + (spoke.x / spokeLength) * gap,
          center.y + (spoke.y / spokeLength) * gap,
          middle.x - (spoke.x / spokeLength) * 2,
          middle.y - (spoke.y / spokeLength) * 2,
        );
      }
    }
    this.spoke.setAttribute("stroke", color);

    if (hot) {
      // The range between the limits, on the same circle, counted from the
      // value now (`zero`, which the arc's middle shows unless it moved round
      // to face the camera). The whole turn or more has no limits to show.
      const [lo, hi] = shape.limits;
      if (hi - lo < 360) {
        const zero = shape.zero;
        const from = lo - shape.value;
        const to = hi - shape.value;
        const steps = Math.max(2, Math.ceil(Math.abs(to - from) / 4));
        const range = Array.from({ length: steps + 1 }, (_, i) =>
          project(
            camera,
            pointAt(from + ((to - from) * i) / steps, zero),
            width,
            height,
          ),
        ).filter((p): p is Screen => p !== null);
        const line = svg("polyline", {
          points: range
            .map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`)
            .join(" "),
          stroke: color,
          "stroke-width": 1,
          fill: "none",
        });
        this.limits.append(line);
        for (const limit of [from, to]) {
          const inner = project(
            camera,
            pointAt(limit, zero).lerp(shape.center, 0.12),
            width,
            height,
          );
          const outer = project(
            camera,
            pointAt(limit, zero).addScaledVector(
              pointAt(limit, zero).sub(shape.center),
              0.12,
            ),
            width,
            height,
          );
          if (inner !== null && outer !== null)
            this.limitLine(inner, outer, color);
        }
      }
    }
    // The label beyond the arc's middle, away from the axis.
    const out = { x: middle.x - center.x, y: middle.y - center.y };
    const outLength = Math.hypot(out.x, out.y) || 1;
    const direction = { x: out.x / outLength, y: out.y / outLength };
    return {
      point: { x: middle.x + direction.x * 12, y: middle.y + direction.y * 12 },
      direction,
    };
  }

  private limitLine(a: Screen, b: Screen, color: string): void {
    const line = svg("line", {
      stroke: color,
      "stroke-width": 1,
      "stroke-linecap": "round",
    });
    setLine(line, a.x, a.y, b.x, b.y);
    this.limits.append(line);
  }

  private onPointerDown = (event: PointerEvent): void => {
    if (
      event.button !== 0 ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      event.metaKey
    ) {
      return;
    }
    // A press on the arc grabs the sampled point of it nearest the pointer;
    // one on the arrow grabs the axis through the anchor (only the axis line
    // matters for a prismatic drag).
    let grab = this.anchorWorld.clone();
    if (this.kind === "revolute" && this.arcWorld.length > 0) {
      const rect = this.canvas.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      let best = 0;
      this.arcScreen.forEach((p, i) => {
        const q = this.arcScreen[best];
        if (Math.hypot(p.x - x, p.y - y) < Math.hypot(q.x - x, q.y - y))
          best = i;
      });
      grab = this.arcWorld[best].clone();
    }
    event.preventDefault();
    event.stopPropagation();
    this.events.pressed(event, grab);
  };
}

/** A world point on the canvas (CSS px); null behind the camera. */
function project(
  camera: THREE.Camera,
  point: THREE.Vector3,
  width: number,
  height: number,
): Screen | null {
  const ndc = point.clone().project(camera);
  if (!(ndc.z >= -1 && ndc.z <= 1)) return null;
  return { x: ((ndc.x + 1) * width) / 2, y: ((1 - ndc.y) * height) / 2 };
}

/** The polyline without `cut` px at each end (it may come back shorter than two points apart). */
function trim(points: Screen[], cut: number): Screen[] {
  const cutStart = (line: Screen[]): Screen[] => {
    let left = cut;
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1];
      const b = line[i];
      const step = Math.hypot(b.x - a.x, b.y - a.y);
      if (step >= left) {
        const t = step === 0 ? 0 : left / step;
        return [
          { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t },
          ...line.slice(i),
        ];
      }
      left -= step;
    }
    return [line[line.length - 1]];
  };
  return cutStart(cutStart(points).reverse()).reverse();
}
