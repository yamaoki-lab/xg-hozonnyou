import { describe, expect, it } from 'vitest';
import { XG_VIEW_TAG_NAME } from './xg-view.ts';

describe('xg-view', () => {
  it('カスタム要素のタグ名を定義する', () => {
    expect(XG_VIEW_TAG_NAME).toBe('xg-view');
  });
});
