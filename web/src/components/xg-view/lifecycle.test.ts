import { describe, expect, it, vi } from 'vitest';
import {
  RenderLoopController,
  shouldConsumeEscapeKey,
  shouldRunRenderLoop,
  type AnimationFrameScheduler,
} from './lifecycle.ts';

function createManualScheduler() {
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

  function flushFrame(nowMs: number): void {
    const entries = [...pending.entries()];
    pending.clear();
    for (const [, cb] of entries) {
      cb(nowMs);
    }
  }

  return { scheduler, pending, flushFrame };
}

describe('shouldRunRenderLoop', () => {
  it('すべての条件を満たすときのみ true を返す', () => {
    const base = {
      connected: true,
      visible: true,
      documentHidden: false,
      width: 640,
      height: 480,
      disposed: false,
      failed: false,
    };
    expect(shouldRunRenderLoop(base)).toBe(true);
    expect(shouldRunRenderLoop({ ...base, connected: false })).toBe(false);
    expect(shouldRunRenderLoop({ ...base, visible: false })).toBe(false);
    expect(shouldRunRenderLoop({ ...base, documentHidden: true })).toBe(false);
    expect(shouldRunRenderLoop({ ...base, width: 0 })).toBe(false);
    expect(shouldRunRenderLoop({ ...base, height: 0 })).toBe(false);
    expect(shouldRunRenderLoop({ ...base, disposed: true })).toBe(false);
    expect(shouldRunRenderLoop({ ...base, failed: true })).toBe(false);
  });
});

