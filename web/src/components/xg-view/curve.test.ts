import { describe, expect, it } from 'vitest';
import {
  createRouteCurve,
  DEFAULT_ROUTE_CURVE_OPTIONS,
  evaluateRoutePoint,
  findAnchorInsertIndex,
  sampleRouteWaypoints,
  type RoutePoint3D,
} from './curve.ts';

const LINEAR_ANCHORS: readonly RoutePoint3D[] = [
  { x: 0, y: 0, z: 0 },
  { x: 10, y: 0, z: 0 },
];

const CURVED_ANCHORS: readonly RoutePoint3D[] = [
  { x: 2, y: 3, z: 0 },
  { x: 1, y: 2, z: 2 },
  { x: 0, y: 3, z: 0 },
  { x: -1, y: 4, z: -2 },
  { x: -2, y: 3, z: -1 },
];

describe('createRouteCurve', () => {
  it('制御点が 2 点未満のときは null を返す', () => {
    expect(createRouteCurve([])).toBeNull();
    expect(createRouteCurve([{ x: 1, y: 2, z: 3 }])).toBeNull();
  });

  it('非有限の座標や不正なオプションで RangeError を投げ, curveType / tension を反映する', () => {
    expect(() =>
      createRouteCurve([
        { x: Number.NaN, y: 0, z: 0 },
        { x: 1, y: 0, z: 0 },
      ]),
    ).toThrow(RangeError);
    expect(() =>
      createRouteCurve([
        { x: 0, y: Number.POSITIVE_INFINITY, z: 0 },
        { x: 1, y: 0, z: 0 },
      ]),
    ).toThrow(RangeError);
    expect(() =>
      createRouteCurve([
        { x: 0, y: 0, z: Number.NaN },
        { x: 1, y: 0, z: 0 },
      ]),
    ).toThrow(RangeError);
    expect(() => createRouteCurve(LINEAR_ANCHORS, { divisions: 0 })).toThrow(RangeError);
    expect(() => createRouteCurve(LINEAR_ANCHORS, { divisions: 1.5 })).toThrow(RangeError);
    expect(() => createRouteCurve(LINEAR_ANCHORS, { tension: Number.POSITIVE_INFINITY })).toThrow(
      RangeError,
    );

    const curve = createRouteCurve(CURVED_ANCHORS, { curveType: 'centripetal', tension: 0.25 });
    expect(curve?.curveType).toBe('centripetal');
    expect(curve?.tension).toBe(0.25);
  });
});

describe('sampleRouteWaypoints', () => {
  it('制御点が 2 点未満のときは空配列を返す', () => {
    expect(sampleRouteWaypoints([])).toEqual([]);
    expect(sampleRouteWaypoints([{ x: 0, y: 1, z: 2 }])).toEqual([]);
  });

  it('既定の分割数 (50) で始点から終点まで補間した点列を返す', () => {
    const waypoints = sampleRouteWaypoints(CURVED_ANCHORS);
    expect(DEFAULT_ROUTE_CURVE_OPTIONS.divisions).toBe(50);
    expect(waypoints).toHaveLength(51);
    expect(waypoints[0]).toEqual(CURVED_ANCHORS[0]);
    expect(waypoints[waypoints.length - 1]).toEqual(CURVED_ANCHORS[CURVED_ANCHORS.length - 1]);
  });

  it('直線上の 2 点では指定分割数で等間隔に補間される', () => {
    const waypoints = sampleRouteWaypoints(LINEAR_ANCHORS, { divisions: 4 });
    expect(waypoints).toHaveLength(5);
    expect(waypoints[2]?.x).toBeCloseTo(5);
    expect(waypoints[2]?.y).toBeCloseTo(0);
    expect(waypoints[2]?.z).toBeCloseTo(0);
  });

  it('閉曲線オプションでは終点が始点に戻る', () => {
    const loop: readonly RoutePoint3D[] = [
      { x: 0, y: 0, z: 0 },
      { x: 2, y: 0, z: 0 },
      { x: 2, y: 0, z: 2 },
      { x: 0, y: 0, z: 2 },
    ];
    const waypoints = sampleRouteWaypoints(loop, { divisions: 20, closed: true });
    expect(waypoints[0]?.x).toBeCloseTo(waypoints[waypoints.length - 1]!.x);
    expect(waypoints[0]?.z).toBeCloseTo(waypoints[waypoints.length - 1]!.z);
  });
});

