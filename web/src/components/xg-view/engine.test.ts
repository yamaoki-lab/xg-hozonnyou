import type { SplatEdit, SplatMeshOptions } from '@sparkjsdev/spark';
import { Color, GridHelper, Group, Object3D } from 'three';
import { describe, expect, it, vi } from 'vitest';
import type { ClipBoxSpec } from './clipping.ts';
import {
  XgViewEngine,
  type EngineRendererLike,
  type EngineSparkLike,
  type EngineThemeColors,
  type XgViewEngineCallbacks,
} from './engine.ts';
import type { AnimationFrameScheduler } from './lifecycle.ts';
import type { ManagedMapMesh } from './map-loader.ts';

class FakeSplatMesh extends Object3D implements ManagedMapMesh {
  readonly initialized: Promise<unknown>;
  edits: SplatEdit[] | null = null;
  readonly dispose = vi.fn();

  constructor(initialized: Promise<unknown> = Promise.resolve()) {
    super();
    this.initialized = initialized;
  }
}

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createHarness(options?: {
  readonly themeColors?: EngineThemeColors;
  readonly showGrid?: boolean;
  readonly createMesh?: (opts: SplatMeshOptions) => FakeSplatMesh;
}) {
  const listeners = new Map<string, Set<(event: Event) => void>>();
  const canvas = {
    addEventListener: vi.fn((type: string, fn: (event: Event) => void) => {
      const set = listeners.get(type) ?? new Set();
      set.add(fn);
      listeners.set(type, set);
    }),
    removeEventListener: vi.fn((type: string, fn: (event: Event) => void) => {
      listeners.get(type)?.delete(fn);
    }),
  } as unknown as HTMLCanvasElement;

  const emit = (type: string) => {
    const event = { preventDefault: vi.fn() } as unknown as Event;
    for (const fn of listeners.get(type) ?? []) fn(event);
    return event;
  };

  let nextId = 1;
  const pending = new Map<number, (nowMs: number) => void>();
  const scheduler: AnimationFrameScheduler = {
    request: vi.fn((cb: (nowMs: number) => void) => {
      const id = nextId++;
      pending.set(id, cb);
      return id;
    }),
    cancel: vi.fn((handle: number) => {
      pending.delete(handle);
    }),
  };
  const flush = (nowMs: number) => {
    const entries = [...pending.entries()];
    pending.clear();
    for (const [, cb] of entries) cb(nowMs);
  };

  const renderer: EngineRendererLike = {
    domElement: canvas,
    setPixelRatio: vi.fn(),
    setSize: vi.fn(),
    render: vi.fn(),
    dispose: vi.fn(),
    forceContextLoss: vi.fn(),
  };
  const spark = Object.assign(new Group(), { dispose: vi.fn() }) as EngineSparkLike;
  const meshes: FakeSplatMesh[] = [];
  const capturedOptions: SplatMeshOptions[] = [];
  const attachControls = vi.fn();
  const callbacks: XgViewEngineCallbacks = {
    onProgress: vi.fn(),
    onLoad: vi.fn(),
    onError: vi.fn(),
  };

  const engine = new XgViewEngine({
    canvas,
    callbacks,
    themeColors: options?.themeColors,
    showGrid: options?.showGrid,
    deps: {
      createRenderer: () => renderer,
      createSpark: () => spark,
      createMesh: (meshOpts) => {
        capturedOptions.push(meshOpts);
        const mesh = options?.createMesh ? options.createMesh(meshOpts) : new FakeSplatMesh();
        meshes.push(mesh);
        return mesh;
      },
      attachControls,
      scheduler,
    },
  });

  return {
    engine,
    listeners,
    emit,
    pending,
    flush,
    renderer,
    spark,
    meshes,
    capturedOptions,
    attachControls,
    callbacks,
  };
}

