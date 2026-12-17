/**
 * The right-click context menu on parts: a right-click without movement opens it
 * in the canvas (a drag pans), a right-click on a tree label opens it for that
 * node, and its entries change visibility through the tree states, ghost parts
 * and copy a line for an agent.
 *
 * WebGL is mocked, so the GPU id picker is stubbed with results built from the
 * real component registry, as in the double-click tests.
 */
import { describe, test, expect, afterEach, vi } from "vitest";
import * as THREE from "three";
import { setupViewer, cleanup } from "../helpers/setup.js";
import { loadExample } from "../helpers/snapshot.js";

const BOX = "/c1/box";
const CONE = "/c1/c2/cone";
const CYLINDER = "/c1/c2/cylinder";
const SPHERE = "/c1/c3/sphere";
const TORUS = "/c1/c3/torus";
const GROUP = "/c1/c2";
const LEAVES = [BOX, CONE, CYLINDER, SPHERE, TORUS];

const ENTRIES = [
  "Hide",
  "Hide all others",
  "Make transparent",
  "Make others transparent",
  "Show all",
  "Copy for agent",
];

let testContext = null;

afterEach(() => {
  if (testContext) {
    testContext.viewer.display.container
      .querySelector(".tcv_context_menu")
      ?.remove();
    cleanup(testContext);
    testContext = null;
  }
});

/** Viewer with the assembly example (five solids in groups) rendered. */
async function setup(notifyCallback = undefined) {
  testContext = setupViewer({ notifyCallback });
  const { viewer, renderOptions, viewerOptions } = testContext;
  viewer.render(await loadExample("assembly"), renderOptions, viewerOptions);
  vi.spyOn(viewer.renderer.domElement, "getBoundingClientRect").mockReturnValue(
    { left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 },
  );
  return viewer;
}

/** The registry entry of a component. */
function component(viewer, path) {
  for (const info of viewer.rendered.nestedGroup.registry.entries()) {
    if (info.path === path) return info;
  }
  throw new Error(`no component ${path}`);
}

/** Let the stubbed picker return the component at `path` (or nothing) anywhere. */
function stubPick(viewer, path, point = null) {
  const info = path === null ? null : component(viewer, path);
  return vi
    .spyOn(viewer.idPicker, "pickAt")
    .mockImplementation(() =>
      info === null ? null : { id: info.id, info, point },
    );
}

/** A right-button press at (x, y), moves through `path`, released at the last point. */
function rightButton(viewer, x, y, path = []) {
  const canvas = viewer.renderer.domElement;
  const options = { button: 2, buttons: 2, pointerId: 1, bubbles: true };
  canvas.dispatchEvent(
    new PointerEvent("pointerdown", { ...options, clientX: x, clientY: y }),
  );
  let [ux, uy] = [x, y];
  for (const [mx, my] of path) {
    canvas.dispatchEvent(
      new PointerEvent("pointermove", { ...options, clientX: mx, clientY: my }),
    );
    [ux, uy] = [mx, my];
  }
  canvas.dispatchEvent(
    new PointerEvent("pointerup", {
      ...options,
      buttons: 0,
      clientX: ux,
      clientY: uy,
    }),
  );
}

function menu(viewer) {
  return viewer.display.container.querySelector(".tcv_context_menu");
}

/** Label and enabled flag of each entry of the open menu. */
function entries(viewer) {
  return [...menu(viewer).querySelectorAll(".tcv_context_menu_entry")].map(
    (row) => [
      row.textContent,
      !row.classList.contains("tcv_context_menu_disabled"),
    ],
  );
}

function choose(viewer, label) {
  const row = [
    ...menu(viewer).querySelectorAll(".tcv_context_menu_entry"),
  ].find((r) => r.textContent === label);
  row.dispatchEvent(new MouseEvent("click", { bubbles: true }));
}

