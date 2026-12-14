/**
 * A leaf's own edge colour (`edge_color`): its edges drawn in that colour, over the
 * edges of other objects where they coincide, and kept through the viewer's black
 * edges and edge colour settings.
 *
 * ocp_viewer's compare edges overlay draws one version solid and the other's edges
 * only, in one colour, at the same place: two models' edges on top of each other,
 * of which the coloured ones must win, and a mesh (an STL file) has no edges of its
 * own, so it gets its feature edges.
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

const RED = "/ensemble/red box/red box";
const GREEN = "/ensemble/green box/green box";
const BLUE = 0x0073ff;

function leaf(shapes, id) {
  for (const part of shapes.parts ?? []) {
    if (part.id === id) return part;
    const found = leaf(part, id);
    if (found) return found;
  }
  return null;
}

async function render(change, renderOptions = {}) {
  const model = await loadExample("boxes");
  change(model);
  testContext = setupViewer({}, renderOptions);
  const { viewer } = testContext;
  viewer.render(model, testContext.renderOptions, testContext.viewerOptions);
  return viewer;
}

function edges(viewer, path) {
  return viewer.rendered.nestedGroup.groups[path].edges;
}

describe("A leaf's edge colour", () => {
  test("colours the solid's edges, through black edges and a new edge colour", async () => {
    const viewer = await render(
      (model) => {
        leaf(model, RED).edge_color = "#0073ff";
      },
      { blackEdges: true },
    );

    expect(edges(viewer, RED).material.color.getHex()).toBe(BLUE);
    expect(edges(viewer, GREEN).material.color.getHex()).toBe(0x000000);

    viewer.setBlackEdges(false);
    viewer.setEdgeColor(0x707070);
    expect(edges(viewer, RED).material.color.getHex()).toBe(BLUE);
    expect(edges(viewer, GREEN).material.color.getHex()).toBe(0x707070);
    viewer.setBlackEdges(true);
    expect(edges(viewer, RED).material.color.getHex()).toBe(BLUE);
  });

  test("draws the edges after the other objects' edges, so they win where both lie", async () => {
    // Two lines at the same depth: the depth test passes the later one (three's
    // default LessEqual), and the order of objects is their renderOrder first.
    const viewer = await render((model) => {
      leaf(model, RED).edge_color = "#0073ff";
    });

    expect(edges(viewer, RED).renderOrder).toBeGreaterThan(
      edges(viewer, GREEN).renderOrder,
    );
    expect(edges(viewer, RED).material.polygonOffsetUnits).toBeLessThan(
      edges(viewer, GREEN).material.polygonOffsetUnits,
    );
  });

  test("draws the edges hidden behind solids too, faint, so what lies inside a solid shows", async () => {
    // The overlay's point: where A filled a hole B had, B's edges are inside solid A.
    const viewer = await render((model) => {
      leaf(model, RED).edge_color = "#0073ff";
    });
    const visible = edges(viewer, RED);
    const hidden = visible.children.find((child) => child.isLineSegments2);
    expect(hidden).toBeDefined();
    expect(hidden.geometry).toBe(visible.geometry);
    expect(hidden.material.depthTest).toBe(false);
    expect(hidden.material.transparent).toBe(true);
    expect(hidden.material.opacity).toBeLessThan(0.5);
    expect(hidden.material.color.getHex()).toBe(BLUE);
    expect(hidden.renderOrder).toBeGreaterThan(
      edges(viewer, GREEN).renderOrder,
    );
    expect(hidden.layers.isEnabled(0)).toBe(true);
    // Drawn, never picked: on the visible layer only, none of the pick layers.
    expect(hidden.layers.mask).toBe(1);
    expect(
      edges(viewer, GREEN).children.filter((child) => child.isLineSegments2),
    ).toEqual([]);

    // It follows the edges it belongs to: hidden with them, clipped with them.
    const group = viewer.rendered.nestedGroup.groups[RED];
    group.setEdgesVisible(false);
    expect(hidden.material.visible).toBe(false);
    group.setEdgesVisible(true);
    expect(hidden.material.visible).toBe(true);
    const plane = new THREE.Plane(new THREE.Vector3(1, 0, 0), 0);
    group.setClipPlanes([plane]);
    expect(hidden.material.clippingPlanes).toEqual([plane]);
    group.setClipIntersection(true);
    expect(hidden.material.clipIntersection).toBe(true);
  });

  // A mesh as an STL file gives it: triangles, no edges. A unit square of two
  // triangles in z=0 and a triangle standing up on its edge x=1.
  const MESH = {
    vertices: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 1, 0, 1],
    normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 1, 0, 0],
    triangles: [0, 1, 2, 0, 2, 3, 1, 4, 2],
    edges: [],
    obj_vertices: [],
    face_types: [0, 0, 0],
    edge_types: [],
    triangles_per_face: [3],
    segments_per_edge: [],
  };

  test("gives a mesh without edges its feature edges", async () => {
    const viewer = await render((model) => {
      Object.assign(leaf(model, RED), {
        shape: MESH,
        edge_color: "#0073ff",
        state: [0, 1],
      });
      Object.assign(leaf(model, GREEN), { shape: { ...MESH } });
    });

    const outline = edges(viewer, RED);
    // The square's four sides, one of them the fold the standing triangle stands on,
    // and the triangle's two free sides; not the square's diagonal, between two
    // triangles in one plane.
    expect(outline.geometry.attributes.instanceStart.count).toBe(6);
    expect(outline.material.visible).toBe(true);
    expect(outline.material.color.getHex()).toBe(BLUE);
    expect(edges(viewer, GREEN)).toBeNull();
  });

  test("colours a leaf of edges alone, a sketch, through black edges", async () => {
    const model = await loadExample("edges");
    leaf(model, "/Group/edges").edge_color = "#0073ff";
    testContext = setupViewer({}, { blackEdges: true });
    const { viewer } = testContext;
    viewer.render(model, testContext.renderOptions, testContext.viewerOptions);

    expect(edges(viewer, "/Group/edges").material.color.getHex()).toBe(BLUE);
    expect(edges(viewer, "/Group/edges").renderOrder).toBe(1000);
  });
});
