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
  /**
   * The overlay places the plate itself, beside the model with a leader line
   * to `at`, clear of other plates, leaders and dimensions and inside the
   * frame, for the camera and window of each frame: "auto", or the side of
   * `at` it prefers ("up", "up-right", "right", ... "up-left"), which it leaves
   * only when the plate does not fit there. Ignored when `leader` is given.
   */
  place?: LabelPlace | undefined;
  /** Factor on the leader's length for `place` (default 1). */
  distance?: number | undefined;
  /**
   * The text as a table over joints: shown in place of `text` once the host
   * gives the joints' values, e.g. a force that changes as a joint turns.
   */
  text_table?: AnnotationTable | undefined;
}

/**
 * A value over the joints of the model, sampled by the host (as ocp_viewer's
 * `Joint(follows=)` tables): `axes[i]` is `[lo, hi, samples]` of `joints[i]`,
 * the first joint the slow index. Numbers are read between the samples,
 * texts at the nearest sample. The joints' values come from the host
 * (`Viewer.setAnnotationValues`); without them the annotation shows what it
 * shows as built.
 */
export interface AnnotationTable {
  joints: string[];
  axes: [number, number, number][];
  values: (number | string)[];
}

/**
 * A picture pinned to the view, not to the model: a plot, a sketch, a legend,
 * or a longer text than the caption. Drawn in the overlay, so screenshots
 * carry it.
 */
export interface AnnotationHud {
  /** The picture, as a URL the page can load (a data URL: SVG or PNG). */
  src?: string | undefined;
  /** Or a text, its lines split at "\n", on a plate. */
  text?: string | undefined;
  /** Width in CSS pixels (the picture's own width when left out). */
  width?: number | undefined;
  /** Height in CSS pixels (from the picture's proportions when left out). */
  height?: number | undefined;
  /** The corner it sits in (default "top-right"); several in one corner stack. */
  corner?:
    | "top-left"
    | "top-right"
    | "bottom-left"
    | "bottom-right"
    | undefined;
  /** A model point the picture points at, with a leader line. */
  at?: Point3 | undefined;
  /** The group `at` travels with, as {@link AnnotationLabel.group}. */
  group?: string | undefined;
  /**
   * A marker for "now" on a plot of a joint: a vertical line at the joint's
   * value. The plot's axis runs from `range[0]` at `x[0]` to `range[1]` at
   * `x[1]` (fractions of the picture's width, from the left); the line spans
   * `y` (fractions of its height, from the top). `dot`, a table of the plotted
   * curve's height (a fraction of the picture's height), adds a dot on it.
   */
  cursor?:
    | {
        joint: string;
        x: [number, number];
        range: [number, number];
        y: [number, number];
        dot?: AnnotationTable | undefined;
        color?: string | undefined;
      }
    | undefined;
}

/** Where a placed label's plate goes, see {@link AnnotationLabel.place}. */
export type LabelPlace =
  | "auto"
  | "up"
  | "up-right"
  | "right"
  | "down-right"
  | "down"
  | "down-left"
  | "left"
  | "up-left";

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
  /** Pictures and texts pinned to the view. */
  hud?: AnnotationHud[] | undefined;
  /** 2D drawings on planes of the model. */
  drawings?: AnnotationDrawing[] | undefined;
}

/** A line of a drawing through model points, in screen pixels' width and dash. */
export interface DrawingPath {
  points: Point3[];
  color?: string | undefined;
  width?: number | undefined;
  dash?: number[] | undefined;
  closed?: boolean | undefined;
  arrow?: "end" | "start" | "both" | undefined;
  /** Filled see-through with this colour (closed paths). */
  fill?: string | undefined;
}

/** A text of a drawing, centred on a model point. */
export interface DrawingText {
  at: Point3;
  text: string;
  color?: string | undefined;
}

export type DrawingItem = DrawingPath | DrawingText;

/** A drawing at samples of joints' values, as `AnnotationTable`; read between the samples. */
export interface DrawingTable {
  joints: string[];
  axes: [number, number, number][];
  frames: DrawingItem[][];
}

/**
 * The lines and texts of a 2D explanation (a lever arm, an angle, a force),
 * drawn over the model from any side. ocp_viewer's `Drawing` makes them from
 * items on a plane.
 */
export interface AnnotationDrawing {
  items: DrawingItem[];
  /** The group the drawing rides on, as a label's `group`. */
  group?: string | undefined;
  /** The drawing as a function of joints: drawn at the joints' values. */
  table?: DrawingTable | undefined;
}