/** Right-click a tree label, rendering its row first (the tree renders lazily). */
function rightClickLabel(viewer, path, modifiers = {}) {
  const treeview = viewer.rendered.treeview;
  treeview.openPath(path);
  const label = treeview.getDomNode(path).querySelector(".tv-node-label");
  label.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: 20,
      clientY: 30,
      ...modifiers,
    }),
  );
}

/** Open the menu on a part in the canvas and run one of its entries. */
function canvasAction(viewer, path, label) {
  stubPick(viewer, `${path}/faces/faces_0`);
  rightButton(viewer, 50, 50);
  choose(viewer, label);
}

function treeAction(viewer, path, label) {
  rightClickLabel(viewer, path);
  choose(viewer, label);
}

/** Faces-and-edges state of every leaf. */
function states(viewer) {
  return Object.fromEntries(LEAVES.map((p) => [p, viewer.getState(p)]));
}

function expectShown(viewer, shown) {
  for (const leaf of LEAVES) {
    expect(viewer.getState(leaf), leaf).toEqual(
      shown.includes(leaf) ? [1, 1] : [0, 0],
    );
    // the canvas follows the tree
    const group = viewer.rendered.nestedGroup.groups[leaf];
    expect(group.front.material.visible, leaf).toBe(shown.includes(leaf));
  }
}

function transparentLeaves(viewer) {
  return LEAVES.filter(
    (leaf) => viewer.rendered.nestedGroup.groups[leaf].transparent,
  );
}

// ==============================================================================
// Opening
// ==============================================================================

describe("right-click in the canvas", () => {
  test("without movement opens the menu for the part under the cursor", async () => {
    const viewer = await setup();
    stubPick(viewer, `${BOX}/faces/faces_2`);
    rightButton(viewer, 50, 50, [[52, 51]]);
    expect(menu(viewer)).not.toBeNull();
    expect(entries(viewer)).toEqual(ENTRIES.map((label) => [label, true]));
  });

  test("a drag pans and opens no menu", async () => {
    const viewer = await setup();
    stubPick(viewer, `${BOX}/faces/faces_2`);
    rightButton(viewer, 50, 50, [
      [60, 50],
      [80, 50],
    ]);
    expect(menu(viewer)).toBeNull();
  });

  test("a drag that comes back to where it started opens no menu", async () => {
    const viewer = await setup();
    stubPick(viewer, `${BOX}/faces/faces_2`);
    rightButton(viewer, 50, 50, [
      [70, 50],
      [50, 50],
    ]);
    expect(menu(viewer)).toBeNull();
  });

  test("on the background only Show all and Copy for agent are enabled", async () => {
    const viewer = await setup();
    stubPick(viewer, null);
    rightButton(viewer, 50, 50);
    expect(entries(viewer)).toEqual([
      ["Hide", false],
      ["Hide all others", false],
      ["Make transparent", false],
      ["Make others transparent", false],
      ["Show all", true],
      ["Copy for agent", true],
    ]);
  });

  test("Hide is disabled for a hidden node", async () => {
    const viewer = await setup();
    viewer.setState(BOX, [0, 0]);
    rightClickLabel(viewer, BOX);
    expect(entries(viewer)[0]).toEqual(["Hide", false]);
  });

  test("a left click opens no menu", async () => {
    const viewer = await setup();
    stubPick(viewer, `${BOX}/faces/faces_2`);
    const canvas = viewer.renderer.domElement;
    canvas.dispatchEvent(
      new PointerEvent("pointerdown", { button: 0, clientX: 50, clientY: 50 }),
    );
    canvas.dispatchEvent(
      new PointerEvent("pointerup", { button: 0, clientX: 50, clientY: 50 }),
    );
    expect(menu(viewer)).toBeNull();
  });

  test("while a measure or select tool is on, a right-click opens no menu", async () => {
    const viewer = await setup();
    stubPick(viewer, `${BOX}/faces/faces_2`);
    viewer.setSelectionInput(true);
    rightButton(viewer, 50, 50);
    expect(menu(viewer)).toBeNull();
  });
});

