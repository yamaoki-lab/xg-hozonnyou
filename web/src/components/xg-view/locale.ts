// <xg-view> が内部ラベルに用いる対応言語.
export type ViewerLanguage = 'ja' | 'en';

export interface ViewerMessages {
  readonly canvasLabel: string;
}

// DOM 実装に依存せずテストできるよう, lang 探索に必要な最小限の要素インタフェースを切り出す.
export interface LangElementLike {
  readonly lang?: string;
  readonly parentElement?: LangElementLike | null;
  readonly ownerDocument?: { readonly documentElement?: { readonly lang?: string } | null } | null;
  getRootNode?: () => unknown;
}

const MESSAGES: Record<ViewerLanguage, ViewerMessages> = {
  ja: {
    canvasLabel: '3D マップビューワ',
  },
  en: {
    canvasLabel: '3D map viewer',
  },
};

function readNormalizedLang(value: string | undefined): string | null {
  if (!value) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function getShadowHost(node: LangElementLike): LangElementLike | null {
  const root = node.getRootNode?.();
  if (root && typeof root === 'object' && 'host' in root) {
    const host = (root as { readonly host?: unknown }).host;
    // ShadowRoot.host 以外のプリミティブ値が紛れ込んだ場合に備えてオブジェクトのみ受け取る.
    if (host && typeof host === 'object') {
      return host as LangElementLike;
    }
  }
  return null;
}

// 要素自身から親要素・Shadow DOM のホスト・文書ルートへ遡り, 最初に見つかった lang 属性を返す.
// 空文字の lang="" は未指定と同等に扱い祖先へ遡る.
// 見つからない場合はフォールバック (既定は環境の言語, 最終的に 'ja') を返す.
export function resolveLangFromElement(
  element: LangElementLike | null | undefined,
  fallbackLang?: string,
): string {
  const visited = new Set<LangElementLike>();
  let current: LangElementLike | null | undefined = element;

  while (current && !visited.has(current)) {
    visited.add(current);
    const direct = readNormalizedLang(current.lang);
    if (direct !== null) {
      return direct;
    }
    if (current.parentElement) {
      current = current.parentElement;
      continue;
    }
    const host = getShadowHost(current);
    if (host) {
      current = host;
      continue;
    }
    break;
  }

  const docLang = readNormalizedLang(element?.ownerDocument?.documentElement?.lang);
  if (docLang !== null) {
    return docLang;
  }

  const explicitFallback = readNormalizedLang(fallbackLang);
  if (explicitFallback !== null) {
    return explicitFallback;
  }

  const navLang =
    typeof navigator !== 'undefined' ? readNormalizedLang(navigator.language) : null;
  return navLang ?? 'ja';
}

// BCP 47 言語タグをビューワ内部の対応言語へ正規化する.
export function toViewerLanguage(langTag: string): ViewerLanguage {
  const primary = langTag.trim().toLowerCase().split(/[-_]/, 1)[0];
  return primary === 'ja' ? 'ja' : 'en';
}

// 指定された言語タグに対応する最小アクセシビリティラベル群を返す.
export function getViewerMessages(langTag: string): ViewerMessages {
  return MESSAGES[toViewerLanguage(langTag)];
}
