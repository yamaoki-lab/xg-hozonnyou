import type { SplatEdit } from '@sparkjsdev/spark';
import { Color, Group, Object3D } from 'three';
import { describe, expect, it, vi } from 'vitest';
import {
  XgViewEngine,
  type EngineRendererLike,
  type EngineSparkLike,
  type XgViewEngineCallbacks,
} from './engine.ts';
import type { AnimationFrameScheduler } from './lifecycle.ts';
import type { ManagedMapMesh } from './map-loader.ts';

class FakeSplatMesh extends Object3D implements ManagedMapMesh {
  readonly initialized = Promise.resolve();
  edits: SplatEdit[] | null = null;
  readonly dispose = vi.fn();
}

function createHarness() {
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
  };
  const spark = Object.assign(new Group(), { dispose: vi.fn() }) as EngineSparkLike;
  const meshes: FakeSplatMesh[] = [];
  const attachControls = vi.fn();
  const callbacks: XgViewEngineCallbacks = {
    onProgress: vi.fn(),
    onLoad: vi.fn(),
    onError: vi.fn(),
  };

  const engine = new XgViewEngine({
    canvas,
    callbacks,
    deps: {
      createRenderer: () => renderer,
      createSpark: () => spark,
      createMesh: () => {
        const mesh = new FakeSplatMesh();
        meshes.push(mesh);
        return mesh;
      },
      attachControls,
      scheduler,
    },
  });

  return { engine, listeners, emit, pending, flush, renderer, spark, meshes, attachControls, callbacks };
}

describe('XgViewEngine', () => {
  it('接続・サイズ設定で描画ループを開始し, 0x0 や非表示で一時停止しつつマップを保持する', async () => {
    const h = createHarness();
    expect(h.attachControls).toHaveBeenCalledTimes(1);

    await h.engine.loadMap({ src: '/room.rad', data: null, mapFormat: 'auto', mapTransform: null });
    expect(h.callbacks.onLoad).toHaveBeenCalledWith({ format: 'rad' });
    expect(h.engine.scene.children.includes(h.meshes[0]!)).toBe(true);

    h.engine.setConnected(true);
    h.engine.setSize(800, 400, 2);
    expect(h.engine.isRunning).toBe(true);
    expect(h.renderer.setSize).toHaveBeenCalledWith(800, 400, false);
    expect(h.engine.cameraRig.mapCamera.aspect).toBeCloseTo(2);

    h.flush(100);
    expect(h.renderer.render).toHaveBeenCalledTimes(1);

    h.engine.setSize(0, 0, 2);
    expect(h.engine.isRunning).toBe(false);
    expect(h.renderer.setSize).toHaveBeenCalledTimes(1);
    expect(h.meshes[0]?.dispose).not.toHaveBeenCalled();

    h.engine.setSize(640, 480, 1);
    expect(h.engine.isRunning).toBe(true);
    h.engine.setDocumentHidden(true);
    expect(h.engine.isRunning).toBe(false);
  });

  it('クリップ・壁・飛行姿勢・視点切替・配色変更を各モジュールへ連携する', async () => {
    const h = createHarness();

    h.engine.setClipBoxes([{ center: { x: 0, y: 8, z: 0 }, size: { x: 10, y: 2, z: 10 } }]);
    await h.engine.loadMap({ src: '/room.ply', data: null, mapFormat: 'auto', mapTransform: null });
    expect(h.meshes[0]?.edits).toHaveLength(1);

    h.engine.setWalls([{ center: { x: 0, y: 2, z: 0 }, size: { x: 1, y: 4, z: 1 } }]);
    expect(h.engine.wallOverlay.meshes).toHaveLength(1);

    h.engine.setFlightPose({ position: { x: 1, y: 2, z: 3 }, quaternion: { x: 0, y: 0, z: 0, w: 1 } });
    expect(h.engine.flightLayer.markerGroup.visible).toBe(true);
    h.engine.setCameraView('drone');
    expect(h.engine.flightLayer.markerGroup.visible).toBe(false);
    h.engine.setCameraView('chase');
    expect(h.engine.flightLayer.markerGroup.visible).toBe(true);

    h.engine.setFlightTrail([{ x: 0, y: 0, z: 0 }, { x: 1, y: 2, z: 3 }]);
    expect(h.engine.flightLayer.trail).not.toBeNull();

    h.engine.applyTheme({ background: '#ffffff', gridCenter: '#333333', gridLine: '#999999' });
    expect((h.engine.scene.background as Color).getHex()).toBe(0xffffff);

    h.engine.setShowGrid(false);
    h.engine.updateMapTransform({ position: { x: 3, y: 4, z: 5 } });
    expect(h.meshes[0]?.position.x).toBe(3);

    h.engine.cameraRig.mapCamera.position.set(1, 2, 3);
    h.engine.resetCamera();
    expect(h.engine.cameraRig.mapCamera.position.z).toBe(50);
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

  it('dispose で描画ループ・イベントリスナ・マップ・Spark・Renderer をすべて解放する', async () => {
    const h = createHarness();
    await h.engine.loadMap({ src: '/room.rad', data: null, mapFormat: 'auto', mapTransform: null });
    h.engine.setConnected(true);
    h.engine.setSize(640, 480, 1);

    h.engine.dispose();
    h.engine.dispose();

    expect(h.engine.isDisposed).toBe(true);
    expect(h.engine.isRunning).toBe(false);
    expect(h.pending.size).toBe(0);
    expect(h.listeners.get('webglcontextlost')?.size ?? 0).toBe(0);
    expect(h.listeners.get('webglcontextrestored')?.size ?? 0).toBe(0);
    expect(h.meshes[0]?.dispose).toHaveBeenCalledTimes(1);
    expect(h.spark.dispose).toHaveBeenCalledTimes(1);
    expect(h.renderer.dispose).toHaveBeenCalledTimes(1);
  });
});
