import { PerspectiveCamera, Quaternion, Vector3 } from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TrackballControls } from 'three/examples/jsm/controls/TrackballControls.js';
import type { XgVec3 } from './types.ts';

// カメラ視点の種類.
export type CameraView = 'map' | 'drone' | 'navigation' | 'chase';

export type CameraVec3 = XgVec3;

export interface CameraQuat {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly w: number;
}

// 追従カメラへ渡す対象の姿勢. 実機・ログ再生・ダミーの別は問わない.
export interface CameraTargetPose {
  readonly position: CameraVec3;
  readonly quaternion: CameraQuat;
  readonly isMoving?: boolean;
}

export interface CameraRigOptions {
  readonly fov?: number;
  readonly near?: number;
  readonly far?: number;
  readonly navigationHeight?: number;
  readonly chaseReturnDelayMs?: number;
}

const DEFAULT_FOV = 60;
const DEFAULT_NEAR = 0.1;
const DEFAULT_FAR = 1000;
const DEFAULT_NAVIGATION_HEIGHT = 12;
const DEFAULT_CHASE_RETURN_DELAY_MS = 1500;
const CHASE_SLERP_ALPHA = 0.2;
const CHASE_RETURN_LERP_ALPHA = 0.15;
const CHASE_SNAP_EPSILON = 0.05;

// 4 視点 (map / drone / navigation / chase) のカメラと追従ステートを管理する.
export class CameraRig {
  readonly mapCamera: PerspectiveCamera;
  readonly droneCamera: PerspectiveCamera;
  readonly navigationCamera: PerspectiveCamera;
  readonly chaseCamera: PerspectiveCamera;

  private currentView: CameraView = 'map';
  private mapControls: TrackballControls | null = null;
  private chaseControls: OrbitControls | null = null;
  private mapControlsSuspended = false;

  private readonly navigationHeight: number;
  private readonly chaseReturnDelayMs: number;
  private readonly chaseTarget = new Vector3(0, 3, 0);
  private readonly previousChasePosition = new Vector3();
  private readonly previousChaseQuaternion = new Quaternion();
  private readonly chaseFollowQuaternion = new Quaternion();
  private chaseInitialized = false;
  private chaseUserInteracting = false;
  private chaseInteractionEndMs: number | null = null;

  // フレームごとの一時オブジェクト割り当てを抑える作業用バッファ.
  private readonly tmpPos = new Vector3();
  private readonly tmpQuat = new Quaternion();
  private readonly tmpForward = new Vector3();
  private readonly tmpOffset = new Vector3();
  private readonly tmpDesiredPos = new Vector3();
  private readonly tmpDesiredTarget = new Vector3();
  private readonly tmpDeltaPos = new Vector3();
  private readonly tmpDeltaQuat = new Quaternion();
  private readonly tmpInvQuat = new Quaternion();

  private readonly onChaseStart = () => {
    this.beginChaseInteraction();
  };

  private readonly onChaseEnd = () => {
    this.endChaseInteraction(performance.now());
  };

  constructor(options?: CameraRigOptions) {
    const fov = options?.fov ?? DEFAULT_FOV;
    const near = options?.near ?? DEFAULT_NEAR;
    const far = options?.far ?? DEFAULT_FAR;
    this.navigationHeight = options?.navigationHeight ?? DEFAULT_NAVIGATION_HEIGHT;
    this.chaseReturnDelayMs = options?.chaseReturnDelayMs ?? DEFAULT_CHASE_RETURN_DELAY_MS;

    this.mapCamera = new PerspectiveCamera(fov, 1, near, far);
    this.droneCamera = new PerspectiveCamera(fov, 1, near, far);
    this.navigationCamera = new PerspectiveCamera(fov, 1, near, far);
    this.chaseCamera = new PerspectiveCamera(fov, 1, near, far);

    this.resetMapCamera();
    this.chaseCamera.position.set(4, 6, 7);
    this.chaseCamera.lookAt(this.chaseTarget);
  }

  get view(): CameraView {
    return this.currentView;
  }

  get activeCamera(): PerspectiveCamera {
    switch (this.currentView) {
      case 'drone':
        return this.droneCamera;
      case 'navigation':
        return this.navigationCamera;
      case 'chase':
        return this.chaseCamera;
      case 'map':
        return this.mapCamera;
    }
  }

  get chaseLookTarget(): CameraVec3 {
    const target = this.chaseControls ? this.chaseControls.target : this.chaseTarget;
    return { x: target.x, y: target.y, z: target.z };
  }

