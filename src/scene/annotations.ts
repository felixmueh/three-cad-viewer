import * as THREE from "three";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { LABEL_NOTE_KEY } from "./moves.js";

// =============================================================================
// Data format (`shapes.annotations`, root node only)
// =============================================================================

type Point3 = [number, number, number];

/** A linear dimension from `a` to `b`, labelled with `text`. */
export interface AnnotationDim {
  a: Point3;
  b: Point3;
  /** The label; the host formats the length when the user gives none. */
  text: string;
  color?: string | undefined;
  /** Moves the dimension line by this vector, with extension lines from `a` and `b`. */
  offset?: Point3 | undefined;
  /**
   * Paths of the groups the ends `a` and `b` are attached to, null for an end
   * that stays put: an end then travels with its group, as a label's
   * {@link AnnotationLabel.group}. When both ends are on one group the offset
   * turns with it.
   */
  groups?: [string | null, string | null] | undefined;
  /**
   * `text` is the length as built: the overlay shows the length between the
   * ends where they are drawn instead, formatted alike ("12.10"), so a gap
   * closes on screen as a joint turns.
   */
  measured?: boolean | undefined;
}

/** A text at a point, on a plate. */
export interface AnnotationLabel {
  at: Point3;
  text: string;
  color?: string | undefined;
  /**
   * Draw the plate away from `at`, with a leader line to it: `[dx, dy]` is an
   * offset in screen pixels (y up), `[x, y, z]` a model point for the plate.
   */
  leader?: [number, number] | Point3 | null | undefined;
  /**
   * Path of a group in the model tree that the label is attached to: it then
   * travels with the group when the group moves (a move loop, explode, the
   * model's animation). `at` and a model point `leader` are where the label is
   * with the group where it is drawn. While a move loop plays a move with a
   * `labelNote` for the group, the label shows that note after its text.
   */
  group?: string | undefined;
}

/** Edges to highlight, as segment pairs: [x0,y0,z0, x1,y1,z1, ...]. */
export interface AnnotationEdges {
  segments: number[];
  color?: string | undefined;
  /** Line width in pixels. */
  width?: number | undefined;
  /** Path of a group the edges travel with, as {@link AnnotationLabel.group}. */
  group?: string | undefined;
}

/** Faces to highlight, as a triangle mesh. */
export interface AnnotationFaces {
  vertices: number[];
  triangles: number[];
  color?: string | undefined;
  opacity?: number | undefined;
  /** Path of a group the faces travel with, as {@link AnnotationLabel.group}. */
  group?: string | undefined;
}

/**
 * A group an annotation is attached to, and its move since the model was
 * built. Every annotation point is given where it is as built, in model
 * coordinates; where it is drawn now is `move · point`, with
 * move = W · W0⁻¹ (W the group's world matrix now, W0 as built). That covers
 * every way the viewer moves a group (joint poses, explode, a move loop, the
 * model's animation), since each of them changes only the world matrix.
 */
class GroupFollower {
  readonly group: THREE.Object3D;
  private readonly fromBuilt: THREE.Matrix4;
  private readonly current = new THREE.Matrix4();

  /** @param group - a group of the model, where it is as built. */
  constructor(group: THREE.Object3D) {
    this.group = group;
    group.updateWorldMatrix(true, false);
    this.fromBuilt = group.matrixWorld.clone().invert();
  }

  /** The group's move from as built to where it is drawn now. */
  move(): THREE.Matrix4 {
    this.group.updateWorldMatrix(true, false);
    return this.current.multiplyMatrices(
      this.group.matrixWorld,
      this.fromBuilt,
    );
  }
}

/**
 * The followers of the groups some annotations name, by path; a path the model
 * does not have is left out, and its annotations stay put.
 */
function followersOf(
  paths: (string | null | undefined)[],
  groups: Record<string, THREE.Object3D>,
): Map<string, GroupFollower> {
  const followers = new Map<string, GroupFollower>();
  for (const path of paths) {
    if (path == null || followers.has(path)) continue;
    const group = groups[path];
    if (group !== undefined) followers.set(path, new GroupFollower(group));
  }
  return followers;
}

const _point = new THREE.Vector3();

/** `p` moved by `move`. */
function moved(p: Point3, move: THREE.Matrix4): Point3 {
  return _point
    .set(...p)
    .applyMatrix4(move)
    .toArray();
}

/** The length shown on a dimension: as the host formats it, two decimals. */
function formatLength(length: number): string {
  return length.toFixed(2);
}

/** The model's clip planes (updated in place) and its clip intersection mode. */
export interface AnnotationClipping {
  planes: THREE.Plane[];
  intersection: () => boolean;
}

