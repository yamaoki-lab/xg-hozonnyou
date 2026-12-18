import { describe, expect, it } from 'vitest';
import { resolveThemeColors, XG_VIEW_CSS_VARS, type CssPropertyReader } from './theme.ts';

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

  it('CSS カスタムプロパティで背景色とグリッド色を上書きできる', () => {
    const style = createStyleReader({
      [XG_VIEW_CSS_VARS.background]: ' #102030 ',
      [XG_VIEW_CSS_VARS.gridCenter]: 'rgb(255, 0, 0)',
      [XG_VIEW_CSS_VARS.gridLine]: '#00ff00',
    });

    const colors = resolveThemeColors('dark', style);
    expect(colors.background.getHex()).toBe(0x102030);
    expect(colors.gridCenter.getHex()).toBe(0xff0000);
    expect(colors.gridLine.getHex()).toBe(0x00ff00);
  });

  it('不正な色文字列や空文字は既定値へフォールバックする', () => {
    const style = createStyleReader({
      [XG_VIEW_CSS_VARS.background]: 'not-a-color',
      [XG_VIEW_CSS_VARS.gridCenter]: '   ',
      [XG_VIEW_CSS_VARS.gridLine]: 'var(--missing)',
    });

    const colors = resolveThemeColors('light', style);
    expect(colors.background.getHex()).toBe(0xffffff);
    expect(colors.gridCenter.getHex()).toBe(0x444444);
    expect(colors.gridLine.getHex()).toBe(0x888888);
  });
});
