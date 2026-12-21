import { SplatFileType, type SplatMeshOptions } from '@sparkjsdev/spark';
import { Quaternion, Vector3 } from 'three';
import { describe, expect, it, vi, type Mock } from 'vitest';
import {
  applyMapTransform,
  buildSplatMeshOptions,
  detectMapFormatFromBytes,
  detectMapFormatFromUrl,
  MapLoader,
  resolveMapSource,
  toLoadProgressDetail,
  type ManagedMapMesh,
  type MapLoadCallbacks,
} from './map-loader.ts';
import type { XgErrorDetail, XgLoadDetail, XgLoadProgressDetail } from './types.ts';

function makeAsciiBytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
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

interface FakeMesh extends ManagedMapMesh {
  readonly position: { x: number; y: number; z: number; set: Mock<(x: number, y: number, z: number) => void> };
  readonly quaternion: Quaternion;
  readonly scale: { x: number; y: number; z: number; set: Mock<(x: number, y: number, z: number) => void> };
  readonly removeFromParent: Mock<() => void>;
  readonly dispose: Mock<() => void>;
}

function createFakeMesh(initialized: Promise<unknown>): FakeMesh {
  const position = {
    x: 0,
    y: 0,
    z: 0,
    set: vi.fn((x: number, y: number, z: number) => {
      position.x = x;
      position.y = y;
      position.z = z;
    }),
  };
  const quaternion = new Quaternion();
  const scale = {
    x: 1,
    y: 1,
    z: 1,
    set: vi.fn((x: number, y: number, z: number) => {
      scale.x = x;
      scale.y = y;
      scale.z = z;
    }),
  };
  return {
    initialized,
    position,
    quaternion,
    scale,
    removeFromParent: vi.fn<() => void>(),
    dispose: vi.fn<() => void>(),
  };
}

function createCallbacks(): MapLoadCallbacks & {
  readonly onAttach: Mock<(mesh: ManagedMapMesh) => void>;
  readonly onProgress: Mock<(detail: XgLoadProgressDetail) => void>;
  readonly onLoad: Mock<(detail: XgLoadDetail) => void>;
  readonly onError: Mock<(detail: XgErrorDetail) => void>;
} {
  return {
    onAttach: vi.fn<(mesh: ManagedMapMesh) => void>(),
    onProgress: vi.fn<(detail: XgLoadProgressDetail) => void>(),
    onLoad: vi.fn<(detail: XgLoadDetail) => void>(),
    onError: vi.fn<(detail: XgErrorDetail) => void>(),
  };
}

describe('detectMapFormatFromUrl', () => {
  it('URL 拡張子から rad と ply を判定する', () => {
    expect(detectMapFormatFromUrl('https://example.invalid/maps/lab.rad')).toBe('rad');
    expect(detectMapFormatFromUrl('/assets/ROOM.PLY?token=1#view')).toBe('ply');
  });

  it('拡張子がない URL や未対応の拡張子は null を返す', () => {
    expect(detectMapFormatFromUrl('/lyell/api/v1alpha1/items/123/content')).toBeNull();
    expect(detectMapFormatFromUrl('/maps/model.glb')).toBeNull();
    expect(detectMapFormatFromUrl('/maps/.rad')).toBeNull();
    expect(detectMapFormatFromUrl('/maps/room.')).toBeNull();
  });
});

describe('detectMapFormatFromBytes', () => {
  it('マジックバイトから ply と rad を判定する', () => {
    expect(detectMapFormatFromBytes(makeAsciiBytes('ply\nformat ascii 1.0'))).toBe('ply');
    expect(detectMapFormatFromBytes(makeAsciiBytes('RAD0\x00\x00\x00\x00'))).toBe('rad');
  });

  it('byteOffset が 0 以外の subarray でも正しく判定する', () => {
    const padded = makeAsciiBytes('XXXXRAD0rest');
    const sub = padded.subarray(4);
    expect(sub.byteOffset).toBe(4);
    expect(detectMapFormatFromBytes(sub)).toBe('rad');
  });

  it('4 バイト未満や未知のヘッダは null を返す', () => {
    expect(detectMapFormatFromBytes(makeAsciiBytes('ply'))).toBeNull();
    expect(detectMapFormatFromBytes(makeAsciiBytes('UNKNOWN'))).toBeNull();
  });
});

