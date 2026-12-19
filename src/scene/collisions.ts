import * as THREE from "three";
import { MeshBVH } from "three-mesh-bvh";
import type { ExtendedTriangle } from "three-mesh-bvh";

// =============================================================================
// What the host gets
// =============================================================================

/** Two leaf parts by their tree paths, the pair sorted. */
export type CollisionPair = [string, string];

/** A leaf part with faces, as the index sees it. */
export interface CollisionPart {
  path: string;
  /** The mesh that draws the part's faces; its world matrix places them. */
  mesh: THREE.Object3D;
  geometry: THREE.BufferGeometry;
  /** The part's group, whose posed ancestors move it (`GroupPoses.deltaOf`). */
  group: THREE.Object3D;
}

/** Options of {@link CollisionIndex.check}. */
export interface CollisionCheckOptions {
  /**
   * Tree paths of parts, or of groups whose parts, are left out: parts that
   * are right only as built (cables, springs), whose pose-dependent shape
   * would collide by construction.
   */
  ignore?: string[];
  /**
   * How deep two parts must overlap to count, in model units (mm in
   * practice); touching, sliding along a shared face, and tessellated
   * cylinders turning in each other are less. Each part is tested shrunk by
   * this, so overlaps deeper than twice it are found. Default
   * {@link defaultCollisionTolerance} of the model.
   */
  tolerance?: number;
}

/** Options of `Viewer.checkCollisions`. */
export interface CollisionOptions extends CollisionCheckOptions {
  /**
   * Mark the collisions (default true): draw where the colliding parts' faces
   * cross as thick red lines (seen through the model faintly) and tint the
   * parts lightly; take the marks off parts that no longer collide.
   */
  tint?: boolean;
}

/** What {@link CollisionIndex.check} finds. */
export interface CollisionResult {
  pairs: CollisionPair[];
  /**
   * Where the pairs' (shrunk) faces cross, as world line segments: x, y, z of
   * start, then of end. Empty unless asked for (`withSegments`).
   */
  segments: number[];
}

// Two moves count as one when their matrices agree to this, elementwise: a
// rotation's entries are at most 1, and a shift of 1e-6 model units (a
// nanometre in mm) is rounding, not a move.
const SAME_MOVE_EPS = 1e-6;

// The default contact tolerance (see `defaultCollisionTolerance`).
//
// - Floor 0.05 model units: below any print or machining tolerance in mm, and
//   well above float noise in a turned triangle.
// - 5e-4 of the model's diagonal: ocp's tessellation leaves a curved face up
//   to its linear deflection off the true surface, ~(dx + dy + dz) / 3000 at
//   the default `deviation` of 0.1, roughly diagonal / 1700. A shaft and a bore
//   of one radius, both shrunk by the tolerance, part by twice it, so twice
//   5e-4 · diagonal covers that chord sag.
const TOLERANCE_FLOOR = 0.05;
const TOLERANCE_PER_DIAGONAL = 5e-4;

// Segments kept per colliding pair, for drawing: a deep overlap of finely
// tessellated parts crosses in many thousand triangle pairs, and past a few
// thousand segments the picture says nothing more (and the check slows down).
const MAX_SEGMENTS_PER_PAIR = 4000;

/**
 * The contact tolerance for a model of this diagonal (model units): the
 * larger of 0.05 and 5e-4 · diagonal, i.e. 0.05 mm up to a 100 mm model, 0.2
 * mm at 400 mm.
 */
export function defaultCollisionTolerance(diagonal: number): number {
  return Math.max(TOLERANCE_FLOOR, TOLERANCE_PER_DIAGONAL * diagonal);
}

// =============================================================================
// The index of one model
// =============================================================================

