/**
 * `Viewer.batchUpdates`: the setters a host calls after `render` paint once, not
 * once each. A host (ocp-viewer-core) follows every render with a zoom, the
 * theme and a resize, each of which painted the whole scene again.
 */
import { describe, test, expect, afterEach, vi } from "vitest";
import { setupViewer, cleanup } from "../helpers/setup.js";
import { loadExample } from "../helpers/snapshot.js";

let testContext = null;

afterEach(() => {
  if (testContext) {
    cleanup(testContext);
    testContext = null;
  }
});

async function setup() {
  testContext = setupViewer();
  const { viewer, renderOptions, viewerOptions } = testContext;
  viewer.render(await loadExample("boxes"), renderOptions, viewerOptions);
  return { viewer, renderOptions, viewerOptions };
}

/** `renderer.render` calls in one paint (the scene, and overlays such as the orientation marker). */
function callsPerPaint(viewer) {
  const paint = vi.spyOn(viewer.renderer, "render");
  paint.mockClear();
  viewer.update(true, false);
  const calls = paint.mock.calls.length;
  paint.mockClear();
  return calls;
}

describe("batchUpdates", () => {
  test("a render and the setters after it paint once", async () => {
    const { viewer, renderOptions, viewerOptions } = await setup();
    const shapes = await loadExample("boxes");
    const one = callsPerPaint(viewer);
    const paint = vi.spyOn(viewer.renderer, "render");
    paint.mockClear();
    viewer.batchUpdates(() => {
      viewer.clear();
      viewer.render(shapes, renderOptions, viewerOptions);
      viewer.setCameraZoom(1.5);
      viewer.showTools(true);
      viewer.resizeCadView(500, 240, 400, false);
    });
    expect(paint.mock.calls.length).toBe(one);
    expect(viewer.getCameraZoom()).toBeCloseTo(1.5);
  });

  test("nested batches paint once, when the outermost ends", async () => {
    const { viewer } = await setup();
    const one = callsPerPaint(viewer);
    const paint = vi.spyOn(viewer.renderer, "render");
    viewer.batchUpdates(() => {
      viewer.batchUpdates(() => viewer.setCameraZoom(2));
      expect(paint.mock.calls.length).toBe(0);
      viewer.setCameraZoom(3);
    });
    expect(paint.mock.calls.length).toBe(one);
  });

  test("a held camera change is still notified", async () => {
    const { viewer } = await setup();
    const notify = vi.fn();
    viewer.notifyCallback = notify;
    viewer.batchUpdates(() => viewer.setCameraZoom(2.5));
    const zooms = notify.mock.calls.map(([change]) => change.zoom).filter(Boolean);
    expect(zooms.at(-1)?.new).toBeCloseTo(2.5);
  });

  test("a setter that throws ends the batch, painting as before", async () => {
    const { viewer } = await setup();
    expect(() =>
      viewer.batchUpdates(() => {
        throw new Error("boom");
      }),
    ).toThrow("boom");
    const one = callsPerPaint(viewer);
    const paint = vi.spyOn(viewer.renderer, "render");
    viewer.setCameraZoom(1.2);
    expect(paint.mock.calls.length).toBe(one);
  });
});
