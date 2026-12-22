import { describe, expect, it, vi } from 'vitest';
import {
  getViewerMessages,
  resolveLangFromElement,
  toViewerLanguage,
  type LangElementLike,
} from './locale.ts';

describe('resolveLangFromElement', () => {
  it('要素自身の lang 属性を最優先で返す', () => {
    const parent: LangElementLike = { lang: 'en' };
    const el: LangElementLike = { lang: 'ja-JP', parentElement: parent };
    expect(resolveLangFromElement(el, 'en')).toBe('ja-JP');
  });

  it('親要素や Shadow DOM のホスト要素を遡って lang 属性を継承する', () => {
    const outerHost: LangElementLike = { lang: 'en-US' };
    const shadowRoot = { host: outerHost };
    const container: LangElementLike = {
      lang: '',
      getRootNode: () => shadowRoot,
    };
    const el: LangElementLike = {
      lang: '   ',
      parentElement: container,
    };
    expect(resolveLangFromElement(el, 'ja')).toBe('en-US');
  });

  it('祖先に見つからない場合は ownerDocument の html[lang], 次にフォールバックを使う', () => {
    const elWithDoc: LangElementLike = {
      lang: '',
      ownerDocument: { documentElement: { lang: 'ja' } },
    };
    expect(resolveLangFromElement(elWithDoc, 'en')).toBe('ja');

    const elWithoutDoc: LangElementLike = { lang: '' };
    expect(resolveLangFromElement(elWithoutDoc, 'en-GB')).toBe('en-GB');
  });

  it('循環参照のある疑似ツリーや host を持たないルートでも安全にフォールバックする', () => {
    const node: { lang: string; parentElement?: LangElementLike } = { lang: '' };
    node.parentElement = node;
    expect(resolveLangFromElement(node, 'en')).toBe('en');

    const detached: LangElementLike = {
      lang: '',
      getRootNode: () => ({ host: 'not-an-object' }),
    };
    expect(resolveLangFromElement(detached, 'en')).toBe('en');

    const primitiveRoot: LangElementLike = {
      lang: '',
      getRootNode: () => 'not-an-object',
    };
    expect(resolveLangFromElement(primitiveRoot, 'en')).toBe('en');

    // fallbackLang 省略時は navigator.language, 環境未定義時は最終既定値 'ja' へ落ちる.
    try {
      vi.stubGlobal('navigator', { language: 'en-US' });
      expect(resolveLangFromElement(null)).toBe('en-US');

      vi.stubGlobal('navigator', undefined);
      expect(resolveLangFromElement(null)).toBe('ja');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('toViewerLanguage / getViewerMessages', () => {
  it('BCP 47 タグを ja / en へ正規化し, 対応するアクセシビリティラベルを返す', () => {
    expect(toViewerLanguage('ja')).toBe('ja');
    expect(toViewerLanguage(' ja ')).toBe('ja');
    expect(toViewerLanguage('ja-JP')).toBe('ja');
    expect(toViewerLanguage('JA_jp')).toBe('ja');
    expect(toViewerLanguage('en-US')).toBe('en');
    expect(toViewerLanguage('fr-FR')).toBe('en');

    expect(getViewerMessages('ja-JP').canvasLabel).toBe('3D マップビューワ');
    expect(getViewerMessages('en-US').canvasLabel).toBe('3D map viewer');
  });
});
