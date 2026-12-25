import type { Mesh, Object3D, Raycaster } from "three";
import {
  LoadingManager,
  Matrix3,
  MeshStandardMaterial,
  Plane,
  TextureLoader,
  Mesh as ThreeMesh,
  Vector3,
} from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { STLLoader } from "three/addons/loaders/STLLoader.js";

/** The model stays on one side of `at` along an axis (0 X, 1 Y, 2 Z): below it, or above it. */
export type ModelCut = { axis: 0 | 1 | 2; at: number; above: boolean };

export function meshesIn(model: Object3D): Mesh[] {
  const meshes: Mesh[] = [];
  model.traverse((part) => {
    if (part instanceof ThreeMesh) meshes.push(part);
  });
  return meshes;
}

/** Reads a model file. Nothing a file names outside itself is ever fetched. */
export async function readModel(bytes: Uint8Array, mimeType: string): Promise<Object3D> {
  const buffer = new Uint8Array(bytes).buffer;
  if (mimeType === "model/gltf-binary") {
    const manager = new LoadingManager();
    manager.setURLModifier((url) => (/^(?:blob|data):/.test(url) ? url : "data:,"));
    const loader = new GLTFLoader(manager);
    // The default reads embedded pictures with fetch, which the app's content policy refuses.
    loader.register((parser) => {
      parser.textureLoader = new TextureLoader(manager);
      return { name: "embedded-pictures" };
    });
    return (await loader.parseAsync(buffer, "")).scene;
  }
  const geometry = new STLLoader().parse(buffer);
  // The normals in an STL are often left at zero, so they are worked out from the triangles.
  geometry.computeVertexNormals();
  return new ThreeMesh(geometry, new MeshStandardMaterial({ color: 0x8794ae, roughness: 0.8 }));
}

export function cutPlane({ axis, at, above }: ModelCut): Plane {
  const side = above ? 1 : -1;
  return new Plane(new Vector3().setComponent(axis, side), -side * at);
}

/** Where a ray first meets what is visible: the kept surface, or the face the cut opened. */
export function hitModel(model: Object3D, caster: Raycaster, plane: Plane | null): Vector3 | null {
  const hit = caster
    .intersectObjects(meshesIn(model), false)
    .find(({ point }) => !plane || plane.distanceToPoint(point) >= 0);
  if (!hit || !plane) return hit?.point ?? null;
  const normal = hit.face!.normal.applyNormalMatrix(
    new Matrix3().getNormalMatrix(hit.object.matrixWorld),
  );
  // A surface first met from behind was reached through the solid, so the ray entered at the cut.
  const entry =
    normal.dot(caster.ray.direction) > 0 ? caster.ray.intersectPlane(plane, new Vector3()) : null;
  return entry && caster.ray.origin.distanceTo(entry) < hit.distance ? entry : hit.point;
}
