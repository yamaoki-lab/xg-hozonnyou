import { describe, expect, it, vi } from 'vitest';
import { resolveThemeColors, type CssPropertyReader } from './theme.ts';

function createStyleReader(entries: Record<string, string>): CssPropertyReader {
  return {
    getPropertyValue(name: string): string {
      return entries[name] ?? '';
    },
  };
}

describe('resolveThemeColors', () => {
  it('CSS カスタムプロパティ未指定時は dark / light ごとの XG 既定値を返す', () => {
    const dark = resolveThemeColors('dark');
    expect(dark.background.getHex()).toBe(0x202020);
    expect(dark.gridCenter.getHex()).toBe(0x444444);
    expect(dark.gridLine.getHex()).toBe(0x888888);

    const light = resolveThemeColors('light');
    expect(light.background.getHex()).toBe(0xffffff);
    expect(light.gridCenter.getHex()).toBe(0x444444);
    expect(light.gridLine.getHex()).toBe(0x888888);
  });

  it('公開 CSS カスタムプロパティ名で背景色とグリッド色を上書きでき, 白・黒・名前付き色も正しく解決する', () => {
    const style = createStyleReader({
      '--xg-view-background': ' #102030 ',
      '--xg-view-grid-center': 'rgb(255, 0, 0)',
      '--xg-view-grid-line': 'red',
    });

    const colors = resolveThemeColors('dark', style);
    expect(colors.background.getHex()).toBe(0x102030);
    expect(colors.gridCenter.getHex()).toBe(0xff0000);
    expect(colors.gridLine.getHex()).toBe(0xff0000);

    const extremes = resolveThemeColors(
      'dark',
      createStyleReader({
        '--xg-view-background': '#000000',
        '--xg-view-grid-center': '#ffffff',
        '--xg-view-grid-line': 'hsl(120, 100%, 50%)',
      }),
    );
    expect(extremes.background.getHex()).toBe(0x000000);
    expect(extremes.gridCenter.getHex()).toBe(0xffffff);
    expect(extremes.gridLine.getHex()).toBe(0x00ff00);
  });

  it('Three.js が解釈できない CSS 色形式や不正値でも白にならず既定値へフォールバックする', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const unsupportedValues = [
        'rgb(255 0 0)',
        'rgb(255 0 0 / 50%)',
        'hsl(120 100% 50%)',
        'rgb(-1, 0, 0)',
        '#ff000080',
        'oklch(0.5 0.1 200)',
        'transparent',
        'not-a-color',
        '   ',
        'var(--missing)',
      ];

      for (const value of unsupportedValues) {
        const colors = resolveThemeColors(
          'dark',
          createStyleReader({
            '--xg-view-background': value,
            '--xg-view-grid-center': value,
            '--xg-view-grid-line': value,
          }),
        );
        expect(colors.background.getHex(), `background: ${value}`).toBe(0x202020);
        expect(colors.gridCenter.getHex(), `gridCenter: ${value}`).toBe(0x444444);
        expect(colors.gridLine.getHex(), `gridLine: ${value}`).toBe(0x888888);
      }
    } finally {
      warnSpy.mockRestore();
    }
  });
});
