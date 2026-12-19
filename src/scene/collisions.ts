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
}

/** Options of `Viewer.checkCollisions`. */
export interface CollisionOptions extends CollisionCheckOptions {
  /**
   * Tint the colliding parts red, and take the tint off parts that no longer
   * collide (default true).
   */
  tint?: boolean;
}

// Two moves count as one when their matrices agree to this, elementwise: a
// rotation's entries are at most 1, and a shift of 1e-6 model units (a
// nanometre in mm) is rounding, not a move.
const SAME_MOVE_EPS = 1e-6;

// =============================================================================
// The index of one model
// =============================================================================

/**
 * Finds the pairs of leaf parts whose drawn faces cross now but not as built,
 * among parts that moved relative to each other.
 *
 * - **Only relative moves.** Parts whose moves from as built are the same
 *   (they ride on one joint, or none moved) keep their relation, so they
 *   cannot newly collide; the pair is skipped before any geometry is read.
 * - **Not as built.** A pair whose faces already cross as built (a bearing
 *   seated in its housing, a pin in its bore, tessellations of two touching
 *   cylinders interpenetrating) is never reported: the model says it belongs
 *   so. Its as-built answer is computed on first need and kept for the model.
 * - **Boxes, then triangles.** World boxes of the parts' geometry rule out
 *   most pairs; the rest are tested triangle against triangle through a BVH
 *   per geometry (three-mesh-bvh, built on first need, `indirect` so the
 *   geometry's index, which picking maps to faces, stays as it is).
 *
 * Known gaps: a pair touching as built is never reported, however it moves
 * later (rotate a pin out through the wall of its bore and it stays silent);
 * and a part that ends up wholly inside another without any faces crossing is
 * not found, since only surfaces are tested.
 *
 * TODO: the pairs are walked all against all (n²/2 box tests): fine for tens
 * of moving parts or a few hundred in all; a sweep or a BVH over the parts
 * would be needed for thousand-part assemblies checked while dragging.
 */
export class CollisionIndex {
  private readonly parts: CollisionPart[];
  private readonly bvhs = new Map<THREE.BufferGeometry, MeshBVH>();
  /** Whether a pair's faces cross as built, by pair key. */
  private readonly asBuilt = new Map<string, boolean>();

  /** @param parts - the model's leaf parts with faces. */
  constructor(parts: CollisionPart[]) {
    this.parts = parts.filter((part) => triangleCount(part.geometry) > 0);
  }

  /**
   * The colliding pairs where the parts are drawn now.
   * @param deltaOf - a part group's move from as built to drawn, in model
   *   coordinates (`GroupPoses.deltaOf`).
   */
  check(
    deltaOf: (group: THREE.Object3D, target: THREE.Matrix4) => THREE.Matrix4,
    options: CollisionCheckOptions = {},
  ): CollisionPair[] {
    const ignore = options.ignore ?? [];
    const ignored = (path: string) =>
      ignore.some((p) => path === p || path.startsWith(p + "/"));

    // Each part's place now (W), its move (D) and its place as built
    // (W0 = D⁻¹ · W), and its box now.
    const placed = this.parts.flatMap((part, index) => {
      if (ignored(part.path)) return [];
      part.mesh.updateWorldMatrix(true, false);
      const world = part.mesh.matrixWorld.clone();
      const delta = deltaOf(part.group, new THREE.Matrix4());
      const asBuilt = delta.clone().invert().multiply(world);
      if (part.geometry.boundingBox === null) {
        part.geometry.computeBoundingBox();
      }
      const box = part.geometry.boundingBox!.clone().applyMatrix4(world);
      return [{ part, index, world, delta, asBuilt, box }];
    });

    const pairs: CollisionPair[] = [];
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
        if (this.crosses(a.part, a.world, b.part, b.world)) {
          pairs.push(
            a.part.path < b.part.path
              ? [a.part.path, b.part.path]
              : [b.part.path, a.part.path],
          );
        }
      }
    }
    return pairs;
  }

  /** Whether the two parts' triangles cross, placed by the two world matrices. */
  private crosses(
    a: CollisionPart,
    worldA: THREE.Matrix4,
    b: CollisionPart,
    worldB: THREE.Matrix4,
  ): boolean {
    // b's triangles into a's local frame.
    const bToA = worldA.clone().invert().multiply(worldB);
    return this.bvh(a.geometry).bvhcast(this.bvh(b.geometry), bToA, {
      intersectsTriangles: (t1: ExtendedTriangle, t2: ExtendedTriangle) =>
        // Coplanar triangles cross too; don't log that they have no edge.
        t1.intersectsTriangle(t2, undefined, true),
    });
  }

  private bvh(geometry: THREE.BufferGeometry): MeshBVH {
    let bvh = this.bvhs.get(geometry);
    if (bvh === undefined) {
      bvh = new MeshBVH(geometry, { indirect: true });
      this.bvhs.set(geometry, bvh);
    }
    return bvh;
  }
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