describe('resolveMapSource', () => {
  it('src と data が両方指定された場合はエラーを投げる', () => {
    expect(() =>
      resolveMapSource({
        src: '/map.rad',
        data: makeAsciiBytes('RAD0rest'),
        mapFormat: 'auto',
      }),
    ).toThrow(/src と data/);
  });

  it('両方空の場合は null を返す', () => {
    expect(resolveMapSource({ src: null, data: null, mapFormat: 'auto' })).toBeNull();
    expect(resolveMapSource({ src: '   ', data: null, mapFormat: 'auto' })).toBeNull();
  });

  it('拡張子のない Lyell URL でも mapFormat の明示指定で解決できる', () => {
    const resolved = resolveMapSource({
      src: '/lyell/api/v1alpha1/revisions/rev1/content',
      data: null,
      mapFormat: 'rad',
    });
    expect(resolved).toEqual({
      kind: 'url',
      url: '/lyell/api/v1alpha1/revisions/rev1/content',
      format: 'rad',
    });
  });

  it('拡張子のない URL で auto 指定のときはエラーを投げる', () => {
    expect(() =>
      resolveMapSource({
        src: '/lyell/api/v1alpha1/items/item1/content',
        data: null,
        mapFormat: 'auto',
      }),
    ).toThrow(/mapFormat/);
  });

  it('ArrayBuffer を渡した場合はコピー済みの独立した Uint8Array を返す', () => {
    const source = makeAsciiBytes('RAD0body');
    const buffer = new ArrayBuffer(source.byteLength);
    new Uint8Array(buffer).set(source);
    const resolved = resolveMapSource({ src: null, data: buffer, mapFormat: 'auto' });
    expect(resolved?.kind).toBe('bytes');
    if (resolved?.kind === 'bytes') {
      expect(resolved.format).toBe('rad');
      expect(resolved.bytes.byteOffset).toBe(0);
      expect(resolved.bytes.buffer).not.toBe(buffer);
    }
  });

  it('byteOffset 付きおよびオフセット 0 の Uint8Array を独立バッファへ複製する', () => {
    const padded = makeAsciiBytes('XXXXply\n');
    const sub = padded.subarray(4);
    const resolved = resolveMapSource({ src: null, data: sub, mapFormat: 'auto' });
    expect(resolved?.kind).toBe('bytes');
    if (resolved?.kind === 'bytes') {
      expect(resolved.format).toBe('ply');
      expect(resolved.bytes.byteOffset).toBe(0);
      expect(resolved.bytes.byteLength).toBe(resolved.bytes.buffer.byteLength);
    }

    const original = makeAsciiBytes('RAD0body');
    const resolvedZero = resolveMapSource({ src: null, data: original, mapFormat: 'auto' });
    expect(resolvedZero?.kind).toBe('bytes');
    if (resolvedZero?.kind === 'bytes') {
      expect(resolvedZero.bytes.buffer).not.toBe(original.buffer);
    }
  });
});

describe('toLoadProgressDetail', () => {
  it('進捗率を計算し 0..1 へ収める', () => {
    expect(toLoadProgressDetail({ loaded: 50, total: 200, lengthComputable: true })).toEqual({
      loaded: 50,
      total: 200,
      ratio: 0.25,
    });
    expect(toLoadProgressDetail({ loaded: 300, total: 200, lengthComputable: true })).toEqual({
      loaded: 300,
      total: 200,
      ratio: 1,
    });
  });

  it('総サイズが不明な場合は total と ratio を null にする', () => {
    expect(toLoadProgressDetail({ loaded: 128, total: 0, lengthComputable: false })).toEqual({
      loaded: 128,
      total: null,
      ratio: null,
    });
  });
});

