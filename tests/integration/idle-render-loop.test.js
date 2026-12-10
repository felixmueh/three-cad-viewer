/**
 * An idle viewer renders nothing, also while a measure or select tool is active.
 *
 * The tools used to keep the render loop running for as long as one was on: an idle
 * page rendered the whole scene and read the id buffer back on every display frame
 * (about 300 ms of GPU time per second for a 300-part assembly), until the tool was
 * switched off. Now input while a tool is active, and the tool's responses, run the
 * loop for a short while, and it stops when the user stops.
 *
 * Time is faked, requestAnimationFrame included, so "idle for two seconds" takes no
 * time and the frames rendered in it can be counted.
 */
import { describe, test, expect, afterEach, beforeEach, vi } from "vitest";
import { setupViewer, cleanup } from "../helpers/setup.js";
import { loadExample } from "../helpers/snapshot.js";

let testContext = null;

beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "requestAnimationFrame",
      "cancelAnimationFrame",
    ],
  });
});

afterEach(() => {
  if (testContext) {
    cleanup(testContext);
    testContext = null;
  }
  vi.useRealTimers();
});

async function setup() {
  testContext = setupViewer();
  const { viewer, renderOptions, viewerOptions } = testContext;
  viewer.render(await loadExample("boxes"), renderOptions, viewerOptions);
  return viewer;
}

/** How many times the scene is drawn in `ms` of faked time. */
function rendersIn(viewer, ms) {
  const render = vi.spyOn(viewer.renderer, "render");
  render.mockClear();
  vi.advanceTimersByTime(ms);
  const count = render.mock.calls.length;
  render.mockRestore();
  return count;
}

const IDLE_MS = 2000;
const ONE_SECOND = 1000;

describe("Render loop while a tool is active", () => {
  test.each(["select", "distance", "properties"])(
    "an idle viewer with the %s tool on stops rendering",
    async (tool) => {
      const viewer = await setup();
      viewer.display.setTool(tool, true);
      expect(rendersIn(viewer, 100)).toBeGreaterThan(0);

      vi.advanceTimersByTime(IDLE_MS);
      expect(rendersIn(viewer, ONE_SECOND)).toBe(0);
      expect(viewer.hasAnimationLoop).toBe(false);
    },
  );

  test("input while the tool is on renders again, then stops", async () => {
    const viewer = await setup();
    viewer.display.setTool("select", true);
    vi.advanceTimersByTime(IDLE_MS);

    // On the viewer, not the canvas: the test renderer cannot hover-pick.
    viewer.display.container.dispatchEvent(
      new PointerEvent("pointermove", { bubbles: true }),
    );
    expect(rendersIn(viewer, 100)).toBeGreaterThan(0);

    vi.advanceTimersByTime(IDLE_MS);
    expect(rendersIn(viewer, ONE_SECOND)).toBe(0);
  });

  test("a key pressed in the viewer renders again", async () => {
    const viewer = await setup();
    viewer.display.setTool("select", true);
    vi.advanceTimersByTime(IDLE_MS);

    viewer.display.container.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(rendersIn(viewer, 100)).toBeGreaterThan(0);
  });

  test("with the tool off, input does not start the loop", async () => {
    const viewer = await setup();
    viewer.display.setTool("select", true);
    viewer.display.setTool("select", false);
    vi.advanceTimersByTime(IDLE_MS);

    viewer.display.container.dispatchEvent(
      new PointerEvent("pointermove", { bubbles: true }),
    );
    expect(viewer.hasAnimationLoop).toBe(false);
  });

  test("another loop reason keeps the loop after the tool idles", async () => {
    const viewer = await setup();
    viewer.setLoopReason("capture", true);
    viewer.display.setTool("select", true);
    vi.advanceTimersByTime(IDLE_MS);
    expect(viewer.hasAnimationLoop).toBe(true);
    viewer.setLoopReason("capture", false);
    expect(viewer.hasAnimationLoop).toBe(false);
  });

  test("stopping and restarting the loop within a frame runs one loop", async () => {
    const viewer = await setup();
    viewer.setLoopReason("capture", true);
    vi.advanceTimersByTime(100);
    const oneLoop = rendersIn(viewer, ONE_SECOND);
    expect(oneLoop).toBeGreaterThan(0);

    // The tool lingering out and the next mouse move can fall into one frame.
    viewer.setLoopReason("capture", false);
    viewer.setLoopReason("capture", true);
    vi.advanceTimersByTime(100); // past the 50 ms render after a stop
    expect(rendersIn(viewer, ONE_SECOND)).toBe(oneLoop);
  });
});
