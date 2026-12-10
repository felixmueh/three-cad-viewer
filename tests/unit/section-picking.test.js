import { describe, it, expect } from "vitest";
import * as THREE from "three";
import {
  pickSectionSurface,
  isClipped,
} from "../../src/scene/section-picking.js";

/** A closed 2 x 2 x 2 box centered at the origin, as a solid target. */
function boxTarget() {
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(2, 2, 2),
    new THREE.MeshBasicMaterial(),
  );
  mesh.updateMatrixWorld();
  return { mesh, solid: true };
}

/** A ray straight down onto the top face, slightly off the center. */
const down = () =>
  new THREE.Ray(new THREE.Vector3(0.3, 0.2, 10), new THREE.Vector3(0, 0, -1));

const noClip = { planes: [], intersection: false, caps: false };

describe("pickSectionSurface", () => {
  it("picks the nearest face with its normal pointing away from the viewer", () => {
    const hit = pickSectionSurface(down(), [boxTarget()], noClip);
    expect(hit.point.z).toBeCloseTo(1, 12);
    expect(hit.normal.toArray()).toEqual([0, 0, -1]);
    expect(hit.cap).toBeNull();
  });

  it("skips clipped faces and hits the cap of the cutting plane", () => {
    // Keeps z <= 0 (three.js keeps distanceToPoint >= 0).
    const plane = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0);
    const clip = { planes: [plane], intersection: false, caps: true };
    const hit = pickSectionSurface(down(), [boxTarget()], clip);
    expect(hit.cap).toBe(plane);
    expect(hit.point.z).toBeCloseTo(0, 12);
    expect(hit.normal.toArray()).toEqual([0, 0, -1]);
  });

  it("without caps, sees through the cut to the bottom face", () => {
    const plane = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0);
    const clip = { planes: [plane], intersection: false, caps: false };
    const hit = pickSectionSurface(down(), [boxTarget()], clip);
    expect(hit.point.z).toBeCloseTo(-1, 12);
    // Oriented along the ray, whatever the face's own orientation.
    expect(hit.normal.z).toBeLessThan(0);
  });

  it("ignores the plane being moved, for clipping and caps alike", () => {
    const plane = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0);
    const clip = { planes: [plane], intersection: false, caps: true };
    const hit = pickSectionSurface(down(), [boxTarget()], clip, plane);
    expect(hit.cap).toBeNull();
    expect(hit.point.z).toBeCloseTo(1, 12);
  });

  it("finds no cap where the plane misses the solid", () => {
    const plane = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0);
    const clip = { planes: [plane], intersection: false, caps: true };
    const ray = new THREE.Ray(
      new THREE.Vector3(5, 0, 10),
      new THREE.Vector3(0, 0, -1),
    );
    expect(pickSectionSurface(ray, [boxTarget()], clip)).toBeNull();
  });

  it("keeps the exact normal of an axis-aligned face of a moved mesh", () => {
    const target = boxTarget();
    target.mesh.position.set(10.3, -4.7, 2.9);
    target.mesh.updateMatrixWorld();
    const ray = new THREE.Ray(
      new THREE.Vector3(10.1, -4.6, 20),
      new THREE.Vector3(0, 0, -1),
    );
    const hit = pickSectionSurface(ray, [target], noClip);
    expect(hit.normal.toArray()).toEqual([0, 0, -1]);
    expect(hit.point.z).toBeCloseTo(3.9, 6);
  });
});

describe("isClipped", () => {
  const a = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0); // keeps z <= 0
  const b = new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0); // keeps x <= 0
  const p = new THREE.Vector3(-1, 0, 1); // clipped by a only

  it("clips where any plane clips (union)", () => {
    expect(
      isClipped(p, { planes: [a, b], intersection: false, caps: false }),
    ).toBe(true);
  });

  it("clips where every plane clips (intersection)", () => {
    expect(
      isClipped(p, { planes: [a, b], intersection: true, caps: false }),
    ).toBe(false);
  });

  it("keeps points on a plane", () => {
    const q = new THREE.Vector3(0, 0, 0);
    expect(
      isClipped(q, { planes: [a], intersection: false, caps: false }),
    ).toBe(false);
  });
});
