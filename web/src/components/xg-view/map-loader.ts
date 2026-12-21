import { SplatFileType, SplatMesh, type SplatMeshOptions } from '@sparkjsdev/spark';
import type {
  XgErrorCode,
  XgErrorDetail,
  XgLoadDetail,
  XgLoadProgressDetail,
  XgMapData,
  XgMapFormat,
  XgMapTransform,
  XgResolvedMapFormat,
} from './types.ts';

// PLY バイナリおよびテキスト形式の先頭 3 バイト ("ply").
const MAGIC_PLY = 0x796c70;
// RAD 形式の先頭 4 バイト ("RAD0").
const MAGIC_RAD = 0x30444152;
// RAD のページング読み込みに使う既定の LOD スケール.
const DEFAULT_RAD_LOD_SCALE = 0.1;

export interface MapLoadRequest {
  readonly src: string | null;
  readonly data: XgMapData | null;
  readonly mapFormat: XgMapFormat;
  readonly mapTransform: XgMapTransform | null;
}

export type ResolvedMapSource =
  | {
      readonly kind: 'url';
      readonly url: string;
      readonly format: XgResolvedMapFormat;
    }
  | {
      readonly kind: 'bytes';
      readonly bytes: Uint8Array;
      readonly format: XgResolvedMapFormat;
    };

export interface MapTransformTarget {
  position: { set(x: number, y: number, z: number): unknown };
  quaternion: { set(x: number, y: number, z: number, w: number): { normalize(): unknown } };
  scale: { set(x: number, y: number, z: number): unknown };
}

export interface ManagedMapMesh extends MapTransformTarget {
  readonly initialized: Promise<unknown>;
  removeFromParent(): unknown;
  dispose(): void;
}

export interface MapLoadCallbacks {
  readonly onAttach: (mesh: ManagedMapMesh) => void;
  readonly onProgress: (detail: XgLoadProgressDetail) => void;
  readonly onLoad: (detail: XgLoadDetail) => void;
  readonly onError: (detail: XgErrorDetail) => void;
}

export type MapMeshFactory = (options: SplatMeshOptions) => ManagedMapMesh;

// URL パスの拡張子 (クエリ・フラグメント除去後) からマップ形式を判定する.
export function detectMapFormatFromUrl(url: string): XgResolvedMapFormat | null {
  const pathWithoutQuery = url.split(/[?#]/, 1)[0] ?? '';
  const lastSlash = Math.max(pathWithoutQuery.lastIndexOf('/'), pathWithoutQuery.lastIndexOf('\\'));
  const fileName = pathWithoutQuery.slice(lastSlash + 1);
  const lastDot = fileName.lastIndexOf('.');
  if (lastDot <= 0 || lastDot === fileName.length - 1) {
    return null;
  }
  const ext = fileName.slice(lastDot + 1).toLowerCase();
  if (ext === 'rad') return 'rad';
  if (ext === 'ply') return 'ply';
  return null;
}

// バイナリ先頭のマジックバイトからマップ形式を判定する.
// Spark 側の判定関数は Uint8Array の byteOffset を考慮しないため, ここで安全に読み取る.
export function detectMapFormatFromBytes(bytes: Uint8Array): XgResolvedMapFormat | null {
  if (bytes.byteLength < 4) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, true);
  if ((magic & 0xffffff) === MAGIC_PLY) {
    return 'ply';
  }
  if (magic === MAGIC_RAD) {
    return 'rad';
  }
  return null;
}

function toOwnedBytes(data: XgMapData): Uint8Array {
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data.slice(0));
  }
  // Spark の byteOffset 非対応や呼び出し元の後続書き換えを防ぐため, 常に独立したバッファへ複製する.
  return data.slice();
}

// マップ読み込みの入力検証や形式判定で発生するエラー.
export class MapLoadError extends Error {
  readonly code: XgErrorCode;

  constructor(code: XgErrorCode, message: string) {
    super(message);
    this.name = 'MapLoadError';
    this.code = code;
  }
}