describe('buildSplatMeshOptions', () => {
  it('URL の rad は paged と lodScale を有効にし, bytes の rad と ply は paged を有効にしない', () => {
    const radUrlOptions = buildSplatMeshOptions({
      kind: 'url',
      url: '/room.rad',
      format: 'rad',
    });
    expect(radUrlOptions.fileType).toBe(SplatFileType.RAD);
    expect(radUrlOptions.paged).toBe(true);
    expect(radUrlOptions.lodScale).toBe(0.1);
    expect(radUrlOptions.url).toBe('/room.rad');

    const radBytes = makeAsciiBytes('RAD0body');
    const radBytesOptions = buildSplatMeshOptions({
      kind: 'bytes',
      bytes: radBytes,
      format: 'rad',
    });
    expect(radBytesOptions.fileType).toBe(SplatFileType.RAD);
    expect(radBytesOptions.paged).toBeUndefined();
    expect(radBytesOptions.lodScale).toBeUndefined();
    expect(radBytesOptions.fileBytes).toBe(radBytes);

    const bytes = makeAsciiBytes('ply\n');
    const plyOptions = buildSplatMeshOptions({
      kind: 'bytes',
      bytes,
      format: 'ply',
    });
    expect(plyOptions.fileType).toBe(SplatFileType.PLY);
    expect(plyOptions.paged).toBeUndefined();
    expect(plyOptions.fileBytes).toBe(bytes);
  });
});

describe('applyMapTransform', () => {
  it('位置・単位クォータニオン・倍率を適用し, null で初期値へ戻す', () => {
    const mesh = createFakeMesh(Promise.resolve());
    const q = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2);
    applyMapTransform(mesh, {
      position: { x: 1, y: 2, z: 3 },
      // 非単位クォータニオンでも正規化されて適用される.
      quaternion: { x: q.x * 2, y: q.y * 2, z: q.z * 2, w: q.w * 2 },
      scale: 2,
    });
    expect(mesh.position.x).toBe(1);
    expect(mesh.position.y).toBe(2);
    expect(mesh.position.z).toBe(3);
    expect(mesh.quaternion.x).toBeCloseTo(q.x);
    expect(mesh.quaternion.y).toBeCloseTo(q.y);
    expect(mesh.quaternion.z).toBeCloseTo(q.z);
    expect(mesh.quaternion.w).toBeCloseTo(q.w);
    expect(mesh.quaternion.length()).toBeCloseTo(1);
    expect(mesh.scale.x).toBe(2);
    expect(mesh.scale.y).toBe(2);
    expect(mesh.scale.z).toBe(2);

    applyMapTransform(mesh, { scale: { x: 1, y: 2, z: 3 } });
    expect(mesh.quaternion.w).toBe(1);
    expect(mesh.scale.x).toBe(1);
    expect(mesh.scale.y).toBe(2);
    expect(mesh.scale.z).toBe(3);

    applyMapTransform(mesh, { quaternion: { x: 0, y: 0, z: 0, w: 0 } });
    expect(mesh.quaternion.w).toBe(1);

    applyMapTransform(mesh, null);
    expect(mesh.position.x).toBe(0);
    expect(mesh.quaternion.x).toBe(0);
    expect(mesh.quaternion.y).toBe(0);
    expect(mesh.quaternion.z).toBe(0);
    expect(mesh.quaternion.w).toBe(1);
    expect(mesh.scale.x).toBe(1);

    expect(() =>
      applyMapTransform(mesh, { quaternion: { x: Number.NaN, y: 0, z: 0, w: 1 } }),
    ).toThrow(RangeError);
  });
});

