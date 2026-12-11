/**
 * "Copy for agent": one line of text that names what was right-clicked and how
 * it was looked at, for pasting into a chat with a coding agent.
 *
 * The line is meant for a human to read and an agent to resolve:
 *
 *   [my_project] /Group/bracket face#74 Cylinder centre=(5,0,10)
 *   axis=(0,0,1)@(5,0,0) r=6 area≈452.39 | click=(10.2,1.5,7) |
 *   view: --view 0.577,-0.577,0.577 --center 0,0,100 --width 420 --cut x=0
 *
 * (one line in reality). The index (`face#74`) is the viewer's: the position of
 * the face in OCCT's map of the part's faces (`TopExp::MapShapes`), the order in
 * which ocp_tessellate tessellates them. It is valid while the model is
 * unchanged. The geometric signature after it survives a rebuild that
 * renumbers the faces: an agent finds the face again by type, centre and size.
 *
 * Everything here is computed from the tessellation the page already has, in
 * model coordinates (mm for build123d): types are exact (OCCT's GeomAbs codes),
 * planes and straight edges are exact, curved areas and lengths are
 * approximations within the tessellation deviation (marked `≈`), and radii are
 * fitted through tessellation vertices, which lie on the exact surface.
 * The view is phrased as the options of the `ocpview` picture tool (a
 * build123d helper) where it has one (view direction, centre, width, an
 * axis-aligned cut), else as numbers.
 */
import * as THREE from "three";
import {
  averageNormal,
  centroid,
  circleFromPolyline,
  edgeGeomType,
  faceGeomType,
  polylineLength,
  triangulatedArea,
  type MeshComponentGeometry,
} from "../tools/cad_tools/mesh-measure.js";

// ==============================================================================
// Inputs
// ==============================================================================

/** The sub-shape the cursor was on, with its tessellation. */
export interface ReferencedComponent {
  topo: "face" | "edge" | "vertex";
  /** The viewer's index of the face, edge or vertex in its part. */
  index: number;
  /** Its tessellation in model coordinates, null when the page has none. */
  geometry: MeshComponentGeometry | null;
}

/** A clipping plane that cuts the model; it keeps the points p with n·p + constant ≥ 0. */
export interface ReferencedCut {
  normal: THREE.Vector3;
  constant: number;
}

/** How the model was looked at. */
export interface ReferencedView {
  position: THREE.Vector3;
  target: THREE.Vector3;
  up: THREE.Vector3;
  /** Model units across the canvas at the target. */
  width: number;
  cuts: ReferencedCut[];
  /** Whether the cuts keep only what all of them keep (else what any keeps). */
  intersection: boolean;
}

export interface AgentReference {
  /** The page title (a host may name the tab after the project); "" for none. */
  title: string;
  /** The tree node: a part, or a group from the tree; null for the background. */
  path: string | null;
  component: ReferencedComponent | null;
  /** The model point under the cursor. */
  point: THREE.Vector3 | null;
  view: ReferencedView;
  /**
   * Parts are not at their model positions (explode, a played animation, a
   * z-scale): coordinates are left out, they would not match the model.
   */
  displaced: boolean;
}

// ==============================================================================
// The line
// ==============================================================================

/** The line for `ref`. */
export function agentReference(ref: AgentReference): string {
  let subject = ref.title === "" ? "" : `[${ref.title}] `;
  subject += ref.path ?? "background";
  if (ref.component !== null) {
    subject += ` ${ref.component.topo}#${ref.component.index}`;
    if (ref.component.geometry !== null) {
      subject += ` ${componentSignature(ref.component.geometry, ref.displaced)}`;
    }
  }
  const sections = [subject];
  if (ref.displaced) {
    sections.push(
      "parts displaced (explode/animation/z-scale): no coordinates",
    );
  } else if (ref.point !== null) {
    sections.push(`click=${point(ref.point)}`);
  }
  sections.push(`view: ${viewOptions(ref.view)}`);
  return sections.join(" | ");
}

// ==============================================================================
// Geometric signature of a face, edge or vertex
// ==============================================================================

/**
 * Type and the geometry that identifies a component after a renumbering, or
 * only its type while parts are displaced.
 */
