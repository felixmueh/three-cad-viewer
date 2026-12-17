import * as THREE from "three";

// =============================================================================
// What the host hands over
// =============================================================================

/**
 * The move of one group, as a rigid transform in model coordinates that maps
 * the place the group came from onto the place it is drawn at: turned by
 * `angle` degrees about `axis` through `center` (a point at the place it came
 * from, e.g. its centre there), then shifted by `offset`.
 */
export interface GroupMove {
  /** Path of the group in the model tree (`NestedGroup.groups`), e.g. "/A/carriage/slider". */
  path: string;
  center: THREE.Vector3Tuple;
  axis: THREE.Vector3Tuple;
  /** Degrees, counter-clockwise looking down `axis`; 0 for a pure shift. */
  angle: number;
  offset: THREE.Vector3Tuple;
  /**
   * A text shown after the text of the labels attached to the group
   * (`AnnotationLabel.group`) while the loop plays, e.g. "(shown ×10)" for a
   * move the host exaggerates; none at rest.
   */
  labelNote?: string | undefined;
}

/**
 * The key in a group's `userData` that holds its move's
 * {@link GroupMove.labelNote} while the loop plays, which the annotation
 * overlay reads: the overlay draws from the groups, not from the loop.
 */
export const LABEL_NOTE_KEY = "movesLabelNote";

/** Why the viewer ended a move loop on its own (see {@link MovesOptions.onStop}). */
export type MovesStopReason = "explode" | "animation" | "model";

/** A move loop, see `Viewer.startMoves`. */
export interface MovesOptions {
  moves: GroupMove[];
  /** Seconds the groups rest at each end; default 1. */
  pause?: number;
  /** Seconds one way takes; default 2.2. */
  duration?: number;
  /**
   * Called when the viewer ends the loop itself, not when the host calls
   * `stopMoves`: explode or the model's own animation started ("explode",
   * "animation"), or the model was cleared for another ("model"). A host that
   * shows the loop as a toggle turns it off here.
   */
  onStop?: (reason: MovesStopReason) => void;
}

const DEFAULT_PAUSE_S = 1;
const DEFAULT_DURATION_S = 2.2;

// =============================================================================
// The loop's timing
// =============================================================================

/** Eased in and out, so the groups start and stop gently at each end. */
function smoothstep(x: number): number {
  return x * x * (3 - 2 * x);
}

/**
 * Where the loop is `elapsed` seconds after its start: `drawn` is 1 at the
 * place the groups are drawn at and 0 at the place they came from. The loop
 * starts where the groups are, so turning it on moves them at once instead of
 * waiting a pause first: drawn -> came from, pause, came from -> drawn, pause.
 * `resumeIn` is how many seconds a pause still lasts (0 while moving).
 */
function loopAt(
  elapsed: number,
  duration: number,
  pause: number,
): { drawn: number; resumeIn: number } {
  const period = 2 * (duration + pause);
  const t = elapsed % period;
  if (t < duration) return { drawn: 1 - smoothstep(t / duration), resumeIn: 0 };
  if (t < duration + pause) return { drawn: 0, resumeIn: duration + pause - t };
  if (t < 2 * duration + pause) {
    return {
      drawn: smoothstep((t - duration - pause) / duration),
      resumeIn: 0,
    };
  }
  return { drawn: 1, resumeIn: period - t };
}

// =============================================================================
// The driver
// =============================================================================

interface MovingGroup {
  group: THREE.Object3D;
  move: GroupMove;
  axis: THREE.Vector3;
  /** The group's own transform where it is drawn, put back on {@link MoveLoop.restore}. */
  restPosition: THREE.Vector3;
  restQuaternion: THREE.Quaternion;
  /** The parent's frame and the group's drawn local matrix, fixed at the start. */
  parentWorld: THREE.Matrix4;
  parentWorldInverse: THREE.Matrix4;
  restLocal: THREE.Matrix4;
}

const _delta = new THREE.Matrix4();
const _step = new THREE.Matrix4();
const _local = new THREE.Matrix4();
const _scale = new THREE.Vector3();