/** Everything the annotation layer draws, as `shapes.annotations` carries it. */
export interface AnnotationsData {
  dims?: AnnotationDim[] | undefined;
  labels?: AnnotationLabel[] | undefined;
  edges?: AnnotationEdges[] | undefined;
  faces?: AnnotationFaces[] | undefined;
  /** A text in the top left corner. */
  caption?: string | null | undefined;
  /** Draw a scale bar in the bottom left corner. */
  scale_bar?: boolean | undefined;
  /** Factor on the text size. */
  text_scale?: number | undefined;
}

// =============================================================================
// Style, in CSS pixels
// =============================================================================

const DIM_COLOR = "#d9480f";
const LABEL_COLOR = "#1f1f1f";
const HIGHLIGHT_COLOR = "#ff00aa";
const FONT_FAMILY =
  "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif";
const FONT_PX = 15;
const LINE_PX = 2;
const ARROW_LENGTH_PX = 11;
const ARROW_HALF_WIDTH_PX = 4.5;
const HALO = "rgba(255,255,255,0.9)";
const PLATE_FILL = "rgba(255,255,255,0.93)";
const EDGE_WIDTH_PX = 5;
const FACE_OPACITY = 0.55;
/** Draws the layer after the model, its transparent parts included. */
const RENDER_ORDER = 100000;

// =============================================================================
// The overlay: dimensions and labels, drawn in 2D over the frame
// =============================================================================