export function componentSignature(
  geom: MeshComponentGeometry,
  displaced: boolean = false,
): string {
  const p = geom.positions;
  if (geom.topo === "vertex") {
    return displaced || p.length < 3
      ? "Vertex"
      : `Vertex ${point(new THREE.Vector3(p[0], p[1], p[2]))}`;
  }

  if (geom.topo === "edge") {
    const type = edgeGeomType(geom.geomType);
    if (displaced || p.length < 6) return type;
    const start = new THREE.Vector3(p[0], p[1], p[2]);
    const n = p.length;
    const end = new THREE.Vector3(p[n - 3], p[n - 2], p[n - 1]);
    const closed = start.distanceTo(end) < 1e-4;
    const length = polylineLength(geom);
    const parts = [type];
    const circle = type === "Circle" ? circleFromPolyline(p) : null;
    if (circle !== null) {
      parts.push(`centre=${point(new THREE.Vector3(...circle.center))}`);
      parts.push(`r=${num(circle.radius)}`);
    }
    // A full circle is said by its centre and radius
    if (!closed) {
      parts.push(`ends=${point(start)}-${point(end)}`);
    } else if (circle === null) {
      parts.push(`at=${point(start)}`);
    }
    // A straight edge's polyline is the edge itself
    parts.push(`${type === "Line" ? "len=" : "len≈"}${num(length)}`);
    return parts.join(" ");
  }

  // A face (a "solid" never comes here: the menu names sub-shapes, not solids)
  const type = faceGeomType(geom.geomType);
  if (displaced) return type;
  const parts = [type, `centre=${point(centroid(geom))}`];
  if (type === "Plane") {
    const normal = averageNormal(geom);
    if (normal !== null) parts.push(`normal=${direction(normal)}`);
  } else if (type === "Cylinder") {
    const fit = fitCylinder(geom);
    if (fit !== null) {
      parts.push(`axis=${direction(fit.axis)}@${point(fit.point)}`);
      parts.push(`r=${num(fit.radius)}`);
    }
  } else if (type === "Sphere") {
    const fit = fitSphere(geom);
    if (fit !== null) {
      parts.push(`sphere-centre=${point(fit.center)}`);
      parts.push(`r=${num(fit.radius)}`);
    }
  }
  parts.push(
    `${type === "Plane" ? "area=" : "area≈"}${num(triangulatedArea(geom))}`,
  );
  return parts.join(" ");
}

/**
 * The vertices of a face's triangles. The position pool may be shared with the
 * other faces of the solid, so only the vertices the triangles use count.
 */
function vertices(geom: MeshComponentGeometry): THREE.Vector3[] {
  const p = geom.positions;
  const used = new Set(geom.indices ?? []);
  return [...used].map(
    (i) => new THREE.Vector3(p[3 * i], p[3 * i + 1], p[3 * i + 2]),
  );
}

/** Unit normals of a face's triangles, the largest triangle first. */
function triangleNormals(geom: MeshComponentGeometry): THREE.Vector3[] {
  const p = geom.positions;
  const idx = geom.indices;
  if (idx === undefined) return [];
  const at = (i: number): THREE.Vector3 =>
    new THREE.Vector3(p[3 * i], p[3 * i + 1], p[3 * i + 2]);
  const normals: { n: THREE.Vector3; area: number }[] = [];
  for (let t = 0; t + 2 < idx.length; t += 3) {
    const a = at(idx[t]);
    const n = new THREE.Vector3().crossVectors(
      at(idx[t + 1]).sub(a),
      at(idx[t + 2]).sub(a),
    );
    const area = n.length();
    if (area > 1e-12) normals.push({ n: n.divideScalar(area), area });
  }
  normals.sort((x, y) => y.area - x.area);
  return normals.map((x) => x.n);
}

/**
 * Axis and radius of a cylindrical face. Every surface normal of a cylinder is
 * perpendicular to its axis, so the cross product of the two most different
 * triangle normals is the axis; the vertices, projected along it, lie on a
 * circle through the axis. Null for a sliver too narrow to tell the axis.
 */
function fitCylinder(
  geom: MeshComponentGeometry,
): { axis: THREE.Vector3; point: THREE.Vector3; radius: number } | null {
  const normals = triangleNormals(geom);
  if (normals.length < 2) return null;
  const axis = new THREE.Vector3();
  const cross = new THREE.Vector3();
  for (const n of normals) {
    cross.crossVectors(normals[0], n);
    if (cross.lengthSq() > axis.lengthSq()) axis.copy(cross);
  }
  // sin of 1° between the two normals
  if (axis.length() < 0.017) return null;
  axis.normalize();
  canonical(axis);

  const projected = vertices(geom).map((v) =>
    v.clone().addScaledVector(axis, -v.dot(axis)),
  );
  const circle = circleThrough(projected);
  if (circle === null) return null;
  // The point of the axis level with the face's centre
  const along = centroid(geom).dot(axis);
  return {
    axis,
    point: circle.center.addScaledVector(axis, along),
    radius: circle.radius,
  };
}

/**
 * Centre and radius of a spherical face: the least-squares solution of
 * |p|² = 2 c·p + k over its vertices, with r² = k + |c|².
 */