/**
 * Finds the pairs of leaf parts whose solids overlap now, deeper than a
 * contact tolerance, but not as built, among parts that moved relative to
 * each other.
 *
 * - **Contact is not collision.** CAD assemblies are full of faces that touch
 *   exactly: a washer seated on a face, a yoke turning against a cheek, a shaft
 *   in a bore of its own radius. Tested as drawn, their coplanar triangles
 *   flicker between crossing and not with float rounding once one turns, and
 *   facets of two coaxial tessellated cylinders cross by the chord sag. So
 *   every part is tested **shrunk**: offset inward by the tolerance (see
 *   `shrunk`). Touching parts then lie twice the tolerance
 *   apart, and only an overlap deeper than that crosses. Why shrinking rather
 *   than a depth per triangle pair: the depth one pair of triangles can show
 *   is bounded by the triangles' size, so a deep overlap of finely tessellated
 *   parts would read as shallow; shrinking finds it however fine the mesh.
 * - **Only relative moves.** Parts whose moves from as built are the same
 *   (they ride on one joint, or none moved) keep their relation, so they
 *   cannot newly collide; the pair is skipped before any geometry is read.
 * - **Not as built.** A pair that overlaps as built (deeper than the
 *   tolerance: a press-fit pin, a modelled interference) is never reported:
 *   the model says it belongs so. Its as-built answer is computed on first
 *   need and kept for the model.
 * - **Boxes, then triangles.** World boxes of the parts' geometry rule out
 *   most pairs; the rest are tested triangle against triangle through a BVH
 *   per shrunk geometry (three-mesh-bvh, built on first need, `indirect` so
 *   the shared index stays as it is).
 *
 * Known gaps: a pair overlapping as built is never reported, however it moves
 * later; a part that ends up wholly inside another without faces crossing is
 * not found, since only surfaces are tested; a face whose normals point
 * inward (a flipped STEP face) grows instead of shrinking and can report a
 * contact; features thinner than twice the tolerance turn inside out, and
 * the edge of a wedge sharper than ~25° (a knife edge) moves in by at most
 * five times the tolerance, so it is shrunk by less than its faces.
 *
 * TODO: the pairs are walked all against all (n²/2 box tests): fine for tens
 * of moving parts or a few hundred in all; a sweep or a BVH over the parts
 * would be needed for thousand-part assemblies checked while dragging.
 */
export class CollisionIndex {
  private readonly parts: CollisionPart[];
  /** The model's tolerance unless a check names one. */
  readonly defaultTolerance: number;
  /** The tolerance the shrunk BVHs and as-built answers below are for. */
  private tolerance: number;
  private readonly bvhs = new Map<THREE.BufferGeometry, MeshBVH>();
  /** Whether a pair overlaps as built, by pair key. */
  private readonly asBuilt = new Map<string, boolean>();

  /** @param parts - the model's leaf parts with faces, as drawn now. */
  constructor(parts: CollisionPart[]) {
    this.parts = parts.filter((part) => triangleCount(part.geometry) > 0);
    // The model's size from the parts where they are drawn: a pose moves
    // parts around, but hardly changes the model's diagonal.
    const modelBox = new THREE.Box3();
    for (const part of this.parts) {
      if (part.geometry.boundingBox === null) {
        part.geometry.computeBoundingBox();
      }
      part.mesh.updateWorldMatrix(true, false);
      modelBox.union(
        part.geometry.boundingBox!.clone().applyMatrix4(part.mesh.matrixWorld),
      );
    }
    const diagonal = modelBox.isEmpty()
      ? 0
      : modelBox.getSize(new THREE.Vector3()).length();
    this.defaultTolerance = defaultCollisionTolerance(diagonal);
    this.tolerance = this.defaultTolerance;
  }