/**
 * Where the joints' `values` fall in a table over them: the samples around
 * them with their weights (multilinear), and the nearest sample; undefined
 * when a joint's value is not known or the table holds `count` values that do
 * not fit its axes.
 */
function tableCell(
  joints: string[],
  axes: [number, number, number][],
  count: number,
  values: Record<string, number>,
):
  | { corners: { index: number; weight: number }[]; nearest: number }
  | undefined {
  // Each joint's place on its axis, as a sample index with a fraction.
  const places: number[] = [];
  for (let i = 0; i < joints.length; i++) {
    const value = values[joints[i]];
    const axis = axes[i];
    if (value === undefined || axis === undefined) return undefined;
    const [lo, hi, n] = axis;
    const t = n <= 1 || hi === lo ? 0 : ((value - lo) / (hi - lo)) * (n - 1);
    places.push(Math.min(Math.max(t, 0), Math.max(n - 1, 0)));
  }
  const strides: number[] = [];
  let stride = 1;
  for (let i = axes.length - 1; i >= 0; i--) {
    strides[i] = stride;
    stride *= axes[i][2];
  }
  if (count !== stride) return undefined;
  const nearest = places.reduce(
    (sum, t, i) => sum + Math.round(t) * strides[i],
    0,
  );
  // The corners of the cell around the place, weighted.
  const corners: { index: number; weight: number }[] = [];
  for (let corner = 0; corner < 1 << places.length; corner++) {
    let weight = 1;
    let index = 0;
    for (let i = 0; i < places.length; i++) {
      const n = axes[i][2];
      const low = Math.min(Math.floor(places[i]), Math.max(n - 2, 0));
      const f = places[i] - low;
      const up = (corner >> i) & 1;
      weight *= up ? f : 1 - f;
      index += Math.min(low + up, n - 1) * strides[i];
    }
    if (weight !== 0) corners.push({ index, weight });
  }
  return { corners, nearest };
}

/**
 * A table's value at the joints' `values`: read between the samples for
 * numbers, at the nearest sample for texts; undefined when a joint's value is
 * not known or the table is malformed.
 */
export function tableAt(
  table: AnnotationTable,
  values: Record<string, number>,
): number | string | undefined {
  const cell = tableCell(table.joints, table.axes, table.values.length, values);
  if (cell === undefined) return undefined;
  if (typeof table.values[0] === "string") return table.values[cell.nearest];
  return cell.corners.reduce(
    (sum, { index, weight }) => sum + weight * (table.values[index] as number),
    0,
  );
}

/** Whether two frames of a drawing have the same items, point for point, so one can be read between them. */
function sameShape(a: DrawingItem[], b: DrawingItem[]): boolean {
  return (
    a.length === b.length &&
    a.every((item, i) => {
      const other = b[i];
      return "points" in item
        ? "points" in other && other.points.length === item.points.length
        : !("points" in other);
    })
  );
}

/**
 * A drawing at the joints' `values`: its points read between the samples
 * when the frames around agree item for item, else the nearest frame; texts
 * from the nearest. Undefined when a joint's value is not known.
 */
export function framesAt(
  table: DrawingTable,
  values: Record<string, number>,
): DrawingItem[] | undefined {
  const cell = tableCell(table.joints, table.axes, table.frames.length, values);
  if (cell === undefined) return undefined;
  const nearest = table.frames[cell.nearest];
  const frames = cell.corners.map(({ index }) => table.frames[index]);
  if (!frames.every((frame) => sameShape(frame, nearest))) return nearest;
  return nearest.map((item, i) => {
    if (!("points" in item)) return item;
    const points = item.points.map((_, k) => {
      const p: Point3 = [0, 0, 0];
      cell.corners.forEach(({ weight }, c) => {
        const q = (frames[c][i] as DrawingPath).points[k];
        p[0] += weight * q[0];
        p[1] += weight * q[1];
        p[2] += weight * q[2];
      });
      return p;
    });
    return { ...item, points };
  });
}

// =============================================================================
// Style, in CSS pixels
// =============================================================================

const DIM_COLOR = "#d9480f";
const DRAWING_COLOR = "#1d3557";
/** How see-through a drawing's fill is. */
const DRAWING_FILL_ALPHA = 0.3;
/** How see-through the backing of a drawing's text is. */
const DRAWING_TEXT_BACKING_ALPHA = 0.85;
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

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Room kept between two plates, in pixels. */
const PLATE_MARGIN = 3;

// =============================================================================
// Placing a label's plate
// =============================================================================

