/**
 * The Sections tool: section planes as a tool of the toolbar, not a tab. Open,
 * it shows its window and the planes' handles; closed, the cuts stay, on any tab.
 */
import { describe, test, expect, afterEach } from "vitest";
import { setupViewer, cleanup } from "../helpers/setup.js";
import { loadExample } from "../helpers/snapshot.js";

let testContext;

afterEach(() => {
  if (testContext) {
    cleanup(testContext);
    testContext = null;
  }
});

async function setup(viewerOptions = {}) {
  testContext = setupViewer({});
  const { viewer, renderOptions } = testContext;
  viewer.render(await loadExample("box1"), renderOptions, {
    ...testContext.viewerOptions,
    ...viewerOptions,
  });
  return viewer;
}

const sections = (viewer) => viewer.display.sectionPlanes;
/** One poll of the section planes, as a frame would run it. */
const frame = (viewer) => sections(viewer)["tick"]();
const button = (viewer) => viewer.display.clickButtons["section"];
const clipping = (viewer) => viewer.renderer.localClippingEnabled;

/** Click the toolbar's Sections button. */
function clickTool(viewer) {
  const input = button(viewer).html.querySelector("input");
  input.dispatchEvent(new MouseEvent("click", { bubbles: true }));
}

/** A cut through the box's middle, set from outside (as Python would). */
function cut(viewer) {
  viewer.setClipSlider(0, 0);
  frame(viewer);
}

describe("Sections tool", () => {
  test("is a tool of the toolbar, and there is no Clip tab", async () => {
    const viewer = await setup();
    expect(button(viewer)).toBeDefined();
    expect(viewer.display.container.querySelector(".tcv_tab_clip")).toBeNull();
    expect(viewer.display.sectionPanel.style.display).toBe("none");
  });

  test("its button opens and closes its window and the handles", async () => {
    const viewer = await setup();
    clickTool(viewer);
    expect(button(viewer).state).toBe(true);
    expect(viewer.display.sectionPanel.style.display).toBe("flex");
    expect(sections(viewer).editing).toBe(true);

    clickTool(viewer);
    expect(viewer.display.sectionPanel.style.display).toBe("none");
    expect(sections(viewer).editing).toBe(false);
  });

  test("a cut holds on the tree tab without the tool open", async () => {
    const viewer = await setup();
    expect(clipping(viewer)).toBe(false);
    cut(viewer);
    expect(viewer.state.get("activeTab")).toBe("tree");
    expect(sections(viewer).editing).toBe(false);
    expect(clipping(viewer)).toBe(true);
    expect(viewer.rendered.clipping.planesVisible).toBe(true);
  });

  test("closing the window keeps the cuts and hides the handles", async () => {
    const viewer = await setup();
    // jsdom lays nothing out: give the canvas a size, so handles are placed.
    const canvas = viewer.renderer.domElement;
    Object.defineProperty(canvas, "clientWidth", { value: 800 });
    Object.defineProperty(canvas, "clientHeight", { value: 600 });
    clickTool(viewer);
    cut(viewer);
    const handle = sections(viewer)["rows"][0].handle;
    expect(handle["active"]).toBe(true);

    viewer.display.container
      .querySelector(".tcv_section_close")
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    frame(viewer);
    expect(button(viewer).state).toBe(false);
    expect(viewer.display.sectionPanel.style.display).toBe("none");
    expect(clipping(viewer)).toBe(true);
    expect(sections(viewer)["rows"]).toHaveLength(1);
    expect(handle["active"]).toBe(false);
  });

  test("a plane switched off ends the cut; switched on, it cuts again", async () => {
    const viewer = await setup();
    clickTool(viewer);
    cut(viewer);
    const row = sections(viewer)["rows"][0];
    row.check.checked = false;
    row.check.dispatchEvent(new Event("change"));
    frame(viewer);
    expect(clipping(viewer)).toBe(false);

    row.check.checked = true;
    row.check.dispatchEvent(new Event("change"));
    frame(viewer);
    expect(clipping(viewer)).toBe(true);
  });

  test("removing the last plane ends the cut", async () => {
    const viewer = await setup();
    clickTool(viewer);
    cut(viewer);
    sections(viewer)["rows"][0].remove.click();
    frame(viewer);
    expect(clipping(viewer)).toBe(false);
  });

  test("the cut holds across tabs but Studio", async () => {
    const viewer = await setup();
    cut(viewer);
    viewer.setActiveTab("material");
    expect(clipping(viewer)).toBe(true);
    viewer.setActiveTab("tree");
    expect(clipping(viewer)).toBe(true);
  });

  test("a measure tool closes it, and it closes a measure tool", async () => {
    const viewer = await setup();
    clickTool(viewer);
    const distance = viewer.display.clickButtons["distance"];
    distance.html
      .querySelector("input")
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(viewer.state.get("activeTool")).toBe("distance");
    expect(sections(viewer).editing).toBe(false);

    clickTool(viewer);
    expect(sections(viewer).editing).toBe(true);
    expect(distance.state).toBe(false);
    // The distance tool is off for good, so a click on a face is the tool's.
    expect(viewer.cadTools.enabledTool).toBeNull();
    expect(viewer.state.get("activeTool")).toBeNull();
  });

  test("the plane helpers show only while the tool is open", async () => {
    const viewer = await setup();
    viewer.setClipPlaneHelpers(true);
    expect(viewer.rendered.clipping.planeHelpers.visible).toBe(false);
    clickTool(viewer);
    expect(viewer.rendered.clipping.planeHelpers.visible).toBe(true);
    clickTool(viewer);
    expect(viewer.rendered.clipping.planeHelpers.visible).toBe(false);
    expect(viewer.state.get("clipPlaneHelpers")).toBe(true);
  });

  test('the old tab "clip" lands on the tree, as a setting and as a call', async () => {
    const viewer = await setup({ tab: "clip" });
    expect(viewer.state.get("activeTab")).toBe("tree");
    viewer.setActiveTab("material");
    viewer.setActiveTab("clip");
    expect(viewer.state.get("activeTab")).toBe("tree");
  });

  test("C opens and closes it", async () => {
    const viewer = await setup();
    const press = () =>
      viewer.display.container.dispatchEvent(
        new KeyboardEvent("keydown", { key: "C", bubbles: true }),
      );
    press();
    expect(sections(viewer).editing).toBe(true);
    press();
    expect(sections(viewer).editing).toBe(false);
  });
});
