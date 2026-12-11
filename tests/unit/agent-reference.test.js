/**
 * The geometric signature and the view options of the "Copy for agent" line.
 */
import { describe, test, expect } from "vitest";
import * as THREE from "three";
import {
  componentSignature,
  viewOptions,
} from "../../src/core/agent-reference.js";

/**
 * A tessellated patch of a surface given by `point(u, v)`, its vertices in a
 * pool that also holds `extra` points of other faces (as a solid's pool does).
 */
function patch(point, geomType, extra = []) {
  const n = 8;
  const positions = [];
  for (const q of extra) positions.push(...q);
  const offset = extra.length;
  for (let i = 0; i <= n; i++) {
    for (let j = 0; j <= n; j++) positions.push(...point(i / n, j / n));
  }
  const indices = [];
  const at = (i, j) => offset + i * (n + 1) + j;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      indices.push(at(i, j), at(i + 1, j), at(i + 1, j + 1));
      indices.push(at(i, j), at(i + 1, j + 1), at(i, j + 1));
    }
  }
  return {
    topo: "face",
    geomType,
    positions: new Float32Array(positions),
    indices: new Uint32Array(indices),
  };
}

describe("face signature", () => {
  test("a narrow cylinder strip in a shared pool: axis and radius", () => {
    // 40° of a hole of radius 1.2 along x, 6 mm long, far from the origin
    const r = 1.2;
    const geom = patch(
      (u, v) => {
        const a = THREE.MathUtils.degToRad(200 + 40 * v);
        return [-33 + 6 * u, -59.7 + r * Math.cos(a), -151.6 + r * Math.sin(a)];
      },
      1,
      [
        [100, 100, 100],
        [-100, 50, 0],
      ],
    );
    const text = componentSignature(geom);
    expect(text).toMatch(/^Cylinder centre=\(/);
    expect(text).toContain("axis=(1,0,0)@(-30,-59.7,-151.6)");
    expect(text).toContain(" r=1.2 ");
  });

  test("a sphere cap: centre and radius", () => {
    const geom = patch((u, v) => {
      const theta = 0.3 + 0.8 * u;
      const phi = 2 * v;
      return [
        3 + 2 * Math.sin(theta) * Math.cos(phi),
        3 + 2 * Math.sin(theta) * Math.sin(phi),
        -3 + 2 * Math.cos(theta),
      ];
    }, 3);
    expect(componentSignature(geom)).toContain("sphere-centre=(3,3,-3) r=2 ");
  });

  test("a plane: normal and exact area", () => {
    const geom = patch((u, v) => [10 * u, 5 * v, 2], 0);
    expect(componentSignature(geom)).toBe(
      "Plane centre=(5,2.5,2) normal=(0,0,1) area=50",
    );
  });

  test("displaced parts give the type only", () => {
    const geom = patch((u, v) => [10 * u, 5 * v, 2], 0);
    expect(componentSignature(geom, true)).toBe("Plane");
  });
});

describe("view options", () => {
  const view = (position, cuts = [], up = [0, 0, 1]) => ({
    position: new THREE.Vector3(...position),
    target: new THREE.Vector3(0, 0, 0),
    up: new THREE.Vector3(...up),
    width: 120,
    cuts,
    intersection: false,
  });

  test("an iso view in ocpview's terms, up left out where ocpview agrees", () => {
    const back = new THREE.Vector3(1, -1, 1).normalize();
    const right = new THREE.Vector3(0, 0, 1).cross(back).normalize();
    const up = back.clone().cross(right);
    expect(viewOptions(view([10, -10, 10], [], up.toArray()))).toBe(
      "--view 0.577,-0.577,0.577 --center 0,0,0 --width 120",
    );
  });

  test("an up vector ocpview would not choose is given as numbers", () => {
    expect(viewOptions(view([0, -10, 0], [], [1, 0, 0]))).toContain(
      "up=(1,0,0)",
    );
  });

  test("a cut keeping the side away from the camera is --cut", () => {
    // camera at +x, keeps x <= 4: n = (-1, 0, 0), constant 4
    const cut = { normal: new THREE.Vector3(-1, 0, 0), constant: 4 };
    expect(viewOptions(view([10, 0, 0], [cut]))).toContain("--cut x=4");
  });

  test("a cut keeping the camera's side, or an oblique one, is spelt out", () => {
    const toCamera = { normal: new THREE.Vector3(1, 0, 0), constant: -4 };
    expect(viewOptions(view([10, 0, 0], [toCamera]))).toContain(
      "cut x=4 keeps x>4",
    );
    const oblique = {
      normal: new THREE.Vector3(1, 1, 0).normalize(),
      constant: 0,
    };
    expect(viewOptions(view([10, 0, 0], [oblique]))).toContain(
      "cut keeps n·p≥0 n=(0.707,0.707,0)",
    );
  });
});