describe("right-click on a tree label", () => {
  test("opens the menu for the node", async () => {
    const viewer = await setup();
    rightClickLabel(viewer, GROUP);
    expect(entries(viewer)).toEqual(ENTRIES.map((label) => [label, true]));
  });

  test("with a modifier it is still a pick (macOS Ctrl+click)", async () => {
    const viewer = await setup();
    const pick = vi.spyOn(viewer.rendered.treeview, "pickHandler");
    rightClickLabel(viewer, BOX, { shiftKey: true });
    expect(menu(viewer)).toBeNull();
    expect(pick).toHaveBeenCalledTimes(1);
  });
});

describe("closing", () => {
  test("Escape closes the menu and goes no further", async () => {
    const viewer = await setup();
    rightClickLabel(viewer, BOX);
    const seen = vi.fn();
    viewer.display.container.addEventListener("keydown", seen);
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(menu(viewer)).toBeNull();
    expect(seen).not.toHaveBeenCalled();
  });

  test("a press elsewhere closes it, a press on the menu does not", async () => {
    const viewer = await setup();
    stubPick(viewer, null);
    rightClickLabel(viewer, BOX);
    menu(viewer).dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true }),
    );
    expect(menu(viewer)).not.toBeNull();
    viewer.renderer.domElement.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true }),
    );
    expect(menu(viewer)).toBeNull();
  });

  test("scrolling and the wheel close it", async () => {
    const viewer = await setup();
    rightClickLabel(viewer, BOX);
    viewer.display.cadTreeScrollContainer.dispatchEvent(new Event("scroll"));
    expect(menu(viewer)).toBeNull();
    rightClickLabel(viewer, BOX);
    viewer.renderer.domElement.dispatchEvent(
      new WheelEvent("wheel", { bubbles: true }),
    );
    expect(menu(viewer)).toBeNull();
  });

  test("a camera move closes it (a drag, a SpaceMouse, a view button)", async () => {
    const viewer = await setup();
    rightClickLabel(viewer, BOX);
    viewer.update(true, false);
    expect(menu(viewer)).not.toBeNull();
    viewer.rendered.camera.getCamera().position.x += 1;
    viewer.update(true, false);
    expect(menu(viewer)).toBeNull();
  });

  test("the arrow keys and Enter choose an entry", async () => {
    const viewer = await setup();
    rightClickLabel(viewer, BOX);
    const key = (k) =>
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: k, bubbles: true }),
      );
    key("ArrowDown"); // Hide
    key("ArrowDown"); // Hide all others
    key("Enter");
    expect(menu(viewer)).toBeNull();
    expectShown(viewer, [BOX]);
  });
});

// ==============================================================================
// Visibility
// ==============================================================================

describe("Hide", () => {
  test("of a part unchecks it in the tree and hides it", async () => {
    const viewer = await setup();
    canvasAction(viewer, CYLINDER, "Hide");
    expectShown(viewer, [BOX, CONE, SPHERE, TORUS]);
    expect(viewer.getState(GROUP)).toEqual([2, 2]); // mixed
  });

  test("of a group hides its subtree", async () => {
    const viewer = await setup();
    treeAction(viewer, GROUP, "Hide");
    expectShown(viewer, [BOX, SPHERE, TORUS]);
    expect(viewer.getState(GROUP)).toEqual([0, 0]);
  });

  test("notifies the host of the new states", async () => {
    const sent = [];
    const viewer = await setup((changes) => {
      if (changes.states !== undefined) sent.push(changes.states.new);
    });
    sent.length = 0;
    canvasAction(viewer, BOX, "Hide");
    expect(sent.at(-1)[BOX]).toEqual([0, 0]);
  });
});

