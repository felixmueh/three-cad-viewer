/**
 * Labels that place themselves (`place`): the overlay puts the plate beside
 * the model with a leader line to its point, clear of other plates and inside
 * the frame, and keeps it where it is while the camera turns a little
 * (`.scratch/viewer-explain/` in cad_viewer).
 */
import { describe, test, expect, afterEach } from "vitest";
import * as THREE from "three";
import { setupViewer, cleanup } from "../helpers/setup.js";
import { loadExample } from "../helpers/snapshot.js";

let testContext = null;

afterEach(() => {
  if (testContext) {
    cleanup(testContext);
    testContext = null;
  }
});

const WIDTH = 800;
const HEIGHT = 600;

async function setup(annotations) {
  testContext = setupViewer();
  const { viewer, renderOptions, viewerOptions } = testContext;
  const shapes = await loadExample("boxes");
  shapes.annotations = annotations;
  viewer.render(shapes, renderOptions, viewerOptions);
  return viewer;
}

/**
 * Draw the overlay with the viewer's camera: the plates' centres by text, and
 * the point each label marks (its dot). Text is measured as 8 px a letter.
 */
function draw(viewer, camera = viewer.rendered.camera.getCamera()) {
  const overlay = viewer.rendered.scene.getObjectByName("annotationOverlay");
  const ctx = overlay.ctx;
  ctx.measureText = (text) => ({ width: 8 * text.length });
  ctx.fillText.mockClear();
  overlay.signature = ""; // draw even when nothing moved
  overlay.onBeforeRender(
    { getViewport: (v) => v.set(0, 0, WIDTH, HEIGHT), getPixelRatio: () => 1 },
    viewer.rendered.scene,
    camera,
  );
  return {
    overlay,
    plates: Object.fromEntries(
      ctx.fillText.mock.calls.map(([text, x, y]) => [text, { x, y }]),
    ),
  };
}

/** Where a model point is on screen. */
function onScreen(viewer, point) {
  const camera = viewer.rendered.camera.getCamera();
  const v = new THREE.Vector3(...point).project(camera);
  return { x: ((v.x + 1) / 2) * WIDTH, y: ((1 - v.y) / 2) * HEIGHT };
}

/** The model's parts on screen, as the overlay sees them. */
function partRects(overlay) {
  return overlay.partOutlines.map((o) => o.rect);
}

function inside(p, r) {
  return p.x > r.x && p.x < r.x + r.w && p.y > r.y && p.y < r.y + r.h;
}

describe("Labels that place themselves", () => {
  test("a placed label's plate is off the model, inside the frame, with a leader", async () => {
    const viewer = await setup({
      labels: [{ at: [0, 0, 0], text: "centre", place: "auto" }],
    });
    const { overlay, plates } = draw(viewer);
    const plate = plates.centre;
    expect(plate).toBeDefined();
    expect(partRects(overlay).length).toBeGreaterThan(0);
    for (const rect of partRects(overlay))
      expect(inside(plate, rect)).toBe(false);
    expect(plate.x).toBeGreaterThan(0);
    expect(plate.x).toBeLessThan(WIDTH);
    expect(plate.y).toBeGreaterThan(0);
    expect(plate.y).toBeLessThan(HEIGHT);
    // the leader: a line from the point to the plate
    const at = onScreen(viewer, [0, 0, 0]);
    expect(Math.hypot(plate.x - at.x, plate.y - at.y)).toBeGreaterThan(20);
  });

  test("an unplaced label without a leader still sits on its point", async () => {
    const viewer = await setup({ labels: [{ at: [0, 0, 0], text: "here" }] });
    const at = onScreen(viewer, [0, 0, 0]);
    const { plates } = draw(viewer);
    expect(plates.here.x).toBeCloseTo(at.x, 0);
  });

  test("a side asked for is kept when there is room", async () => {
    const viewer = await setup({
      labels: [
        { at: [0, 0, 0], text: "left", place: "left" },
        { at: [0, 0, 0], text: "up", place: "up" },
      ],
    });
    const at = onScreen(viewer, [0, 0, 0]);
    const { plates } = draw(viewer);
    expect(plates.left.x).toBeLessThan(at.x);
    expect(Math.abs(plates.left.y - at.y)).toBeLessThan(
      Math.abs(plates.left.x - at.x),
    );
    expect(plates.up.y).toBeLessThan(at.y);
  });

  test("labels at one point do not overlap", async () => {
    const texts = ["first", "second", "third", "fourth"];
    const viewer = await setup({
      labels: texts.map((text) => ({ at: [0, 0, 0], text, place: "auto" })),
    });
    const { plates } = draw(viewer);
    const size = (text) => ({ w: 8 * text.length + 15 * 0.9, h: 15 * 1.6 });
    for (let i = 0; i < texts.length; i++) {
      for (let j = i + 1; j < texts.length; j++) {
        const a = plates[texts[i]];
        const b = plates[texts[j]];
        const sa = size(texts[i]);
        const sb = size(texts[j]);
        const apart =
          Math.abs(a.x - b.x) >= (sa.w + sb.w) / 2 ||
          Math.abs(a.y - b.y) >= (sa.h + sb.h) / 2;
        expect(apart).toBe(true);
      }
    }
  });

  test("a plate keeps its place while the camera turns a little", async () => {
    const viewer = await setup({
      labels: [{ at: [0, 0, 0], text: "steady", place: "auto" }],
    });
    const camera = viewer.rendered.camera.getCamera();
    const at0 = onScreen(viewer, [0, 0, 0]);
    const first = draw(viewer).plates.steady;
    const offset = { x: first.x - at0.x, y: first.y - at0.y };
    // turn the camera by a few degrees about the target, step by step
    const target = new THREE.Vector3(0, 0, 0);
    for (let step = 0; step < 5; step++) {
      camera.position
        .sub(target)
        .applyAxisAngle(new THREE.Vector3(0, 0, 1), 0.02)
        .add(target);
      camera.lookAt(target);
      camera.updateMatrixWorld();
      const at = onScreen(viewer, [0, 0, 0]);
      const plate = draw(viewer).plates.steady;
      expect(plate.x - at.x).toBeCloseTo(offset.x, 0);
      expect(plate.y - at.y).toBeCloseTo(offset.y, 0);
    }
  });

  test("a leader given wins over place", async () => {
    const viewer = await setup({
      labels: [
        { at: [0, 0, 0], text: "pixels", place: "left", leader: [40, 0] },
      ],
    });
    const at = onScreen(viewer, [0, 0, 0]);
    const { plates } = draw(viewer);
    expect(plates.pixels.x).toBeCloseTo(at.x + 40, 0);
  });
});

