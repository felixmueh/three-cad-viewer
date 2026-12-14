import * as THREE from "three";

/**
 * What a split view shows: the path of the group drawn left of the divider, the
 * path of the group drawn right of it, and optional labels either side of the
 * divider (e.g. "A main 3/3", "B main 2/3").
 */
export interface SplitOptions {
  left: string;
  right: string;
  leftLabel?: string;
  rightLabel?: string;
  /**
   * Where the divider goes, as a share of the view's width from its left edge; left
   * out, it stays where it is. For a host that keeps the place itself (ocp_viewer's
   * server, so that every page and a reload show the same split).
   */
  position?: number;
  /** Called with the divider's place when the user has dragged it (once, at the end). */
  onMoved?: (position: number) => void;
}

/** Called once per side with that side's strip of the view, in CSS pixels. */
export type DrawSide = (x: number, width: number) => void;

/**
 * Two groups of one model at the same place, seen through one camera, each on its
 * side of a vertical divider (ocp_viewer's compare split).
 *
 * Both groups stay in the one scene, so selection, the tree, clipping and the
 * measure tools see one model. Each frame draws the scene twice: once with only
 * the left group visible and the scissor on the strip left of the divider, once
 * with only the right group visible and the scissor on the rest. The pick buffer
 * is drawn the same way, so a hover or click on either side picks what is drawn
 * there, not the other side's geometry hidden under it.
 *
 * The groups are found by path at every draw, not when the split is set: the
 * host may set the split before or after the model that holds the groups
 * arrives, and a new model (a step to another version) keeps the split. While a
 * group is missing the scene is drawn as without a split.
 */
export class SplitView {
  /** The divider's place, as a share of the view's width from its left edge. */
  position = 0.5;

  constructor(public options: SplitOptions) {}

  /**
   * Draw each side with only its group visible: `draw(x, width)` for the strip
   * left of the divider, then for the strip right of it. The groups' own
   * visibility is restored after; a group the user hid stays hidden on its side.
   *
   * @param groups - the model's groups by path (`NestedGroup.groups`).
   * @param width - the view's width in CSS pixels.
   * @param elsewhere - the objects that belong to a group but hang elsewhere in
   *   the scene, hidden with it (the clipping caps, `Clipping.capsUnder`).
   * @returns whether it drew; false while either group is not in `groups`.
   */
  drawSides(
    groups: Record<string, THREE.Object3D>,
    width: number,
    draw: DrawSide,
    elsewhere: (group: THREE.Object3D) => THREE.Object3D[] = () => [],
  ): boolean {
    const left = groups[this.options.left];
    const right = groups[this.options.right];
    if (left === undefined || right === undefined || left === right) {
      return false;
    }
    const leftSide = [left, ...elsewhere(left)];
    const rightSide = [right, ...elsewhere(right)];
    const visibility = new Map(
      [...leftSide, ...rightSide].map((object) => [object, object.visible]),
    );
    const show = (objects: THREE.Object3D[], shown: boolean): void => {
      for (const object of objects) {
        object.visible = shown && visibility.get(object)!;
      }
    };
    const x = Math.round(this.position * width);
    try {
      show(rightSide, false);
      show(leftSide, true);
      draw(0, x);
      show(leftSide, false);
      show(rightSide, true);
      draw(x, width - x);
    } finally {
      for (const [object, visible] of visibility) object.visible = visible;
    }
    return true;
  }
}
