import {
  BoxGeometry,
  BufferGeometry,
  Group,
  Line,
  LineBasicMaterial,
  Mesh,
  MeshBasicMaterial,
  Vector3,
} from 'three';

export interface FlightVec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface FlightQuat {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly w: number;
}

// 外部から渡されるドローンの位置と姿勢. 実機・ログ再生・ダミーの区別は持たない.
export interface FlightPose {
  readonly position: FlightVec3;
  readonly quaternion: FlightQuat;
}

export interface FlightLayerOptions {
  readonly bodyColor?: number | string;
  readonly noseColor?: number | string;
  readonly trailColor?: number | string;
}

const DEFAULT_BODY_COLOR = 0x0088ff;
const DEFAULT_NOSE_COLOR = 0xff2222;
const DEFAULT_TRAIL_COLOR = 0x38bdf8;

function assertFiniteVec3(vec: FlightVec3, label: string): void {
  if (!Number.isFinite(vec.x) || !Number.isFinite(vec.y) || !Number.isFinite(vec.z)) {
    throw new RangeError(`${label} に有限でない数値が含まれています.`);
  }
}

function assertFiniteQuat(quat: FlightQuat, label: string): void {
  if (
    !Number.isFinite(quat.x) ||
    !Number.isFinite(quat.y) ||
    !Number.isFinite(quat.z) ||
    !Number.isFinite(quat.w)
  ) {
    throw new RangeError(`${label} に有限でない数値が含まれています.`);
  }
}

// ドローンの現在姿勢マーカーと飛行軌跡ラインを描画・解放する独立レイヤ.
// 再生タイマや物理計算は持たず, 渡されたデータを淡々と描画する.
export class FlightLayer {
  readonly group = new Group();
  readonly markerGroup = new Group();

  private readonly bodyMesh: Mesh<BoxGeometry, MeshBasicMaterial>;
  private readonly noseMesh: Mesh<BoxGeometry, MeshBasicMaterial>;
  private readonly trailColor: number | string;
  private trailLine: Line<BufferGeometry, LineBasicMaterial> | null = null;
  private hasPose = false;
  private markerSuppressed = false;

  constructor(options?: FlightLayerOptions) {
    this.trailColor = options?.trailColor ?? DEFAULT_TRAIL_COLOR;

    this.bodyMesh = new Mesh(
      new BoxGeometry(0.4, 0.12, 0.4),
      new MeshBasicMaterial({ color: options?.bodyColor ?? DEFAULT_BODY_COLOR }),
    );
    this.noseMesh = new Mesh(
      new BoxGeometry(0.12, 0.08, 0.18),
      new MeshBasicMaterial({ color: options?.noseColor ?? DEFAULT_NOSE_COLOR }),
    );
    // 前方 (+Z) を示す目印を機体前方へ配置する.
    this.noseMesh.position.set(0, 0, 0.25);

    this.markerGroup.add(this.bodyMesh);
    this.markerGroup.add(this.noseMesh);
    this.markerGroup.visible = false;
    this.group.add(this.markerGroup);
  }

  get trail(): Line<BufferGeometry, LineBasicMaterial> | null {
    return this.trailLine;
  }

  setPose(pose: FlightPose | null): void {
    if (pose === null) {
      this.hasPose = false;
      this.syncMarkerVisibility();
      return;
    }
    assertFiniteVec3(pose.position, 'pose.position');
    assertFiniteQuat(pose.quaternion, 'pose.quaternion');

    this.markerGroup.position.set(pose.position.x, pose.position.y, pose.position.z);
    this.markerGroup.quaternion.set(
      pose.quaternion.x,
      pose.quaternion.y,
      pose.quaternion.z,
      pose.quaternion.w,
    );
    if (this.markerGroup.quaternion.lengthSq() > 0) {
      this.markerGroup.quaternion.normalize();
    } else {
      this.markerGroup.quaternion.identity();
    }
    this.hasPose = true;
    this.syncMarkerVisibility();
  }

  // ドローン視点 (FPV) など, 機体マーカー自身を隠したいときに一時抑止する.
  setMarkerSuppressed(suppressed: boolean): void {
    this.markerSuppressed = suppressed;
    this.syncMarkerVisibility();
  }

  setTrail(points: readonly FlightVec3[]): void {
    const vectors: Vector3[] = [];
    points.forEach((point, index) => {
      assertFiniteVec3(point, `points[${index}]`);
      vectors.push(new Vector3(point.x, point.y, point.z));
    });

    this.clearTrail();
    if (vectors.length < 2) {
      return;
    }

    const geometry = new BufferGeometry().setFromPoints(vectors);
    const material = new LineBasicMaterial({ color: this.trailColor });
    this.trailLine = new Line(geometry, material);
    this.group.add(this.trailLine);
  }

  clearTrail(): void {
    if (!this.trailLine) {
      return;
    }
    this.group.remove(this.trailLine);
    this.trailLine.geometry.dispose();
    this.trailLine.material.dispose();
    this.trailLine = null;
  }

  dispose(): void {
    this.clearTrail();
    this.bodyMesh.geometry.dispose();
    this.bodyMesh.material.dispose();
    this.noseMesh.geometry.dispose();
    this.noseMesh.material.dispose();
    this.markerGroup.clear();
    this.group.clear();
    this.group.removeFromParent();
  }

  private syncMarkerVisibility(): void {
    this.markerGroup.visible = this.hasPose && !this.markerSuppressed;
  }
}