describe("Keep-out areas", () => {
  test("no plate goes under the host's panel", async () => {
    const viewer = await setup({
      labels: [{ at: [0, 0, 0], text: "aside", place: "right" }],
      dims: [{ a: [0, 0, 0], b: [10, 0, 0], text: "10.00" }],
    });
    const at = onScreen(viewer, [0, 0, 0]);
    // a panel over the right half of the view, from the label's point on
    const panel = {
      getBoundingClientRect: () => ({
        left: at.x - 5,
        top: 0,
        width: WIDTH,
        height: HEIGHT,
      }),
    };
    viewer.renderer.domElement.getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      width: WIDTH,
      height: HEIGHT,
    });
    viewer.setAnnotationKeepOut(() => [panel]);
    const overlay = viewer.rendered.scene.getObjectByName("annotationOverlay");
    const ctx = overlay.ctx;
    ctx.measureText = (text) => ({ width: 8 * text.length });
    ctx.fillText.mockClear();
    overlay.signature = "";
    overlay.onBeforeRender(
      {
        getViewport: (v) => v.set(0, 0, WIDTH, HEIGHT),
        getPixelRatio: () => 1,
        domElement: { clientWidth: WIDTH, clientHeight: HEIGHT },
      },
      viewer.rendered.scene,
      viewer.rendered.camera.getCamera(),
    );
    const plates = Object.fromEntries(
      ctx.fillText.mock.calls.map(([text, x, y]) => [text, { x, y }]),
    );
    // asked for the right, but the right is the panel's
    expect(plates.aside.x).toBeLessThan(at.x - 5);
    expect(plates["10.00"].x).toBeLessThan(at.x - 5);
  });
});

describe("The caption", () => {
  test("moves right past a panel over the top left", async () => {
    const viewer = await setup({ caption: "why" });
    const tree = {
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        width: 250,
        height: 400,
      }),
    };
    viewer.renderer.domElement.getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      width: WIDTH,
      height: HEIGHT,
    });
    viewer.setAnnotationKeepOut(() => [tree]);
    const overlay = viewer.rendered.scene.getObjectByName("annotationOverlay");
    const ctx = overlay.ctx;
    ctx.measureText = (text) => ({ width: 8 * text.length });
    ctx.fillText.mockClear();
    overlay.signature = "";
    overlay.onBeforeRender(
      {
        getViewport: (v) => v.set(0, 0, WIDTH, HEIGHT),
        getPixelRatio: () => 1,
        domElement: { clientWidth: WIDTH, clientHeight: HEIGHT },
      },
      viewer.rendered.scene,
      viewer.rendered.camera.getCamera(),
    );
    const [[, x, y]] = ctx.fillText.mock.calls.filter(([t]) => t === "why");
    expect(x).toBeGreaterThan(250);
    expect(y).toBeLessThan(60);
  });
});