// src / data / mapFormat の整合性を検証し, 読み込みに使う入力を確定する.
export function resolveMapSource(input: {
  readonly src: string | null;
  readonly data: XgMapData | null;
  readonly mapFormat: XgMapFormat;
}): ResolvedMapSource | null {
  const normalizedSrc = input.src !== null && input.src.trim() !== '' ? input.src : null;

  if (normalizedSrc !== null && input.data !== null) {
    throw new MapLoadError('conflict-source', 'src と data は同時に指定できません.');
  }
  if (input.data !== null) {
    const bytes = toOwnedBytes(input.data);
    const format =
      input.mapFormat === 'auto' ? detectMapFormatFromBytes(bytes) : input.mapFormat;
    if (format === null) {
      throw new MapLoadError(
        'unknown-format',
        'バイナリの形式を自動判定できません. mapFormat を指定してください.',
      );
    }
    return { kind: 'bytes', bytes, format };
  }
  if (normalizedSrc === null) {
    return null;
  }

  const format =
    input.mapFormat === 'auto' ? detectMapFormatFromUrl(normalizedSrc) : input.mapFormat;
  if (format === null) {
    throw new MapLoadError(
      'unknown-format',
      'URL から形式を自動判定できません. mapFormat を指定してください.',
    );
  }
  return { kind: 'url', url: normalizedSrc, format };
}

// ProgressEvent を xg-load-progress の detail 形式へ変換する.
export function toLoadProgressDetail(event: {
  readonly loaded: number;
  readonly total: number;
  readonly lengthComputable: boolean;
}): XgLoadProgressDetail {
  const total = event.lengthComputable && event.total > 0 ? event.total : null;
  const ratio = total !== null ? Math.min(1, Math.max(0, event.loaded / total)) : null;
  return {
    loaded: event.loaded,
    total,
    ratio,
  };
}

// ResolvedMapSource から Spark の SplatMesh 生成オプションを組み立てる.
export function buildSplatMeshOptions(
  source: ResolvedMapSource,
  onProgress?: (detail: XgLoadProgressDetail) => void,
): SplatMeshOptions {
  const isRad = source.format === 'rad';
  // Spark 2.4.0 の SplatMesh は paged: true のとき fileBytes を無視するため, URL 入力時のみ paged を有効にする.
  const usePaged = isRad && source.kind === 'url';
  const options: SplatMeshOptions = {
    fileType: isRad ? SplatFileType.RAD : SplatFileType.PLY,
    ...(source.kind === 'url' ? { url: source.url } : { fileBytes: source.bytes }),
    ...(usePaged ? { paged: true, lodScale: DEFAULT_RAD_LOD_SCALE } : {}),
  };
  if (onProgress) {
    options.onProgress = (event) => {
      onProgress(toLoadProgressDetail(event));
    };
  }
  return options;
}

// マップの位置・回転 (クォータニオン)・倍率補正を適用する. null のときは初期値へ戻す.
export function applyMapTransform(
  target: MapTransformTarget,
  transform: XgMapTransform | null,
): void {
  const quat = transform?.quaternion;
  if (
    quat &&
    (!Number.isFinite(quat.x) ||
      !Number.isFinite(quat.y) ||
      !Number.isFinite(quat.z) ||
      !Number.isFinite(quat.w))
  ) {
    throw new RangeError('mapTransform.quaternion に有限でない数値が含まれています.');
  }

  const pos = transform?.position;
  target.position.set(pos?.x ?? 0, pos?.y ?? 0, pos?.z ?? 0);

  if (quat) {
    // three.js の Quaternion.normalize() はゼロ長を単位姿勢 (0, 0, 0, 1) へ正規化する.
    target.quaternion.set(quat.x, quat.y, quat.z, quat.w).normalize();
  } else {
    target.quaternion.set(0, 0, 0, 1).normalize();
  }

  const scale = transform?.scale;
  if (typeof scale === 'number') {
    target.scale.set(scale, scale, scale);
  } else {
    target.scale.set(scale?.x ?? 1, scale?.y ?? 1, scale?.z ?? 1);
  }
}

