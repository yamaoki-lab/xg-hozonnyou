// 3D マップの入力形式. 'auto' のときはバイナリ先頭または URL の拡張子から自動判定する.
export type XgMapFormat = 'auto' | 'rad' | 'ply';

// 判定後に確定した 3D マップの形式.
export type XgResolvedMapFormat = 'rad' | 'ply';

// ビューワの外観テーマ.
export type XgTheme = 'light' | 'dark';

// 3 次元ベクトル.
export interface XgVec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

// 単位クォータニオン (右手系, +Y 上・+Z 前, ローカル→空間の回転).
export interface XgQuat {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly w: number;
}

// 3D マップ全体の位置・回転 (クォータニオン)・倍率補正. 未指定時は補正を行わない.
export interface XgMapTransform {
  readonly position?: XgVec3;
  readonly quaternion?: XgQuat;
  readonly scale?: XgVec3 | number;
}

// メモリ上の 3D マップバイナリ.
export type XgMapData = Uint8Array | ArrayBuffer;

// 仕様が固まる前の機能や XG 固有の機能を隔離する実験枠.
export interface XgExperimentalOptions {}

// xg-load-progress イベントの detail.
export interface XgLoadProgressDetail {
  readonly loaded: number;
  readonly total: number | null;
  readonly ratio: number | null;
}

// xg-load イベントの detail.
export interface XgLoadDetail {
  readonly format: XgResolvedMapFormat;
}

// xg-error イベントの発生フェーズ.
export type XgErrorPhase = 'load' | 'webgl';

// xg-error イベントの機械可読なエラーコード (親アプリケーション側の多言語表示に使う).
export type XgErrorCode =
  | 'conflict-source'
  | 'unknown-format'
  | 'load-failed'
  | 'webgl-context-lost'
  | 'render-failed';

// xg-error イベントの detail.
export interface XgErrorDetail {
  readonly phase: XgErrorPhase;
  readonly code: XgErrorCode;
  readonly error: Error;
  readonly message: string;
}
