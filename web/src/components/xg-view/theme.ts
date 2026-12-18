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

const HEX_COLOR_PATTERN = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const FUNC_COLOR_PATTERN = /^(?:rgb|rgba|hsl|hsla)\(\s*[\d.%\s,/+-]+\)$/i;

function isValidCssColor(value: string): boolean {
  if (typeof CSS !== 'undefined' && typeof CSS.supports === 'function') {
    return CSS.supports('color', value);
  }
  return HEX_COLOR_PATTERN.test(value) || FUNC_COLOR_PATTERN.test(value);
}

function resolveColor(raw: string | undefined, fallback: string): Color {
  const trimmed = raw?.trim() ?? '';
  if (trimmed.length > 0 && isValidCssColor(trimmed)) {
    return new Color(trimmed);
  }
  return new Color(fallback);
}

// テーマと CSS カスタムプロパティから Three.js の背景色・グリッド色を解決する.
// 未指定または不正な値は XG 既定値へフォールバックする.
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
