/**
 * Annotations on moving parts: a label, a dimension end or a highlight
 * attached to a group of the model (`group`, `groups`) travels with it when
 * the host poses it (ocp_viewer's Joints panel, `Viewer.setGroupPoses`), and a
 * dimension the host asked to measure shows the length where its ends are
 * drawn (`.scratch/viewer-explain/` in cad_viewer).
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

const RED = "/ensemble/red box";
const GREEN = "/ensemble/green box";

async function setup(annotations) {
  testContext = setupViewer();
  const { viewer, renderOptions, viewerOptions } = testContext;
  const shapes = await loadExample("boxes");
  shapes.annotations = annotations;
  viewer.render(shapes, renderOptions, viewerOptions);
  return viewer;
}

/** A pose that shifts the group by `offset`. */
function shift(path, offset) {
  return { path, center: [0, 0, 0], axis: [0, 0, 1], angle: 0, offset };
}

/** A pose that turns the group by `angle` degrees about Z through the origin. */
function turn(path, angle) {
  return { path, center: [0, 0, 0], axis: [0, 0, 1], angle, offset: [0, 0, 0] };
}

/**
 * What the overlay writes, in screen pixels by text, and the strokes it
 * draws; the test renderer draws nothing, so the overlay is drawn by hand.
 */
function overlayDrawing(viewer) {
  const overlay = viewer.rendered.scene.getObjectByName("annotationOverlay");
  const renderer = {
    getViewport: (v) => v.set(0, 0, 800, 600),
    getPixelRatio: () => 1,
  };
  const { fillText, lineTo } = overlay.ctx;
  fillText.mockClear();
  lineTo.mockClear();
  overlay.onBeforeRender(
    renderer,
    viewer.rendered.scene,
    viewer.rendered.camera.getCamera(),
  );
  return {
    texts: Object.fromEntries(
      fillText.mock.calls.map(([text, x, y]) => [text, [x, y]]),
    ),
    lines: lineTo.mock.calls.map(([x, y]) => [x, y]),
  };
}

/** Run the onBeforeRender of each annotation object, as a render would. */
function renderAnnotations(viewer) {
  const camera = viewer.rendered.camera.getCamera();
  const renderer = {
    getViewport: (v) => v.set(0, 0, 800, 600),
    getPixelRatio: () => 1,
    getSize: (v) => v.set(800, 600),
  };
  const layer = viewer.rendered.scene.getObjectByName("annotations");
  const objects = layer.children.filter((c) => c.name !== "annotationOverlay");
  for (const object of objects) {
    object.onBeforeRender(
      renderer,
      viewer.rendered.scene,
      camera,
      object.geometry,
      object.material,
      null,
    );
  }
  return objects;
}

