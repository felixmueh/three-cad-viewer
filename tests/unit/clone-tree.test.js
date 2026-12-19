/**
 * `cloneTree`: the renderer's copy of the shapes it is given. The objects are
 * its own, since NestedGroup sets fields on them; the geometry buffers are the
 * caller's, since copying them cost a large assembly 130 ms per render.
 */
import { describe, test, expect } from "vitest";
import { cloneTree } from "../../src/scene/render-shape.js";

describe("cloneTree", () => {
  test("objects and arrays are copies, typed arrays are shared", () => {
    const vertices = new Float32Array([1, 2, 3]);
    const shapes = { id: "/a", loc: [[0, 0, 0], [0, 0, 0, 1]], parts: [{ id: "/a/b", shape: { vertices } }] };
    const copy = cloneTree(shapes);
    expect(copy).toEqual(shapes);
    expect(copy).not.toBe(shapes);
    expect(copy.parts[0]).not.toBe(shapes.parts[0]);
    expect(copy.loc[0]).not.toBe(shapes.loc[0]);
    expect(copy.parts[0].shape.vertices).toBe(vertices);
    copy.parts[0].material = "steel";
    expect(shapes.parts[0].material).toBeUndefined();
  });

  test("an object referenced twice stays one object in the copy", () => {
    const shape = { vertices: new Float32Array([1]) };
    const copy = cloneTree({ parts: [{ shape }, { shape }] });
    expect(copy.parts[0].shape).toBe(copy.parts[1].shape);
    expect(copy.parts[0].shape).not.toBe(shape);
  });
});
