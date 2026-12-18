import { Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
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

  it('resize で 4 台すべてのカメラのアスペクト比を更新し, 0x0 は無視する', () => {
    const rig = new CameraRig();
    rig.resize(800, 400);
    expect(rig.mapCamera.aspect).toBeCloseTo(2);
    expect(rig.droneCamera.aspect).toBeCloseTo(2);
    expect(rig.navigationCamera.aspect).toBeCloseTo(2);
    expect(rig.chaseCamera.aspect).toBeCloseTo(2);

    rig.resize(0, 0);
    rig.resize(800, 0);
    expect(rig.mapCamera.aspect).toBeCloseTo(2);
    expect(Number.isNaN(rig.droneCamera.aspect)).toBe(false);
  });

  it('ドローン視点とナビ視点が対象の姿勢へ追従する', () => {
    const rig = new CameraRig({ navigationHeight: 15 });
    const pose = poseAt(2, 3, 4, Math.PI / 2);
    rig.update(pose, 100);

    // ヨー +90 度で +Z は +X 方向へ向く.
    expect(rig.droneCamera.position.x).toBeCloseTo(2 - 0.12);
    expect(rig.droneCamera.position.y).toBeCloseTo(3 + 0.08);
    expect(rig.droneCamera.position.z).toBeCloseTo(4);

    // ナビ視点は真上に配置され, up ベクトルが水平進行方向 (+X) を向く.
    expect(rig.navigationCamera.position.x).toBeCloseTo(2);
    expect(rig.navigationCamera.position.y).toBeCloseTo(18);
    expect(rig.navigationCamera.position.z).toBeCloseTo(4);
    expect(rig.navigationCamera.up.x).toBeCloseTo(1);
    expect(rig.navigationCamera.up.y).toBeCloseTo(0);
    expect(rig.navigationCamera.up.z).toBeCloseTo(0);
  });

  it('3 人称追従視点は初回配置後, 操作中の平行移動と待機後の自動復帰を行う', () => {
    const rig = new CameraRig({ chaseReturnDelayMs: 1500 });
    rig.setView('chase');

    // 初回配置: 位置 (0, 3, 0), +Z 向き → カメラ (0, 8, -8), 注視点 (0, 5, 8).
    rig.update(poseAt(0, 3, 0), 0);
    expect(rig.chaseCamera.position.x).toBeCloseTo(0);
    expect(rig.chaseCamera.position.y).toBeCloseTo(8);
    expect(rig.chaseCamera.position.z).toBeCloseTo(-8);
    expect(rig.chaseLookTarget.z).toBeCloseTo(8);

    // ユーザ操作でカメラを横へずらした後, 操作終了から 1.5 秒以内は角度を保って平行移動する.
    rig.beginChaseInteraction();
    rig.chaseCamera.position.set(10, 8, 0);
    rig.endChaseInteraction(1000);

    rig.update(poseAt(2, 3, 0), 2000);
    expect(rig.chaseCamera.position.x).toBeCloseTo(12);

    // 1.5 秒経過後は規定の後方位置 (2, 8, -8) へ向かって滑らかに復帰し, 最後にぴったり収束する.
    const distBefore = rig.chaseCamera.position.distanceTo(new Vector3(2, 8, -8));
    for (let step = 0; step < 40; step++) {
      rig.update(poseAt(2, 3, 0), 2600 + step * 16);
    }
    const distAfter = rig.chaseCamera.position.distanceTo(new Vector3(2, 8, -8));
    expect(distAfter).toBeLessThan(distBefore);
    expect(distAfter).toBeCloseTo(0);
  });

  it('ゼロ長クォータニオンでも NaN を出さずに追従を更新する', () => {
    const rig = new CameraRig();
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

  it('3 人称追従視点は通常走行中に対象の旋回へ滑らかに追従し, resetMapCamera で初期位置へ戻る', () => {
    const rig = new CameraRig();
    rig.setView('chase');
    rig.update(poseAt(0, 3, 0, 0), 0);
    const initialZ = rig.chaseCamera.position.z;

    // 対象が +90 度旋回しながら前進すると, カメラも後方から回り込む.
    for (let step = 1; step <= 10; step++) {
      rig.update(poseAt(step * 0.5, 3, 0, Math.PI / 2, true), step * 16);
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