  /**
   * The colliding pairs where the parts are drawn now.
   * @param deltaOf - a part group's move from as built to drawn, in model
   *   coordinates (`GroupPoses.deltaOf`).
   * @param options - parts to leave out, and the tolerance.
   * @param withSegments - also gather where the pairs cross, for drawing
   *   (slower for deep overlaps: every crossing triangle pair is visited).
   */
  check(
    deltaOf: (group: THREE.Object3D, target: THREE.Matrix4) => THREE.Matrix4,
    options: CollisionCheckOptions = {},
    withSegments = false,
  ): CollisionResult {
    const ignore = options.ignore ?? [];
    const ignored = (path: string) =>
      ignore.some((p) => path === p || path.startsWith(p + "/"));

    // A new tolerance shrinks the parts differently: what was built and
    // answered for the old one no longer holds.
    const tolerance = options.tolerance ?? this.defaultTolerance;
    if (tolerance !== this.tolerance) {
      this.tolerance = tolerance;
      this.bvhs.clear();
      this.asBuilt.clear();
    }

    // Each part's place now (W), its move (D) and its place as built
    // (W0 = D⁻¹ · W), and its box now.
    const placed = this.parts.flatMap((part, index) => {
      if (ignored(part.path)) return [];
      part.mesh.updateWorldMatrix(true, false);
      const world = part.mesh.matrixWorld.clone();
      const delta = deltaOf(part.group, new THREE.Matrix4());
      const asBuilt = delta.clone().invert().multiply(world);
      const box = part.geometry.boundingBox!.clone().applyMatrix4(world);
      return [{ part, index, world, delta, asBuilt, box }];
    });

    const pairs: CollisionPair[] = [];
    const segments: number[] = [];
    for (let i = 0; i < placed.length; i++) {
      for (let j = i + 1; j < placed.length; j++) {
        const a = placed[i];
        const b = placed[j];
        if (sameMove(a.delta, b.delta)) continue;
        if (!a.box.intersectsBox(b.box)) continue;
        const key = `${a.index}|${b.index}`;
        let crossesAsBuilt = this.asBuilt.get(key);
        if (crossesAsBuilt === undefined) {
          crossesAsBuilt = this.crosses(a.part, a.asBuilt, b.part, b.asBuilt);
          this.asBuilt.set(key, crossesAsBuilt);
        }
        if (crossesAsBuilt) continue;
        const found = withSegments ? segments : undefined;
        if (this.crosses(a.part, a.world, b.part, b.world, found)) {
          pairs.push(
            a.part.path < b.part.path
              ? [a.part.path, b.part.path]
              : [b.part.path, a.part.path],
          );
        }
      }
    }
    return { pairs, segments };
  }

  /**
   * Whether the two parts' shrunk triangles cross, placed by the two world
   * matrices. With `segments`, every crossing (up to
   * {@link MAX_SEGMENTS_PER_PAIR}) is appended there in world coordinates;
   * without, the walk stops at the first.
   */
  private crosses(
    a: CollisionPart,
    worldA: THREE.Matrix4,
    b: CollisionPart,
    worldB: THREE.Matrix4,
    segments?: number[],
  ): boolean {
    // b's triangles into a's local frame.
    const bToA = worldA.clone().invert().multiply(worldB);
    const line = new THREE.Line3();
    let found = 0;
    this.bvh(a.geometry).bvhcast(this.bvh(b.geometry), bToA, {
      intersectsTriangles: (t1: ExtendedTriangle, t2: ExtendedTriangle) => {
        // Shrunk, touching faces are parallel and apart, so a coplanar pair
        // left here really overlaps; don't log that it has no edge.
        if (!t1.intersectsTriangle(t2, line, true)) return false;
        found += 1;
        if (segments === undefined) return true;
        line.applyMatrix4(worldA);
        segments.push(
          line.start.x,
          line.start.y,
          line.start.z,
          line.end.x,
          line.end.y,
          line.end.z,
        );
        return found >= MAX_SEGMENTS_PER_PAIR;
      },
    });
    return found > 0;
  }

  /** The BVH of the geometry shrunk by the current tolerance. */
  private bvh(geometry: THREE.BufferGeometry): MeshBVH {
    let bvh = this.bvhs.get(geometry);
    if (bvh === undefined) {
      bvh = new MeshBVH(shrunk(geometry, this.tolerance), { indirect: true });
      this.bvhs.set(geometry, bvh);
    }
    return bvh;
  }
}

// Normals at one place closer than this (cosine of ~0.8°) are one normal: the
// duplicated vertices of a smooth face's seam, not two faces meeting.
const SAME_NORMAL_COS = 0.9999;

// A corner moves at most 1 / MIN_CORNER_SPREAD times the tolerance: a sharp
// spike would otherwise shoot its tip far inward (and past its own base).
const MIN_CORNER_SPREAD = 0.2;