function toLoadErrorDetail(cause: unknown): XgErrorDetail {
  if (cause instanceof MapLoadError) {
    return { phase: 'load', code: cause.code, error: cause, message: cause.message };
  }
  if (cause instanceof Error) {
    return { phase: 'load', code: 'load-failed', error: cause, message: cause.message };
  }
  const message = typeof cause === 'string' ? cause : 'マップの読み込みに失敗しました.';
  return { phase: 'load', code: 'load-failed', error: new Error(message), message };
}

const defaultMeshFactory: MapMeshFactory = (options) => new SplatMesh(options);

// 3D マップの読み込み・差し替え・競合キャンセル・リソース解放を管理する.
export class MapLoader {
  private readonly createMesh: MapMeshFactory;
  private currentMesh: ManagedMapMesh | null = null;
  private pendingMesh: ManagedMapMesh | null = null;
  private loadGeneration = 0;
  private disposed = false;

  constructor(createMesh: MapMeshFactory = defaultMeshFactory) {
    this.createMesh = createMesh;
  }

  get mesh(): ManagedMapMesh | null {
    return this.currentMesh;
  }

  async load(request: MapLoadRequest, callbacks: MapLoadCallbacks): Promise<void> {
    if (this.disposed) {
      return;
    }
    const generation = ++this.loadGeneration;
    this.disposePendingMesh();

    let resolved: ResolvedMapSource | null;
    try {
      resolved = resolveMapSource(request);
    } catch (cause) {
      this.disposeCurrentMesh();
      callbacks.onError(toLoadErrorDetail(cause));
      return;
    }

    if (resolved === null) {
      this.disposeCurrentMesh();
      return;
    }

    const options = buildSplatMeshOptions(resolved, (detail) => {
      if (this.disposed || generation !== this.loadGeneration) {
        return;
      }
      callbacks.onProgress(detail);
    });

    let mesh: ManagedMapMesh;
    try {
      mesh = this.createMesh(options);
    } catch (cause) {
      this.disposeCurrentMesh();
      callbacks.onError(toLoadErrorDetail(cause));
      return;
    }

    this.pendingMesh = mesh;

    try {
      await mesh.initialized;
    } catch (cause) {
      this.releasePendingMesh(mesh);
      if (this.disposed || generation !== this.loadGeneration) {
        return;
      }
      this.disposeCurrentMesh();
      callbacks.onError(toLoadErrorDetail(cause));
      return;
    }

    // 世代変更・破棄時には先に disposePendingMesh() が走るため通常は未達だが, 防御として残す.
    if (this.disposed || generation !== this.loadGeneration) {
      this.releasePendingMesh(mesh);
      return;
    }

    this.pendingMesh = null;
    this.disposeCurrentMesh();
    applyMapTransform(mesh, request.mapTransform);
    this.currentMesh = mesh;
    callbacks.onAttach(mesh);
    callbacks.onLoad({ format: resolved.format });
  }

  updateTransform(transform: XgMapTransform | null): void {
    if (this.currentMesh) {
      applyMapTransform(this.currentMesh, transform);
    }
  }

  clear(): void {
    this.loadGeneration++;
    this.disposePendingMesh();
    this.disposeCurrentMesh();
  }

  dispose(): void {
    this.disposed = true;
    this.loadGeneration++;
    this.disposePendingMesh();
    this.disposeCurrentMesh();
  }

  private disposePendingMesh(): void {
    if (!this.pendingMesh) {
      return;
    }
    const mesh = this.pendingMesh;
    this.pendingMesh = null;
    mesh.dispose();
  }

  private releasePendingMesh(mesh: ManagedMapMesh): void {
    if (this.pendingMesh === mesh) {
      this.pendingMesh = null;
      mesh.dispose();
    }
  }

  private disposeCurrentMesh(): void {
    if (!this.currentMesh) {
      return;
    }
    this.currentMesh.removeFromParent();
    this.currentMesh.dispose();
    this.currentMesh = null;
  }
}
