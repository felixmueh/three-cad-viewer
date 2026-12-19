import * as THREE from "three";
import type { GroupMove } from "./moves.js";

// =============================================================================
// What the host hands over
// =============================================================================

/**
 * Why the viewer holds the poses back for a while (see `Viewer.setGroupPoses`):
 * explode, the model's own animation, or a move loop moves the same groups,
 * each from where the model has them as built.
 */
export type GroupPosesPause = "explode" | "animation" | "moves";

/**
 * The model-coordinate transform of one {@link GroupMove}, from the place the
 * group has as built to the place it is drawn at: turned by `angle` about
 * `axis` through `center`, then shifted by `offset`, i.e.
 * T(center + offset) · R(angle) · T(-center).
 */
export function moveMatrix(
  move: GroupMove,
  target: THREE.Matrix4 = new THREE.Matrix4(),
): THREE.Matrix4 {
  const [cx, cy, cz] = move.center;
  const [ox, oy, oz] = move.offset;
  target.makeTranslation(-cx, -cy, -cz);
  _axis.set(...move.axis);
  // A pure shift may come with a zero axis: there is nothing to turn about.
  if (move.angle !== 0 && _axis.lengthSq() > 0) {
    _step.makeRotationAxis(
      _axis.normalize(),
      THREE.MathUtils.degToRad(move.angle),
    );
    target.premultiply(_step);
  }
  _step.makeTranslation(cx + ox, cy + oy, cz + oz);
  return target.premultiply(_step);
}

const _axis = new THREE.Vector3();
const _step = new THREE.Matrix4();
const _local = new THREE.Matrix4();
const _rest = new THREE.Matrix4();
const _scale = new THREE.Vector3();

// =============================================================================
// The poses of one model
// =============================================================================

/** A posed group with the transform it has as built, which unposing puts back. */
interface PosedGroup {
  group: THREE.Object3D;
  restPosition: THREE.Vector3;
  restQuaternion: THREE.Quaternion;
  /** The group's move from as built to drawn, in model coordinates. */
  delta: THREE.Matrix4;
}

/**
 * Persistent rigid poses of the model's groups: each named group is drawn at
 * its poses' transform of where it is as built, until the poses change. Unlike
 * {@link MoveLoop} there is no clock: the viewer sets the transforms once per
 * change, so a host can pose on every slider input.
 *
 * **Composition.** The moves given for one path apply in list order (the first
 * first), and a posed group inside a posed group is drawn at its parent's pose
 * applied after its own, all in as-built model coordinates: a part whose chain
 * of joints is root … j is drawn at M_root ∘ … ∘ M_j whether the host gives
 * the chain as the part's list [M_j, …, M_root] or poses the tree's groups one
 * joint each. Because every move is in as-built coordinates, a posed group's
 * local transform depends only on its own move and its parent's as-built
 * frame (L = W0(parent)⁻¹ · D · W0(parent) · L0), not on the parent's pose:
 * the scene graph composes the rest.
 */
export class GroupPoses {
  private readonly groups: Record<string, THREE.Object3D>;
  /** The poses as the host gave them, also while held back. */
  private poses: GroupMove[] | null = null;
  /** The groups drawn away from where they are as built, by path. */
  private readonly posed = new Map<string, PosedGroup>();

  /** @param groups - the model's groups by path (`NestedGroup.groups`). */
  constructor(groups: Record<string, THREE.Object3D>) {
    this.groups = groups;
  }

  /** The poses as last set, null for none. */
  get current(): GroupMove[] | null {
    return this.poses;
  }

  /**
   * Keep `poses` as the model's poses; `apply` draws them. Moves of paths not
   * in the model are skipped (a stale pose from another model does no harm).
   */
  set(poses: GroupMove[] | null): void {
    this.poses = poses === null || poses.length === 0 ? null : poses;
  }

  /**
   * Draw the groups at the current poses, and every group posed before but
   * not now back where it is as built.
   */
  apply(): void {
    // Each group's move from the list, composed in list order.
    const deltas = new Map<string, THREE.Matrix4>();
    for (const move of this.poses ?? []) {
      if (this.groups[move.path] === undefined) continue;
      const step = moveMatrix(move);
      const delta = deltas.get(move.path);
      if (delta === undefined) deltas.set(move.path, step);
      else delta.premultiply(step);
    }

    // Back to as built first, so the parents' frames read next are their
    // as-built frames, posed or not.
    this.restore();
    for (const [path, delta] of deltas) {
      const group = this.groups[path];
      this.posed.set(path, {
        group,
        restPosition: group.position.clone(),
        restQuaternion: group.quaternion.clone(),
        delta,
      });
    }
    const parentWorlds = new Map<PosedGroup, THREE.Matrix4>();
    for (const posed of this.posed.values()) {
      const parent = posed.group.parent;
      parent?.updateWorldMatrix(true, false);
      parentWorlds.set(
        posed,
        parent?.matrixWorld.clone() ?? new THREE.Matrix4(),
      );
    }

    // Then each group's local transform: its move seen in its parent's frame.
    for (const posed of this.posed.values()) {
      const { group, delta } = posed;
      const parentWorld = parentWorlds.get(posed)!;
      _rest.compose(posed.restPosition, posed.restQuaternion, group.scale);
      _local
        .copy(parentWorld)
        .invert()
        .multiply(delta)
        .multiply(parentWorld)
        .multiply(_rest);
      // A rigid move keeps the group's scale; leave it rather than take back
      // one with rounding errors in it.
      _local.decompose(group.position, group.quaternion, _scale);
    }
  }

  /**
   * Every posed group back where it is as built; the poses are kept, and the
   * next `apply` draws them again.
   */
  restore(): void {
    for (const { group, restPosition, restQuaternion } of this.posed.values()) {
      group.position.copy(restPosition);
      group.quaternion.copy(restQuaternion);
    }
    this.posed.clear();
  }

  /** Whether any group is drawn away from where it is as built. */
  get active(): boolean {
    return this.posed.size > 0;
  }

  /**
   * The move from as built to drawn of `object`, in model coordinates: its
   * posed ancestors' moves (itself included), the outermost applied last.
   * Identity when nothing above it is posed.
   */
  deltaOf(
    object: THREE.Object3D,
    target: THREE.Matrix4 = new THREE.Matrix4(),
  ): THREE.Matrix4 {
    target.identity();
    if (this.posed.size === 0) return target;
    for (let node: THREE.Object3D | null = object; node; node = node.parent) {
      for (const posed of this.posed.values()) {
        if (posed.group === node) target.premultiply(posed.delta);
      }
    }
    return target;
  }
}