describe("Hide all others", () => {
  test("of a part keeps only it", async () => {
    const viewer = await setup();
    canvasAction(viewer, SPHERE, "Hide all others");
    expectShown(viewer, [SPHERE]);
  });

  test("of a group keeps only its subtree", async () => {
    const viewer = await setup();
    treeAction(viewer, GROUP, "Hide all others");
    expectShown(viewer, [CONE, CYLINDER]);
  });

  test("of a hidden part shows it", async () => {
    const viewer = await setup();
    viewer.setState(TORUS, [0, 0]);
    treeAction(viewer, TORUS, "Hide all others");
    expectShown(viewer, [TORUS]);
  });
});

describe("Show all", () => {
  test("shows every part, opaque", async () => {
    const viewer = await setup();
    treeAction(viewer, GROUP, "Hide all others");
    treeAction(viewer, CONE, "Make others transparent");
    stubPick(viewer, null);
    rightButton(viewer, 50, 50);
    choose(viewer, "Show all");
    expectShown(viewer, LEAVES);
    expect(transparentLeaves(viewer)).toEqual([]);
    for (const leaf of LEAVES) {
      const group = viewer.rendered.nestedGroup.groups[leaf];
      expect(group.edgeMaterial.opacity, leaf).toBe(1);
    }
  });

  test("the toolbar's transparency button ends the ghosting", async () => {
    const viewer = await setup();
    treeAction(viewer, CONE, "Make others transparent");
    viewer.setTransparent(false);
    expect(transparentLeaves(viewer)).toEqual([]);
    const box = viewer.rendered.nestedGroup.groups[BOX];
    expect(box.edgeMaterial.opacity).toBe(1);
  });

  test("keeps the toolbar's transparency", async () => {
    const viewer = await setup();
    viewer.setTransparent(true);
    treeAction(viewer, CONE, "Make opaque");
    treeAction(viewer, BOX, "Show all");
    expect(transparentLeaves(viewer)).toEqual(LEAVES);
  });
});

describe("transparency", () => {
  test("Make transparent ghosts a part, and leaves it visible", async () => {
    const viewer = await setup();
    canvasAction(viewer, BOX, "Make transparent");
    expect(transparentLeaves(viewer)).toEqual([BOX]);
    expectShown(viewer, LEAVES);
    const box = viewer.rendered.nestedGroup.groups[BOX];
    expect(box.front.material.opacity).toBeLessThan(1);
    // its edges fade too, the others keep theirs
    expect(box.edgeMaterial.opacity).toBeLessThan(1);
    const cone = viewer.rendered.nestedGroup.groups[CONE];
    expect(cone.edgeMaterial.opacity).toBe(1);
  });

  test("Make transparent on a group ghosts its subtree", async () => {
    const viewer = await setup();
    treeAction(viewer, GROUP, "Make transparent");
    expect(transparentLeaves(viewer)).toEqual([CONE, CYLINDER]);
  });

  test("Make others transparent ghosts everything else", async () => {
    const viewer = await setup();
    canvasAction(viewer, SPHERE, "Make others transparent");
    expect(transparentLeaves(viewer)).toEqual([BOX, CONE, CYLINDER, TORUS]);
    expect(states(viewer)).toEqual(
      Object.fromEntries(LEAVES.map((p) => [p, [1, 1]])),
    );
  });

  test("Make others transparent on a group makes its subtree opaque", async () => {
    const viewer = await setup();
    treeAction(viewer, CONE, "Make transparent");
    treeAction(viewer, GROUP, "Make others transparent");
    expect(transparentLeaves(viewer)).toEqual([BOX, SPHERE, TORUS]);
  });
});