/**
 * Where a plate may go around its point: one of DIRECTIONS (angles on screen,
 * y down, 0 = right) at one of the GAPS (pixels from the point to the
 * plate's edge, times the label's `distance`). Every candidate is scored, and
 * the cheapest that breaks no hard rule wins.
 */
const DIRECTIONS = 16;
const GAPS = [26, 40, 58, 82, 112, 150, 200, 270];

/** The screen angle of each side a label may ask for (y down). */
const SIDE_ANGLES: Record<Exclude<LabelPlace, "auto">, number> = {
  right: 0,
  "down-right": Math.PI / 4,
  down: Math.PI / 2,
  "down-left": (3 * Math.PI) / 4,
  left: Math.PI,
  "up-left": (-3 * Math.PI) / 4,
  up: -Math.PI / 2,
  "up-right": -Math.PI / 4,
};

/**
 * The costs of a candidate, in units of "one model-covering plate". Covering
 * the model (the parts' boxes on screen) is what a placed label is for not
 * doing; crossing another plate's leader or a dimension line is almost as bad;
 * length and turning away from the preferred side only break ties. A side the
 * author asked for weighs more than the side away from the model's centre,
 * which is only a default.
 */
const COST = {
  cover: 10,
  crossing: 6,
  /** per GAPS[0] of leader beyond the first */
  length: 0.35,
  /** per radian from the preferred side, asked for or by default */
  turnAsked: 4,
  turnDefault: 1.2,
  /** hard rules, when no candidate keeps them all */
  outside: 60,
  overlap: 40,
};

/**
 * A candidate kept from the last frame wins unless another is cheaper by this
 * much: a plate keeps its place while the camera turns, until it fails.
 */
const KEEP_MARGIN = 2.5;

/** A placed label's choice, kept from frame to frame. */
interface Placement {
  direction: number;
  gap: number;
}

/** A part on screen: the convex outline of its box's corners, and the rectangle around it. */
interface PartOutline {
  hull: ScreenPoint[];
  rect: Rect;
}

/** The convex hull of points, counter-clockwise on screen (Andrew's monotone chain). */
function convexHull(points: ScreenPoint[]): ScreenPoint[] {
  const sorted = [...points].sort((p, q) => p.x - q.x || p.y - q.y);
  if (sorted.length < 3) return sorted;
  const cross = (o: ScreenPoint, a: ScreenPoint, b: ScreenPoint) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: ScreenPoint[] = [];
  for (const p of sorted) {
    while (
      lower.length >= 2 &&
      cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0
    )
      lower.pop();
    lower.push(p);
  }
  const upper: ScreenPoint[] = [];
  for (const p of sorted.reverse()) {
    while (
      upper.length >= 2 &&
      cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0
    )
      upper.pop();
    upper.push(p);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

/** Whether `p` is inside the convex polygon `hull` (either winding). */
function insideHull(p: ScreenPoint, hull: ScreenPoint[]): boolean {
  if (hull.length < 3) return false;
  let sign = 0;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    const c = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
    if (c === 0) continue;
    if (sign === 0) sign = Math.sign(c);
    else if (Math.sign(c) !== sign) return false;
  }
  return true;
}

/**
 * The share of a plate that covers parts: the plate is sampled on a grid of
 * COVER_SAMPLES points, each tested against the parts' outlines. A part's box
 * outline is rough (a flat plate seen at a slant fills it), but far tighter than
 * the rectangle around it, which covers empty corners.
 */
const COVER_SAMPLES = [5, 3];
function coverOf(r: Rect, parts: PartOutline[]): number {
  const near = parts.filter((part) => sharedArea(r, part.rect) > 0);
  if (near.length === 0) return 0;
  const [nx, ny] = COVER_SAMPLES;
  let covered = 0;
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < ny; j++) {
      const p = {
        x: r.x + ((i + 0.5) / nx) * r.w,
        y: r.y + ((j + 0.5) / ny) * r.h,
      };
      if (near.some((part) => insideHull(p, part.hull))) covered += 1;
    }
  }
  return covered / (nx * ny);
}

/** The area two rectangles share. */
function sharedArea(a: Rect, b: Rect): number {
  return (
    Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) *
    Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y))
  );
}