  attachControls(domElement: HTMLElement): void {
    this.detachControls();

    const mapControls = new TrackballControls(this.mapCamera, domElement);
    const chaseControls = new OrbitControls(this.chaseCamera, domElement);
    chaseControls.enableDamping = true;
    chaseControls.dampingFactor = 0.08;
    chaseControls.target.copy(this.chaseTarget);
    chaseControls.addEventListener('start', this.onChaseStart);
    chaseControls.addEventListener('end', this.onChaseEnd);

    this.mapControls = mapControls;
    this.chaseControls = chaseControls;
    this.syncControlsEnabled();
  }

  detachControls(): void {
    if (this.mapControls) {
      this.mapControls.dispose();
      this.mapControls = null;
    }
    if (this.chaseControls) {
      this.chaseControls.removeEventListener('start', this.onChaseStart);
      this.chaseControls.removeEventListener('end', this.onChaseEnd);
      this.chaseTarget.copy(this.chaseControls.target);
      this.chaseControls.dispose();
      this.chaseControls = null;
    }
  }

  setView(view: CameraView): void {
    this.currentView = view;
    this.syncControlsEnabled();
  }

  // TransformControls ドラッグ中などにマップ操作を一時停止する.
  setMapControlsSuspended(suspended: boolean): void {
    this.mapControlsSuspended = suspended;
    this.syncControlsEnabled();
  }

  resetMapCamera(): void {
    // 旧 ThreeViewer 互換の初期マップ視点.
    this.mapCamera.position.set(0, 0, 50);
    this.mapCamera.up.set(0, 1, 0);
    this.mapCamera.lookAt(0, 0, 0);
    if (this.mapControls) {
      this.mapControls.target.set(0, 0, 0);
      this.mapControls.update();
    }
  }

  // 0x0 サイズ時は 0/0 アスペクト比を避けて何もしない.
  resize(width: number, height: number): void {
    if (width <= 0 || height <= 0) {
      return;
    }
    const aspect = width / height;
    for (const camera of [
      this.mapCamera,
      this.droneCamera,
      this.navigationCamera,
      this.chaseCamera,
    ]) {
      camera.aspect = aspect;
      camera.updateProjectionMatrix();
    }
    this.mapControls?.handleResize();
  }

  beginChaseInteraction(): void {
    this.chaseUserInteracting = true;
  }

  endChaseInteraction(nowMs: number): void {
    this.chaseUserInteracting = false;
    this.chaseInteractionEndMs = nowMs;
  }

  resetChaseFollow(): void {
    this.chaseInitialized = false;
    this.chaseUserInteracting = false;
    this.chaseInteractionEndMs = null;
  }

  // 対象の姿勢を各追従カメラへ反映し, 有効なコントロールを更新する.
  // nowMs は performance.now() / requestAnimationFrame と同じ時間軸 (ミリ秒) で渡す.
  update(pose: CameraTargetPose | null, nowMs: number = performance.now()): void {
    if (pose !== null) {
      this.tmpPos.set(pose.position.x, pose.position.y, pose.position.z);
      // three.js の Quaternion.normalize() はゼロ長を単位クォータニオン (0, 0, 0, 1) へ正規化する.
      this.tmpQuat
        .set(pose.quaternion.x, pose.quaternion.y, pose.quaternion.z, pose.quaternion.w)
        .normalize();

      this.updateDroneCamera(this.tmpPos, this.tmpQuat);
      this.updateNavigationCamera(this.tmpPos, this.tmpQuat);
      if (this.currentView === 'chase') {
        this.updateChaseCamera(this.tmpPos, this.tmpQuat, pose.isMoving ?? true, nowMs);
      }
    }

    if (this.currentView === 'chase') {
      this.chaseControls?.update();
    }
    if (this.currentView === 'map') {
      this.mapControls?.update();
    }
  }

  dispose(): void {
    this.detachControls();
    this.resetChaseFollow();
  }

  private syncControlsEnabled(): void {
    if (this.mapControls) {
      this.mapControls.enabled = this.currentView === 'map' && !this.mapControlsSuspended;
    }
    if (this.chaseControls) {
      this.chaseControls.enabled = this.currentView === 'chase';
    }
  }

  private updateDroneCamera(pos: Vector3, quat: Quaternion): void {
    // 旧 ThreeViewer 互換で対象の少し上・少し後ろ (-Z) に配置し, 進行方向 (+Z) を見る.
    this.tmpOffset.set(0, 0.08, -0.12).applyQuaternion(quat);
    this.droneCamera.position.copy(pos).add(this.tmpOffset);

    this.tmpForward.set(0, 0, 1).applyQuaternion(quat);
    this.tmpDesiredTarget.copy(pos).addScaledVector(this.tmpForward, 5);
    this.droneCamera.lookAt(this.tmpDesiredTarget);
  }