// Vertices closer than this fraction of the geometry's size are one place:
// ocp gives the faces meeting at an edge the edge's own discretisation, so
// their copies of a vertex agree up to float rounding.
const SAME_PLACE_FRACTION = 1e-7;

/**
 * A copy of the geometry offset inward by `distance`, sharing the index.
 *
 * ocp's tessellation gives each face its own vertices. Moving each copy along
 * its own face's normal would shift every face within its plane only, so the
 * faces' edges stay on their neighbours' original planes: two parts touching
 * on a face would still meet edge to edge where their side faces cross. So
 * the copies of a vertex at one place move together, by the offset of the
 * corner the faces there make: along the mean m of their distinct normals nᵢ,
 * far enough that every face moves in by at least `distance`, i.e.
 * distance / minᵢ(m·nᵢ). That is exact for a face (one normal), an edge (two)
 * and a box corner (three), and keeps the mesh closed.
 *
 * Omitted: positions are matched on a grid, so two copies of a vertex that
 * fall either side of a grid line are treated apart (a crack of the grid's
 * size, far below anything the tolerance cares about).
 */
function shrunk(
  geometry: THREE.BufferGeometry,
  distance: number,
): THREE.BufferGeometry {
  const position = geometry.getAttribute("position");
  let normal = geometry.getAttribute("normal");
  if (normal === undefined) {
    // Not from ocp (all of whose shapes carry normals): take the faces' own.
    const withNormals = geometry.clone();
    withNormals.computeVertexNormals();
    normal = withNormals.getAttribute("normal");
  }

  // The vertices at each place.
  if (geometry.boundingBox === null) geometry.computeBoundingBox();
  const size = geometry.boundingBox!.getSize(new THREE.Vector3()).length();
  const cell = Math.max(size * SAME_PLACE_FRACTION, 1e-12);
  const places = new Map<string, number[]>();
  for (let v = 0; v < position.count; v++) {
    const key =
      `${Math.round(position.getX(v) / cell)},` +
      `${Math.round(position.getY(v) / cell)},` +
      `${Math.round(position.getZ(v) / cell)}`;
    const place = places.get(key);
    if (place === undefined) places.set(key, [v]);
    else place.push(v);
  }

  // One offset per place, given to all its vertices.
  const moved = new Float32Array(position.count * 3);
  const normals: THREE.Vector3[] = [];
  const mean = new THREE.Vector3();
  const offset = new THREE.Vector3();
  for (const vertices of places.values()) {
    normals.length = 0;
    for (const v of vertices) {
      const n = new THREE.Vector3().fromBufferAttribute(normal, v);
      if (n.lengthSq() === 0) continue; // degenerate: says nothing
      n.normalize();
      if (!normals.some((other) => other.dot(n) > SAME_NORMAL_COS)) {
        normals.push(n);
      }
    }
    mean.set(0, 0, 0);
    for (const n of normals) mean.add(n);
    if (mean.lengthSq() < 1e-12) {
      // No normal, or faces back to back (a sheet of no thickness): stays.
      offset.set(0, 0, 0);
    } else {
      mean.normalize();
      let spread = 1;
      for (const n of normals) spread = Math.min(spread, mean.dot(n));
      offset
        .copy(mean)
        .multiplyScalar(-distance / Math.max(spread, MIN_CORNER_SPREAD));
    }
    for (const v of vertices) {
      moved[3 * v] = position.getX(v) + offset.x;
      moved[3 * v + 1] = position.getY(v) + offset.y;
      moved[3 * v + 2] = position.getZ(v) + offset.z;
    }
  }

  const result = new THREE.BufferGeometry();
  result.setAttribute("position", new THREE.BufferAttribute(moved, 3));
  if (geometry.index !== null) result.setIndex(geometry.index);
  return result;
}

function triangleCount(geometry: THREE.BufferGeometry): number {
  const count =
    geometry.index?.count ?? geometry.getAttribute("position")?.count ?? 0;
  return Math.floor(count / 3);
}

function sameMove(a: THREE.Matrix4, b: THREE.Matrix4): boolean {
  for (let k = 0; k < 16; k++) {
    if (Math.abs(a.elements[k] - b.elements[k]) > SAME_MOVE_EPS) return false;
  }
  return true;
}