describe("Make opaque", () => {
  /** The labels of the menu opened on a part in the canvas, closed again. */
  function canvasLabels(viewer, path) {
    stubPick(viewer, `${path}/faces/faces_0`);
    rightButton(viewer, 50, 50);
    const labels = entries(viewer).map(([label]) => label);
    viewer._contextMenu.close();
    return labels;
  }

  function treeLabels(viewer, path) {
    rightClickLabel(viewer, path);
    const labels = entries(viewer).map(([label]) => label);
    viewer._contextMenu.close();
    return labels;
  }

  function expectOpaque(viewer, path) {
    const group = viewer.rendered.nestedGroup.groups[path];
    expect(group.transparent, path).toBe(false);
    // the part's own alpha, as before any transparency (the sphere's is 0.4)
    expect(group.front.material.opacity, path).toBe(group.alpha);
    expect(group.edgeMaterial.opacity, path).toBe(1);
  }

  test("replaces Make transparent on a ghosted part", async () => {
    const viewer = await setup();
    canvasAction(viewer, BOX, "Make transparent");
    expect(canvasLabels(viewer, BOX)).toContain("Make opaque");
    expect(canvasLabels(viewer, BOX)).not.toContain("Make transparent");
    // only on the ghosted part
    expect(canvasLabels(viewer, CONE)).toContain("Make transparent");
  });

  test("makes a ghosted part opaque again, edges included", async () => {
    const viewer = await setup();
    canvasAction(viewer, BOX, "Make transparent");
    canvasAction(viewer, CONE, "Make transparent");
    canvasAction(viewer, BOX, "Make opaque");
    expect(transparentLeaves(viewer)).toEqual([CONE]);
    expectOpaque(viewer, BOX);
    expect(canvasLabels(viewer, BOX)).toContain("Make transparent");
  });

  test("counts a part made transparent through its object group", async () => {
    const viewer = await setup();
    viewer.rendered.nestedGroup.groups[TORUS].setTransparent(true);
    expect(canvasLabels(viewer, TORUS)).toContain("Make opaque");
  });

  test("on a group only when its whole subtree is transparent", async () => {
    const viewer = await setup();
    treeAction(viewer, CONE, "Make transparent");
    expect(treeLabels(viewer, GROUP)).toContain("Make transparent");
    treeAction(viewer, CYLINDER, "Make transparent");
    expect(treeLabels(viewer, GROUP)).toContain("Make opaque");
  });

  test("a partly transparent group is ghosted whole", async () => {
    const viewer = await setup();
    treeAction(viewer, CONE, "Make transparent");
    treeAction(viewer, GROUP, "Make transparent");
    expect(transparentLeaves(viewer)).toEqual([CONE, CYLINDER]);
  });

  test("on a group makes its subtree opaque and leaves the rest", async () => {
    const viewer = await setup();
    treeAction(viewer, BOX, "Make transparent");
    treeAction(viewer, GROUP, "Make transparent");
    treeAction(viewer, GROUP, "Make opaque");
    expect(transparentLeaves(viewer)).toEqual([BOX]);
    expectOpaque(viewer, CONE);
    expectOpaque(viewer, CYLINDER);
  });

  test("with the toolbar's transparency on, makes only that part opaque", async () => {
    const viewer = await setup();
    viewer.setTransparent(true);
    expect(canvasLabels(viewer, BOX)).toContain("Make opaque");
    canvasAction(viewer, BOX, "Make opaque");
    expect(transparentLeaves(viewer)).toEqual([CONE, CYLINDER, SPHERE, TORUS]);
    expectOpaque(viewer, BOX);
    // the button stays on; setting it again makes all parts alike
    expect(viewer.getTransparent()).toBe(true);
    viewer.setTransparent(true);
    expect(transparentLeaves(viewer)).toEqual(LEAVES);
  });

  test("Make others opaque replaces Make others transparent", async () => {
    const viewer = await setup();
    canvasAction(viewer, SPHERE, "Make others transparent");
    expect(canvasLabels(viewer, SPHERE)).toContain("Make others opaque");
    // the others still have an opaque part outside them, the sphere
    expect(canvasLabels(viewer, BOX)).toContain("Make others transparent");
  });

  test("Make others opaque restores everything else, leaving the part", async () => {
    const viewer = await setup();
    canvasAction(viewer, SPHERE, "Make others transparent");
    canvasAction(viewer, SPHERE, "Make transparent");
    canvasAction(viewer, SPHERE, "Make others opaque");
    expect(transparentLeaves(viewer)).toEqual([SPHERE]);
    for (const leaf of [BOX, CONE, CYLINDER, TORUS]) expectOpaque(viewer, leaf);
  });

  test("Make others opaque on a group restores what is outside it", async () => {
    const viewer = await setup();
    treeAction(viewer, CONE, "Make transparent");
    expect(treeLabels(viewer, GROUP)).toContain("Make others transparent");
    treeAction(viewer, GROUP, "Make others transparent");
    treeAction(viewer, CONE, "Make transparent");
    expect(treeLabels(viewer, GROUP)).toContain("Make others opaque");
    treeAction(viewer, GROUP, "Make others opaque");
    expect(transparentLeaves(viewer)).toEqual([CONE]);
    for (const leaf of [BOX, SPHERE, TORUS]) expectOpaque(viewer, leaf);
  });

  test("Make others opaque with the toolbar's transparency on", async () => {
    const viewer = await setup();
    viewer.setTransparent(true);
    canvasAction(viewer, BOX, "Make others opaque");
    expect(transparentLeaves(viewer)).toEqual([BOX]);
  });
});