describe('RenderLoopController', () => {
  it('0x0・非表示・タブ非アクティブで一時停止し, 復帰後の初回 deltaSec を 0 にリセットする', () => {
    const { scheduler, pending, flushFrame } = createManualScheduler();
    const frames: Array<{ nowMs: number; deltaSec: number }> = [];
    const loop = new RenderLoopController(scheduler, (nowMs, deltaSec) => {
      frames.push({ nowMs, deltaSec });
    });

    loop.setConnected(true);
    expect(loop.isRunning).toBe(false);

    loop.setSize(800, 600);
    expect(loop.isRunning).toBe(true);
    expect(pending.size).toBe(1);

    flushFrame(1000);
    flushFrame(1016);
    expect(frames).toEqual([
      { nowMs: 1000, deltaSec: 0 },
      { nowMs: 1016, deltaSec: 0.016 },
    ]);

    // サイズ 0x0 で停止し, 予約済みフレームがキャンセルされる.
    loop.setSize(0, 0);
    expect(loop.isRunning).toBe(false);
    expect(pending.size).toBe(0);

    // 長時間後に復帰しても初回 deltaSec は 0 になる.
    loop.setSize(800, 600);
    expect(loop.isRunning).toBe(true);
    flushFrame(60_000);
    expect(frames[2]).toEqual({ nowMs: 60_000, deltaSec: 0 });

    // タブ非アクティブでも一時停止する.
    loop.setDocumentHidden(true);
    expect(loop.isRunning).toBe(false);
    loop.setDocumentHidden(false);
    expect(loop.isRunning).toBe(true);

    // 非表示でも一時停止する.
    loop.setVisible(false);
    expect(loop.isRunning).toBe(false);
  });

  it('コールバック内で dispose された場合は次フレームを予約しない', () => {
    const { scheduler, pending, flushFrame } = createManualScheduler();
    let count = 0;
    const loop = new RenderLoopController(scheduler, () => {
      count++;
      loop.dispose();
    });

    loop.setConnected(true);
    loop.setSize(300, 200);
    flushFrame(100);

    expect(count).toBe(1);
    expect(loop.isRunning).toBe(false);
    expect(pending.size).toBe(0);

    // dispose 後は条件を再設定しても再開しない.
    loop.setSize(600, 400);
    expect(loop.isRunning).toBe(false);
  });

  it('onFrame 内で setter を呼んでもフレーム予約が重複しない', () => {
    const { scheduler, pending, flushFrame } = createManualScheduler();
    const deltas: number[] = [];
    const loop = new RenderLoopController(scheduler, (_nowMs, deltaSec) => {
      deltas.push(deltaSec);
      loop.setSize(800, 600);
    });

    loop.setConnected(true);
    loop.setSize(800, 600);
    flushFrame(1000);
    flushFrame(1016);
    flushFrame(1032);

    expect(pending.size).toBe(1);
    expect(deltas).toEqual([0, 0.016, 0.016]);

    loop.setVisible(false);
    expect(pending.size).toBe(0);
    expect(loop.isRunning).toBe(false);
  });

  it('onFrame 内で一度非表示にしてすぐ再表示してもループが二重化しない', () => {
    const { scheduler, pending, flushFrame } = createManualScheduler();
    let count = 0;
    const loop = new RenderLoopController(scheduler, () => {
      count++;
      if (count === 1) {
        loop.setVisible(false);
        loop.setVisible(true);
      }
    });

    loop.setConnected(true);
    loop.setSize(800, 600);
    flushFrame(1000);
    flushFrame(1016);
    flushFrame(1032);

    expect(count).toBe(3);
    expect(pending.size).toBe(1);

    loop.setVisible(false);
    expect(pending.size).toBe(0);
  });

  it('予約中に外部から dispose するとキャンセルされ, 動作中の重複 setSize や異常値・逆行時刻も安全に扱う', () => {
    const { scheduler, pending, flushFrame } = createManualScheduler();
    const deltas: number[] = [];
    const loop = new RenderLoopController(scheduler, (_nowMs, deltaSec) => {
      deltas.push(deltaSec);
    });

    loop.setConnected(true);
    loop.setSize(800, 600);
    loop.setSize(800, 600);
    expect(pending.size).toBe(1);

    flushFrame(1000);
    flushFrame(900);
    expect(deltas).toEqual([0, 0]);

    // NaN / 負値 / Infinity は 0 に補正されて一時停止する.
    loop.setSize(Number.NaN, 600);
    expect(loop.state.width).toBe(0);
    expect(loop.isRunning).toBe(false);

    loop.setSize(-10, Number.POSITIVE_INFINITY);
    expect(loop.state.width).toBe(0);
    expect(loop.state.height).toBe(0);
    expect(loop.isRunning).toBe(false);

    loop.setSize(800, 600);
    expect(pending.size).toBe(1);
    loop.dispose();
    expect(scheduler.cancel).toHaveBeenCalled();
    expect(pending.size).toBe(0);
    expect(loop.isRunning).toBe(false);
  });

  it('onFrame が例外を投げたときは描画ループを確定停止して onError へ通知し, リサイズ等で再開しない', () => {
    const { scheduler, pending, flushFrame } = createManualScheduler();
    const boom = new Error('render boom');
    const onError = vi.fn();
    const loop = new RenderLoopController(
      scheduler,
      () => {
        throw boom;
      },
      onError,
    );

    loop.setConnected(true);
    loop.setSize(800, 600);
    flushFrame(1000);

    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(boom);
    expect(loop.isFailed).toBe(true);
    expect(loop.isRunning).toBe(false);
    expect(pending.size).toBe(0);

    // リサイズや可視状態の再設定でも中途再開しない.
    loop.setSize(1024, 768);
    loop.setVisible(false);
    loop.setVisible(true);
    expect(loop.isRunning).toBe(false);
    expect(pending.size).toBe(0);
  });

  it('onError 未指定で onFrame が例外を投げた場合も確定停止したうえで例外を送出する', () => {
    const { scheduler, pending, flushFrame } = createManualScheduler();
    const loop = new RenderLoopController(scheduler, () => {
      throw new Error('unhandled render error');
    });

    loop.setConnected(true);
    loop.setSize(640, 480);
    expect(() => flushFrame(1000)).toThrow('unhandled render error');
    expect(loop.isFailed).toBe(true);
    expect(loop.isRunning).toBe(false);
    expect(pending.size).toBe(0);

    loop.setSize(800, 600);
    expect(loop.isRunning).toBe(false);
  });
});

describe('shouldConsumeEscapeKey', () => {
  it('ビューワ内で消費する操作がある Esc のみ true を返し, IME 変換中や未消費は false を返す', () => {
    expect(shouldConsumeEscapeKey({ key: 'Escape' }, true)).toBe(true);
    expect(shouldConsumeEscapeKey({ key: 'Escape' }, false)).toBe(false);
    expect(shouldConsumeEscapeKey({ key: 'Escape', isComposing: true }, true)).toBe(false);
    expect(shouldConsumeEscapeKey({ key: 'Escape', keyCode: 229 }, true)).toBe(false);
    expect(shouldConsumeEscapeKey({ key: 'Escape', defaultPrevented: true }, true)).toBe(false);
    expect(shouldConsumeEscapeKey({ key: 'Enter' }, true)).toBe(false);
  });
});