describe("Annotations on moving parts", () => {
  test("a measured dimension between two parts shows the gap where they are drawn", async () => {
    const viewer = await setup({
      dims: [
        {
          a: [0, 0, 0],
          b: [0, 0, 10],
          text: "10.00",
          groups: [null, RED],
          measured: true,
        },
      ],
    });
    expect(Object.keys(overlayDrawing(viewer).texts)).toEqual(["10.00"]);

    viewer.setGroupPoses([shift(RED, [0, 0, -4])]);
    expect(Object.keys(overlayDrawing(viewer).texts)).toEqual(["6.00"]);

    // as built again
    viewer.setGroupPoses(null);
    expect(Object.keys(overlayDrawing(viewer).texts)).toEqual(["10.00"]);
  });

  test("annotations put in place while the model is posed ride from where it is as built", async () => {
    const viewer = await setup(null);
    viewer.setGroupPoses([shift(RED, [0, 0, -4])]);
    viewer.setAnnotations({
      dims: [
        {
          a: [0, 0, 0],
          b: [0, 0, 10],
          text: "10.00",
          groups: [null, RED],
          measured: true,
        },
      ],
    });
    expect(Object.keys(overlayDrawing(viewer).texts)).toEqual(["6.00"]);
    expect(viewer.rendered.nestedGroup.groups[RED].position.z).toBeCloseTo(-4);
  });

  test("a dimension with a text of its own keeps it while its ends move", async () => {
    const viewer = await setup({
      dims: [{ a: [0, 0, 0], b: [0, 0, 10], text: "gap", groups: [null, RED] }],
    });
    viewer.setGroupPoses([shift(RED, [0, 0, -4])]);
    expect(Object.keys(overlayDrawing(viewer).texts)).toEqual(["gap"]);
  });

  test("a dimension with both ends on one part moves along with it, its length kept", async () => {
    const viewer = await setup({
      dims: [
        {
          a: [0, 0, 0],
          b: [10, 0, 0],
          text: "10.00",
          groups: [RED, RED],
          measured: true,
          offset: [0, 5, 0],
        },
        // a fixed reference, where the moved dimension's text lands
        { a: [0, 0, 0], b: [0, 0, 0.001], text: "ref" },
      ],
    });
    const before = overlayDrawing(viewer).texts["10.00"];
    viewer.setGroupPoses([turn(RED, 90)]);
    const after = overlayDrawing(viewer).texts;
    expect(Object.keys(after)).toContain("10.00");
    expect(after["10.00"]).not.toEqual(before);
  });

  test("the overlay redraws when an attached group moves, not otherwise", async () => {
    const viewer = await setup({
      labels: [{ at: [0, 0, 0], text: "on red", group: RED }],
    });
    const first = overlayDrawing(viewer).texts["on red"];
    // nothing moved: nothing new to draw
    expect(overlayDrawing(viewer).texts).toEqual({});
    viewer.setGroupPoses([shift(RED, [0, 0, 10])]);
    const posed = overlayDrawing(viewer).texts["on red"];
    expect(posed).toBeDefined();
    expect(posed).not.toEqual(first);
    // a pose of another group moves nothing the overlay draws
    viewer.setGroupPoses([shift(RED, [0, 0, 10]), shift(GREEN, [0, 0, 5])]);
    expect(overlayDrawing(viewer).texts).toEqual({});
  });

  test("a highlight attached to a part is drawn moved with it, both passes", async () => {
    const viewer = await setup({
      edges: [{ segments: [0, 0, 0, 1, 0, 0], group: RED }],
      faces: [
        {
          vertices: [0, 0, 0, 1, 0, 0, 0, 1, 0],
          triangles: [0, 1, 2],
          group: RED,
        },
      ],
    });
    viewer.setGroupPoses([shift(RED, [0, 0, 10])]);
    const objects = renderAnnotations(viewer);
    expect(objects).toHaveLength(4);
    const camera = viewer.rendered.camera.getCamera();
    const forward = camera.getWorldDirection(new THREE.Vector3());
    for (const object of objects) {
      const origin = new THREE.Vector3().applyMatrix4(object.matrixWorld);
      // shifted 10 up, then at most pulled toward the camera by the depth bias
      const pull = origin.clone().sub(new THREE.Vector3(0, 0, 10));
      expect(pull.length()).toBeLessThan(1);
      expect(pull.clone().cross(forward).length()).toBeLessThan(1e-6);
      expect(object.frustumCulled).toBe(false);
    }
  });

  test("a highlight on no group stays where it was built", async () => {
    const viewer = await setup({
      edges: [{ segments: [0, 0, 0, 1, 0, 0] }],
    });
    viewer.setGroupPoses([shift(RED, [0, 0, 10])]);
    const [hidden] = renderAnnotations(viewer);
    expect(
      new THREE.Vector3().applyMatrix4(hidden.matrixWorld).length(),
    ).toBeCloseTo(0);
  });

  test("a group the model does not have leaves the annotation where it is given", async () => {
    const viewer = await setup({
      dims: [
        {
          a: [0, 0, 0],
          b: [0, 0, 10],
          text: "10.00",
          groups: [null, "/nope"],
          measured: true,
        },
      ],
    });
    expect(Object.keys(overlayDrawing(viewer).texts)).toEqual(["10.00"]);
  });
});