// ==============================================================================
// Parts that start see-through
// ==============================================================================

describe("a leaf that starts see-through", () => {
  /** The leaf `id` of a model's shapes tree. */
  function leaf(shapes, id) {
    for (const part of shapes.parts ?? []) {
      if (part.id === id) return part;
      const found = leaf(part, id);
      if (found) return found;
    }
    return null;
  }

  /** The assembly example rendered with `see_through` on the leaves `paths`. */
  async function setupSeeThrough(paths, renderOptions = {}) {
    const model = await loadExample("assembly");
    for (const path of paths) leaf(model, path).see_through = true;
    testContext = setupViewer({}, renderOptions);
    const { viewer } = testContext;
    viewer.render(model, testContext.renderOptions, testContext.viewerOptions);
    return viewer;
  }

  function labels(viewer, path) {
    rightClickLabel(viewer, path);
    const found = entries(viewer).map(([label]) => label);
    viewer._contextMenu.close();
    return found;
  }

  test("renders as Make transparent leaves a part, and the menu offers Make opaque", async () => {
    const viewer = await setupSeeThrough([BOX]);
    expect(transparentLeaves(viewer)).toEqual([BOX]);
    const box = viewer.rendered.nestedGroup.groups[BOX];
    expect(box.front.material.opacity).toBeLessThan(1);
    expect(box.edgeMaterial.opacity).toBeCloseTo(0.2);
    const cone = viewer.rendered.nestedGroup.groups[CONE];
    expect(cone.edgeMaterial.opacity).toBe(1);
    expect(labels(viewer, BOX)).toContain("Make opaque");
    expect(labels(viewer, CONE)).toContain("Make transparent");
  });

  test("Make opaque makes it opaque, edges included", async () => {
    const viewer = await setupSeeThrough([BOX, CONE]);
    treeAction(viewer, BOX, "Make opaque");
    expect(transparentLeaves(viewer)).toEqual([CONE]);
    const box = viewer.rendered.nestedGroup.groups[BOX];
    expect(box.edgeMaterial.opacity).toBe(1);
  });

  test("the toolbar's transparency button and Show all reset it", async () => {
    let viewer = await setupSeeThrough([BOX]);
    viewer.setTransparent(false);
    expect(transparentLeaves(viewer)).toEqual([]);
    expect(viewer.rendered.nestedGroup.groups[BOX].edgeMaterial.opacity).toBe(
      1,
    );
    cleanup(testContext);

    viewer = await setupSeeThrough([BOX]);
    treeAction(viewer, CONE, "Show all");
    expect(transparentLeaves(viewer)).toEqual([]);
  });

  test("with the toolbar's transparency on, all parts are transparent as before", async () => {
    const viewer = await setupSeeThrough([BOX], { transparent: true });
    expect(transparentLeaves(viewer)).toEqual(LEAVES);
  });

  test("a part added later may start see-through too", async () => {
    const viewer = await setupSeeThrough([]);
    const part = structuredClone(leaf(await loadExample("assembly"), BOX));
    part.name = "box2";
    part.see_through = true;
    viewer.addPart("/c1", part);
    expect(viewer.rendered.nestedGroup.groups["/c1/box2"].transparent).toBe(
      true,
    );
    expect(transparentLeaves(viewer)).toEqual([]);
  });
});

