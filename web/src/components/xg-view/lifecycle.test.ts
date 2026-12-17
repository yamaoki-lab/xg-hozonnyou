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
    };
    expect(shouldRunRenderLoop(base)).toBe(true);
    expect(shouldRunRenderLoop({ ...base, connected: false })).toBe(false);
    expect(shouldRunRenderLoop({ ...base, visible: false })).toBe(false);
    expect(shouldRunRenderLoop({ ...base, documentHidden: true })).toBe(false);
    expect(shouldRunRenderLoop({ ...base, width: 0 })).toBe(false);
    expect(shouldRunRenderLoop({ ...base, height: 0 })).toBe(false);
    expect(shouldRunRenderLoop({ ...base, disposed: true })).toBe(false);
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