/**
 * Plays a ping-pong loop of group moves by setting the groups' transforms from
 * the clock: a lighter driver than the keyframe animation (`Animation`), which
 * comes with the slider and play buttons and its mode that Space, Escape and
 * explode act on. This one has no controls; the viewer only asks it for the
 * pose of each frame and stops the render loop while it pauses.
 *
 * TODO: a group inside another moving group moves with its parent's rest frame
 * (the parent's frame is read once, at the start); the compare diff moves leaf
 * parts only.
 */
export class MoveLoop {
  readonly options: MovesOptions;
  private readonly groups: MovingGroup[];
  private readonly startMs: number;

  /**
   * @param groups - the model's groups by path; moves of paths not in it are skipped.
   * @param options - the moves and their timing.
   * @param nowMs - the clock at the start, in milliseconds.
   */
  constructor(
    groups: Record<string, THREE.Object3D>,
    options: MovesOptions,
    nowMs: number,
  ) {
    this.options = options;
    this.startMs = nowMs;
    this.groups = options.moves.flatMap((move) => {
      const group = groups[move.path];
      if (group === undefined) return [];
      group.updateWorldMatrix(true, false);
      const parentWorld =
        group.parent?.matrixWorld.clone() ?? new THREE.Matrix4();
      group.updateMatrix();
      if (move.labelNote) group.userData[LABEL_NOTE_KEY] = move.labelNote;
      return [
        {
          group,
          move,
          axis: new THREE.Vector3(...move.axis).normalize(),
          restPosition: group.position.clone(),
          restQuaternion: group.quaternion.clone(),
          parentWorld,
          parentWorldInverse: parentWorld.clone().invert(),
          restLocal: group.matrix.clone(),
        },
      ];
    });
  }

  /**
   * Put the groups where the loop is at `nowMs`.
   * @returns how many milliseconds the groups rest from now on (0 while they move).
   */
  frame(nowMs: number): number {
    const { drawn, resumeIn } = loopAt(
      (nowMs - this.startMs) / 1000,
      this.options.duration ?? DEFAULT_DURATION_S,
      this.options.pause ?? DEFAULT_PAUSE_S,
    );
    for (const moving of this.groups) this.pose(moving, drawn);
    return resumeIn * 1000;
  }

  /** Every group back where it is drawn, its labels without their note. */
  restore(): void {
    for (const { group, restPosition, restQuaternion } of this.groups) {
      group.position.copy(restPosition);
      group.quaternion.copy(restQuaternion);
      delete group.userData[LABEL_NOTE_KEY];
    }
  }

  /**
   * The group at `drawn` of the way from where it came from (0) to where it is
   * drawn (1). Its centre travels in a straight line from `center` to
   * `center + offset` while it turns, so the turn reads as one about its own
   * centre: in model coordinates the change from the drawn place is
   * T(center + drawn·offset) · R((drawn - 1)·angle) · T(-(center + offset)),
   * which is no change at 1 and the inverse of the move at 0. The group's local
   * transform is that change seen in its parent's frame.
   */
  private pose(moving: MovingGroup, drawn: number): void {
    const { move, axis } = moving;
    const [cx, cy, cz] = move.center;
    const [ox, oy, oz] = move.offset;
    _delta.makeTranslation(-(cx + ox), -(cy + oy), -(cz + oz));
    _step.makeRotationAxis(
      axis,
      THREE.MathUtils.degToRad((drawn - 1) * move.angle),
    );
    _delta.premultiply(_step);
    _step.makeTranslation(cx + drawn * ox, cy + drawn * oy, cz + drawn * oz);
    _delta.premultiply(_step);
    _local
      .copy(moving.parentWorldInverse)
      .multiply(_delta)
      .multiply(moving.parentWorld)
      .multiply(moving.restLocal);
    // A rigid change keeps the group's scale; leave it as it is rather than
    // take back a scale with rounding errors in it.
    _local.decompose(moving.group.position, moving.group.quaternion, _scale);
  }
}