// ==============================================================================
// Copy for agent
// ==============================================================================

describe("Copy for agent", () => {
  /** Run "Copy for agent" and return the text that went to the clipboard. */
  function copied(viewer, open) {
    let text = null;
    document.execCommand = vi.fn(() => {
      text = viewer.display.container.querySelector("textarea").value;
      return true;
    });
    open();
    choose(viewer, "Copy for agent");
    delete document.execCommand;
    return text;
  }

  test("of a face names the part, the face and its geometry", async () => {
    const viewer = await setup();
    document.title = "assembly";
    const text = copied(viewer, () => {
      stubPick(
        viewer,
        `${CYLINDER}/faces/faces_0`,
        new THREE.Vector3(-2, -3, 4.5),
      );
      rightButton(viewer, 50, 50);
    });
    document.title = "";
    const [subject, click, view] = text.split(" | ");
    expect(subject).toBe(
      "[assembly] /c1/c2/cylinder face#0 Cylinder centre=(-3,-3,4)" +
        " axis=(0,0,1)@(-3,-3,4) r=1 area≈12.56",
    );
    expect(click).toBe("click=(-2,-3,4.5)");
    expect(view).toMatch(
      /^view: --view -?[\d.]+,-?[\d.]+,-?[\d.]+ --center \S+ --width [\d.]+/,
    );
    expect(viewer.display.statusLine.textContent).toContain(
      "/c1/c2/cylinder face#0",
    );
  });

  test("of an edge gives its curve, centre, radius and length", async () => {
    const viewer = await setup();
    const text = copied(viewer, () => {
      stubPick(viewer, `${CYLINDER}/edges/edges_0`);
      rightButton(viewer, 50, 50);
    });
    expect(text.split(" | ")[0]).toBe(
      "/c1/c2/cylinder edge#0 Circle centre=(-3,-3,5) r=1 len≈6.28",
    );
  });

  test("of a straight edge gives its ends and exact length", async () => {
    const viewer = await setup();
    const text = copied(viewer, () => {
      stubPick(viewer, `${BOX}/edges/edges_0`);
      rightButton(viewer, 50, 50);
    });
    expect(text.split(" | ")[0]).toBe(
      "/c1/box edge#0 Line ends=(3,3,3)-(3,3,4) len=1",
    );
  });

  test("of a tree node names the node and the view", async () => {
    const viewer = await setup();
    const text = copied(viewer, () => rightClickLabel(viewer, GROUP));
    const sections = text.split(" | ");
    expect(sections[0]).toBe("/c1/c2");
    expect(sections[1]).toMatch(/^view: --view /);
  });

  test("reports a cut as an ocpview option", async () => {
    const viewer = await setup();
    viewer.renderer.localClippingEnabled = true;
    const plane = viewer.rendered.clipping.clipPlanes[0];
    // keeps x <= 1
    plane.normal.set(-1, 0, 0);
    plane.constant = 1;
    viewer.rendered.camera.getCamera().position.set(10, -10, 10);
    const text = copied(viewer, () => rightClickLabel(viewer, BOX));
    expect(text).toContain("--cut x=1");
  });
});