function fitSphere(
  geom: MeshComponentGeometry,
): { center: THREE.Vector3; radius: number } | null {
  const pts = vertices(geom);
  if (pts.length < 4) return null;
  // Normal equations A^T A x = A^T b with rows [2x, 2y, 2z, 1] and b = |p|²
  const m = new THREE.Matrix4();
  const e = m.elements;
  e.fill(0);
  const rhs = new THREE.Vector4(0, 0, 0, 0);
  for (const q of pts) {
    const row = [2 * q.x, 2 * q.y, 2 * q.z, 1];
    const b = q.lengthSq();
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 4; j++) e[j * 4 + i] += row[i] * row[j];
    }
    rhs.x += row[0] * b;
    rhs.y += row[1] * b;
    rhs.z += row[2] * b;
    rhs.w += row[3] * b;
  }
  if (Math.abs(m.determinant()) < 1e-12) return null;
  const x = rhs.applyMatrix4(m.invert());
  const center = new THREE.Vector3(x.x, x.y, x.z);
  const r2 = x.w + center.lengthSq();
  return r2 > 0 ? { center, radius: Math.sqrt(r2) } : null;
}

/**
 * The circle through three well-spread points of a set: the first one, the one
 * farthest from it, and the one farthest from the line through those two.
 */
function circleThrough(
  pts: THREE.Vector3[],
): { center: THREE.Vector3; radius: number } | null {
  if (pts.length < 3) return null;
  const a = pts[0];
  let b = a;
  for (const p of pts)
    if (p.distanceToSquared(a) > b.distanceToSquared(a)) b = p;
  const ab = new THREE.Vector3().subVectors(b, a);
  let c = a;
  let best = 0;
  const tmp = new THREE.Vector3();
  for (const p of pts) {
    const d = tmp.subVectors(p, a).cross(ab).lengthSq();
    if (d > best) {
      best = d;
      c = p;
    }
  }
  const circle = circleFromPolyline(
    new Float32Array([a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z]),
  );
  return circle === null
    ? null
    : { center: new THREE.Vector3(...circle.center), radius: circle.radius };
}

/** Give an axis its sign: the largest component positive. */
function canonical(v: THREE.Vector3): void {
  const big = [v.x, v.y, v.z].reduce((m, c) =>
    Math.abs(c) > Math.abs(m) ? c : m,
  );
  if (big < 0) v.negate();
}

// ==============================================================================
// The view, as ocpview options
// ==============================================================================

/**
 * `--view dx,dy,dz --center x,y,z --width w` and a `--cut` per axis-aligned cut
 * that keeps the side ocpview keeps (the one away from the camera). What ocpview
 * cannot say follows as numbers: an up vector other than the one ocpview
 * derives from the direction, an oblique cut, a cut keeping the camera's side.
 */
export function viewOptions(view: ReferencedView): string {
  const back = new THREE.Vector3().subVectors(view.position, view.target);
  if (back.lengthSq() < 1e-20) back.set(0, 0, 1);
  back.normalize();
  const options = [
    `--view ${list(back, 3)}`,
    `--center ${list(view.target, 2)}`,
    `--width ${num(view.width)}`,
  ];

  // ocpview's up: the projection of +Z (+Y when looking along Z) onto the view
  const hint =
    Math.abs(back.z) > 0.99
      ? new THREE.Vector3(0, 1, 0)
      : new THREE.Vector3(0, 0, 1);
  const right = new THREE.Vector3().crossVectors(hint, back).normalize();
  const ocpviewUp = new THREE.Vector3().crossVectors(back, right);
  const up = view.up.clone().normalize();
  if (up.dot(ocpviewUp) < 0.999) options.push(`up=${direction(up)}`);

  for (const cut of view.cuts) {
    const n = cut.normal;
    const axis = [n.x, n.y, n.z].findIndex(
      (c) => Math.abs(Math.abs(c) - 1) < 1e-6,
    );
    if (axis < 0) {
      options.push(`cut keeps n·p≥${num(-cut.constant)} n=${direction(n)}`);
      continue;
    }
    const name = "xyz"[axis];
    const sign = Math.sign([n.x, n.y, n.z][axis]);
    const at = num(-cut.constant * sign);
    // ocpview keeps the side away from the camera
    const ocpviewSign = [back.x, back.y, back.z][axis] >= -1e-9 ? -1 : 1;
    options.push(
      sign === ocpviewSign
        ? `--cut ${name}=${at}`
        : `cut ${name}=${at} keeps ${name}${sign > 0 ? ">" : "<"}${at}`,
    );
  }
  if (view.cuts.length > 1 && view.intersection)
    options.push("(cuts intersect)");
  return options.join(" ");
}

// ==============================================================================
// Numbers
// ==============================================================================

/** A number with at most `decimals` decimals, without trailing zeros or `-0`. */
function num(v: number, decimals: number = 2): string {
  const s = Number(v.toFixed(decimals));
  return String(s === 0 ? 0 : s);
}

function list(v: THREE.Vector3, decimals: number): string {
  return [v.x, v.y, v.z].map((c) => num(c, decimals)).join(",");
}

function point(v: THREE.Vector3): string {
  return `(${list(v, 2)})`;
}

function direction(v: THREE.Vector3): string {
  return `(${list(v, 3)})`;
}