/** Whether two segments cross (touching ends do not count). */
function segmentsCross(
  a: ScreenPoint,
  b: ScreenPoint,
  c: ScreenPoint,
  d: ScreenPoint,
): boolean {
  const side = (p: ScreenPoint, q: ScreenPoint, r: ScreenPoint) =>
    (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const d1 = side(c, d, a);
  const d2 = side(c, d, b);
  const d3 = side(a, b, c);
  const d4 = side(a, b, d);
  return d1 * d2 < 0 && d3 * d4 < 0;
}

/** The smallest turn between two angles, 0 to π. */
function turnBetween(a: number, b: number): number {
  const d = Math.abs(a - b) % (2 * Math.PI);
  return d > Math.PI ? 2 * Math.PI - d : d;
}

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
  /**
   * The model's leaves with their boxes as built, which placed labels keep
   * their plates off: a box on screen is a rough outline of its part, but one
   * that is cheap to find for every frame.
   */
  private readonly parts: { follower: GroupFollower; box: THREE.Box3 }[];
  /** The model's parts on screen in the frame being drawn. */
  private partOutlines: PartOutline[] = [];
  /**
   * The areas of the view the host's own panels and the view cube cover, in
   * CSS pixels of the canvas, which no plate goes into; see
   * `Viewer.setAnnotationKeepOut`.
   */
  private readonly keepOut: () => Rect[];
  /** Each placed label's choice in the last frame, by label. */
  private readonly placements = new Map<AnnotationLabel, Placement>();
  /** The leader lines of the frame being drawn. */
  private leaders: Segment[] = [];
  /** The keep-out areas of the frame being drawn. */
  private keptOut: Rect[] = [];
  /** The joints' values, see `Viewer.setAnnotationValues`. */
  private readonly values: () => Record<string, number>;
  /** Asks the viewer for a frame: a HUD picture has loaded. */
  private readonly onChange: () => void;
  /** The HUD pictures, loaded once, by entry. */
  private readonly hudImages = new Map<AnnotationHud, HTMLImageElement>();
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
    keepOut: () => Rect[] = () => [],
    values: () => Record<string, number> = () => ({}),
    onChange: () => void = () => {},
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
    this.keepOut = keepOut;
    this.values = values;
    this.onChange = onChange;
    this.center = center.clone();
    // The groups are where they are as built: the model has just been made.
    this.followers = followersOf(
      [
        ...(data.labels ?? []).map((label) => label.group),
        ...(data.dims ?? []).flatMap((dim) => dim.groups ?? []),
        ...(data.hud ?? []).map((hud) => hud.group),
        ...(data.drawings ?? []).map((drawing) => drawing.group),
      ],
      groups,
    );
    // The pictures load in the background; the first frame after one has
    // loaded draws it.
    for (const hud of data.hud ?? []) {
      if (hud.src === undefined) continue;
      const image = new Image();
      image.onload = () => {
        this.signature = "";
        this.onChange();
      };
      image.src = hud.src;
      this.hudImages.set(hud, image);
    }
    // Leaves only: a group's box would cover its parts and the room between.
    const nodes = new Set(Object.values(groups));
    this.parts = (data.labels ?? []).some((label) => this.isPlaced(label))
      ? Object.values(groups)
          .filter((group) => !group.children.some((child) => nodes.has(child)))
          .map((group) => ({
            follower: new GroupFollower(group),
            box: new THREE.Box3().setFromObject(group),
          }))
          .filter(({ box }) => !box.isEmpty())
      : [];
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
    // The host's panels cover the live view only: a capture of another size
    // (a screenshot with a camera of its own) has none over it.
    const canvas = renderer.domElement as HTMLCanvasElement | undefined;
    this.keptOut =
      canvas !== undefined &&
      canvas.clientWidth === width &&
      canvas.clientHeight === height
        ? this.keepOut()
        : [];
    const groupPlaces: (number | string)[] = [];
    for (const { group } of this.followers.values()) {
      group.updateWorldMatrix(true, false);
      groupPlaces.push(...group.matrixWorld.elements);
      // A loop that stops with the group at rest changes no place, only the note.
      groupPlaces.push(String(group.userData[LABEL_NOTE_KEY] ?? ""));
    }
    // Placed labels keep off every part: a part that moves may move them.
    for (const { follower } of this.parts) {
      follower.group.updateWorldMatrix(true, false);
      groupPlaces.push(...follower.group.matrixWorld.elements);
    }
    const signature = [
      width,
      height,
      dpr,
      ...camera.matrixWorld.elements,
      ...camera.projectionMatrix.elements,
      ...groupPlaces,
      ...this.keptOut.flatMap((r) => [r.x, r.y, r.w, r.h].map(Math.round)),
      JSON.stringify(this.values()),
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

  /** Whether the overlay places the label's plate itself. */
  private isPlaced(label: AnnotationLabel): boolean {
    return label.place !== undefined && label.leader == null;
  }

  /** The model's parts on screen, each the outline of its box's corners. */
  private partsOnScreen(
    project: (p: Point3) => ScreenPoint | null,
  ): PartOutline[] {
    const outlines: PartOutline[] = [];
    const corner = new THREE.Vector3();
    for (const { follower, box } of this.parts) {
      const move = follower.move();
      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;
      let seen = true;
      const corners: ScreenPoint[] = [];
      for (let i = 0; i < 8; i++) {
        corner
          .set(
            i & 1 ? box.max.x : box.min.x,
            i & 2 ? box.max.y : box.min.y,
            i & 4 ? box.max.z : box.min.z,
          )
          .applyMatrix4(move);
        const p = project(corner.toArray());
        if (p === null) {
          seen = false;
          break;
        }
        corners.push(p);
        x0 = Math.min(x0, p.x);
        y0 = Math.min(y0, p.y);
        x1 = Math.max(x1, p.x);
        y1 = Math.max(y1, p.y);
      }
      if (seen) {
        outlines.push({
          hull: convexHull(corners),
          rect: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 },
        });
      }
    }
    return outlines;
  }

  private draw(camera: THREE.Camera, width: number, height: number): void {
    const project = (p: Point3) => this.project(p, camera, width, height);
    // Every plate keeps out of the host's panels as out of another plate.
    this.placed = this.keptOut.map((r) => ({ ...r }));
    this.plates = [];
    this.leaders = [];
    this.partOutlines =
      this.parts.length > 0 ? this.partsOnScreen(project) : [];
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
    // Drawings first: lines on the model, under every plate.
    for (const drawing of this.data.drawings ?? []) {
      this.drawDrawing(drawing, project);
    }
    if (this.data.caption) this.drawCaption(this.data.caption);
    if (this.data.scale_bar) this.drawScaleBar(camera, width, height);
    // The HUD next, in its corners: labels find room around it.
    for (const hud of this.data.hud ?? []) {
      this.drawHud(hud, project, width, height);
    }
    // Labels first: they mark a point and move only when they must; a
    // dimension's text has more places to go. Of the labels, those whose
    // author said where go first, and those the overlay places find room
    // around them.
    const labels = this.data.labels ?? [];
    for (const label of labels.filter((label) => !this.isPlaced(label))) {
      this.drawLabel(this.labelNow(label), project);
    }
    for (const label of labels.filter((label) => this.isPlaced(label))) {
      this.drawPlacedLabel(label, project, width, height);
    }
    // A dimension's text keeps off the leaders too.
    this.segments.push(...this.leaders);
    dims.forEach((dim, i) => this.drawDim(dim, i, project));
    for (const plate of this.plates) plate();
  }

  // ---------------------------------------------------------------- primitives

  /** A stroke with a white halo under it, so it reads on any background. */
  private stroke(
    points: ScreenPoint[],
    color: string,
    lineWidth: number = LINE_PX,
    dash: number[] = [],
    closed: boolean = false,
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
      if (closed) ctx.closePath();
      ctx.strokeStyle = style;
      ctx.lineWidth = lineWidth + extra;
      // The halo is solid, so a dashed line reads as one on any background.
      ctx.setLineDash(style === HALO ? [] : dash);
      ctx.stroke();
    }
    ctx.setLineDash([]);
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

  /** A drawing's lines now, its texts as plates' text: at the joints' values, moved with its group. */
  private drawDrawing(
    drawing: AnnotationDrawing,
    project: (p: Point3) => ScreenPoint | null,
  ): void {
    const items =
      (drawing.table && framesAt(drawing.table, this.values())) ??
      drawing.items;
    const follower =
      drawing.group === undefined
        ? undefined
        : this.followers.get(drawing.group);
    const move = follower?.move();
    const onScreen = (p: Point3) =>
      project(move === undefined ? p : moved(p, move));
    const ctx = this.ctx;
    for (const item of items) {
      const color = item.color ?? DRAWING_COLOR;
      if (!("points" in item)) {
        const at = onScreen(item.at);
        if (at === null) continue;
        const { w, h } = this.plateSize(item.text);
        this.placed.push({ x: at.x - w / 2, y: at.y - h / 2, w, h });
        this.plates.push(() => this.haloText(at, item.text, color));
        continue;
      }
      const points = item.points.map(onScreen);
      if (points.length < 2 || points.some((p) => p === null)) continue;
      const screen = points as ScreenPoint[];
      if (item.fill !== undefined && item.closed) {
        ctx.beginPath();
        ctx.moveTo(screen[0].x, screen[0].y);
        for (const p of screen.slice(1)) ctx.lineTo(p.x, p.y);
        ctx.closePath();
        ctx.globalAlpha = DRAWING_FILL_ALPHA;
        ctx.fillStyle = item.fill;
        ctx.fill();
        ctx.globalAlpha = 1;
      }
      this.stroke(
        screen,
        color,
        item.width ?? LINE_PX,
        item.dash ?? [],
        item.closed === true,
      );
      const head = (from: number, step: number) => {
        // Along the last segment of some length, so a doubled point is no direction.
        for (let i = from + step; i >= 0 && i < screen.length; i += step) {
          const dx = screen[from].x - screen[i].x;
          const dy = screen[from].y - screen[i].y;
          const l = Math.hypot(dx, dy);
          if (l > 0.5) {
            this.arrow(screen[from], dx / l, dy / l, color);
            return;
          }
        }
      };
      if (item.arrow === "end" || item.arrow === "both") {
        head(screen.length - 1, -1);
      }
      if (item.arrow === "start" || item.arrow === "both") head(0, 1);
    }
  }

  /** A text on a light backing without a border, centred on `at`: lines under it do not show through. */
  private haloText(at: ScreenPoint, text: string, color: string): void {
    const ctx = this.ctx;
    const { w, h } = this.plateSize(text);
    ctx.globalAlpha = DRAWING_TEXT_BACKING_ALPHA;
    ctx.fillStyle = PLATE_FILL;
    ctx.fillRect(at.x - w / 2, at.y - h / 2, w, h);
    ctx.globalAlpha = 1;
    ctx.font = this.font();
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = color;
    ctx.fillText(text, at.x, at.y + 0.5);
  }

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
  private labelNow(source: AnnotationLabel): AnnotationLabel {
    let label = source;
    if (label.text_table !== undefined) {
      const live = tableAt(label.text_table, this.values());
      if (live !== undefined) {
        label = {
          ...label,
          text: typeof live === "number" ? formatLength(live) : live,
        };
      }
    }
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

  /**
   * A label whose plate the overlay places: beside the model, with a leader
   * line to its point, clear of the plates, leaders and dimension lines drawn
   * so far, and inside the frame. See DIRECTIONS, COST and KEEP_MARGIN.
   */
  private drawPlacedLabel(
    source: AnnotationLabel,
    project: (p: Point3) => ScreenPoint | null,
    width: number,
    height: number,
  ): void {
    const label = this.labelNow(source);
    const color = label.color ?? LABEL_COLOR;
    const at = project(label.at);
    if (at === null) return;
    const { w, h } = this.plateSize(label.text);
    const factor = label.distance ?? 1;

    // The side it prefers: the one asked for, else away from the model's
    // centre on screen, so plates fan out around the model.
    const asked = label.place !== undefined && label.place !== "auto";
    let preferred: number;
    if (asked) {
      preferred = SIDE_ANGLES[label.place as keyof typeof SIDE_ANGLES];
    } else {
      const c = project([this.center.x, this.center.y, this.center.z]);
      const dx = c === null ? 0 : at.x - c.x;
      const dy = c === null ? 0 : at.y - c.y;
      preferred = Math.hypot(dx, dy) < 1 ? -Math.PI / 4 : Math.atan2(dy, dx);
    }

    const rectAt = (direction: number, gap: number): Rect => {
      const angle = (2 * Math.PI * direction) / DIRECTIONS;
      const ux = Math.cos(angle);
      const uy = Math.sin(angle);
      // from the point to the plate's centre: the gap, then half the plate
      // across in that direction (the rectangle's support)
      const reach =
        GAPS[gap] * factor + (Math.abs(ux) * w + Math.abs(uy) * h) / 2;
      return {
        x: at.x + ux * reach - w / 2 - PLATE_MARGIN,
        y: at.y + uy * reach - h / 2 - PLATE_MARGIN,
        w: w + 2 * PLATE_MARGIN,
        h: h + 2 * PLATE_MARGIN,
      };
    };

    // What a candidate costs, and whether it breaks a hard rule (outside the
    // frame, over another plate).
    const score = (direction: number, gap: number) => {
      const r = rectAt(direction, gap);
      const area = r.w * r.h;
      const centre = { x: r.x + r.w / 2, y: r.y + r.h / 2 };
      const cover = coverOf(r, this.partOutlines);
      let crossings = 0;
      for (const seg of [...this.segments, ...this.leaders]) {
        if (segmentHitsRect(seg.a, seg.b, r)) crossings += 1;
        else if (segmentsCross(at, centre, seg.a, seg.b)) crossings += 1;
      }
      for (const plate of this.placed) {
        if (segmentHitsRect(at, centre, plate)) crossings += 1;
      }
      const overlap =
        this.placed.reduce((sum, plate) => sum + sharedArea(r, plate), 0) /
        area;
      const outside =
        1 -
        sharedArea(r, { x: 0, y: 0, w: width, h: height }) / Math.max(area, 1);
      const angle = (2 * Math.PI * direction) / DIRECTIONS;
      const cost =
        COST.cover * cover +
        COST.crossing * crossings +
        COST.length * ((GAPS[gap] - GAPS[0]) / GAPS[0]) +
        (asked ? COST.turnAsked : COST.turnDefault) *
          turnBetween(angle, preferred) +
        COST.outside * outside +
        COST.overlap * overlap;
      return { cost, hard: outside > 1e-6 || overlap > 0 };
    };

    let best: (Placement & { cost: number; hard: boolean }) | null = null;
    for (let direction = 0; direction < DIRECTIONS; direction++) {
      for (let gap = 0; gap < GAPS.length; gap++) {
        const s = score(direction, gap);
        if (
          best === null ||
          (best.hard && !s.hard) ||
          (best.hard === s.hard && s.cost < best.cost)
        ) {
          best = { direction, gap, ...s };
        }
      }
    }
    // Keep last frame's choice while it breaks no hard rule and costs not much
    // more: no jitter while the camera turns.
    const last = this.placements.get(source);
    let chosen: Placement = best!;
    if (last !== undefined) {
      const s = score(last.direction, last.gap);
      if (!s.hard && s.cost <= best!.cost + KEEP_MARGIN) chosen = last;
    }
    this.placements.set(source, {
      direction: chosen.direction,
      gap: chosen.gap,
    });

    const r = rectAt(chosen.direction, chosen.gap);
    this.placed.push(r);
    const centre = { x: r.x + r.w / 2, y: r.y + r.h / 2 };
    this.leaders.push({ a: at, b: centre, owner: -2 });
    this.stroke([at, centre], color, 1.5);
    this.dot(at, color);
    this.queuePlate(centre, label.text, color, color);
  }

  /** The size of a HUD entry on screen, or null while its picture loads. */
  private hudSize(hud: AnnotationHud): { w: number; h: number } | null {
    if (hud.text !== undefined) {
      const ctx = this.ctx;
      ctx.font = this.font();
      const lines = hud.text.split("\n");
      const size = FONT_PX * this.textScale;
      const w =
        hud.width ??
        Math.max(...lines.map((line) => ctx.measureText(line).width)) +
          size * 1.4;
      return { w, h: lines.length * size * 1.35 + size * 0.9 };
    }
    const image = this.hudImages.get(hud);
    if (image === undefined || !image.complete || image.naturalWidth === 0) {
      // the size given is enough to keep its room while it loads
      return hud.width !== undefined && hud.height !== undefined
        ? { w: hud.width, h: hud.height }
        : null;
    }
    const w = hud.width ?? image.naturalWidth;
    const h = hud.height ?? (w * image.naturalHeight) / image.naturalWidth;
    return { w, h };
  }

  /**
   * A picture or a text pinned to its corner, below (or above) what is
   * there already: the caption, the scale bar, the host's panels, the HUD
   * entries before it.
   */
  private drawHud(
    hud: AnnotationHud,
    project: (p: Point3) => ScreenPoint | null,
    width: number,
    height: number,
  ): void {
    const size = this.hudSize(hud);
    if (size === null) return;
    const { w, h } = size;
    const corner = hud.corner ?? "top-right";
    const right = corner.endsWith("right");
    const bottom = corner.startsWith("bottom");
    const margin = 12;
    const x = right ? width - margin - w : margin;
    // Slide away from the corner until clear of what is placed.
    let y = bottom ? height - margin - h : margin;
    const step = 4;
    const clear = (yy: number) =>
      !this.placed.some((o) => sharedArea({ x, y: yy, w, h }, o) > 0);
    for (let i = 0; i < height / step && !clear(y); i++) {
      y += bottom ? -step : step;
    }
    const rect = { x, y, w, h };
    this.placed.push({
      x: x - PLATE_MARGIN,
      y: y - PLATE_MARGIN,
      w: w + 2 * PLATE_MARGIN,
      h: h + 2 * PLATE_MARGIN,
    });

    // The leader first, so the picture is drawn over its end.
    if (hud.at !== undefined) {
      const follower =
        hud.group === undefined ? undefined : this.followers.get(hud.group);
      const point = project(
        follower === undefined ? hud.at : moved(hud.at, follower.move()),
      );
      if (point !== null) {
        const from = {
          x: Math.min(Math.max(point.x, rect.x), rect.x + rect.w),
          y: Math.min(Math.max(point.y, rect.y), rect.y + rect.h),
        };
        this.stroke([from, point], LABEL_COLOR, 1.5);
        this.dot(point, LABEL_COLOR);
        this.leaders.push({ a: point, b: from, owner: -2 });
      }
    }

    const ctx = this.ctx;
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.fillStyle = PLATE_FILL;
    ctx.fill();
    ctx.strokeStyle = "#7a7a7a";
    ctx.lineWidth = 1.25;
    ctx.stroke();
    if (hud.text !== undefined) {
      const fontSize = FONT_PX * this.textScale;
      ctx.font = this.font();
      ctx.fillStyle = LABEL_COLOR;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      hud.text.split("\n").forEach((line, i) => {
        ctx.fillText(
          line,
          x + fontSize * 0.7,
          y + fontSize * 0.45 + (i + 0.5) * fontSize * 1.35,
        );
      });
      return;
    }
    const image = this.hudImages.get(hud);
    if (image !== undefined) ctx.drawImage(image, x, y, w, h);
    this.drawHudCursor(hud, rect);
  }

  /** The "now" marker on a HUD plot, see {@link AnnotationHud.cursor}. */
  private drawHudCursor(hud: AnnotationHud, rect: Rect): void {
    const cursor = hud.cursor;
    if (cursor === undefined) return;
    const value = this.values()[cursor.joint];
    if (value === undefined) return;
    const [v0, v1] = cursor.range;
    if (v0 === v1) return;
    const t = (value - v0) / (v1 - v0);
    if (t < -1e-9 || t > 1 + 1e-9) return;
    const fx = cursor.x[0] + t * (cursor.x[1] - cursor.x[0]);
    const x = rect.x + fx * rect.w;
    const color = cursor.color ?? DIM_COLOR;
    this.stroke(
      [
        { x, y: rect.y + cursor.y[0] * rect.h },
        { x, y: rect.y + cursor.y[1] * rect.h },
      ],
      color,
      1.5,
    );
    if (cursor.dot !== undefined) {
      const fy = tableAt(cursor.dot, this.values());
      if (typeof fy === "number") {
        this.dot({ x, y: rect.y + fy * rect.h }, color, 4);
      }
    }
  }

  private drawCaption(text: string): void {
    const { w, h } = this.plateSize(text);
    // Top left, moved right past the host's panels there (the glass tree).
    const at: Rect = { x: 12, y: 12, w, h };
    for (let moved = true; moved; ) {
      moved = false;
      for (const rect of this.placed) {
        if (sharedArea(at, rect) > 0) {
          at.x = rect.x + rect.w + 12;
          moved = true;
        }
      }
    }
    this.placed.push(at);
    this.plates.push(() =>
      this.plate(
        { x: at.x, y: at.y + h / 2 },
        text,
        LABEL_COLOR,
        "#7a7a7a",
        true,
      ),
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
    keepOut?: () => Rect[],
    values?: () => Record<string, number>,
    onChange?: () => void,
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
      Boolean(data.scale_bar) ||
      (data.hud?.length ?? 0) > 0 ||
      (data.drawings?.length ?? 0) > 0;
    if (overlay) {
      this.add(
        new AnnotationOverlay(data, center, groups, keepOut, values, onChange),
      );
    }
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
 * @param keepOut - the areas of the live view the host's panels cover, in CSS
 *   pixels of the canvas, which no plate goes into.
 * @param values - the joints' values for live texts and HUD cursors.
 * @param onChange - asks for a frame once something loaded in the background.
 */
function createAnnotations(
  data: AnnotationsData | null | undefined,
  center: THREE.Vector3,
  radius: number,
  clip: AnnotationClipping,
  groups: Record<string, THREE.Object3D> = {},
  keepOut?: () => Rect[],
  values?: () => Record<string, number>,
  onChange?: () => void,
): Annotations | null {
  if (data == null || typeof data !== "object") return null;
  return new Annotations(
    data,
    center,
    radius,
    clip,
    groups,
    keepOut,
    values,
    onChange,
  );
}

export { Annotations, createAnnotations, edgeHighlight };