describe('evaluateRoutePoint', () => {
  it('制御点が 2 点未満のときは null を返す', () => {
    expect(evaluateRoutePoint([], 0.5)).toBeNull();
    expect(evaluateRoutePoint([{ x: 0, y: 0, z: 0 }], 0.5)).toBeNull();
  });

  it('直線経路で進捗に応じた位置と単位進行方向を返す', () => {
    const mid = evaluateRoutePoint(LINEAR_ANCHORS, 0.5)!;
    expect(mid.position.x).toBeCloseTo(5);
    expect(mid.position.y).toBeCloseTo(0);
    expect(mid.position.z).toBeCloseTo(0);
    expect(mid.direction.x).toBeCloseTo(1);
    expect(mid.direction.y).toBeCloseTo(0);
    expect(mid.direction.z).toBeCloseTo(0);
  });

  it('曲がった経路でも弧長に沿った位置と単位進行方向を返す', () => {
    const curve = createRouteCurve(CURVED_ANCHORS)!;
    const expectedAt = curve.getPointAt(0.5);
    const paramAt = curve.getPoint(0.5);
    const expectedTangent = curve.getTangentAt(0.5);
    const paramTangent = curve.getTangent(0.5);
    expect(expectedAt.distanceTo(paramAt)).toBeGreaterThan(0.1);
    expect(expectedTangent.distanceTo(paramTangent)).toBeGreaterThan(0.01);

    const mid = evaluateRoutePoint(CURVED_ANCHORS, 0.5)!;
    expect(mid.position.x).toBeCloseTo(expectedAt.x);
    expect(mid.position.y).toBeCloseTo(expectedAt.y);
    expect(mid.position.z).toBeCloseTo(expectedAt.z);
    expect(mid.direction.x).toBeCloseTo(expectedTangent.x);
    expect(mid.direction.y).toBeCloseTo(expectedTangent.y);
    expect(mid.direction.z).toBeCloseTo(expectedTangent.z);
    const dirLen = Math.hypot(mid.direction.x, mid.direction.y, mid.direction.z);
    expect(dirLen).toBeCloseTo(1);
  });

  it('範囲外の進捗は 0..1 にクランプし, 非有限値はエラーにする', () => {
    const below = evaluateRoutePoint(LINEAR_ANCHORS, -0.5);
    const above = evaluateRoutePoint(LINEAR_ANCHORS, 1.5);
    expect(below?.position.x).toBeCloseTo(0);
    expect(above?.position.x).toBeCloseTo(10);
    expect(() => evaluateRoutePoint(LINEAR_ANCHORS, Number.NaN)).toThrow(RangeError);
  });

  it('全制御点が同一座標または一部に長さ 0 区間を含む縮退経路でも単位進行方向を返す', () => {
    const collapsed = evaluateRoutePoint(
      [
        { x: 1, y: 2, z: 3 },
        { x: 1, y: 2, z: 3 },
      ],
      0.5,
    );
    expect(collapsed).toEqual({
      position: { x: 1, y: 2, z: 3 },
      direction: { x: 0, y: 0, z: -1 },
    });

    const a: RoutePoint3D = { x: 0, y: 0, z: 0 };
    const b: RoutePoint3D = { x: 4, y: 0, z: 0 };
    expect(evaluateRoutePoint([a, a, a, b], 0)?.direction).toEqual({ x: 0, y: 0, z: -1 });
    expect(evaluateRoutePoint([a, b, b, b], 1)?.direction).toEqual({ x: 0, y: 0, z: -1 });
    expect(
      evaluateRoutePoint([a, a, a, b], 0, { curveType: 'centripetal' })?.direction,
    ).toEqual({ x: 0, y: 0, z: -1 });
  });
});

describe('findAnchorInsertIndex', () => {
  it('最も近い区間の挿入インデックスを返し, 閉曲線では閉じる辺も考慮する', () => {
    const anchors: readonly RoutePoint3D[] = [
      { x: 0, y: 0, z: 0 },
      { x: 4, y: 0, z: 0 },
      { x: 4, y: 0, z: 4 },
      { x: 0, y: 0, z: 4 },
    ];
    expect(findAnchorInsertIndex(anchors, { x: 2, y: 0.1, z: 0 })).toBe(1);
    expect(findAnchorInsertIndex(anchors, { x: 4, y: 0, z: 2.5 })).toBe(2);
    expect(findAnchorInsertIndex(anchors, { x: 1, y: 0, z: 3.9 })).toBe(3);

    // 閉じる辺 (0,0,4) -> (0,0,0) の中点は閉曲線指定のとき末尾インデックス 4 を返す.
    expect(findAnchorInsertIndex(anchors, { x: 0, y: 0, z: 2 }, { closed: true })).toBe(4);
    expect(findAnchorInsertIndex(anchors, { x: 0, y: 0, z: 2 }, { closed: false })).toBe(1);

    // 頂点上 (等距離) では先の区間が優先され, 区間外では端点クランプされた最近接区間が選ばれる.
    expect(findAnchorInsertIndex(anchors, { x: 4, y: 0, z: 0 })).toBe(1);
    expect(findAnchorInsertIndex(anchors, { x: -5, y: 0, z: 0 })).toBe(1);
    expect(findAnchorInsertIndex(anchors, { x: -5, y: 0, z: 4 })).toBe(3);
  });

  it('制御点が 2 点未満または全区間が長さ 0 のときは末尾インデックスを返す', () => {
    expect(findAnchorInsertIndex([], { x: 0, y: 0, z: 0 })).toBe(0);
    expect(findAnchorInsertIndex([{ x: 0, y: 0, z: 0 }], { x: 1, y: 0, z: 0 })).toBe(1);
    expect(
      findAnchorInsertIndex(
        [
          { x: 1, y: 1, z: 1 },
          { x: 1, y: 1, z: 1 },
        ],
        { x: 2, y: 2, z: 2 },
      ),
    ).toBe(2);
  });

  it('非有限の座標を渡した場合は RangeError を投げる', () => {
    expect(() => findAnchorInsertIndex(LINEAR_ANCHORS, { x: Number.NaN, y: 0, z: 0 })).toThrow(
      RangeError,
    );
    expect(() =>
      findAnchorInsertIndex(
        [
          { x: 0, y: 0, z: 0 },
          { x: 1, y: Number.NaN, z: 0 },
        ],
        { x: 0, y: 0, z: 0 },
      ),
    ).toThrow(RangeError);
  });
});
