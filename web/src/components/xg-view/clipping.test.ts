import { SplatEditRgbaBlendMode, SplatEditSdfType } from '@sparkjsdev/spark';
import { BoxGeometry, MeshBasicMaterial, Scene } from 'three';
import { describe, expect, it, vi } from 'vitest';
import {
  applyClipBoxes,
  createClipEdits,
  WallOverlay,
  type ClipBoxSpec,
  type SplatEditTarget,
} from './clipping.ts';

describe('createClipEdits / applyClipBoxes', () => {
  it('指定が空または全件 disabled のときは空配列を返し edits を null にする', () => {
    const target: SplatEditTarget = { edits: null };
    expect(applyClipBoxes(target, [])).toEqual([]);
    expect(target.edits).toBeNull();

    const disabledOnly: ClipBoxSpec[] = [
      { center: { x: 0, y: 8, z: 0 }, size: { x: 15, y: 2.5, z: 15 }, enabled: false },
    ];
    expect(applyClipBoxes(target, disabledOnly)).toEqual([]);
    expect(target.edits).toBeNull();
  });

  it('箱領域から MULTIPLY ブレンドの BOX SplatEdit を組み立て, 全長 size の半分を scale に設定する', () => {
    const target: SplatEditTarget = { edits: null };
    const edits = applyClipBoxes(target, [
      {
        center: { x: 1, y: 8, z: -2 },
        size: { x: 15, y: 2.5, z: 10 },
        rotationDeg: { x: 30, y: 90, z: -45 },
        invert: true,
      },
    ]);

    expect(edits).toHaveLength(1);
    expect(target.edits).toBe(edits);
    const edit = edits[0]!;
    expect(edit.rgbaBlendMode).toBe(SplatEditRgbaBlendMode.MULTIPLY);
    expect(edit.softEdge).toBe(0);
    expect(edit.sdfs).toHaveLength(1);

    const sdf = edit.sdfs![0]!;
    expect(sdf.type).toBe(SplatEditSdfType.BOX);
    expect(sdf.opacity).toBe(0);
    expect(sdf.invert).toBe(true);
    expect(sdf.position.x).toBe(1);
    expect(sdf.position.y).toBe(8);
    expect(sdf.position.z).toBe(-2);
    expect(sdf.scale.x).toBe(7.5);
    expect(sdf.scale.y).toBe(1.25);
    expect(sdf.scale.z).toBe(5);
    expect(sdf.rotation.x).toBeCloseTo(Math.PI / 6);
    expect(sdf.rotation.y).toBeCloseTo(Math.PI / 2);
    expect(sdf.rotation.z).toBeCloseTo(-Math.PI / 4);
  });

  it('softEdge が異なる領域は別の SplatEdit に分け, 同じ領域はまとめる', () => {
    const edits = createClipEdits([
      { center: { x: 0, y: 8, z: 0 }, size: { x: 10, y: 1, z: 10 }, softEdge: 0 },
      { center: { x: 0, y: 9, z: 0 }, size: { x: 10, y: 1, z: 10 }, softEdge: 0 },
      { center: { x: 1, y: 2, z: 3 }, size: { x: 2, y: 2, z: 2 }, softEdge: 0.5 },
    ]);

    expect(edits).toHaveLength(2);
    expect(edits[0]?.sdfs).toHaveLength(2);
    expect(edits[1]?.sdfs).toHaveLength(1);
    expect(edits[1]?.softEdge).toBe(0.5);
  });

  it('サイズ 0 以下や非有限値で RangeError を投げる', () => {
    expect(() =>
      createClipEdits([{ center: { x: 0, y: 0, z: 0 }, size: { x: 0, y: 1, z: 1 } }]),
    ).toThrow(RangeError);
    expect(() =>
      createClipEdits([{ center: { x: 0, y: 0, z: 0 }, size: { x: 1, y: 0, z: 1 } }]),
    ).toThrow(RangeError);
    expect(() =>
      createClipEdits([{ center: { x: 0, y: 0, z: 0 }, size: { x: 1, y: 1, z: -1 } }]),
    ).toThrow(RangeError);
    expect(() =>
      createClipEdits([{ center: { x: Number.NaN, y: 0, z: 0 }, size: { x: 1, y: 1, z: 1 } }]),
    ).toThrow(RangeError);
    expect(() =>
      createClipEdits([{ center: { x: 0, y: Number.POSITIVE_INFINITY, z: 0 }, size: { x: 1, y: 1, z: 1 } }]),
    ).toThrow(RangeError);
    expect(() =>
      createClipEdits([{ center: { x: 0, y: 0, z: Number.NaN }, size: { x: 1, y: 1, z: 1 } }]),
    ).toThrow(RangeError);
    expect(() =>
      createClipEdits([
        {
          center: { x: 0, y: 0, z: 0 },
          size: { x: 1, y: 1, z: 1 },
          rotationDeg: { x: 0, y: Number.NaN, z: 0 },
        },
      ]),
    ).toThrow(RangeError);
    expect(() =>
      createClipEdits([
        { center: { x: 0, y: 0, z: 0 }, size: { x: 1, y: 1, z: 1 }, softEdge: -0.1 },
      ]),
    ).toThrow(RangeError);
    expect(() =>
      createClipEdits([
        { center: { x: 0, y: 0, z: 0 }, size: { x: 1, y: 1, z: 1 }, softEdge: Number.NaN },
      ]),
    ).toThrow(RangeError);
  });
});

