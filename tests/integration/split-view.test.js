/**
 * Split view: two subtrees of one model at the same place, drawn through one camera,
 * one left of a divider the user drags across the view, the other right of it.
 *
 * The host (ocp_viewer's compare mode) sends both versions as groups of one model and
 * says which group goes on which side. The test renderer has no GL, so what is drawn
 * is read from the mocked renderer: which groups are visible at each `render` call,
 * and the scissor box it was given.
 */
import { describe, test, expect, afterEach } from "vitest";
import { setupViewer, cleanup } from "../helpers/setup.js";
import { loadExample } from "../helpers/snapshot.js";

let testContext = null;

afterEach(() => {
  if (testContext) {
    cleanup(testContext);
    testContext = null;
  }
});

const RED = "/ensemble/red box";
const GREEN = "/ensemble/green box";

async function setup() {
  testContext = setupViewer();
  const { viewer, renderOptions, viewerOptions } = testContext;
  viewer.render(await loadExample("boxes"), renderOptions, viewerOptions);
  return viewer;
}

/**
 * The scene draws of one `viewer.update()`: for each, the scissor box in force (or
 * null with the scissor test off) and which of `paths` were visible.
 */
function drawsOfOneFrame(viewer, paths) {
  const renderer = viewer.renderer;
  let scissor = null;
  let scissorTest = false;
  const draws = [];
  renderer.setScissor.mockImplementation((x, y, w, h) => {
    scissor = [x, y, w, h];
  });
  renderer.setScissorTest.mockImplementation((flag) => {
    scissorTest = flag;
  });
  renderer.render.mockImplementation((scene) => {
    if (scene !== viewer.rendered.scene) return;
    draws.push({
      scissor: scissorTest ? scissor : null,
      visible: paths.filter(
        (path) => viewer.rendered.nestedGroup.groups[path].visible,
      ),
    });
  });
  renderer.render.mockClear();
  viewer.update(true, false);
  return { draws, scissorTestAfter: scissorTest };
}

