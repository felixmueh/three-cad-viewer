/**
 * Surface picking for section planes: the point and normal of the face (or clip
 * cap) under a ray, as the user sees it with the current clip planes applied.
 *
 * The GPU id picker answers "which component is under the cursor", but a section
 * plane needs an exact point and a face normal, and dragging a plane's base must
 * see through that very plane. This picker therefore raycasts the shape meshes on
 * the CPU and applies the clip planes itself, optionally ignoring one of them.
 */
import * as THREE from "three";

/** A picked surface point and the plane normal a section placed there gets. */
export interface SectionHit {
  point: THREE.Vector3;
  /**
   * Unit normal oriented along the ray (away from the viewer). A section plane
   * with this normal through `point` keeps the material behind the picked face
   * and removes the viewer's side.
   */
  normal: THREE.Vector3;
  /** The clip plane whose cap was hit, or null for a face. */
  cap: THREE.Plane | null;
}

/** A mesh that can be picked; `solid` meshes are closed and get clip caps. */
export interface SectionTarget {
  mesh: THREE.Mesh;
  solid: boolean;
}

/** The clip planes as the renderer applies them. */
export interface SectionClipState {
  /** Planes keep points with `distanceToPoint >= 0`, as three.js does. */
  planes: THREE.Plane[];
  /** three.js `clipIntersection`: clip only where every plane clips. */
  intersection: boolean;
  /** Whether solids show caps where the planes cut them. */
  caps: boolean;
}

// A ray crossing a shared triangle edge reports the same crossing twice; hits
// closer than this (relative to the ray length scale) count once for parity.
const DUPLICATE_HIT = 1e-9;

const _doubleSide = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
const _noGeometry = new THREE.BufferGeometry();
const _proxy = new THREE.Mesh(_noGeometry, _doubleSide);
const _raycaster = new THREE.Raycaster();
const _normalMatrix = new THREE.Matrix3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _na = new THREE.Vector3();
const _nb = new THREE.Vector3();
const _nc = new THREE.Vector3();

/**
 * Whether the rendered model hides `point` because of the clip planes, ignoring
 * `ignore`. Points on a plane are kept (three.js keeps `distance >= 0`).
 */
export function isClipped(
  point: THREE.Vector3,
  clip: SectionClipState,
  ignore: THREE.Plane | null = null,
  tolerance: number = 0,
): boolean {
  const planes = clip.planes.filter((p) => p !== ignore);
  if (planes.length === 0) return false;
  const clips = (p: THREE.Plane) => p.distanceToPoint(point) < -tolerance;
  // Without the ignored plane an intersection of all planes can no longer clip.
  if (clip.intersection) {
    return planes.length === clip.planes.length && planes.every(clips);
  }
  return planes.some(clips);
}

/** All crossings of the ray with a mesh's surface, front and back, sorted. */
function crossings(ray: THREE.Ray, mesh: THREE.Mesh): THREE.Intersection[] {
  _proxy.geometry = mesh.geometry;
  _proxy.matrixWorld.copy(mesh.matrixWorld);
  _raycaster.ray.copy(ray);
  _raycaster.near = 0;
  _raycaster.far = Infinity;
  const hits = _raycaster.intersectObject(_proxy, false);
  // Hold no reference to a model's geometry between picks.
  _proxy.geometry = _noGeometry;
  return hits;
}

/**
 * World normal of a hit. A planar face's normal is computed exactly from its
 * triangle (axis-aligned faces yield exact axis normals from float32 vertices);
 * a curved face uses the interpolated vertex normal.
 */
function hitNormal(mesh: THREE.Mesh, hit: THREE.Intersection): THREE.Vector3 {
  const face = hit.face!;
  const geometry = mesh.geometry;
  const position = geometry.getAttribute("position");
  const normal = geometry.getAttribute("normal");
  _a.fromBufferAttribute(position, face.a);
  _b.fromBufferAttribute(position, face.b);
  _c.fromBufferAttribute(position, face.c);
  const triangle = new THREE.Triangle(_a, _b, _c);
  const result = new THREE.Vector3();
  triangle.getNormal(result);
  if (normal !== undefined) {
    _na.fromBufferAttribute(normal, face.a);
    _nb.fromBufferAttribute(normal, face.b);
    _nc.fromBufferAttribute(normal, face.c);
    const curved =
      _na.distanceToSquared(_nb) > 1e-10 || _na.distanceToSquared(_nc) > 1e-10;
    if (curved && hit.barycoord) {
      const b = hit.barycoord;
      result
        .copy(_na)
        .multiplyScalar(b.x)
        .addScaledVector(_nb, b.y)
        .addScaledVector(_nc, b.z);
    }
  }
  _normalMatrix.getNormalMatrix(mesh.matrixWorld);
  return result.applyMatrix3(_normalMatrix).normalize();
}

/** Parity test: is the point at ray distance `t` inside the closed mesh? */
function insideAt(
  hits: THREE.Intersection[],
  t: number,
  scale: number,
): boolean {
  let count = 0;
  let last = -Infinity;
  for (const hit of hits) {
    if (hit.distance >= t) break;
    if (hit.distance - last > DUPLICATE_HIT * scale) count++;
    last = hit.distance;
  }
  return count % 2 === 1;
}

/**
 * The nearest visible surface along `ray`: a face of a target mesh that the clip
 * planes keep, or a clip cap where a plane cuts a solid. `ignore` is left out of
 * clipping and caps, so a plane being moved does not hide the faces it moves to.
 */
/** Orient a normal along the ray; `+ 0` turns -0 into 0 for clean state. */
function alongRay(normal: THREE.Vector3, ray: THREE.Ray): THREE.Vector3 {
  if (normal.dot(ray.direction) < 0) normal.negate();
  return normal.set(normal.x + 0, normal.y + 0, normal.z + 0);
}

export function pickSectionSurface(
  ray: THREE.Ray,
  targets: SectionTarget[],
  clip: SectionClipState,
  ignore: THREE.Plane | null = null,
): SectionHit | null {
  let nearest = Infinity;
  let result: SectionHit | null = null;
  const capPlanes =
    clip.caps && !clip.intersection
      ? clip.planes.filter((p) => p !== ignore)
      : [];

  for (const target of targets) {
    const hits = crossings(ray, target.mesh);
    if (hits.length === 0) continue;
    const scale = Math.max(1, hits[hits.length - 1].distance);

    for (const hit of hits) {
      if (hit.distance >= nearest) break;
      if (isClipped(hit.point, clip, ignore, 1e-7 * scale)) continue;
      const normal = alongRay(hitNormal(target.mesh, hit), ray);
      nearest = hit.distance;
      result = { point: hit.point.clone(), normal, cap: null };
      break;
    }

    if (!target.solid) continue;
    // A cap is a surface under the cursor too. Without it, a click on a cap
    // would reach the solid's back face behind it.
    for (const plane of capPlanes) {
      const denominator = plane.normal.dot(ray.direction);
      if (Math.abs(denominator) < 1e-12) continue;
      const t = -plane.distanceToPoint(ray.origin) / denominator;
      if (t < 0 || t >= nearest) continue;
      const point = ray.at(t, new THREE.Vector3());
      if (isClipped(point, clip, ignore, 1e-7 * scale)) continue;
      if (!insideAt(hits, t, scale)) continue;
      nearest = t;
      const normal = alongRay(plane.normal.clone(), ray);
      result = { point, normal, cap: plane };
    }
  }
  return result;
}
