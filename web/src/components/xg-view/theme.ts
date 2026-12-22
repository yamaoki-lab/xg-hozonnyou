import { Color } from 'three';
import type { XgTheme } from './types.ts';

// 親デザインシステムから配色を上書きするための CSS カスタムプロパティ名.
export const XG_VIEW_CSS_VARS = {
  background: '--xg-view-background',
  gridCenter: '--xg-view-grid-center',
  gridLine: '--xg-view-grid-line',
} as const;

export interface CssPropertyReader {
  getPropertyValue(name: string): string;
}

export interface ViewerThemeColors {
  readonly background: Color;
  readonly gridCenter: Color;
  readonly gridLine: Color;
}

// XG 既定値 (暗背景は旧 ThreeViewer の 0x202020, グリッド色は Three.js GridHelper 既定値に揃える).
const DEFAULT_COLORS: Record<
  XgTheme,
  { readonly background: string; readonly gridCenter: string; readonly gridLine: string }
> = {
  dark: {
    background: '#202020',
    gridCenter: '#444444',
    gridLine: '#888888',
  },
  light: {
    background: '#ffffff',
    gridCenter: '#444444',
    gridLine: '#888888',
  },
};

// Three.js の Color.setStyle は未対応形式のとき既存の色を変更しない.
// 初期値の異なる 2 つの Color へ適用し, 結果が一致したときのみ解釈成功とみなす.
function parseThreeColor(value: string): Color | null {
  const black = new Color(0x000000);
  const white = new Color(0xffffff);
  black.setStyle(value);
  white.setStyle(value);
  return black.equals(white) ? black : null;
}

function resolveColor(raw: string | undefined, fallback: string): Color {
  const trimmed = raw?.trim() ?? '';
  if (trimmed.length === 0) {
    return new Color(fallback);
  }
  return parseThreeColor(trimmed) ?? new Color(fallback);
}

// テーマと CSS カスタムプロパティから Three.js の背景色・グリッド色を解決する.
// 未指定または Three.js が解釈できない値は XG 既定値へフォールバックする.
export function resolveThemeColors(
  theme: XgTheme,
  styleSource?: CssPropertyReader | null,
): ViewerThemeColors {
  const defaults = DEFAULT_COLORS[theme];
  return {
    background: resolveColor(
      styleSource?.getPropertyValue(XG_VIEW_CSS_VARS.background),
      defaults.background,
    ),
    gridCenter: resolveColor(
      styleSource?.getPropertyValue(XG_VIEW_CSS_VARS.gridCenter),
      defaults.gridCenter,
    ),
    gridLine: resolveColor(
      styleSource?.getPropertyValue(XG_VIEW_CSS_VARS.gridLine),
      defaults.gridLine,
    ),
  };
}
