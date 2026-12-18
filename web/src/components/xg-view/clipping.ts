import { SplatEdit, SplatEditRgbaBlendMode, SplatEditSdf, SplatEditSdfType } from '@sparkjsdev/spark';
import { BoxGeometry, Group, MathUtils, Mesh, MeshBasicMaterial } from 'three';
import type { XgVec3 } from './types.ts';

// 3 次元座標・サイズ・角度を表すプレーンオブジェクト.
export type ClipVec3 = XgVec3;

// 3D マップの一部を透明にくり抜く箱領域の指定 (size は各軸の全長).
export interface ClipBoxSpec {
  readonly center: ClipVec3;
  readonly size: ClipVec3;
  readonly rotationDeg?: ClipVec3;
  readonly softEdge?: number;
  readonly invert?: boolean;
  readonly enabled?: boolean;
}

// 衝突判定や境界表示に使う壁ボックスの指定.
export interface WallBoxSpec {
  readonly center: ClipVec3;
  readonly size: ClipVec3;
  readonly rotationDeg?: ClipVec3;
  readonly opacity?: number;
  readonly color?: number | string;
}

// SplatEdit の配列を受け取る SplatMesh 互換のターゲット.
export interface SplatEditTarget {
  edits: SplatEdit[] | null;
}

function assertFiniteVec3(vec: ClipVec3, label: string): void {
  if (!Number.isFinite(vec.x) || !Number.isFinite(vec.y) || !Number.isFinite(vec.z)) {
    throw new RangeError(`${label} に有限でない数値が含まれています.`);
  }
}

function assertPositiveSize(size: ClipVec3, label: string): void {
  assertFiniteVec3(size, label);
  if (size.x <= 0 || size.y <= 0 || size.z <= 0) {
    throw new RangeError(`${label} の各成分は 0 より大きい値で指定してください.`);
  }
}

// 指定された箱領域の配列から Spark の SplatEdit 配列を組み立てる.
// 有効な箱が存在しないときは空配列を返す.
export function createClipEdits(boxes: readonly ClipBoxSpec[]): SplatEdit[] {
  const groups = new Map<number, SplatEditSdf[]>();

  boxes.forEach((box, index) => {
    if (box.enabled === false) {
      return;
    }
    assertFiniteVec3(box.center, `boxes[${index}].center`);
    assertPositiveSize(box.size, `boxes[${index}].size`);
    if (box.rotationDeg) {
      assertFiniteVec3(box.rotationDeg, `boxes[${index}].rotationDeg`);
    }
    const softEdge = box.softEdge ?? 0;
    if (!Number.isFinite(softEdge) || softEdge < 0) {
      throw new RangeError(`boxes[${index}].softEdge は 0 以上の有限数で指定してください.`);
    }

    const sdf = new SplatEditSdf({
      type: SplatEditSdfType.BOX,
      opacity: 0,
      invert: box.invert ?? false,
    });
    sdf.position.set(box.center.x, box.center.y, box.center.z);
    // Spark の BOX SDF は scale を中心から面までの半分の長さとして扱うため, 全長 size の半分を渡す.
    sdf.scale.set(box.size.x / 2, box.size.y / 2, box.size.z / 2);
    if (box.rotationDeg) {
      sdf.rotation.set(
        MathUtils.degToRad(box.rotationDeg.x),
        MathUtils.degToRad(box.rotationDeg.y),
        MathUtils.degToRad(box.rotationDeg.z),
      );
    }

    const list = groups.get(softEdge) ?? [];
    list.push(sdf);
    groups.set(softEdge, list);
  });

  const edits: SplatEdit[] = [];
  for (const [softEdge, sdfs] of groups) {
    const edit = new SplatEdit({
      rgbaBlendMode: SplatEditRgbaBlendMode.MULTIPLY,
      softEdge,
      sdfs,
    });
    edits.push(edit);
  }
  return edits;
}

// 対象メッシュへくり抜き領域を適用する. 有効な領域が空なら edits を解除する.
export function applyClipBoxes(
  target: SplatEditTarget,
  boxes: readonly ClipBoxSpec[],
): SplatEdit[] {
  const edits = createClipEdits(boxes);
  target.edits = edits.length > 0 ? edits : null;
  return edits;
}

// 衝突判定や境界表示のための壁ボックス群を管理し, 更新・破棄時にリソースを確実に解放する.
export class WallOverlay {
  readonly group = new Group();
  private wallMeshes: Mesh<BoxGeometry, MeshBasicMaterial>[] = [];

  get meshes(): readonly Mesh<BoxGeometry, MeshBasicMaterial>[] {
    return this.wallMeshes;
  }

  setWalls(walls: readonly WallBoxSpec[]): void {
    const nextMeshes: Mesh<BoxGeometry, MeshBasicMaterial>[] = [];
    try {
      walls.forEach((wall, index) => {
        assertFiniteVec3(wall.center, `walls[${index}].center`);
        assertPositiveSize(wall.size, `walls[${index}].size`);
        if (wall.rotationDeg) {
          assertFiniteVec3(wall.rotationDeg, `walls[${index}].rotationDeg`);
        }
        const opacity = wall.opacity ?? 0;
        if (!Number.isFinite(opacity) || opacity < 0 || opacity > 1) {
          throw new RangeError(`walls[${index}].opacity は 0 以上 1 以下で指定してください.`);
        }

        const geometry = new BoxGeometry(wall.size.x, wall.size.y, wall.size.z);
        const material = new MeshBasicMaterial({
          transparent: opacity < 1,
          opacity,
          depthWrite: opacity >= 1,
          ...(wall.color !== undefined ? { color: wall.color } : {}),
        });
        const mesh = new Mesh(geometry, material);
        mesh.position.set(wall.center.x, wall.center.y, wall.center.z);
        if (wall.rotationDeg) {
          mesh.rotation.set(
            MathUtils.degToRad(wall.rotationDeg.x),
            MathUtils.degToRad(wall.rotationDeg.y),
            MathUtils.degToRad(wall.rotationDeg.z),
          );
        }
        nextMeshes.push(mesh);
      });
    } catch (error) {
      for (const mesh of nextMeshes) {
        mesh.geometry.dispose();
        mesh.material.dispose();
      }
      throw error;
    }

    this.clear();
    for (const mesh of nextMeshes) {
      this.group.add(mesh);
      this.wallMeshes.push(mesh);
    }
  }

  clear(): void {
    for (const mesh of this.wallMeshes) {
      mesh.geometry.dispose();
      mesh.material.dispose();
      this.group.remove(mesh);
    }
    this.wallMeshes = [];
  }

  dispose(): void {
    this.clear();
    this.group.removeFromParent();
  }
}
