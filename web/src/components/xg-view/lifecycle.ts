// requestAnimationFrame 実装の差し替え口 (単体テストで決定的に進めるために使う).
export interface AnimationFrameScheduler {
  request(callback: (nowMs: number) => void): number;
  cancel(handle: number): void;
}

export interface RenderLoopState {
  readonly connected: boolean;
  readonly visible: boolean;
  readonly documentHidden: boolean;
  readonly width: number;
  readonly height: number;
  readonly disposed: boolean;
  readonly failed: boolean;
}

export interface EscapeKeyEventLike {
  readonly key: string;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
  readonly defaultPrevented?: boolean;
}

// 描画ループを回すべき条件 (DOM 接続済み・未破棄・未失敗・表示中・タブ表示中・正のサイズ) を判定する.
export function shouldRunRenderLoop(state: RenderLoopState): boolean {
  return (
    state.connected &&
    !state.disposed &&
    !state.failed &&
    state.visible &&
    !state.documentHidden &&
    state.width > 0 &&
    state.height > 0
  );
}

// 未消費の Esc キーを親へ伝播させるため, ビューワ側で消費すべき場合のみ true を返す.
// IME 変換中や既に消費済みのイベントは対象外とする.
export function shouldConsumeEscapeKey(
  event: EscapeKeyEventLike,
  hasConsumableAction: boolean,
): boolean {
  if (event.key !== 'Escape') {
    return false;
  }
  if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) {
    return false;
  }
  return hasConsumableAction;
}

// 非表示・0x0・タブ非アクティブ時は WebGL コンテキストを保ったまま描画ループだけを一時停止し,
// 復帰時に巨大な deltaSec が発生しないよう経過時刻をリセットするコントローラ.
// onFrame で例外が起きたときは壊れた状態での再発を防ぐためループを確定停止し, 要素再接続による復帰へ委ねる.
export class RenderLoopController {
  private readonly scheduler: AnimationFrameScheduler;
  private readonly onFrame: (nowMs: number, deltaSec: number) => void;
  private readonly onError?: (error: unknown) => void;

  private connected = false;
  private visible = true;
  private documentHidden = false;
  private width = 0;
  private height = 0;
  private disposed = false;
  private failed = false;

  private frameHandle: number | null = null;
  private lastFrameMs: number | null = null;
  private inFrame = false;

  constructor(
    scheduler: AnimationFrameScheduler,
    onFrame: (nowMs: number, deltaSec: number) => void,
    onError?: (error: unknown) => void,
  ) {
    this.scheduler = scheduler;
    this.onFrame = onFrame;
    this.onError = onError;
  }

  get isRunning(): boolean {
    return this.frameHandle !== null;
  }

  get isFailed(): boolean {
    return this.failed;
  }

  get state(): RenderLoopState {
    return {
      connected: this.connected,
      visible: this.visible,
      documentHidden: this.documentHidden,
      width: this.width,
      height: this.height,
      disposed: this.disposed,
      failed: this.failed,
    };
  }

  setConnected(connected: boolean): void {
    this.connected = connected;
    this.syncLoop();
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    this.syncLoop();
  }

  setDocumentHidden(hidden: boolean): void {
    this.documentHidden = hidden;
    this.syncLoop();
  }

  setSize(width: number, height: number): void {
    this.width = Number.isFinite(width) ? Math.max(0, width) : 0;
    this.height = Number.isFinite(height) ? Math.max(0, height) : 0;
    this.syncLoop();
  }

  dispose(): void {
    this.disposed = true;
    this.stopLoop();
  }

  private syncLoop(): void {
    if (shouldRunRenderLoop(this.state)) {
      this.startLoop();
    } else {
      this.stopLoop();
    }
  }

  private startLoop(): void {
    // onFrame 実行中の setter 呼び出しによる重複予約を防ぐ (再予約は handleFrame 末尾に任せる).
    if (this.frameHandle !== null || this.inFrame) {
      return;
    }
    this.frameHandle = this.scheduler.request(this.handleFrame);
  }

  private stopLoop(): void {
    if (this.frameHandle !== null) {
      this.scheduler.cancel(this.frameHandle);
      this.frameHandle = null;
    }
    this.lastFrameMs = null;
  }

  private readonly handleFrame = (nowMs: number): void => {
    this.frameHandle = null;
    // 通常は stopLoop でキャンセル済みだが, 外部スケジューラの遅延配送に備えて再確認する.
    if (!shouldRunRenderLoop(this.state)) {
      return;
    }

    const deltaSec =
      this.lastFrameMs === null ? 0 : Math.max(0, (nowMs - this.lastFrameMs) / 1000);
    this.lastFrameMs = nowMs;

    this.inFrame = true;
    try {
      this.onFrame(nowMs, deltaSec);
    } catch (error) {
      // 描画例外後はリサイズ等で中途再開させず確定停止し, 親へ通知して要素の再作成による復帰を促す.
      this.failed = true;
      this.lastFrameMs = null;
      if (this.onError) {
        this.onError(error);
        return;
      }
      throw error;
    } finally {
      this.inFrame = false;
    }

    if (shouldRunRenderLoop(this.state)) {
      this.frameHandle = this.scheduler.request(this.handleFrame);
    }
  };
}
