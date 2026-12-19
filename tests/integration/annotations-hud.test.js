/**
 * The HUD (pictures and texts pinned to the view) and annotations that follow
 * the joints' values (`Viewer.setAnnotationValues`): a label's text from a
 * table over joints, a plot's "now" marker (`.scratch/viewer-explain/` in
 * cad_viewer).
 */
import { describe, test, expect, afterEach } from "vitest";
import { setupViewer, cleanup } from "../helpers/setup.js";
import { loadExample } from "../helpers/snapshot.js";
import { tableAt } from "../../src/scene/annotations.js";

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

/** Draw the overlay by hand: what it writes, its pictures and its strokes. */
function draw(viewer) {
  const overlay = viewer.rendered.scene.getObjectByName("annotationOverlay");
  const ctx = overlay.ctx;
  ctx.measureText = (text) => ({ width: 8 * text.length });
  const calls = { texts: {}, images: [], moves: [], lines: [] };
  ctx.fillText = (text, x, y) => {
    calls.texts[text] = { x, y };
  };
  ctx.drawImage = (image, x, y, w, h) => calls.images.push({ x, y, w, h });
  ctx.moveTo = (x, y) => calls.moves.push({ x, y });
  ctx.lineTo = (x, y) => calls.lines.push({ x, y });
  overlay.signature = "";
  overlay.onBeforeRender(
    { getViewport: (v) => v.set(0, 0, WIDTH, HEIGHT), getPixelRatio: () => 1 },
    viewer.rendered.scene,
    viewer.rendered.camera.getCamera(),
  );
  return { overlay, ...calls };
}

/** Mark a HUD entry's picture as loaded, `w` × `h` pixels. */
function loaded(overlay, index, w, h) {
  const hud = overlay.data.hud[index];
  const image = overlay.hudImages.get(hud);
  Object.defineProperty(image, "complete", { value: true });
  Object.defineProperty(image, "naturalWidth", { value: w });
  Object.defineProperty(image, "naturalHeight", { value: h });
}

describe("tableAt", () => {
  const table = {
    joints: ["a", "b"],
    axes: [
      [0, 10, 3],
      [0, 1, 2],
    ],
    // a slow, b fast: value = a + 100 b
    values: [0, 100, 5, 105, 10, 110],
  };

  test("numbers are read between the samples", () => {
    expect(tableAt(table, { a: 2.5, b: 0.5 })).toBeCloseTo(52.5);
    expect(tableAt(table, { a: 10, b: 1 })).toBeCloseTo(110);
  });

  test("outside the axes it holds the end", () => {
    expect(tableAt(table, { a: -5, b: 0 })).toBeCloseTo(0);
  });

  test("texts are read at the nearest sample", () => {
    const texts = {
      joints: ["a"],
      axes: [[0, 10, 3]],
      values: ["low", "mid", "high"],
    };
    expect(tableAt(texts, { a: 6 })).toBe("mid");
    expect(tableAt(texts, { a: 8 })).toBe("high");
  });

  test("an unknown joint gives nothing", () => {
    expect(tableAt(table, { a: 1 })).toBeUndefined();
  });
});

describe("HUD", () => {
  test("a text sits in its corner, and two in one corner stack", async () => {
    const viewer = await setup({
      hud: [
        { text: "first line\nsecond", corner: "bottom-right" },
        { text: "below", corner: "bottom-right" },
      ],
    });
    const { texts } = draw(viewer);
    expect(texts["first line"].x).toBeGreaterThan(WIDTH / 2);
    expect(texts["second"].y).toBeGreaterThan(texts["first line"].y);
    // the second entry is stacked above the first, away from the corner
    expect(texts.below.y).toBeLessThan(texts["first line"].y);
  });

  test("a top-left entry goes below the caption", async () => {
    const viewer = await setup({
      caption: "the caption",
      hud: [{ text: "legend", corner: "top-left" }],
    });
    const { texts } = draw(viewer);
    expect(texts.legend.y).toBeGreaterThan(texts["the caption"].y + 10);
  });

  test("a picture is drawn once loaded, at its width and proportions", async () => {
    const viewer = await setup({
      hud: [{ src: "data:image/svg+xml;base64,PHN2Zy8+", width: 200 }],
    });
    let { overlay, images } = draw(viewer);
    expect(images).toEqual([]); // still loading
    loaded(overlay, 0, 400, 300);
    ({ images } = draw(viewer));
    expect(images).toHaveLength(1);
    expect(images[0].w).toBe(200);
    expect(images[0].h).toBe(150);
    expect(images[0].x + images[0].w).toBeCloseTo(WIDTH - 12);
  });

  test("labels keep off the HUD", async () => {
    const viewer = await setup({
      hud: [
        {
          text: "x".repeat(60) + "\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n",
          corner: "top-right",
        },
      ],
      labels: [{ at: [0, 0, 0], text: "label", place: "up-right" }],
    });
    const { texts, overlay } = draw(viewer);
    const hud = overlay.placed[0];
    const label = texts.label;
    const inside =
      label.x > hud.x &&
      label.x < hud.x + hud.w &&
      label.y > hud.y &&
      label.y < hud.y + hud.h;
    expect(inside).toBe(false);
  });

  test("a plot's cursor follows the joint's value", async () => {
    const viewer = await setup({
      hud: [
        {
          src: "data:image/svg+xml;base64,PHN2Zy8+",
          width: 200,
          corner: "top-left",
          cursor: {
            joint: "pitch",
            x: [0.1, 0.9],
            range: [0, 100],
            y: [0.1, 0.9],
            dot: { joints: ["pitch"], axes: [[0, 100, 2]], values: [0.9, 0.1] },
          },
        },
      ],
    });
    const { overlay } = draw(viewer);
    loaded(overlay, 0, 200, 100);
    viewer.setAnnotationValues({ pitch: 50 });
    const { images, moves } = draw(viewer);
    const picture = images[0];
    // the line at the middle of the axis: 0.1 + 0.5 · 0.8 of the width
    const x = picture.x + 0.5 * picture.w;
    expect(moves.some((m) => Math.abs(m.x - x) < 1e-6)).toBe(true);
  });
});

describe("Labels over joints", () => {
  test("a label's text follows the joints' values, its own text until they come", async () => {
    const viewer = await setup({
      labels: [
        {
          at: [0, 0, 0],
          text: "as built",
          text_table: {
            joints: ["pitch"],
            axes: [[0, 90, 3]],
            values: ["0°", "45°", "90°"],
          },
        },
      ],
    });
    expect(Object.keys(draw(viewer).texts)).toEqual(["as built"]);
    viewer.setAnnotationValues({ pitch: 44 });
    expect(Object.keys(draw(viewer).texts)).toEqual(["45°"]);
  });
});

describe("setAnnotations", () => {
  test("replaces the annotations of the model on screen, leaving the model", async () => {
    const viewer = await setup({ labels: [{ at: [0, 0, 0], text: "before" }] });
    const groups = viewer.rendered.nestedGroup;
    viewer.setAnnotations({ labels: [{ at: [0, 0, 0], text: "after" }] });
    expect(viewer.rendered.nestedGroup).toBe(groups);
    const layers = viewer.rendered.scene.children.filter(
      (c) => c.name === "annotations",
    );
    expect(layers).toHaveLength(1);
    expect(Object.keys(draw(viewer).texts)).toEqual(["after"]);

    viewer.setAnnotations(null);
    expect(
      viewer.rendered.scene.getObjectByName("annotations"),
    ).toBeUndefined();
  });
});