describe('MapLoader', () => {
  it('読み込み完了時に transform を適用してアタッチし, 差し替え時に旧メッシュを解放する', async () => {
    const meshes: FakeMesh[] = [];
    const loader = new MapLoader((_options) => {
      const mesh = createFakeMesh(Promise.resolve());
      meshes.push(mesh);
      return mesh;
    });
    const cb = createCallbacks();

    await loader.load(
      {
        src: '/first.rad',
        data: null,
        mapFormat: 'auto',
        mapTransform: { position: { x: 0, y: 4, z: 0 } },
      },
      cb,
    );
    expect(cb.onAttach).toHaveBeenCalledWith(meshes[0]);
    expect(cb.onLoad).toHaveBeenCalledWith({ format: 'rad' });
    expect(meshes[0]?.position.y).toBe(4);

    await loader.load(
      {
        src: null,
        data: makeAsciiBytes('ply\nheader'),
        mapFormat: 'auto',
        mapTransform: null,
      },
      cb,
    );
    expect(meshes[0]?.removeFromParent).toHaveBeenCalledTimes(1);
    expect(meshes[0]?.dispose).toHaveBeenCalledTimes(1);
    expect(cb.onAttach).toHaveBeenLastCalledWith(meshes[1]);
    expect(cb.onLoad).toHaveBeenLastCalledWith({ format: 'ply' });
  });

  it('読み込み中に新しい読み込みが開始されたら古いメッシュを早期に解放しイベントを抑止する', async () => {
    const firstDeferred = createDeferred<void>();
    const secondDeferred = createDeferred<void>();
    const capturedOptions: SplatMeshOptions[] = [];
    const meshes: FakeMesh[] = [];

    const loader = new MapLoader((options) => {
      capturedOptions.push(options);
      const deferred = meshes.length === 0 ? firstDeferred : secondDeferred;
      const mesh = createFakeMesh(deferred.promise);
      meshes.push(mesh);
      return mesh;
    });
    const cb = createCallbacks();

    const firstLoad = loader.load(
      { src: '/a.rad', data: null, mapFormat: 'auto', mapTransform: null },
      cb,
    );
    const secondLoad = loader.load(
      { src: '/b.ply', data: null, mapFormat: 'auto', mapTransform: null },
      cb,
    );

    // 差し替え時点で古い進行中メッシュは即座に解放される.
    expect(meshes[0]?.dispose).toHaveBeenCalledTimes(1);

    // 古い読み込みからの進捗は無視される.
    capturedOptions[0]?.onProgress?.({
      loaded: 10,
      total: 100,
      lengthComputable: true,
    } as ProgressEvent);
    expect(cb.onProgress).not.toHaveBeenCalled();

    // 新しい読み込みの進捗は通知される.
    capturedOptions[1]?.onProgress?.({
      loaded: 50,
      total: 100,
      lengthComputable: true,
    } as ProgressEvent);
    expect(cb.onProgress).toHaveBeenCalledWith({ loaded: 50, total: 100, ratio: 0.5 });

    secondDeferred.resolve();
    await secondLoad;
    firstDeferred.reject(new Error('stale failure'));
    await firstLoad;

    // 既に解放済みの古いメッシュは二重解放されず, 失敗通知も抑止される.
    expect(meshes[0]?.dispose).toHaveBeenCalledTimes(1);
    expect(cb.onError).not.toHaveBeenCalled();
    expect(cb.onAttach).toHaveBeenCalledTimes(1);
    expect(cb.onAttach).toHaveBeenCalledWith(meshes[1]);
    expect(cb.onLoad).toHaveBeenCalledTimes(1);
    expect(cb.onLoad).toHaveBeenCalledWith({ format: 'ply' });
  });

  it('clear と dispose で表示中・進行中のメッシュを解放し, dispose 後の load を無視する', async () => {
    const first = createFakeMesh(Promise.resolve());
    const secondDeferred = createDeferred<void>();
    const second = createFakeMesh(secondDeferred.promise);
    const third = createFakeMesh(Promise.resolve());
    const factory = vi
      .fn<() => ManagedMapMesh>()
      .mockReturnValueOnce(first)
      .mockReturnValueOnce(second)
      .mockReturnValueOnce(third);
    const loader = new MapLoader(factory);
    const cb = createCallbacks();

    await loader.load(
      { src: '/first.rad', data: null, mapFormat: 'auto', mapTransform: null },
      cb,
    );
    const secondLoad = loader.load(
      { src: '/second.rad', data: null, mapFormat: 'auto', mapTransform: null },
      cb,
    );
    loader.clear();
    expect(first.removeFromParent).toHaveBeenCalledTimes(1);
    expect(first.dispose).toHaveBeenCalledTimes(1);
    expect(second.dispose).toHaveBeenCalledTimes(1);
    expect(loader.mesh).toBeNull();

    secondDeferred.resolve();
    await secondLoad;
    expect(second.dispose).toHaveBeenCalledTimes(1);
    expect(loader.mesh).toBeNull();

    await loader.load(
      { src: '/third.rad', data: null, mapFormat: 'auto', mapTransform: null },
      cb,
    );
    loader.dispose();
    expect(third.removeFromParent).toHaveBeenCalledTimes(1);
    expect(third.dispose).toHaveBeenCalledTimes(1);
    expect(loader.mesh).toBeNull();

    // dispose 後の load は何もしない.
    await loader.load(
      { src: '/after-dispose.rad', data: null, mapFormat: 'auto', mapTransform: null },
      cb,
    );
    expect(factory).toHaveBeenCalledTimes(3);
  });

  it('読み込み失敗時は表示中マップも外して xg-error を通知し, 非 Error 例外には既定メッセージを使う', async () => {
    const first = createFakeMesh(Promise.resolve());
    const second = createFakeMesh(Promise.reject(42));
    let count = 0;
    const loader = new MapLoader(() => (count++ === 0 ? first : second));
    const cb = createCallbacks();

    await loader.load(
      { src: '/ok.rad', data: null, mapFormat: 'auto', mapTransform: null },
      cb,
    );
    await loader.load(
      { src: '/broken.rad', data: null, mapFormat: 'auto', mapTransform: null },
      cb,
    );

    expect(first.removeFromParent).toHaveBeenCalledTimes(1);
    expect(first.dispose).toHaveBeenCalledTimes(1);
    expect(second.dispose).toHaveBeenCalledTimes(1);
    expect(loader.mesh).toBeNull();
    expect(cb.onError).toHaveBeenCalledWith(
      expect.objectContaining({
        phase: 'load',
        code: 'load-failed',
        message: 'マップの読み込みに失敗しました.',
      }),
    );
  });

  it('src と data の同時指定時は既存メッシュを外して conflict-source を通知する', async () => {
    const mesh = createFakeMesh(Promise.resolve());
    const loader = new MapLoader(() => mesh);
    const cb = createCallbacks();

    await loader.load(
      { src: '/ok.rad', data: null, mapFormat: 'auto', mapTransform: null },
      cb,
    );
    await loader.load(
      {
        src: '/conflict.rad',
        data: makeAsciiBytes('RAD0rest'),
        mapFormat: 'auto',
        mapTransform: null,
      },
      cb,
    );

    expect(mesh.removeFromParent).toHaveBeenCalledTimes(1);
    expect(mesh.dispose).toHaveBeenCalledTimes(1);
    expect(cb.onError).toHaveBeenCalledWith(
      expect.objectContaining({
        phase: 'load',
        code: 'conflict-source',
      }),
    );
  });

  it('形式を自動判定できない場合は unknown-format を通知する', async () => {
    const loader = new MapLoader(() => createFakeMesh(Promise.resolve()));
    const cb = createCallbacks();

    await loader.load(
      {
        src: '/lyell/api/v1alpha1/items/123/content',
        data: null,
        mapFormat: 'auto',
        mapTransform: null,
      },
      cb,
    );

    expect(cb.onError).toHaveBeenCalledWith(
      expect.objectContaining({
        phase: 'load',
        code: 'unknown-format',
      }),
    );
  });

  it('updateTransform で再読み込みせずに現在のメッシュの変換を更新できる', async () => {
    const mesh = createFakeMesh(Promise.resolve());
    const factory = vi.fn(() => mesh);
    const loader = new MapLoader(factory);
    const cb = createCallbacks();

    await loader.load(
      { src: '/room.rad', data: null, mapFormat: 'auto', mapTransform: null },
      cb,
    );
    loader.updateTransform({ position: { x: 3, y: 4, z: 5 } });

    expect(factory).toHaveBeenCalledTimes(1);
    expect(mesh.position.x).toBe(3);
    expect(mesh.position.y).toBe(4);
    expect(mesh.position.z).toBe(5);
  });

  it('src と data を両方 null にすると表示中および読み込み中のメッシュを解放する', async () => {
    const first = createFakeMesh(Promise.resolve());
    const secondDeferred = createDeferred<void>();
    const second = createFakeMesh(secondDeferred.promise);
    let count = 0;
    const loader = new MapLoader(() => (count++ === 0 ? first : second));
    const cb = createCallbacks();

    await loader.load(
      { src: '/first.rad', data: null, mapFormat: 'auto', mapTransform: null },
      cb,
    );
    const secondLoad = loader.load(
      { src: '/second.rad', data: null, mapFormat: 'auto', mapTransform: null },
      cb,
    );
    await loader.load(
      { src: null, data: null, mapFormat: 'auto', mapTransform: null },
      cb,
    );

    secondDeferred.resolve();
    await secondLoad;

    expect(first.removeFromParent).toHaveBeenCalledTimes(1);
    expect(first.dispose).toHaveBeenCalledTimes(1);
    expect(second.dispose).toHaveBeenCalledTimes(1);
    expect(loader.mesh).toBeNull();
  });

  it('メッシュ生成時の同期例外でもエラーを通知し既存メッシュを解放する', async () => {
    const first = createFakeMesh(Promise.resolve());
    let count = 0;
    const loader = new MapLoader(() => {
      if (count++ === 0) return first;
      throw new Error('webgl init failed');
    });
    const cb = createCallbacks();

    await loader.load(
      { src: '/first.rad', data: null, mapFormat: 'auto', mapTransform: null },
      cb,
    );
    await loader.load(
      { src: '/second.rad', data: null, mapFormat: 'auto', mapTransform: null },
      cb,
    );

    expect(first.removeFromParent).toHaveBeenCalledTimes(1);
    expect(first.dispose).toHaveBeenCalledTimes(1);
    expect(cb.onError).toHaveBeenCalledWith(
      expect.objectContaining({
        phase: 'load',
        code: 'load-failed',
        message: 'webgl init failed',
      }),
    );
  });

  it('読み込み中に dispose すると完了を待たずに進行中メッシュを即座に解放する', async () => {
    const pendingDeferred = createDeferred<void>();
    const pendingMesh = createFakeMesh(pendingDeferred.promise);
    const loader = new MapLoader(() => pendingMesh);
    const cb = createCallbacks();

    const loading = loader.load(
      { src: '/slow.rad', data: null, mapFormat: 'auto', mapTransform: null },
      cb,
    );
    loader.dispose();
    expect(pendingMesh.dispose).toHaveBeenCalledTimes(1);

    pendingDeferred.resolve();
    await loading;
    expect(pendingMesh.dispose).toHaveBeenCalledTimes(1);
    expect(cb.onAttach).not.toHaveBeenCalled();
  });

  it('読み込み失敗後に clear しても失敗済みメッシュを二重解放しない', async () => {
    const failedMesh = createFakeMesh(Promise.reject(new Error('decode failed')));
    const loader = new MapLoader(() => failedMesh);
    const cb = createCallbacks();

    await loader.load(
      { src: '/broken.rad', data: null, mapFormat: 'auto', mapTransform: null },
      cb,
    );
    expect(failedMesh.dispose).toHaveBeenCalledTimes(1);

    loader.clear();
    expect(failedMesh.dispose).toHaveBeenCalledTimes(1);
  });
});
