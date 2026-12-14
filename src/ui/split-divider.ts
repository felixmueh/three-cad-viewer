/**
 * The divider of a split view (see `SplitView`): a vertical line over the CAD
 * view with a handle the user drags across, and a label either side of it.
 *
 * Only the line's grab strip and handle take pointer events; everything else
 * lets them through to the canvas, so the camera and the tools work right up to
 * the line. A drag reports the place under the pointer as a share of the view's
 * width while it moves, and once more when it ends; a double-click asks for the
 * middle, as a drag that ends there.
 */
export class SplitDivider {
  readonly element: HTMLDivElement;
  private leftLabel: HTMLDivElement;
  private rightLabel: HTMLDivElement;

  /**
   * @param view - the CAD view the divider spans, for the pointer's place.
   * @param onMove - called with the divider's new place, 0 at the left edge, 1 at the right.
   * @param onMoveEnd - called with the place a drag ended at.
   */
  constructor(
    private view: HTMLElement,
    private onMove: (position: number) => void,
    private onMoveEnd: (position: number) => void,
  ) {
    this.element = document.createElement("div");
    this.element.className = "tcv_split_divider";
    const line = document.createElement("div");
    line.className = "tcv_split_line";
    // Wider than the line, so it is easy to catch.
    const grab = document.createElement("div");
    grab.className = "tcv_split_grab";
    const handle = document.createElement("div");
    handle.className = "tcv_split_handle";
    handle.textContent = "⇔";
    this.leftLabel = document.createElement("div");
    this.leftLabel.className = "tcv_split_label tcv_split_label_left";
    this.rightLabel = document.createElement("div");
    this.rightLabel.className = "tcv_split_label tcv_split_label_right";
    this.element.append(line, grab, handle, this.leftLabel, this.rightLabel);

    for (const target of [grab, handle]) {
      target.addEventListener("pointerdown", this.startDrag);
      target.addEventListener("dblclick", (event) => {
        event.stopPropagation();
        this.onMove(0.5);
        this.onMoveEnd(0.5);
      });
    }
  }

  /** Put the divider at `position`, a share of the view's width. */
  setPosition(position: number): void {
    this.element.style.left = `${position * 100}%`;
  }

  /** The labels left and right of the divider; an empty one is not shown. */
  setLabels(left: string, right: string): void {
    this.leftLabel.textContent = left ? `${left} ◂` : "";
    this.rightLabel.textContent = right ? `▸ ${right}` : "";
    this.leftLabel.style.display = left ? "" : "none";
    this.rightLabel.style.display = right ? "" : "none";
  }

  dispose(): void {
    this.element.remove();
  }

  /**
   * Follow the pointer until it is released. The move and release listeners
   * are on the window, so a drag that leaves the view or the line still ends.
   */
  private startDrag = (event: PointerEvent): void => {
    event.preventDefault();
    event.stopPropagation();
    const box = this.view.getBoundingClientRect();
    // The last place reported, which the end reports again; none without a move.
    let position: number | null = null;
    const move = (moved: PointerEvent): void => {
      if (box.width <= 0) return;
      // Unclamped: the viewer clamps it to the view.
      position = (moved.clientX - box.left) / box.width;
      this.onMove(position);
    };
    const end = (): void => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      if (position !== null) this.onMoveEnd(position);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  };
}
