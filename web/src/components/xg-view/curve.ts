import { CatmullRomCurve3, Vector3 } from 'three';

// 経路の制御点および分割済み通過点を表す 3 次元座標.
export interface RoutePoint3D {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

// Catmull-Rom 曲線のパラメータ化方式.
export type RouteCurveType = 'centripetal' | 'chordal' | 'catmullrom';

// 曲線補間のオプション.
export interface RouteCurveOptions {
  readonly divisions?: number;
  readonly curveType?: RouteCurveType;
  readonly tension?: number;
  readonly closed?: boolean;
}

// 曲線上の任意位置における座標と進行方向の単位ベクトル.
export interface RouteEvaluation {
  readonly position: RoutePoint3D;
  readonly direction: RoutePoint3D;
}

export const DEFAULT_ROUTE_CURVE_OPTIONS: Required<RouteCurveOptions> = {
  divisions: 50,
  curveType: 'catmullrom',
  tension: 0.5,
  closed: false,
};

function assertFinitePoint(point: RoutePoint3D, label: string): void {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y) || !Number.isFinite(point.z)) {
    throw new RangeError(`${label} に有限でない数値が含まれています.`);
  }
}

function resolveCurveOptions(options?: RouteCurveOptions): Required<RouteCurveOptions> {
  const divisions = options?.divisions ?? DEFAULT_ROUTE_CURVE_OPTIONS.divisions;
  if (!Number.isInteger(divisions) || divisions < 1) {
    throw new RangeError('divisions は 1 以上の整数で指定してください.');
  }
  const tension = options?.tension ?? DEFAULT_ROUTE_CURVE_OPTIONS.tension;
  if (!Number.isFinite(tension)) {
    throw new RangeError('tension は有限の数値で指定してください.');
  }
  return {
    divisions,
    curveType: options?.curveType ?? DEFAULT_ROUTE_CURVE_OPTIONS.curveType,
    tension,
    closed: options?.closed ?? DEFAULT_ROUTE_CURVE_OPTIONS.closed,
  };
}

// 制御点列から Three.js の CatmullRomCurve3 を生成する. 制御点が 2 点未満のときは null を返す.
export function createRouteCurve(
  anchors: readonly RoutePoint3D[],
  options?: RouteCurveOptions,
): CatmullRomCurve3 | null {
  const resolved = resolveCurveOptions(options);
  if (anchors.length < 2) {
    return null;
  }
  const vectors = anchors.map((point, index) => {
    assertFinitePoint(point, `anchors[${index}]`);
    return new Vector3(point.x, point.y, point.z);
  });
  return new CatmullRomCurve3(vectors, resolved.closed, resolved.curveType, resolved.tension);
}

// 制御点列を曲線補間し, 描画と保存用 waypoints の双方で共有する点列を返す.
export function sampleRouteWaypoints(
  anchors: readonly RoutePoint3D[],
  options?: RouteCurveOptions,
): RoutePoint3D[] {
  const resolved = resolveCurveOptions(options);
  const curve = createRouteCurve(anchors, resolved);
  if (curve === null) {
    return [];
  }
  return curve.getPoints(resolved.divisions).map((point) => ({
    x: point.x,
    y: point.y,
    z: point.z,
  }));
}

// 曲線の弧長に沿った進捗 (0..1) における位置と進行方向を返す.
export function evaluateRoutePoint(
  anchors: readonly RoutePoint3D[],
  progress: number,
  options?: RouteCurveOptions,
): RouteEvaluation | null {
  if (!Number.isFinite(progress)) {
    throw new RangeError('progress は有限の数値で指定してください.');
  }
  const curve = createRouteCurve(anchors, options);
  if (curve === null) {
    return null;
  }

  const u = Math.min(1, Math.max(0, progress));
  const length = curve.getLength();
  if (length === 0) {
    const first = anchors[0]!;
    return {
      position: { x: first.x, y: first.y, z: first.z },
      direction: { x: 0, y: 0, z: -1 },
    };
  }

  const pos = curve.getPointAt(u);
  const tangent = curve.getTangentAt(u);
  // 曲線全体に長さがあっても一部だけ同一点が続く区間では getTangentAt がゼロベクトルを返すため補う.
  if (tangent.lengthSq() === 0) {
    tangent.set(0, 0, -1);
  }
  return {
    position: { x: pos.x, y: pos.y, z: pos.z },
    direction: { x: tangent.x, y: tangent.y, z: tangent.z },
  };
}

// クリック位置などに最も近い線分区間を探し, 新しい制御点を挿入すべきインデックスを返す.
// closed: true のときは末尾 -> 先頭の閉じる区間も探索し, 最近接なら末尾インデックスを返す.
export function findAnchorInsertIndex(
  anchors: readonly RoutePoint3D[],
  target: RoutePoint3D,
  options?: { readonly closed?: boolean },
): number {
  assertFinitePoint(target, 'target');
  if (anchors.length < 2) {
    return anchors.length;
  }

  anchors.forEach((point, index) => {
    assertFinitePoint(point, `anchors[${index}]`);
  });

  const segmentCount = options?.closed ? anchors.length : anchors.length - 1;
  let insertIndex = anchors.length;
  let minDistanceSq = Number.POSITIVE_INFINITY;

  for (let i = 0; i < segmentCount; i++) {
    const a = anchors[i]!;
    const b = anchors[(i + 1) % anchors.length]!;

    const abx = b.x - a.x;
    const aby = b.y - a.y;
    const abz = b.z - a.z;
    const abLengthSq = abx * abx + aby * aby + abz * abz;
    // 同一点が連続する長さ 0 の区間は 0/0 を避けてスキップする.
    if (abLengthSq === 0) {
      continue;
    }

    const apx = target.x - a.x;
    const apy = target.y - a.y;
    const apz = target.z - a.z;
    const rawT = (apx * abx + apy * aby + apz * abz) / abLengthSq;
    const t = Math.min(1, Math.max(0, rawT));

    const cx = a.x + abx * t;
    const cy = a.y + aby * t;
    const cz = a.z + abz * t;
    const dx = target.x - cx;
    const dy = target.y - cy;
    const dz = target.z - cz;
    const distanceSq = dx * dx + dy * dy + dz * dz;

    if (distanceSq < minDistanceSq) {
      minDistanceSq = distanceSq;
      insertIndex = i + 1;
    }
  }

  return insertIndex;
}
