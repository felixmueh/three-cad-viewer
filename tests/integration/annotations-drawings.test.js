/**
 * Drawings on a plane of the model (`drawings`): lines and texts of a 2D
 * explanation drawn over the model, riding on a part, or redrawn from a table
 * as the joints move (`.scratch/viewer-explain/` in cad_viewer).
 */
import { describe, test, expect, afterEach } from "vitest";
import * as THREE from "three";
import { setupViewer, cleanup } from "../helpers/setup.js";
import { loadExample } from "../helpers/snapshot.js";
import { framesAt } from "../../src/scene/annotations.js";

let testContext = null;

afterEach(() => {
  if (testContext) {
    cleanup(testContext);
    testContext = null;
  }
});

const RED = "/ensemble/red box";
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

/** The overlay drawn by hand: the paths' screen points (moveTo, lineTo) and the texts. */
function draw(viewer) {
  const overlay = viewer.rendered.scene.getObjectByName("annotationOverlay");
  const ctx = overlay.ctx;
  ctx.measureText = (text) => ({ width: 8 * text.length });
  for (const fn of [ctx.fillText, ctx.moveTo, ctx.lineTo, ctx.setLineDash])
    fn.mockClear();
  overlay.signature = "";
  overlay.onBeforeRender(
    { getViewport: (v) => v.set(0, 0, WIDTH, HEIGHT), getPixelRatio: () => 1 },
    viewer.rendered.scene,
    viewer.rendered.camera.getCamera(),
  );
  return {
    starts: ctx.moveTo.mock.calls.map(([x, y]) => ({ x, y })),
    texts: ctx.fillText.mock.calls.map(([text, x, y]) => ({ text, x, y })),
    dashes: ctx.setLineDash.mock.calls.map(([dash]) => dash),
  };
}

function onScreen(viewer, point) {
  const camera = viewer.rendered.camera.getCamera();
  const v = new THREE.Vector3(...point).project(camera);
  return { x: ((v.x + 1) / 2) * WIDTH, y: ((1 - v.y) / 2) * HEIGHT };
}

const near = (a, b) => Math.hypot(a.x - b.x, a.y - b.y) < 1;

describe("Drawings", () => {
  test("a path is drawn through its points, dashed as asked, and a text at its point", async () => {
    const viewer = await setup({
      drawings: [
        {
          items: [
            {
              points: [
                [0, 0, 0],
                [10, 0, 0],
              ],
              dash: [4, 3],
            },
            { at: [5, 0, 0], text: "lever arm" },
          ],
        },
      ],
    });
    const { starts, texts, dashes } = draw(viewer);
    expect(starts.some((p) => near(p, onScreen(viewer, [0, 0, 0])))).toBe(true);
    expect(dashes).toContainEqual([4, 3]);
    const [text] = texts.filter((t) => t.text === "lever arm");
    expect(near(text, onScreen(viewer, [5, 0, 0]))).toBe(true);
  });

  test("a drawing on a part rides on it", async () => {
    const viewer = await setup({
      drawings: [{ items: [{ at: [0, 0, 0], text: "on red" }], group: RED }],
    });
    viewer.setGroupPoses([
      {
        path: RED,
        center: [0, 0, 0],
        axis: [0, 0, 1],
        angle: 0,
        offset: [0, 0, 5],
      },
    ]);
    const [text] = draw(viewer).texts.filter((t) => t.text === "on red");
    expect(near(text, onScreen(viewer, [0, 0, 5]))).toBe(true);
  });

  test("a drawing over a joint is drawn at the joint's value", async () => {
    const frame = (x) => [
      {
        points: [
          [x, 0, 0],
          [x, 0, 10],
        ],
      },
      { at: [x, 0, 0], text: `x ${x}` },
    ];
    const viewer = await setup({
      drawings: [
        {
          items: frame(0),
          table: {
            joints: ["slide"],
            axes: [[0, 10, 2]],
            frames: [frame(0), frame(10)],
          },
        },
      ],
    });
    viewer.setAnnotationValues({ slide: 4 });
    const { starts, texts } = draw(viewer);
    expect(starts.some((p) => near(p, onScreen(viewer, [4, 0, 0])))).toBe(true);
    expect(texts.map((t) => t.text)).toContain("x 0");
  });
});

describe("framesAt", () => {
  const table = (frames) => ({
    joints: ["j"],
    axes: [[0, 1, frames.length]],
    frames,
  });

  test("reads points between two frames that agree item for item", () => {
    const at = framesAt(
      table([
        [
          {
            points: [
              [0, 0, 0],
              [0, 2, 0],
            ],
          },
        ],
        [
          {
            points: [
              [2, 0, 0],
              [2, 2, 0],
            ],
          },
        ],
      ]),
      { j: 0.25 },
    );
    expect(at[0].points).toEqual([
      [0.5, 0, 0],
      [0.5, 2, 0],
    ]);
  });

  test("takes the nearest frame when they do not", () => {
    const first = [
      {
        points: [
          [0, 0, 0],
          [1, 0, 0],
        ],
      },
    ];
    const second = [
      {
        points: [
          [0, 0, 0],
          [1, 0, 0],
          [2, 0, 0],
        ],
      },
    ];
    expect(framesAt(table([first, second]), { j: 0.4 })).toBe(first);
    expect(framesAt(table([first, second]), { j: 0.6 })).toBe(second);
  });

  test("is undefined while the joint's value is not known", () => {
    expect(framesAt(table([[], []]), {})).toBeUndefined();
  });
});
