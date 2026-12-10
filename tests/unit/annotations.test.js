import { describe, test, expect } from "vitest";
import * as THREE from "three";
import { createAnnotations } from "../../src/scene/annotations.js";

const clip = (intersection = false) => ({
  planes: [new THREE.Plane(new THREE.Vector3(0, -1, 0), 0)],
  intersection: () => intersection,
});
const center = new THREE.Vector3(0, 0, 0);

const edges = { segments: [0, 0, 0, 1, 0, 0, 1, 0, 0, 1, 1, 0], color: "red" };
const faces = { vertices: [0, 0, 0, 1, 0, 0, 0, 1, 0], triangles: [0, 1, 2] };

describe("createAnnotations", () => {
  test("no annotations, no layer", () => {
    expect(createAnnotations(undefined, center, 1, clip())).toBeNull();
    expect(createAnnotations(null, center, 1, clip())).toBeNull();
  });

  test("a highlight is a faint pass and a full pass", () => {
    const layer = createAnnotations(
      { edges: [edges], faces: [faces] },
      center,
      10,
      clip(),
    );
    const names = layer.children.map((c) => c.name);
    expect(names).toEqual([
      "annotationFaces",
      "annotationFaces",
      "annotationEdges",
      "annotationEdges",
    ]);
    const [faceHidden, faceVisible, edgeHidden, edgeVisible] = layer.children;
    // the faint edge pass shows what the model hides or a clip plane cut away
    expect(edgeHidden.material.depthTest).toBe(false);
    expect(edgeHidden.material.clippingPlanes).toBeNull();
    // the full passes are clipped like the model
    expect(edgeVisible.material.depthTest).toBe(true);
    expect(edgeVisible.material.clippingPlanes).toHaveLength(1);
    expect(faceVisible.material.clippingPlanes).toHaveLength(1);
    expect(faceHidden.material.clippingPlanes).toHaveLength(1);
    // drawn after the model
    for (const child of layer.children) {
      expect(child.renderOrder).toBeGreaterThan(1000);
    }
    layer.dispose();
  });

  test("the full pass is pulled toward the camera and follows the clip mode", () => {
    const layer = createAnnotations({ edges: [edges] }, center, 10, clip(true));
    const visible = layer.children[1];
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
    camera.position.set(0, 0, 10);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    const renderer = { getViewport: (v) => v.set(0, 0, 100, 100) };
    visible.onBeforeRender(
      renderer,
      new THREE.Scene(),
      camera,
      visible.geometry,
      visible.material,
      null,
    );
    expect(visible.position.z).toBeGreaterThan(0);
    expect(visible.position.x).toBeCloseTo(0);
    expect(visible.material.clipIntersection).toBe(true);
    layer.dispose();
  });

  test("dimensions and labels get the overlay", () => {
    const layer = createAnnotations(
      { dims: [{ a: [0, 0, 0], b: [1, 0, 0], text: "1.00" }] },
      center,
      1,
      clip(),
    );
    expect(layer.children.map((c) => c.name)).toEqual(["annotationOverlay"]);
    expect(layer.children[0].frustumCulled).toBe(false);
  });
});