describe('WallOverlay', () => {
  it('壁ボックスを作成し, 更新・破棄時に旧ジオメトリとマテリアルを確実に解放する', () => {
    const scene = new Scene();
    const overlay = new WallOverlay();
    scene.add(overlay.group);

    overlay.setWalls([
      { center: { x: 6, y: 2.5, z: -2 }, size: { x: 0.2, y: 5, z: 8 }, rotationDeg: { x: 0, y: 90, z: 0 } },
      { center: { x: -1, y: 2.5, z: -6 }, size: { x: 14, y: 5, z: 0.2 }, opacity: 0.4, color: 0x00ff00 },
    ]);

    expect(overlay.meshes).toHaveLength(2);
    expect(overlay.group.children).toHaveLength(2);
    expect(overlay.meshes[0]?.position.x).toBe(6);
    expect(overlay.meshes[0]?.position.y).toBe(2.5);
    expect(overlay.meshes[0]?.position.z).toBe(-2);
    expect(overlay.meshes[0]?.rotation.y).toBeCloseTo(Math.PI / 2);
    expect(overlay.meshes[0]?.geometry.parameters).toMatchObject({ width: 0.2, height: 5, depth: 8 });
    expect(overlay.meshes[0]?.material.opacity).toBe(0);
    expect(overlay.meshes[0]?.material.transparent).toBe(true);
    expect(overlay.meshes[0]?.material.depthWrite).toBe(false);
    expect(overlay.meshes[1]?.material.opacity).toBe(0.4);
    expect(overlay.meshes[1]?.material.color.getHex()).toBe(0x00ff00);

    const firstGeoDispose = vi.spyOn(overlay.meshes[0]!.geometry, 'dispose');
    const firstMatDispose = vi.spyOn(overlay.meshes[0]!.material, 'dispose');
    const secondGeoDispose = vi.spyOn(overlay.meshes[1]!.geometry, 'dispose');
    const secondMatDispose = vi.spyOn(overlay.meshes[1]!.material, 'dispose');

    overlay.setWalls([
      { center: { x: 0, y: 1, z: 0 }, size: { x: 2, y: 2, z: 2 }, opacity: 1 },
    ]);
    expect(firstGeoDispose).toHaveBeenCalledTimes(1);
    expect(firstMatDispose).toHaveBeenCalledTimes(1);
    expect(secondGeoDispose).toHaveBeenCalledTimes(1);
    expect(secondMatDispose).toHaveBeenCalledTimes(1);
    expect(overlay.meshes).toHaveLength(1);
    expect(overlay.group.children).toHaveLength(1);
    expect(overlay.meshes[0]?.material.transparent).toBe(false);
    expect(overlay.meshes[0]?.material.depthWrite).toBe(true);

    const thirdGeoDispose = vi.spyOn(overlay.meshes[0]!.geometry, 'dispose');
    const thirdMatDispose = vi.spyOn(overlay.meshes[0]!.material, 'dispose');
    overlay.dispose();
    expect(thirdGeoDispose).toHaveBeenCalledTimes(1);
    expect(thirdMatDispose).toHaveBeenCalledTimes(1);
    expect(overlay.meshes).toHaveLength(0);
    expect(overlay.group.children).toHaveLength(0);
    expect(scene.children).toHaveLength(0);
  });

  it('不正な壁指定で例外が出ても既存の壁を壊さず途中生成物を解放する', () => {
    const overlay = new WallOverlay();
    overlay.setWalls([{ center: { x: 0, y: 1, z: 0 }, size: { x: 1, y: 1, z: 1 } }]);
    const previous = overlay.meshes[0];

    const geoDisposeSpy = vi.spyOn(BoxGeometry.prototype, 'dispose');
    const matDisposeSpy = vi.spyOn(MeshBasicMaterial.prototype, 'dispose');
    try {
      expect(() =>
        overlay.setWalls([
          { center: { x: 1, y: 1, z: 1 }, size: { x: 1, y: 1, z: 1 } },
          { center: { x: 0, y: 0, z: 0 }, size: { x: 1, y: 1, z: 1 }, opacity: 1.5 },
        ]),
      ).toThrow(RangeError);
      expect(geoDisposeSpy).toHaveBeenCalledTimes(1);
      expect(matDisposeSpy).toHaveBeenCalledTimes(1);
    } finally {
      geoDisposeSpy.mockRestore();
      matDisposeSpy.mockRestore();
    }

    expect(() =>
      overlay.setWalls([{ center: { x: 0, y: 0, z: 0 }, size: { x: 1, y: 1, z: 1 }, opacity: -0.1 }]),
    ).toThrow(RangeError);
    expect(() =>
      overlay.setWalls([
        { center: { x: 0, y: 0, z: 0 }, size: { x: 1, y: 1, z: 1 }, opacity: Number.NaN },
      ]),
    ).toThrow(RangeError);
    expect(() =>
      overlay.setWalls([{ center: { x: 0, y: 0, z: 0 }, size: { x: 1, y: 0, z: 1 } }]),
    ).toThrow(RangeError);
    expect(() =>
      overlay.setWalls([{ center: { x: Number.NaN, y: 0, z: 0 }, size: { x: 1, y: 1, z: 1 } }]),
    ).toThrow(RangeError);
    expect(() =>
      overlay.setWalls([
        {
          center: { x: 0, y: 0, z: 0 },
          size: { x: 1, y: 1, z: 1 },
          rotationDeg: { x: 0, y: Number.NaN, z: 0 },
        },
      ]),
    ).toThrow(RangeError);

    expect(overlay.meshes).toHaveLength(1);
    expect(overlay.meshes[0]).toBe(previous);
  });
});
