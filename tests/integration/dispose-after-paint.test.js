/**
 * clear() disposes the old model after the next model's first paint, not before
 * it: the old materials are the last users of their shader programs, and
 * three.js deletes a program with its last material, so the next model compiled
 * the same programs again (about a third of a version step on a 900-part
 * assembly).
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

/** Every material of the model (the scene's first child; not the grid or axes), with a flag set when it is disposed. */
function watchMaterials(viewer) {
  const watched = [];
  viewer.rendered.scene.children[0].traverse((object) => {
    for (const material of [object.material].flat()) {
      if (material == null) continue;
      const entry = { disposed: false };
      material.addEventListener("dispose", () => (entry.disposed = true));
      watched.push(entry);
    }
  });
  return watched;
}

const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("disposing the old model after the next paint", () => {
  test("the old materials outlive the next render, and are disposed after it", async () => {
    testContext = setupViewer();
    const { viewer, renderOptions, viewerOptions } = testContext;
    viewer.render(await loadExample("boxes"), renderOptions, viewerOptions);
    const old = watchMaterials(viewer);
    expect(old.length).toBeGreaterThan(0);

    const next = await loadExample("boxes");
    viewer.clear();
    viewer.render(next, renderOptions, viewerOptions);
    expect(old.some((m) => m.disposed)).toBe(false);

    await nextTask();
    expect(old.every((m) => m.disposed)).toBe(true);
  });

  test("a clear with no model after it disposes the old one just as soon", async () => {
    testContext = setupViewer();
    const { viewer, renderOptions, viewerOptions } = testContext;
    viewer.render(await loadExample("boxes"), renderOptions, viewerOptions);
    const old = watchMaterials(viewer);
    viewer.clear();
    await nextTask();
    expect(old.every((m) => m.disposed)).toBe(true);
  });

  test("disposing the viewer disposes the old model at once", async () => {
    testContext = setupViewer();
    const { viewer, renderOptions, viewerOptions } = testContext;
    viewer.render(await loadExample("boxes"), renderOptions, viewerOptions);
    const old = watchMaterials(viewer);
    try {
      viewer.dispose();
    } catch {
      // The test setup's WebGL mock has no renderLists to dispose; the old
      // model is disposed before the renderer is reached.
    }
    expect(old.every((m) => m.disposed)).toBe(true);
    testContext = null;
  });
});