describe("Split view", () => {
  test("draws the left group left of the divider and the right group right of it", async () => {
    const viewer = await setup();
    viewer.setSplit({ left: RED, right: GREEN });

    const { draws, scissorTestAfter } = drawsOfOneFrame(viewer, [RED, GREEN]);
    expect(draws).toEqual([
      { scissor: [0, 0, 400, 600], visible: [RED] },
      { scissor: [400, 0, 400, 600], visible: [GREEN] },
    ]);
    expect(scissorTestAfter).toBe(false);
    expect(viewer.rendered.nestedGroup.groups[RED].visible).toBe(true);
    expect(viewer.rendered.nestedGroup.groups[GREEN].visible).toBe(true);
  });

  test("draws the scene once, as without a split, while a group is not in the model", async () => {
    const viewer = await setup();
    viewer.setSplit({ left: RED, right: "/compare/B main 1∕2" });

    const { draws } = drawsOfOneFrame(viewer, [RED, GREEN]);
    expect(draws).toEqual([{ scissor: null, visible: [RED, GREEN] }]);
  });

  test("a divider over the view carries the labels and drags the split", async () => {
    const viewer = await setup();
    viewer.setSplit({
      left: RED,
      right: GREEN,
      leftLabel: "A main 2/2",
      rightLabel: "B main 1/2",
    });
    const divider = viewer.display.cadView.querySelector(".tcv_split_divider");
    expect(divider).not.toBeNull();
    expect(divider.style.left).toBe("50%");
    expect(divider.textContent).toContain("A main 2/2");
    expect(divider.textContent).toContain("B main 1/2");

    dragDivider(viewer, divider, 200);
    expect(divider.style.left).toBe("25%");
    expect(viewer.getSplit().position).toBe(0.25);
    expect(
      drawsOfOneFrame(viewer, [RED, GREEN]).draws.map((draw) => draw.scissor),
    ).toEqual([
      [0, 0, 200, 600],
      [200, 0, 600, 600],
    ]);
  });

  test("the divider stays where it was dragged when the sides swap or a new model arrives", async () => {
    const viewer = await setup();
    viewer.setSplit({ left: RED, right: GREEN });
    dragDivider(
      viewer,
      viewer.display.cadView.querySelector(".tcv_split_divider"),
      600,
    );

    viewer.setSplit({ left: GREEN, right: RED });
    const { renderOptions, viewerOptions } = testContext;
    viewer.render(await loadExample("boxes"), renderOptions, viewerOptions);
    expect(viewer.getSplit().position).toBe(0.75);
    expect(drawsOfOneFrame(viewer, [RED, GREEN]).draws).toEqual([
      { scissor: [0, 0, 600, 600], visible: [GREEN] },
      { scissor: [600, 0, 200, 600], visible: [RED] },
    ]);

    viewer.setSplit(null);
    expect(
      viewer.display.cadView.querySelector(".tcv_split_divider"),
    ).toBeNull();
    viewer.setSplit({ left: RED, right: GREEN });
    expect(viewer.getSplit().position).toBe(0.5);
  });

  test("the pick buffer is drawn split too, so a hover picks what is drawn on its side", async () => {
    const viewer = await setup();
    viewer.setSplit({ left: RED, right: GREEN });
    viewer.setSplitPosition(0.25);

    const renderer = viewer.renderer;
    renderer.readRenderTargetPixels = () => {};
    let target = null;
    let pickTarget = null;
    renderer.setRenderTarget.mockImplementation((t) => {
      target = t;
      pickTarget = t ?? pickTarget;
    });
    const sides = new Set();
    renderer.render.mockImplementation(() => {
      if (target === null) return;
      const visible = [RED, GREEN].filter(
        (path) => viewer.rendered.nestedGroup.groups[path].visible,
      );
      const box = target.scissorTest ? target.scissor.toArray() : null;
      sides.add(JSON.stringify({ scissor: box, visible }));
    });
    viewer.idPicker.pickAt(100, 100);

    // The pick target is half the canvas's resolution (800 x 600 at a pixel ratio of 1).
    expect([...sides].map((side) => JSON.parse(side))).toEqual([
      { scissor: [0, 0, 100, 300], visible: [RED] },
      { scissor: [100, 0, 300, 300], visible: [GREEN] },
    ]);
    expect(pickTarget.scissorTest).toBe(false);
  });

  test("the host places the divider, and hears where the user leaves it", async () => {
    // The host keeps the place (ocp_viewer's server, so every page and a reload show
    // it): it passes `position`, and `onMoved` tells it of a drag once it ends.
    const viewer = await setup();
    const moved = [];
    viewer.setSplit({
      left: RED,
      right: GREEN,
      position: 0.3,
      onMoved: (position) => moved.push(position),
    });
    const divider = viewer.display.cadView.querySelector(".tcv_split_divider");
    expect(viewer.getSplit().position).toBe(0.3);
    expect(divider.style.left).toBe("30%");

    dragDivider(viewer, divider, 200, [300, 250]);
    // Once, when the drag ends.
    expect(moved).toEqual([0.25]);

    viewer.setSplit({ left: GREEN, right: RED, position: 0.6 });
    expect(viewer.getSplit().position).toBe(0.6);
    viewer.setSplitPosition(0.7);
    // The host's own moves are not reported back.
    expect(moved).toEqual([0.25]);
  });

  test("each side draws the clipping caps and their outline of its own group only", async () => {
    const viewer = await setup();
    viewer.renderer.localClippingEnabled = true;
    // Every plane through the middle of the model, so it cuts both boxes.
    for (const index of [0, 1, 2])
      viewer.rendered.clipping.setConstant(index, 0);
    viewer.setSplit({ left: RED, right: GREEN });
    const groups = viewer.rendered.nestedGroup.groups;
    const under = (object, path) => {
      for (let node = object; node; node = node.parent)
        if (node === groups[path]) return true;
      return false;
    };
    const units = viewer.rendered.clipping._capUnits;
    const caps = (path) =>
      units
        .filter((unit) => under(unit.solid, path))
        .flatMap((unit) => unit.capMeshes);
    expect(caps(RED).length).toBeGreaterThan(0);
    expect(caps(GREEN).length).toBeGreaterThan(0);

    const renderer = viewer.renderer;
    let scissorTest = false;
    renderer.setScissorTest.mockImplementation((flag) => {
      scissorTest = flag;
    });
    const shown = (path) => caps(path).filter((cap) => cap.visible).length > 0;
    const draws = [];
    renderer.render.mockImplementation((scene) => {
      if (scene !== viewer.rendered.scene) return;
      draws.push({ split: scissorTest, red: shown(RED), green: shown(GREEN) });
    });
    const outlines = [];
    viewer._capOutline = {
      render: () =>
        outlines.push({
          split: scissorTest,
          red: groups[RED].visible,
          green: groups[GREEN].visible,
        }),
      dispose: () => {},
    };
    // The outline waits for the camera to settle: the second frame draws it.
    viewer.update(true, false);
    draws.length = 0;
    outlines.length = 0;
    viewer.update(true, false);

    expect(draws).toEqual([
      { split: true, red: true, green: false },
      { split: true, red: false, green: true },
    ]);
    expect(outlines).toEqual([
      { split: true, red: true, green: false },
      { split: true, red: false, green: true },
    ]);
    // Restored after the frame.
    expect(caps(GREEN).some((cap) => cap.visible)).toBe(true);
  });
});

/** Drag the divider through the places `through` to `x` pixels from the view's left edge (the view is 800 wide). */
function dragDivider(viewer, divider, x, through = []) {
  const view = viewer.display.cadView;
  view.getBoundingClientRect = () => ({
    left: 0,
    top: 0,
    width: 800,
    height: 600,
    right: 800,
    bottom: 600,
  });
  const grab = divider.querySelector(".tcv_split_grab");
  grab.dispatchEvent(
    new PointerEvent("pointerdown", {
      bubbles: true,
      clientX: 400,
      pointerId: 1,
    }),
  );
  for (const clientX of [...through, x]) {
    window.dispatchEvent(
      new PointerEvent("pointermove", { bubbles: true, clientX, pointerId: 1 }),
    );
  }
  window.dispatchEvent(
    new PointerEvent("pointerup", { bubbles: true, clientX: x, pointerId: 1 }),
  );
}
