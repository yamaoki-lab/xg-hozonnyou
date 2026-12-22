import { Material, Mesh, MeshBasicMaterial, Quaternion, Scene, Vector3 } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { FlightLayer } from './flight-layer.ts';

describe('FlightLayer', () => {
  it('初期状態ではマーカーを非表示とし, 姿勢とオプション色を正しく反映する', () => {
    const layer = new FlightLayer({ bodyColor: 0x112233, noseColor: 0x445566, trailColor: 0x778899 });
    expect(layer.markerGroup.visible).toBe(false);
    expect(layer.group.children).toContain(layer.markerGroup);

    const [bodyMesh, noseMesh] = layer.markerGroup.children as [Mesh, Mesh];
    expect((bodyMesh.material as MeshBasicMaterial).color.getHex()).toBe(0x112233);
    expect((noseMesh.material as MeshBasicMaterial).color.getHex()).toBe(0x445566);
    expect(noseMesh.position.x).toBe(0);
    expect(noseMesh.position.y).toBe(0);
    expect(noseMesh.position.z).toBeCloseTo(0.25);

    // 非単位クォータニオン (2 倍スケール, 全成分非ゼロ) でも正規化されて反映される.
    const q = new Quaternion().setFromAxisAngle(new Vector3(1, 1, 1).normalize(), Math.PI / 3);
    layer.setPose({
      position: { x: 1, y: 2, z: 3 },
      quaternion: { x: q.x * 2, y: q.y * 2, z: q.z * 2, w: q.w * 2 },
    });

    expect(layer.markerGroup.visible).toBe(true);
    expect(layer.markerGroup.position.x).toBe(1);
    expect(layer.markerGroup.position.y).toBe(2);
    expect(layer.markerGroup.position.z).toBe(3);
    expect(layer.markerGroup.quaternion.x).toBeCloseTo(q.x);
    expect(layer.markerGroup.quaternion.y).toBeCloseTo(q.y);
    expect(layer.markerGroup.quaternion.z).toBeCloseTo(q.z);
    expect(layer.markerGroup.quaternion.w).toBeCloseTo(q.w);
    expect(layer.markerGroup.quaternion.length()).toBeCloseTo(1);

    layer.setPose(null);
    expect(layer.markerGroup.visible).toBe(false);
  });

  it('マーカーの一時抑止と解除が姿勢の有無と正しく連動する', () => {
    const layer = new FlightLayer();
    layer.setMarkerSuppressed(true);
    layer.setPose({
      position: { x: 0, y: 1, z: 0 },
      quaternion: { x: 0, y: 0, z: 0, w: 1 },
    });
    expect(layer.markerGroup.visible).toBe(false);

    layer.setMarkerSuppressed(false);
    expect(layer.markerGroup.visible).toBe(true);
  });

  it('ゼロ長クォータニオンは単位姿勢へ正規化し, 非有限値は RangeError を投げる', () => {
    const layer = new FlightLayer();
    layer.setPose({
      position: { x: 0, y: 0, z: 0 },
      quaternion: { x: 0, y: 0, z: 0, w: 0 },
    });
    expect(layer.markerGroup.quaternion.w).toBe(1);

    expect(() =>
      layer.setPose({
        position: { x: Number.NaN, y: 0, z: 0 },
        quaternion: { x: 0, y: 0, z: 0, w: 1 },
      }),
    ).toThrow(RangeError);
    expect(() =>
      layer.setPose({
        position: { x: 0, y: Number.NaN, z: 0 },
        quaternion: { x: 0, y: 0, z: 0, w: 1 },
      }),
    ).toThrow(RangeError);
    expect(() =>
      layer.setPose({
        position: { x: 0, y: 0, z: Number.POSITIVE_INFINITY },
        quaternion: { x: 0, y: 0, z: 0, w: 1 },
      }),
    ).toThrow(RangeError);
    expect(() =>
      layer.setPose({
        position: { x: 0, y: 0, z: 0 },
        quaternion: { x: Number.NaN, y: 0, z: 0, w: 1 },
      }),
    ).toThrow(RangeError);
    expect(() =>
      layer.setPose({
        position: { x: 0, y: 0, z: 0 },
        quaternion: { x: 0, y: Number.NaN, z: 0, w: 1 },
      }),
    ).toThrow(RangeError);
    expect(() =>
      layer.setPose({
        position: { x: 0, y: 0, z: 0 },
        quaternion: { x: 0, y: 0, z: Number.NaN, w: 1 },
      }),
    ).toThrow(RangeError);
    expect(() =>
      layer.setPose({
        position: { x: 0, y: 0, z: 0 },
        quaternion: { x: 0, y: 0, z: 0, w: Number.NaN },
      }),
    ).toThrow(RangeError);
  });

  it('飛行軌跡ラインを group へ追加・差し替え・除去し, 2 点未満で消去する', () => {
    const layer = new FlightLayer({ trailColor: 0x778899 });
    layer.setTrail([{ x: 0, y: 0, z: 0 }]);
    expect(layer.trail).toBeNull();

    layer.setTrail([
      { x: 0, y: 0, z: 0 },
      { x: 1, y: 2, z: 3 },
    ]);
    const firstTrail = layer.trail!;
    expect(firstTrail).not.toBeNull();
    expect(layer.group.children).toContain(firstTrail);
    expect(firstTrail.material.color.getHex()).toBe(0x778899);
    expect(firstTrail.geometry.getAttribute('position').getX(1)).toBe(1);
    expect(firstTrail.geometry.getAttribute('position').getY(1)).toBe(2);
    expect(firstTrail.geometry.getAttribute('position').getZ(1)).toBe(3);

    const firstGeoDispose = vi.spyOn(firstTrail.geometry, 'dispose');
    const firstMatDispose = vi.spyOn(firstTrail.material, 'dispose');

    layer.setTrail([]);
    expect(firstGeoDispose).toHaveBeenCalledTimes(1);
    expect(firstMatDispose).toHaveBeenCalledTimes(1);
    expect(layer.trail).toBeNull();
    expect(layer.group.children).not.toContain(firstTrail);
  });

  it('軌跡の検証エラー時は既存の軌跡を壊さない', () => {
    const layer = new FlightLayer();
    layer.setTrail([
      { x: 0, y: 0, z: 0 },
      { x: 2, y: 0, z: 0 },
    ]);
    const previous = layer.trail;

    expect(() =>
      layer.setTrail([
        { x: 0, y: 0, z: 0 },
        { x: Number.POSITIVE_INFINITY, y: 0, z: 0 },
      ]),
    ).toThrow(RangeError);
    expect(layer.trail).toBe(previous);
  });

  it('dispose で機体メッシュと軌跡の全リソースを解放しシーンから外す', () => {
    const scene = new Scene();
    const layer = new FlightLayer();
    scene.add(layer.group);
    layer.setTrail([
      { x: 0, y: 0, z: 0 },
      { x: 1, y: 1, z: 1 },
    ]);

    const trailGeoDispose = vi.spyOn(layer.trail!.geometry, 'dispose');
    const trailMatDispose = vi.spyOn(layer.trail!.material, 'dispose');
    const meshDisposes = layer.markerGroup.children.flatMap((child) => {
      if (!(child instanceof Mesh) || !(child.material instanceof Material)) {
        return [];
      }
      return [vi.spyOn(child.geometry, 'dispose'), vi.spyOn(child.material, 'dispose')];
    });
    expect(meshDisposes).toHaveLength(4);

    layer.dispose();

    expect(trailGeoDispose).toHaveBeenCalledTimes(1);
    expect(trailMatDispose).toHaveBeenCalledTimes(1);
    for (const spy of meshDisposes) {
      expect(spy).toHaveBeenCalledTimes(1);
    }
    expect(scene.children).toHaveLength(0);
  });
});