  private updateNavigationCamera(pos: Vector3, quat: Quaternion): void {
    this.tmpForward.set(0, 0, 1).applyQuaternion(quat);
    this.tmpForward.y = 0;
    if (this.tmpForward.lengthSq() > 0.0001) {
      this.tmpForward.normalize();
    } else {
      // 真上・真下を向いたときのフォールバック (旧 ThreeViewer 互換).
      this.tmpForward.set(0, 0, -1);
    }

    this.navigationCamera.position.set(pos.x, pos.y + this.navigationHeight, pos.z);
    this.navigationCamera.up.copy(this.tmpForward);
    this.navigationCamera.lookAt(pos);
  }

  private updateChaseCamera(
    pos: Vector3,
    quat: Quaternion,
    isMoving: boolean,
    nowMs: number,
  ): void {
    const targetVec = this.chaseControls ? this.chaseControls.target : this.chaseTarget;

    if (!this.chaseInitialized) {
      this.computeDesiredChase(pos, quat, this.tmpDesiredPos, this.tmpDesiredTarget);
      this.chaseCamera.position.copy(this.tmpDesiredPos);
      targetVec.copy(this.tmpDesiredTarget);
      this.chaseCamera.lookAt(targetVec);
      this.previousChasePosition.copy(pos);
      this.previousChaseQuaternion.copy(quat);
      this.chaseFollowQuaternion.copy(quat);
      this.chaseInitialized = true;
      return;
    }

    const isWaitingForReturn =
      this.chaseInteractionEndMs !== null &&
      nowMs - this.chaseInteractionEndMs < this.chaseReturnDelayMs;

    if (this.chaseUserInteracting || isWaitingForReturn) {
      this.tmpDeltaPos.copy(pos).sub(this.previousChasePosition);
      this.chaseCamera.position.add(this.tmpDeltaPos);
      targetVec.add(this.tmpDeltaPos);
      this.previousChasePosition.copy(pos);
      this.previousChaseQuaternion.copy(quat);
      this.chaseFollowQuaternion.copy(quat);
      return;
    }

    if (this.chaseInteractionEndMs !== null) {
      if (isMoving) {
        this.chaseFollowQuaternion.slerp(quat, CHASE_SLERP_ALPHA);
      }
      this.computeDesiredChase(
        pos,
        this.chaseFollowQuaternion,
        this.tmpDesiredPos,
        this.tmpDesiredTarget,
      );
      this.chaseCamera.position.lerp(this.tmpDesiredPos, CHASE_RETURN_LERP_ALPHA);
      targetVec.lerp(this.tmpDesiredTarget, CHASE_RETURN_LERP_ALPHA);

      if (
        this.chaseCamera.position.distanceTo(this.tmpDesiredPos) < CHASE_SNAP_EPSILON &&
        targetVec.distanceTo(this.tmpDesiredTarget) < CHASE_SNAP_EPSILON
      ) {
        this.chaseCamera.position.copy(this.tmpDesiredPos);
        targetVec.copy(this.tmpDesiredTarget);
        this.chaseInteractionEndMs = null;
      }

      this.chaseCamera.lookAt(targetVec);
      this.previousChasePosition.copy(pos);
      this.previousChaseQuaternion.copy(this.chaseFollowQuaternion);
      return;
    }

    if (isMoving) {
      this.chaseFollowQuaternion.slerp(quat, CHASE_SLERP_ALPHA);
    }
    this.tmpInvQuat.copy(this.previousChaseQuaternion).invert();
    this.tmpDeltaQuat.copy(this.chaseFollowQuaternion).multiply(this.tmpInvQuat);

    this.chaseCamera.position
      .sub(this.previousChasePosition)
      .applyQuaternion(this.tmpDeltaQuat)
      .add(pos);
    targetVec
      .sub(this.previousChasePosition)
      .applyQuaternion(this.tmpDeltaQuat)
      .add(pos);

    this.chaseCamera.lookAt(targetVec);
    this.previousChasePosition.copy(pos);
    this.previousChaseQuaternion.copy(this.chaseFollowQuaternion);
  }

  private computeDesiredChase(
    pos: Vector3,
    quat: Quaternion,
    outPos: Vector3,
    outTarget: Vector3,
  ): void {
    this.tmpForward.set(0, 0, 1).applyQuaternion(quat);
    outTarget.copy(pos).addScaledVector(this.tmpForward, 8);
    outTarget.y += 2;

    this.tmpOffset.set(0, 5, -8).applyQuaternion(quat);
    outPos.copy(pos).add(this.tmpOffset);
  }
}