interface ScreenPoint {
  x: number;
  y: number;
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Room kept between two plates, in pixels. */
const PLATE_MARGIN = 3;

/** A dimension line on screen, which plates keep clear of. */
interface Segment {
  a: ScreenPoint;
  b: ScreenPoint;
  /** Index of the dimension it belongs to, whose own text may sit on it. */
  owner: number;
}

/** Whether the segment from `a` to `b` crosses or touches the rectangle. */
function segmentHitsRect(a: ScreenPoint, b: ScreenPoint, r: Rect): boolean {
  // Liang-Barsky: clip the segment's parameter range to the four slabs
  let t0 = 0;
  let t1 = 1;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const slabs: [number, number][] = [
    [-dx, a.x - r.x],
    [dx, r.x + r.w - a.x],
    [-dy, a.y - r.y],
    [dy, r.y + r.h - a.y],
  ];
  for (const [p, q] of slabs) {
    if (p === 0) {
      if (q < 0) return false;
    } else {
      const t = q / p;
      if (p < 0) t0 = Math.max(t0, t);
      else t1 = Math.min(t1, t);
      if (t0 > t1) return false;
    }
  }
  return true;
}

const _v = new THREE.Vector3();
const _viewport = new THREE.Vector4();

/**
 * The 2D half of the layer: a canvas covering the frame that dimensions,
 * labels, the caption and the scale bar are drawn into, shown as a quad over
 * everything else.
 *
 * Drawn in the quad's onBeforeRender with the camera of that render, so every
 * render of the scene carries it: the live view, the screenshot and the
 * capture with a camera of its own. Its text and arrows have a constant size on
 * screen, face the camera, and are never hidden by the model.
 */
class AnnotationOverlay extends THREE.Mesh<
  THREE.PlaneGeometry,
  THREE.ShaderMaterial
> {
  private readonly data: AnnotationsData;
  private readonly center: THREE.Vector3;
  /** The groups labels and dimension ends are attached to, by path. */
  private readonly followers: Map<string, GroupFollower>;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly texture: THREE.CanvasTexture;
  private signature = "";
  /** The plates of the frame being drawn, which later plates keep clear of. */
  private placed: Rect[] = [];
  /** The dimension lines of the frame being drawn. */
  private segments: Segment[] = [];
  /** Plates are drawn last, over every line of the frame. */
  private plates: (() => void)[] = [];

  constructor(
    data: AnnotationsData,
    center: THREE.Vector3,
    groups: Record<string, THREE.Object3D>,
  ) {
    const canvas = document.createElement("canvas");
    canvas.width = 2;
    canvas.height = 2;
    const texture = new THREE.CanvasTexture(canvas);
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = false;
    texture.premultiplyAlpha = true;
    const material = new THREE.ShaderMaterial({
      uniforms: { map: { value: texture } },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }`,
      fragmentShader: `
        uniform sampler2D map;
        varying vec2 vUv;
        void main() {
          gl_FragColor = texture2D(map, vUv);
        }`,
      transparent: true,
      premultipliedAlpha: true,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    super(new THREE.PlaneGeometry(2, 2), material);
    this.name = "annotationOverlay";
    this.frustumCulled = false;
    this.renderOrder = RENDER_ORDER + 10;
    this.data = data;
    this.center = center.clone();
    // The groups are where they are as built: the model has just been made.
    this.followers = followersOf(
      [
        ...(data.labels ?? []).map((label) => label.group),
        ...(data.dims ?? []).flatMap((dim) => dim.groups ?? []),
      ],
      groups,
    );
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d")!;
    this.texture = texture;
  }

  override onBeforeRender(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
  ): void {
    // Passes that render the scene with a material of their own (Studio's
    // shadow mask) would draw the quad as a square at the origin: draw nothing.
    if (scene.overrideMaterial !== null) {
      this.geometry.setDrawRange(0, 0);
      return;
    }
    this.geometry.setDrawRange(0, Infinity);

    renderer.getViewport(_viewport);
    const dpr = renderer.getPixelRatio();
    const width = _viewport.z;
    const height = _viewport.w;
    if (width < 1 || height < 1) return;

    camera.updateMatrixWorld();
    const groupPlaces: (number | string)[] = [];
    for (const { group } of this.followers.values()) {
      group.updateWorldMatrix(true, false);
      groupPlaces.push(...group.matrixWorld.elements);
      // A loop that stops with the group at rest changes no place, only the note.
      groupPlaces.push(String(group.userData[LABEL_NOTE_KEY] ?? ""));
    }
    const signature = [
      width,
      height,
      dpr,
      ...camera.matrixWorld.elements,
      ...camera.projectionMatrix.elements,
      ...groupPlaces,
    ].join(",");
    if (signature === this.signature) return;
    this.signature = signature;

    const w = Math.round(width * dpr);
    const h = Math.round(height * dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      // A canvas of another size needs a new texture on the GPU.
      this.texture.dispose();
    }
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.draw(camera, width, height);
    this.texture.needsUpdate = true;
  }

  private get textScale(): number {
    return this.data.text_scale ?? 1;
  }

  private font(): string {
    return `600 ${FONT_PX * this.textScale}px ${FONT_FAMILY}`;
  }

  private project(
    p: Point3,
    camera: THREE.Camera,
    width: number,
    height: number,
  ): ScreenPoint | null {
    _v.set(p[0], p[1], p[2]).project(camera);
    // behind a perspective camera
    if (_v.z > 1 || !Number.isFinite(_v.x) || !Number.isFinite(_v.y)) {
      return null;
    }
    return { x: ((_v.x + 1) / 2) * width, y: ((1 - _v.y) / 2) * height };
  }

  private draw(camera: THREE.Camera, width: number, height: number): void {
    const project = (p: Point3) => this.project(p, camera, width, height);
    this.placed = [];
    this.plates = [];
    const dims = (this.data.dims ?? []).map((dim) => this.dimNow(dim));
    this.segments = dims.flatMap((dim, i) => {
      const ends = this.dimEnds(dim, project);
      if (ends === null) return [];
      const [a, b] = ends;
      // with the tails of arrows that point in from outside
      const l = Math.hypot(b.x - a.x, b.y - a.y);
      const tail = l < 2 * ARROW_LENGTH_PX + 6 ? 2 * ARROW_LENGTH_PX + 10 : 0;
      const ux = l > 0 ? (b.x - a.x) / l : 0;
      const uy = l > 0 ? (b.y - a.y) / l : 0;
      return [
        {
          a: { x: a.x - ux * tail, y: a.y - uy * tail },
          b: { x: b.x + ux * tail, y: b.y + uy * tail },
          owner: i,
        },
      ];
    });
    if (this.data.caption) this.drawCaption(this.data.caption);
    if (this.data.scale_bar) this.drawScaleBar(camera, width, height);
    // Labels first: they mark a point and move only when they must; a
    // dimension's text has more places to go.
    for (const label of this.data.labels ?? []) {
      this.drawLabel(this.labelNow(label), project);
    }
    dims.forEach((dim, i) => this.drawDim(dim, i, project));
    for (const plate of this.plates) plate();
  }

  // ---------------------------------------------------------------- primitives

  /** A stroke with a white halo under it, so it reads on any background. */
  private stroke(
    points: ScreenPoint[],
    color: string,
    lineWidth: number = LINE_PX,
  ): void {
    const ctx = this.ctx;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (const [style, extra] of [
      [HALO, 3],
      [color, 0],
    ] as const) {
      ctx.beginPath();
      ctx.moveTo(points[0].x, points[0].y);
      for (const p of points.slice(1)) ctx.lineTo(p.x, p.y);
      ctx.strokeStyle = style;
      ctx.lineWidth = lineWidth + extra;
      ctx.stroke();
    }
  }

  /** An arrowhead with its tip at `tip`, pointing along the unit vector (ux, uy). */
  private arrow(tip: ScreenPoint, ux: number, uy: number, color: string): void {
    const ctx = this.ctx;
    const l = ARROW_LENGTH_PX;
    const hw = ARROW_HALF_WIDTH_PX;
    const bx = tip.x - ux * l;
    const by = tip.y - uy * l;
    ctx.beginPath();
    ctx.moveTo(tip.x, tip.y);
    ctx.lineTo(bx - uy * hw, by + ux * hw);
    ctx.lineTo(bx + uy * hw, by - ux * hw);
    ctx.closePath();
    ctx.lineJoin = "round";
    ctx.strokeStyle = HALO;
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.fill();
  }

  private dot(p: ScreenPoint, color: string, radius: number = 3): void {
    const ctx = this.ctx;
    ctx.beginPath();
    ctx.arc(p.x, p.y, radius, 0, 2 * Math.PI);
    ctx.strokeStyle = HALO;
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.fill();
  }

  /** Width and height of the plate a text is drawn on. */
  private plateSize(text: string): { w: number; h: number } {
    const ctx = this.ctx;
    ctx.font = this.font();
    const size = FONT_PX * this.textScale;
    return { w: ctx.measureText(text).width + size * 0.9, h: size * 1.6 };
  }

  /**
   * The first of `candidates` (plate centres) where the plate of `text` is
   * clear of the plates placed so far, or the first if none is; recorded as
   * placed.
   */
  private place(
    candidates: ScreenPoint[],
    text: string,
    owner: number = -1,
  ): ScreenPoint {
    const { w, h } = this.plateSize(text);
    const rect = (c: ScreenPoint): Rect => ({
      x: c.x - w / 2 - PLATE_MARGIN,
      y: c.y - h / 2 - PLATE_MARGIN,
      w: w + 2 * PLATE_MARGIN,
      h: h + 2 * PLATE_MARGIN,
    });
    const overlaps = (r: Rect) =>
      this.placed.some(
        (o) =>
          r.x < o.x + o.w &&
          o.x < r.x + r.w &&
          r.y < o.y + o.h &&
          o.y < r.y + r.h,
      );
    const crosses = (r: Rect) =>
      this.segments.some(
        (seg) => seg.owner !== owner && segmentHitsRect(seg.a, seg.b, r),
      );
    // the area a rectangle shares with the plates placed so far
    const overlap = (r: Rect) =>
      this.placed.reduce(
        (sum, o) =>
          sum +
          Math.max(0, Math.min(r.x + r.w, o.x + o.w) - Math.max(r.x, o.x)) *
            Math.max(0, Math.min(r.y + r.h, o.y + o.h) - Math.max(r.y, o.y)),
        0,
      );
    const chosen =
      candidates.find((c) => !overlaps(rect(c)) && !crosses(rect(c))) ??
      candidates.find((c) => !overlaps(rect(c))) ??
      candidates.reduce((best, c) =>
        overlap(rect(c)) < overlap(rect(best)) ? c : best,
      );
    this.placed.push(rect(chosen));
    return chosen;
  }

  /** Draw a plate once the lines of the frame are drawn. */
  private queuePlate(
    c: ScreenPoint,
    text: string,
    textColor: string,
    borderColor: string,
  ): void {
    this.plates.push(() => this.plate(c, text, textColor, borderColor));
  }

  /** A text on a white plate, centred at `c` (or left aligned at it). */
  private plate(
    c: ScreenPoint,
    text: string,
    textColor: string,
    borderColor: string,
    alignLeft: boolean = false,
  ): void {
    const ctx = this.ctx;
    const { w, h } = this.plateSize(text);
    const x = alignLeft ? c.x : c.x - w / 2;
    const y = c.y - h / 2;
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.fillStyle = PLATE_FILL;
    ctx.fill();
    ctx.strokeStyle = borderColor;
    ctx.lineWidth = 1.25;
    ctx.stroke();
    ctx.font = this.font();
    ctx.fillStyle = textColor;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, x + w / 2, c.y + 0.5);
  }

  // --------------------------------------------------------------- annotations

  /** The ends of a dimension line on screen, moved by its offset. */
  private dimEnds(
    dim: AnnotationDim,
    project: (p: Point3) => ScreenPoint | null,
  ): [ScreenPoint, ScreenPoint] | null {
    const offset = dim.offset;
    const shifted = (p: Point3): Point3 =>
      offset ? [p[0] + offset[0], p[1] + offset[1], p[2] + offset[2]] : p;
    const a = project(shifted(dim.a));
    const b = project(shifted(dim.b));
    return a === null || b === null ? null : [a, b];
  }

  private drawDim(
    dim: AnnotationDim,
    index: number,
    project: (p: Point3) => ScreenPoint | null,
  ): void {
    const color = dim.color ?? DIM_COLOR;
    const offset = dim.offset;
    const ends = this.dimEnds(dim, project);
    if (ends === null) return;
    const [a, b] = ends;

    if (offset) {
      // extension lines from the measured points past the dimension line
      for (const [p0, p1] of [
        [project(dim.a), a],
        [project(dim.b), b],
      ] as const) {
        if (p0 === null) continue;
        const dx = p1.x - p0.x;
        const dy = p1.y - p0.y;
        const l = Math.hypot(dx, dy);
        if (l < 1) continue;
        const ux = dx / l;
        const uy = dy / l;
        this.stroke(
          [
            { x: p0.x + ux * 3, y: p0.y + uy * 3 },
            { x: p1.x + ux * 6, y: p1.y + uy * 6 },
          ],
          color,
          1.25,
        );
      }
    }

    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = Math.hypot(dx, dy);
    const { w, h } = this.plateSize(dim.text);
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };

    if (length < 1) {
      // seen end on: a dot and the label beside it
      this.dot(a, color);
      const c = this.place(
        [
          { x: a.x, y: a.y - h / 2 - 8 },
          { x: a.x, y: a.y + h / 2 + 8 },
          { x: a.x + w / 2 + 8, y: a.y },
          { x: a.x - w / 2 - 8, y: a.y },
        ],
        dim.text,
        index,
      );
      this.queuePlate(c, dim.text, color, color);
      return;
    }

    const ux = dx / length;
    const uy = dy / length;
    // the side of the line the label goes to when it does not fit on it: up on
    // screen, or right for a vertical line
    let nx = -uy;
    let ny = ux;
    if (ny > 1e-6 || (Math.abs(ny) <= 1e-6 && nx < 0)) {
      nx = -nx;
      ny = -ny;
    }

    const arrowsInside = length >= 2 * ARROW_LENGTH_PX + 6;
    const textInside = length >= w + 2 * ARROW_LENGTH_PX + 8;

    if (arrowsInside) {
      this.stroke([a, b], color);
      this.arrow(a, -ux, -uy, color);
      this.arrow(b, ux, uy, color);
    } else {
      // too short for the arrows between the points: they point in from outside
      const tail = ARROW_LENGTH_PX + 10;
      this.stroke(
        [
          { x: a.x - ux * tail, y: a.y - uy * tail },
          a,
          b,
          { x: b.x + ux * tail, y: b.y + uy * tail },
        ],
        color,
      );
      this.arrow(a, ux, uy, color);
      this.arrow(b, -ux, -uy, color);
    }

    // On the line when it fits there, else beside it, clear of it; further
    // out, or on the other side, where another plate is in the way.
    const extent = (Math.abs(nx) * w + Math.abs(ny) * h) / 2;
    const beside = (side: number, step: number): ScreenPoint => ({
      x: mid.x + side * nx * (extent + 8 + step * (extent * 2 + 4)),
      y: mid.y + side * ny * (extent + 8 + step * (extent * 2 + 4)),
    });
    const candidates = [0, 1, 2, 3].flatMap((step) => [
      beside(1, step),
      beside(-1, step),
    ]);
    if (textInside) {
      // also slid along the line, while it stays between the arrows
      const slide = (length - w) / 2 - ARROW_LENGTH_PX - 4;
      candidates.unshift(
        mid,
        { x: mid.x + ux * slide, y: mid.y + uy * slide },
        { x: mid.x - ux * slide, y: mid.y - uy * slide },
      );
    }
    const c = this.place(candidates, dim.text, index);
    const away = Math.hypot(c.x - mid.x, c.y - mid.y);
    if (away > extent + 12) {
      // pushed away by other plates: a thin line says whose text it is
      this.stroke([mid, c], color, 1);
    }
    this.queuePlate(c, dim.text, color, color);
  }

  /**
   * The label with its points where its group is now, and its group's move
   * note after its text; as it is without a group.
   */
  private labelNow(label: AnnotationLabel): AnnotationLabel {
    const follower =
      label.group === undefined ? undefined : this.followers.get(label.group);
    if (follower === undefined) return label;
    const note = follower.group.userData[LABEL_NOTE_KEY];
    const text = note ? `${label.text} ${note}` : label.text;
    const move = follower.move();
    const leader = label.leader;
    return {
      ...label,
      text,
      at: moved(label.at, move),
      // a pixel offset stays a pixel offset
      leader:
        leader != null && leader.length === 3
          ? moved(leader as Point3, move)
          : leader,
    };
  }

  /**
   * The dimension with its ends where their groups are now, and its length
   * measured there when the host asked for the length; as it is without groups.
   */
  private dimNow(dim: AnnotationDim): AnnotationDim {
    const [groupA, groupB] = dim.groups ?? [null, null];
    const followerA = groupA === null ? undefined : this.followers.get(groupA);
    const followerB = groupB === null ? undefined : this.followers.get(groupB);
    if (followerA === undefined && followerB === undefined) return dim;
    const a = followerA === undefined ? dim.a : moved(dim.a, followerA.move());
    const b = followerB === undefined ? dim.b : moved(dim.b, followerB.move());
    // The offset is a direction: it turns with the ends only when they move as
    // one. Ends on two parts that turn apart have no frame it belongs to, and it
    // stays as given.
    let offset = dim.offset;
    if (
      offset !== undefined &&
      followerA !== undefined &&
      followerA === followerB
    ) {
      _point.set(...offset).transformDirection(followerA.move());
      offset = _point.multiplyScalar(Math.hypot(...offset)).toArray();
    }
    const text = dim.measured
      ? formatLength(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]))
      : dim.text;
    return { ...dim, a, b, offset, text };
  }

  private drawLabel(
    label: AnnotationLabel,
    project: (p: Point3) => ScreenPoint | null,
  ): void {
    const color = label.color ?? LABEL_COLOR;
    const at = project(label.at);
    if (at === null) return;
    const leader = label.leader;
    const { w, h } = this.plateSize(label.text);
    let c: ScreenPoint | null;
    if (leader == null) {
      c = at;
    } else if (leader.length === 2) {
      c = { x: at.x + leader[0], y: at.y - leader[1] };
    } else {
      c = project(leader as Point3);
    }
    if (c === null) return;
    // where it was asked for, else above, below, right or left of that
    const dy = h + 2 * PLATE_MARGIN;
    const dx = w + 2 * PLATE_MARGIN;
    const placed = this.place(
      [
        c,
        { x: c.x, y: c.y - dy },
        { x: c.x, y: c.y + dy },
        { x: c.x + dx, y: c.y },
        { x: c.x - dx, y: c.y },
        { x: c.x, y: c.y - 2 * dy },
        { x: c.x, y: c.y + 2 * dy },
      ],
      label.text,
    );
    const moved = placed.x !== at.x || placed.y !== at.y;
    if (moved) {
      // a plate away from its point says which point it means
      this.stroke([at, placed], color, 1.5);
      this.dot(at, color);
    }
    const border = leader == null ? "#7a7a7a" : color;
    this.queuePlate(placed, label.text, color, border);
  }

  private drawCaption(text: string): void {
    const { w, h } = this.plateSize(text);
    this.placed.push({ x: 12, y: 12, w, h });
    this.plates.push(() =>
      this.plate({ x: 12, y: 12 + h / 2 }, text, LABEL_COLOR, "#7a7a7a", true),
    );
  }

  /** A bar of a round length at the model's centre, bottom left. */
  private drawScaleBar(
    camera: THREE.Camera,
    width: number,
    height: number,
  ): void {
    const right = new THREE.Vector3().setFromMatrixColumn(
      camera.matrixWorld,
      0,
    );
    const c = this.center;
    const p0 = this.project([c.x, c.y, c.z], camera, width, height);
    const p1 = this.project(
      [c.x + right.x, c.y + right.y, c.z + right.z],
      camera,
      width,
      height,
    );
    if (p0 === null || p1 === null) return;
    const pxPerUnit = Math.hypot(p1.x - p0.x, p1.y - p0.y);
    if (!(pxPerUnit > 0)) return;
    const target = width / 6 / pxPerUnit;
    const exponent = Math.floor(Math.log10(target));
    let length = Math.pow(10, exponent);
    for (const f of [2, 5, 10]) {
      if (f * Math.pow(10, exponent) <= target)
        length = f * Math.pow(10, exponent);
    }
    const barPx = length * pxPerUnit;
    const text = `${+length.toPrecision(3)} mm`;
    const { h } = this.plateSize(text);
    const pad = 10;
    const x0 = 12;
    const y1 = height - 12;
    const boxW = barPx + 2 * pad;
    const boxH = h + 18;
    this.placed.push({ x: x0, y: y1 - boxH, w: boxW, h: boxH });
    const ctx = this.ctx;
    ctx.beginPath();
    ctx.rect(x0, y1 - boxH, boxW, boxH);
    ctx.fillStyle = PLATE_FILL;
    ctx.fill();
    ctx.strokeStyle = "#7a7a7a";
    ctx.lineWidth = 1.25;
    ctx.stroke();
    const yBar = y1 - 10;
    const xa = x0 + pad;
    const xb = xa + barPx;
    ctx.beginPath();
    ctx.moveTo(xa, yBar);
    ctx.lineTo(xb, yBar);
    ctx.moveTo(xa, yBar - 5);
    ctx.lineTo(xa, yBar + 5);
    ctx.moveTo(xb, yBar - 5);
    ctx.lineTo(xb, yBar + 5);
    ctx.strokeStyle = LABEL_COLOR;
    ctx.lineWidth = 2.5;
    ctx.lineCap = "butt";
    ctx.stroke();
    ctx.font = this.font();
    ctx.fillStyle = LABEL_COLOR;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, (xa + xb) / 2, y1 - boxH + h / 2 + 4);
  }

  dispose(): void {
    this.texture.dispose();
    this.material.dispose();
    this.geometry.dispose();
  }
}

// =============================================================================
// Highlighted edges and faces, in 3D
// =============================================================================

/**
 * Pulls an object toward the camera by a small world distance at every render,
 * so lines on a surface (or on a clip cap) win the depth test against it. Moving
 * along the view direction leaves an orthographic projection unchanged.
 */
function pullTowardCamera(
  object: THREE.Object3D,
  distance: number,
  clip: AnnotationClipping,
): void {
  const forward = new THREE.Vector3();
  const material = (object as THREE.Mesh).material as THREE.Material;
  material.clippingPlanes = clip.planes;
  // LineSegments2 sets its resolution uniform in its own onBeforeRender
  const own = object.onBeforeRender.bind(object);
  object.onBeforeRender = (
    renderer,
    scene,
    camera,
    geometry,
    material,
    group,
  ) => {
    own(renderer, scene, camera, geometry, material, group);
    const intersection = clip.intersection();
    if (material.clipIntersection !== intersection) {
      material.clipIntersection = intersection;
      material.needsUpdate = true;
    }
    camera.getWorldDirection(forward);
    object.position.copy(forward).multiplyScalar(-distance);
    object.updateMatrixWorld(true);
  };
}

/**
 * Draw `object` moved with the follower's group, at every render. Wraps the
 * onBeforeRender it has, so it runs after {@link pullTowardCamera}'s: the
 * object's position, which that sets, is the pull toward the camera, applied
 * after the move (the pull is along the view, in model coordinates).
 */
function followGroup(object: THREE.Object3D, follower: GroupFollower): void {
  object.matrixAutoUpdate = false;
  const own = object.onBeforeRender.bind(object);
  object.onBeforeRender = (
    renderer,
    scene,
    camera,
    geometry,
    material,
    group,
  ) => {
    own(renderer, scene, camera, geometry, material, group);
    object.matrix
      .copy(follower.move())
      .premultiply(_pull.makeTranslation(object.position));
    object.updateMatrixWorld(true);
  };
}

const _pull = new THREE.Matrix4();

/**
 * Thick lines over the model: a faint copy seen through it (and where a clip
 * plane cuts them away), and a full-strength copy where visible, pulled toward
 * the camera by `bias` to win the depth test against the faces they lie on.
 * Also the viewer's collision marks.
 */
function edgeHighlight(
  edges: AnnotationEdges,
  bias: number,
  clip: AnnotationClipping,
  follower?: GroupFollower,
): THREE.Object3D[] {
  const color = new THREE.Color(edges.color ?? HIGHLIGHT_COLOR);
  const width = edges.width ?? EDGE_WIDTH_PX;
  const positions = new Float32Array(edges.segments);

  // The parts hidden by the model or cut away by a clip plane, faint, drawn
  // first ...
  const hiddenGeometry = new LineSegmentsGeometry();
  hiddenGeometry.setPositions(positions);
  const hidden = new LineSegments2(
    hiddenGeometry,
    new LineMaterial({
      color: color.getHex(),
      linewidth: Math.max(1.5, width * 0.5),
      transparent: true,
      opacity: 0.4,
      depthTest: false,
      depthWrite: false,
    }),
  );
  hidden.renderOrder = RENDER_ORDER;

  // ... the visible parts over them at full strength, clipped like the model.
  const visibleGeometry = new LineSegmentsGeometry();
  visibleGeometry.setPositions(positions);
  const visible = new LineSegments2(
    visibleGeometry,
    new LineMaterial({
      color: color.getHex(),
      linewidth: width,
      transparent: true,
      depthTest: true,
      depthWrite: false,
    }),
  );
  visible.renderOrder = RENDER_ORDER + 2;
  pullTowardCamera(visible, bias, clip);

  for (const line of [hidden, visible]) {
    line.name = "annotationEdges";
    line.frustumCulled = false;
    if (follower !== undefined) followGroup(line, follower);
  }
  return [hidden, visible];
}

function faceHighlight(
  faces: AnnotationFaces,
  bias: number,
  clip: AnnotationClipping,
  follower?: GroupFollower,
): THREE.Object3D[] {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    "position",
    new THREE.Float32BufferAttribute(faces.vertices, 3),
  );
  geometry.setIndex(faces.triangles);
  const color = new THREE.Color(faces.color ?? HIGHLIGHT_COLOR);
  const opacity = faces.opacity ?? FACE_OPACITY;

  const hidden = new THREE.Mesh(
    geometry,
    new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: opacity * 0.3,
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    }),
  );
  hidden.renderOrder = RENDER_ORDER;

  const visible = new THREE.Mesh(
    geometry.clone(),
    new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity,
      side: THREE.DoubleSide,
      depthTest: true,
      depthWrite: false,
      toneMapped: false,
    }),
  );
  visible.renderOrder = RENDER_ORDER + 1;
  pullTowardCamera(visible, bias, clip);
  // a face cut away by a clip plane is gone, not hidden
  hidden.material.clippingPlanes = clip.planes;
  hidden.onBeforeRender = () => {
    const intersection = clip.intersection();
    if (hidden.material.clipIntersection !== intersection) {
      hidden.material.clipIntersection = intersection;
      hidden.material.needsUpdate = true;
    }
  };

  for (const mesh of [hidden, visible]) {
    mesh.name = "annotationFaces";
    if (follower !== undefined) {
      // its bounding sphere is where it was built
      mesh.frustumCulled = false;
      followGroup(mesh, follower);
    }
  }
  return [hidden, visible];
}

// =============================================================================
// The layer
// =============================================================================

/**
 * The annotations of a model: highlighted edges and faces in 3D, and
 * dimensions, labels, a caption and a scale bar in a 2D overlay.
 *
 * Part of the scene, so that a screenshot and a capture carry it; on layer 0
 * only, so the id picker and the cap outline, which render pick layers, never
 * see it. Highlights are clipped like the model, and a highlighted edge that is
 * hidden or cut away still shows faintly; dimensions and labels are never
 * clipped or hidden.
 */
class Annotations extends THREE.Group {
  constructor(
    data: AnnotationsData,
    center: THREE.Vector3,
    radius: number,
    clip: AnnotationClipping,
    groups: Record<string, THREE.Object3D>,
  ) {
    super();
    this.name = "annotations";
    const bias = Math.max(radius, 1e-3) * 2e-3;
    const followers = followersOf(
      [...(data.faces ?? []), ...(data.edges ?? [])].map((h) => h.group),
      groups,
    );
    const followerOf = (path: string | undefined) =>
      path === undefined ? undefined : followers.get(path);
    for (const faces of data.faces ?? []) {
      this.add(...faceHighlight(faces, bias, clip, followerOf(faces.group)));
    }
    for (const edges of data.edges ?? []) {
      this.add(...edgeHighlight(edges, bias, clip, followerOf(edges.group)));
    }
    const overlay =
      (data.dims?.length ?? 0) > 0 ||
      (data.labels?.length ?? 0) > 0 ||
      Boolean(data.caption) ||
      Boolean(data.scale_bar);
    if (overlay) this.add(new AnnotationOverlay(data, center, groups));
  }

  dispose(): void {
    this.traverse((object) => {
      if (object instanceof AnnotationOverlay) {
        object.dispose();
      } else if (object instanceof THREE.Mesh) {
        object.geometry.dispose();
        (object.material as THREE.Material).dispose();
      }
    });
  }
}

/**
 * The annotation layer of a model's `annotations`, or null when it has none.
 * @param data - `shapes.annotations` of the root node.
 * @param center - centre of the model, where the scale bar measures.
 * @param radius - radius of the model, for the depth bias of the highlights.
 * @param clip - the model's clip planes, which clip the highlights too.
 * @param groups - the model's groups by path, which labels, dimension ends and
 *   highlights may be attached to.
 */
function createAnnotations(
  data: AnnotationsData | null | undefined,
  center: THREE.Vector3,
  radius: number,
  clip: AnnotationClipping,
  groups: Record<string, THREE.Object3D> = {},
): Annotations | null {
  if (data == null || typeof data !== "object") return null;
  return new Annotations(data, center, radius, clip, groups);
}

export { Annotations, createAnnotations, edgeHighlight };
