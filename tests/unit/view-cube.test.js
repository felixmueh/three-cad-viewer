/**
 * Unit tests for the view cube: its faces, the directions its cells view from,
 * and the CSS transforms that keep it turned with the camera.
 */

import { describe, test, expect, vi } from "vitest";
import * as THREE from "three";
import { ViewCube, VIEW_CUBE_FACES } from "../../src/ui/view-cube.js";
import { presetQuaternion } from "../../src/camera/camera.js";

const UP_MODES = ["z_up", "y_up", "legacy"];

function makeCube(up = "z_up") {
  const onPick = vi.fn();
  const cube = new ViewCube((face) => `label-${face}`, onPick);
  cube.setUpMode(up);
  return { cube, onPick };
}

/** A CSS matrix3d() as a THREE.Matrix4 (both are column-major). */
function parseMatrix(transform) {
  const values = transform
    .match(/matrix3d\((.*)\)/)[1]
    .split(",")
    .map(Number);
  return new THREE.Matrix4().fromArray(values);
}

function cell(cube, key) {
  return cube.element.querySelector(`[data-direction="${key}"]`);
}

describe("ViewCube", () => {
  test("has six labelled faces of nine cells, 26 directions in all", () => {
    const { cube } = makeCube();

    const faces = cube.element.querySelectorAll(".tcv_view_cube_face");
    expect(faces).toHaveLength(6);
    const labels = [...cube.element.querySelectorAll(".tcv_view_cube_label")];
    expect(labels.map((l) => l.textContent).sort()).toEqual(
      VIEW_CUBE_FACES.map((f) => `label-${f}`).sort(),
    );

    const cells = cube.element.querySelectorAll(".tcv_view_cube_cell");
    expect(cells).toHaveLength(54);
    const keys = new Set([...cells].map((c) => c.dataset.direction));
    expect(keys.size).toBe(26);
    expect(keys.has("0,0,0")).toBe(false);
  });

  test("an edge is on two faces and a corner on three", () => {
    const { cube } = makeCube();
    const count = (key) =>
      cube.element.querySelectorAll(`[data-direction="${key}"]`).length;

    expect(count("0,-1,0")).toBe(1);
    expect(count("1,-1,0")).toBe(2);
    expect(count("1,-1,1")).toBe(3);
  });

  test("clicking a face takes its preset view", () => {
    const { cube, onPick } = makeCube();

    cell(cube, "0,0,1").click();

    expect(onPick).toHaveBeenCalledTimes(1);
    const [direction, preset] = onPick.mock.calls[0];
    expect(direction.toArray()).toEqual([0, 0, 1]);
    expect(preset).toBe("top");
  });

  test("clicking an edge views from it, without a preset", () => {
    const { cube, onPick } = makeCube();

    cell(cube, "0,-1,1").click();

    const [direction, preset] = onPick.mock.calls[0];
    expect(direction.toArray()).toEqual([0, -1, 1]);
    expect(preset).toBeNull();
  });

  test("the iso corner is the iso preset in every up mode", () => {
    const iso = { z_up: "1,-1,1", y_up: "1,1,1", legacy: "1,1,1" };
    for (const up of UP_MODES) {
      const { cube, onPick } = makeCube(up);
      cell(cube, iso[up]).click();
      expect(onPick.mock.calls[0][1]).toBe("iso");
    }
  });

  test("Z up: the front face's right cell views from the right edge", () => {
    const { cube } = makeCube("z_up");
    const front = cube.element.querySelector(".tcv_view_cube_front");
    const cells = front.querySelectorAll(".tcv_view_cube_cell");

    // Row-major from the face's top left, as seen in the front view.
    expect(cells[1].dataset.direction).toBe("0,-1,1"); // top edge
    expect(cells[3].dataset.direction).toBe("-1,-1,0"); // left edge
    expect(cells[4].dataset.direction).toBe("0,-1,0"); // the face
    expect(cells[5].dataset.direction).toBe("1,-1,0"); // right edge
    expect(cells[7].dataset.direction).toBe("0,-1,-1"); // bottom edge
  });

  test.each(UP_MODES)(
    "%s: in each preset view its face lies flat, upright and in front",
    (up) => {
      const { cube } = makeCube(up);
      const body = cube.element.querySelector(".tcv_view_cube_body");
      for (const face of VIEW_CUBE_FACES) {
        cube.update(presetQuaternion(up, face));
        const el = cube.element.querySelector(`.tcv_view_cube_${face}`);
        const onScreen = parseMatrix(body.style.transform).multiply(
          parseMatrix(el.style.transform),
        );

        // No rotation left (the label reads upright), pushed half the cube's
        // size towards the viewer (CSS z points out of the screen). Y up's top
        // view looks along up, which three.js's lookAt nudges by 1e-4.
        const expected = new THREE.Matrix4().makeTranslation(0, 0, 32);
        onScreen.elements.forEach((v, i) =>
          expect(Math.abs(v - expected.elements[i])).toBeLessThan(0.01),
        );
      }
    },
  );

  test("update writes the transform only when the camera turned", () => {
    const { cube } = makeCube();
    const body = cube.element.querySelector(".tcv_view_cube_body");
    const q = presetQuaternion("z_up", "iso");

    cube.update(q);
    const first = body.style.transform;
    expect(first).toMatch(/^matrix3d\(/);
    expect(first).not.toMatch(/e-/);

    const spy = vi.spyOn(body.style, "transform", "set");
    cube.update(q.clone());
    expect(spy).not.toHaveBeenCalled();
  });

  test("hovering a corner highlights it on all three faces", () => {
    const { cube } = makeCube();
    cube.element
      .querySelector('[data-direction="1,-1,1"]')
      .dispatchEvent(new Event("pointerover", { bubbles: true }));

    const lit = cube.element.querySelectorAll(".tcv_view_cube_hover");
    expect(lit).toHaveLength(3);
    for (const c of lit) expect(c.dataset.direction).toBe("1,-1,1");

    cube.element
      .querySelector('[data-direction="1,-1,1"]')
      .dispatchEvent(new Event("pointerout", { bubbles: true }));
    expect(cube.element.querySelectorAll(".tcv_view_cube_hover")).toHaveLength(
      0,
    );
  });

  test("pointer events stay on the cube", () => {
    const { cube } = makeCube();
    const parent = document.createElement("div");
    parent.appendChild(cube.element);
    const seen = vi.fn();
    parent.addEventListener("pointerdown", seen);
    parent.addEventListener("click", seen);

    const target = cell(cube, "0,0,1");
    target.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    target.click();

    expect(seen).not.toHaveBeenCalled();
  });

  test("setUpMode rebuilds only for a new mode", () => {
    const { cube } = makeCube("z_up");
    const before = cube.element.querySelector(".tcv_view_cube_face");
    cube.setUpMode("z_up");
    expect(cube.element.querySelector(".tcv_view_cube_face")).toBe(before);

    cube.setUpMode("y_up");
    // Y up: front looks from +Z.
    const front = cube.element.querySelector(".tcv_view_cube_front");
    expect(
      front.querySelectorAll(".tcv_view_cube_cell")[4].dataset.direction,
    ).toBe("0,0,1");
  });

  test("dispose removes the cube", () => {
    const { cube } = makeCube();
    const parent = document.createElement("div");
    parent.appendChild(cube.element);
    cube.dispose();
    expect(parent.children).toHaveLength(0);
  });
});
