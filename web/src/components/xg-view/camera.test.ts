import { Quaternion, Vector3 } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { CameraRig, type CameraTargetPose } from './camera.ts';

function poseAt(x: number, y: number, z: number, yawRad = 0, isMoving = true): CameraTargetPose {
  const q = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), yawRad);
  return {
    position: { x, y, z },
    quaternion: { x: q.x, y: q.y, z: q.z, w: q.w },
    isMoving,
  };
}

describe('CameraRig', () => {
  it('視点切替に応じて activeCamera を切り替える', () => {
    const rig = new CameraRig();
    expect(rig.view).toBe('map');
    expect(rig.activeCamera).toBe(rig.mapCamera);

    rig.setView('drone');
    expect(rig.activeCamera).toBe(rig.droneCamera);

    rig.setView('navigation');
    expect(rig.activeCamera).toBe(rig.navigationCamera);

    rig.setView('chase');
    expect(rig.activeCamera).toBe(rig.chaseCamera);
  });

  it('resize で 4 台すべてのカメラのアスペクト比と投影行列を更新し, 0 サイズは無視する', () => {
    const rig = new CameraRig({ fov: 45 });
    expect(rig.mapCamera.fov).toBe(45);
    const beforeProj = rig.mapCamera.projectionMatrix.elements[0];

    rig.resize(800, 400);
    expect(rig.mapCamera.aspect).toBeCloseTo(2);
    expect(rig.droneCamera.aspect).toBeCloseTo(2);
    expect(rig.navigationCamera.aspect).toBeCloseTo(2);
    expect(rig.chaseCamera.aspect).toBeCloseTo(2);
    expect(rig.mapCamera.projectionMatrix.elements[0]).not.toBe(beforeProj);

    rig.resize(0, 0);
    rig.resize(0, 400);
    rig.resize(800, 0);
    expect(rig.mapCamera.aspect).toBeCloseTo(2);
    expect(Number.isNaN(rig.droneCamera.aspect)).toBe(false);
  });

  it('ドローン視点とナビ視点が対象の姿勢へ追従し期待方向を向く', () => {
    const rig = new CameraRig({ navigationHeight: 15 });
    const pose = poseAt(2, 3, 4, Math.PI / 2);
    rig.update(pose, 100);

    // ヨー +90 度で +Z は +X 方向へ向く.
    expect(rig.droneCamera.position.x).toBeCloseTo(2 - 0.12);
    expect(rig.droneCamera.position.y).toBeCloseTo(3 + 0.08);
    expect(rig.droneCamera.position.z).toBeCloseTo(4);
    const droneDir = new Vector3();
    rig.droneCamera.getWorldDirection(droneDir);
    expect(droneDir.x).toBeGreaterThan(0.95);

    // ナビ視点は真上に配置され, 真下 (-Y) を向き, up ベクトルが水平進行方向 (+X) を向く.
    expect(rig.navigationCamera.position.x).toBeCloseTo(2);
    expect(rig.navigationCamera.position.y).toBeCloseTo(18);
    expect(rig.navigationCamera.position.z).toBeCloseTo(4);
    expect(rig.navigationCamera.up.x).toBeCloseTo(1);
    expect(rig.navigationCamera.up.y).toBeCloseTo(0);
    expect(rig.navigationCamera.up.z).toBeCloseTo(0);
    const navDir = new Vector3();
    rig.navigationCamera.getWorldDirection(navDir);
    expect(navDir.y).toBeLessThan(-0.99);
  });

  it('3 人称追従視点は時刻 0 や nowMs 省略時でも操作後の待機・自動復帰を正しく行う', () => {
    const rig = new CameraRig({ chaseReturnDelayMs: 500 });
    rig.setView('chase');

    // 初回配置: 位置 (0, 3, 0), +Z 向き → カメラ (0, 8, -8), 注視点 (0, 5, 8).
    rig.update(poseAt(0, 3, 0), 0);
    expect(rig.chaseCamera.position.x).toBeCloseTo(0);
    expect(rig.chaseCamera.position.y).toBeCloseTo(8);
    expect(rig.chaseCamera.position.z).toBeCloseTo(-8);
    expect(rig.chaseLookTarget).toEqual({ x: 0, y: 5, z: 8 });

    // 時刻 0 で操作終了した場合も 500ms 未満は待機し平行移動する.
    rig.beginChaseInteraction();
    rig.chaseCamera.position.set(10, 8, 0);
    rig.endChaseInteraction(0);

    rig.update(poseAt(2, 3, 0), 400);
    expect(rig.chaseCamera.position.x).toBeCloseTo(12);
    expect(rig.chaseLookTarget.x).toBeCloseTo(2);

    // 500ms 経過後は規定の後方位置 (2, 8, -8) へ向かって滑らかに復帰し, 最後に収束する.
    const distBefore = rig.chaseCamera.position.distanceTo(new Vector3(2, 8, -8));
    for (let step = 0; step < 40; step++) {
      rig.update(poseAt(2, 3, 0), 600 + step * 16);
    }
    const distAfter = rig.chaseCamera.position.distanceTo(new Vector3(2, 8, -8));
    expect(distAfter).toBeLessThan(distBefore);
    expect(distAfter).toBeCloseTo(0);
    expect(rig.chaseLookTarget.x).toBeCloseTo(2);
    expect(rig.chaseLookTarget.z).toBeCloseTo(8);

    // 収束後は通常追従に戻っているため, 新しい時刻 0 での旋回にも即座に追従する (待機にならない).
    const beforeNormalTurn = rig.chaseCamera.position.clone();
    rig.update(poseAt(2, 3, 0, Math.PI / 2), 0);
    expect(rig.chaseCamera.position.distanceTo(beforeNormalTurn)).toBeGreaterThan(0.5);

    // nowMs 省略時は performance.now() を大きな値に固定して自動復帰を検証する (既定値 0 なら失敗する).
    const nowSpy = vi.spyOn(performance, 'now').mockReturnValue(1_000_000);
    try {
      rig.resetChaseFollow();
      rig.update(poseAt(2, 3, 0), 1_000_000);
      rig.beginChaseInteraction();
      rig.chaseCamera.position.set(12, 8, 0);
      rig.endChaseInteraction(1_000_000 - 1000);
      for (let step = 0; step < 40; step++) {
        rig.update(poseAt(2, 3, 0));
      }
      expect(rig.chaseCamera.position.distanceTo(new Vector3(2, 8, -8))).toBeCloseTo(0);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('3 人称追従視点は isMoving=false で旋回に追従せず, resetChaseFollow で操作中・待機状態も初期化する', () => {
    const rig = new CameraRig({ chaseReturnDelayMs: 500 });
    rig.setView('chase');
    rig.update(poseAt(0, 3, 0, 0, false), 0);
    const beforePos = rig.chaseCamera.position.clone();

    rig.update(poseAt(0, 3, 0, Math.PI / 2, false), 16);
    expect(rig.chaseCamera.position.distanceTo(beforePos)).toBeCloseTo(0);

    // 操作中に resetChaseFollow しても即座に再配置され, 続く旋回追従へ移行できる.
    rig.beginChaseInteraction();
    rig.resetChaseFollow();
    rig.update(poseAt(0, 3, 0, Math.PI / 2, false), 32);
    expect(rig.chaseCamera.position.x).toBeCloseTo(-8);

    // 待機中に resetChaseFollow しても待機状態が残らず即座に追従する.
    rig.endChaseInteraction(1000);
    rig.resetChaseFollow();
    rig.update(poseAt(0, 3, 0, 0, true), 1100);
    const afterResetZ = rig.chaseCamera.position.z;
    rig.update(poseAt(0, 3, 0, Math.PI / 2, true), 1116);
    expect(rig.chaseCamera.position.z).toBeGreaterThan(afterResetZ);
  });

  it('ゼロ長や非単位クォータニオンを正規化し, map 視点中は 3 人称追従を更新しない', () => {
    const rig = new CameraRig();
    const initialChasePos = rig.chaseCamera.position.clone();
    // 非単位クォータニオン (ヨー +90 度を 2 倍スケール) でも正規化されて +X 方向を向く.
    const q = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2);
    rig.update(
      {
        position: { x: 2, y: 3, z: 4 },
        quaternion: { x: q.x * 2, y: q.y * 2, z: q.z * 2, w: q.w * 2 },
      },
      0,
    );
    expect(rig.droneCamera.position.x).toBeCloseTo(2 - 0.12);
    expect(rig.chaseCamera.position.distanceTo(initialChasePos)).toBe(0);

    rig.setView('navigation');
    rig.update(
      {
        position: { x: 1, y: 2, z: 3 },
        quaternion: { x: 0, y: 0, z: 0, w: 0 },
      },
      0,
    );
    expect(Number.isNaN(rig.navigationCamera.position.x)).toBe(false);
    expect(Number.isNaN(rig.droneCamera.position.z)).toBe(false);
  });

  it('3 人称追従視点は isMoving 省略時も通常走行として旋回へ追従し, resetMapCamera で初期位置へ戻る', () => {
    const rig = new CameraRig();
    rig.setView('chase');
    const q0 = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 0);
    const q90 = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2);
    rig.update({ position: { x: 0, y: 3, z: 0 }, quaternion: { x: q0.x, y: q0.y, z: q0.z, w: q0.w } }, 0);
    const initialZ = rig.chaseCamera.position.z;

    // isMoving を省略しても既定値 true として後方から回り込む.
    for (let step = 1; step <= 10; step++) {
      rig.update(
        {
          position: { x: step * 0.5, y: 3, z: 0 },
          quaternion: { x: q90.x, y: q90.y, z: q90.z, w: q90.w },
        },
        step * 16,
      );
    }
    expect(rig.chaseCamera.position.z).toBeGreaterThan(initialZ);
    expect(rig.chaseCamera.position.x).toBeLessThan(5);

    rig.mapCamera.position.set(12, 34, 56);
    rig.resetMapCamera();
    expect(rig.mapCamera.position.x).toBe(0);
    expect(rig.mapCamera.position.y).toBe(0);
    expect(rig.mapCamera.position.z).toBe(50);
  });
});