describe('XgViewEngine', () => {
  it('初期構築で Spark・壁・自機・グリッドをシーンへ追加し, 既定配色とオプションを反映する', () => {
    const h = createHarness();
    expect(h.attachControls).toHaveBeenCalledTimes(1);
    expect(h.engine.scene.children).toContain(h.spark);
    expect(h.engine.scene.children).toContain(h.engine.wallOverlay.group);
    expect(h.engine.scene.children).toContain(h.engine.flightLayer.group);
    expect((h.engine.scene.background as Color).getHex()).toBe(0x202020);
    const grids = h.engine.scene.children.filter((child) => child instanceof GridHelper);
    expect(grids).toHaveLength(1);
    expect(grids[0]?.visible).toBe(true);

    const custom = createHarness({
      themeColors: { background: '#112233', gridCenter: '#445566', gridLine: '#778899' },
      showGrid: false,
    });
    expect((custom.engine.scene.background as Color).getHex()).toBe(0x112233);
    const customGrid = custom.engine.scene.children.find((child) => child instanceof GridHelper);
    expect(customGrid?.visible).toBe(false);
  });

  it('接続・サイズ・可視状態・DPR でループと描画先カメラを制御し, 0x0 や非表示でもマップを保持する', async () => {
    const h = createHarness();
    const updateSpy = vi.spyOn(h.engine.cameraRig, 'update');

    await h.engine.loadMap({ src: '/room.rad', data: null, mapFormat: 'auto', mapTransform: null });
    expect(h.callbacks.onLoad).toHaveBeenCalledWith({ format: 'rad' });
    expect(h.engine.scene.children).toContain(h.meshes[0]);

    const pose = { position: { x: 1, y: 2, z: 3 }, quaternion: { x: 0, y: 0, z: 0, w: 1 } };
    h.engine.setFlightPose(pose);
    h.engine.setCameraView('drone');
    h.engine.setConnected(true);
    h.engine.setSize(800, 400, 3);
    expect(h.engine.isRunning).toBe(true);
    expect(h.renderer.setPixelRatio).toHaveBeenLastCalledWith(2);
    expect(h.renderer.setSize).toHaveBeenCalledWith(800, 400, false);
    expect(h.engine.cameraRig.mapCamera.aspect).toBeCloseTo(2);

    h.flush(100);
    expect(updateSpy).toHaveBeenCalledWith(pose, 100);
    expect(h.renderer.render).toHaveBeenCalledWith(h.engine.scene, h.engine.cameraRig.droneCamera);

    // 非有限 DPR は 1 に補正され, 高さ 0 や非有限サイズでは一時停止する.
    h.engine.setSize(640, 320, Number.NaN);
    expect(h.renderer.setPixelRatio).toHaveBeenLastCalledWith(1);
    h.engine.setSize(640, 0, 1);
    expect(h.engine.isRunning).toBe(false);
    expect(h.meshes[0]?.dispose).not.toHaveBeenCalled();

    h.engine.setSize(640, 480, 1);
    expect(h.engine.isRunning).toBe(true);
    h.engine.setVisible(false);
    expect(h.engine.isRunning).toBe(false);
    h.engine.setVisible(true);
    expect(h.engine.isRunning).toBe(true);

    h.engine.setDocumentHidden(true);
    expect(h.engine.isRunning).toBe(false);
  });

  it('マップ読み込み中に更新された mapTransform が読み込み完了後の新メッシュへ適用される', async () => {
    const deferred = createDeferred<void>();
    const h = createHarness({
      createMesh: () => new FakeSplatMesh(deferred.promise),
    });

    const loading = h.engine.loadMap({
      src: '/room.rad',
      data: null,
      mapFormat: 'auto',
      mapTransform: { position: { x: 1, y: 0, z: 0 } },
    });
    h.engine.updateMapTransform({ position: { x: 9, y: 2, z: -3 } });

    h.capturedOptions[0]?.onProgress?.({
      loaded: 25,
      total: 100,
      lengthComputable: true,
    } as ProgressEvent);
    expect(h.callbacks.onProgress).toHaveBeenCalledWith({ loaded: 25, total: 100, ratio: 0.25 });

    deferred.resolve();
    await loading;

    expect(h.meshes[0]?.position.x).toBe(9);
    expect(h.meshes[0]?.position.y).toBe(2);
    expect(h.meshes[0]?.position.z).toBe(-3);
  });

  it('クリップ・壁・飛行姿勢・視点切替・配色変更・カメラリセットを各モジュールへ連携する', async () => {
    const h = createHarness();

    // 読み込み前でも不正なクリップ指定は即座にエラーになる.
    expect(() =>
      h.engine.setClipBoxes([{ center: { x: 0, y: 0, z: 0 }, size: { x: 0, y: 1, z: 1 } }]),
    ).toThrow(RangeError);

    const boxes: ClipBoxSpec[] = [{ center: { x: 0, y: 8, z: 0 }, size: { x: 10, y: 2, z: 10 } }];
    h.engine.setClipBoxes(boxes);
    // 呼び出し元の配列変更に影響されない.
    boxes.length = 0;

    await h.engine.loadMap({ src: '/room.ply', data: null, mapFormat: 'auto', mapTransform: null });
    expect(h.meshes[0]?.edits).toHaveLength(1);

    // 読み込み済みマップへの setClipBoxes も即時反映される.
    h.engine.setClipBoxes([]);
    expect(h.meshes[0]?.edits).toBeNull();

    // 読み込みエラーは callbacks.onError へ伝播する.
    await h.engine.loadMap({ src: '/no-ext', data: null, mapFormat: 'auto', mapTransform: null });
    expect(h.callbacks.onError).toHaveBeenCalledWith(
      expect.objectContaining({ phase: 'load', code: 'unknown-format' }),
    );

    h.engine.setWalls([{ center: { x: 0, y: 2, z: 0 }, size: { x: 1, y: 4, z: 1 } }]);
    expect(h.engine.wallOverlay.meshes).toHaveLength(1);

    h.engine.setFlightPose({ position: { x: 1, y: 2, z: 3 }, quaternion: { x: 0, y: 0, z: 0, w: 1 } });
    h.engine.setCameraView('map');
    expect(h.engine.flightLayer.markerGroup.visible).toBe(true);
    h.engine.setCameraView('navigation');
    expect(h.engine.flightLayer.markerGroup.visible).toBe(true);
    h.engine.setCameraView('drone');
    expect(h.engine.flightLayer.markerGroup.visible).toBe(false);
    h.engine.setCameraView('chase');
    expect(h.engine.flightLayer.markerGroup.visible).toBe(true);

    h.engine.setFlightTrail([{ x: 0, y: 0, z: 0 }, { x: 1, y: 2, z: 3 }]);
    expect(h.engine.flightLayer.trail).not.toBeNull();

    const oldGrid = h.engine.scene.children.find((child) => child instanceof GridHelper);
    const oldGeoDispose = vi.spyOn(oldGrid!.geometry, 'dispose');
    h.engine.applyTheme({ background: '#ffffff', gridCenter: '#333333', gridLine: '#999999' });
    expect((h.engine.scene.background as Color).getHex()).toBe(0xffffff);
    expect(oldGeoDispose).toHaveBeenCalledTimes(1);
    const gridsAfter = h.engine.scene.children.filter((child) => child instanceof GridHelper);
    expect(gridsAfter).toHaveLength(1);

    h.engine.setShowGrid(false);
    expect(gridsAfter[0]?.visible).toBe(false);

    const resetChaseSpy = vi.spyOn(h.engine.cameraRig, 'resetChaseFollow');
    h.engine.cameraRig.mapCamera.position.set(1, 2, 3);
    h.engine.resetCamera();
    expect(h.engine.cameraRig.mapCamera.position.z).toBe(50);
    expect(resetChaseSpy).toHaveBeenCalledTimes(1);
  });

  it('webglcontextlost で xg-error を通知して一時停止し, 復帰で再開する', () => {
    const h = createHarness();
    h.engine.setConnected(true);
    h.engine.setSize(640, 480, 1);
    expect(h.engine.isRunning).toBe(true);

    const lostEvent = h.emit('webglcontextlost');
    expect(lostEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(h.engine.isRunning).toBe(false);
    expect(h.callbacks.onError).toHaveBeenCalledWith(
      expect.objectContaining({ phase: 'webgl', code: 'webgl-context-lost' }),
    );

    h.emit('webglcontextrestored');
    expect(h.engine.isRunning).toBe(true);
  });

  it('dispose で全サブモジュール・WebGL コンテキストを解放し, 破棄後の操作を無視する', async () => {
    const h = createHarness();
    await h.engine.loadMap({ src: '/room.rad', data: null, mapFormat: 'auto', mapTransform: null });
    h.engine.setConnected(true);
    h.engine.setSize(640, 480, 1);

    const wallDispose = vi.spyOn(h.engine.wallOverlay, 'dispose');
    const flightDispose = vi.spyOn(h.engine.flightLayer, 'dispose');
    const cameraDispose = vi.spyOn(h.engine.cameraRig, 'dispose');

    h.engine.dispose();
    h.engine.dispose();

    expect(h.engine.isDisposed).toBe(true);
    expect(h.engine.isRunning).toBe(false);
    expect(h.pending.size).toBe(0);
    expect(h.listeners.get('webglcontextlost')?.size ?? 0).toBe(0);
    expect(h.listeners.get('webglcontextrestored')?.size ?? 0).toBe(0);
    expect(h.meshes[0]?.dispose).toHaveBeenCalledTimes(1);
    expect(wallDispose).toHaveBeenCalledTimes(1);
    expect(flightDispose).toHaveBeenCalledTimes(1);
    expect(cameraDispose).toHaveBeenCalledTimes(1);
    expect(h.engine.scene.children).not.toContain(h.spark);
    expect(h.engine.scene.children.filter((c) => c instanceof GridHelper)).toHaveLength(0);
    expect(h.spark.dispose).toHaveBeenCalledTimes(1);
    expect(h.renderer.dispose).toHaveBeenCalledTimes(1);
    expect(h.renderer.forceContextLoss).toHaveBeenCalledTimes(1);

    // 破棄後の呼び出しは無視される.
    h.engine.setConnected(true);
    h.engine.setVisible(true);
    h.engine.setDocumentHidden(false);
    h.engine.setSize(800, 600, 1);
    await h.engine.loadMap({ src: '/after.rad', data: null, mapFormat: 'auto', mapTransform: null });
    expect(h.engine.isRunning).toBe(false);
    expect(h.meshes).toHaveLength(1);
  });
});
