// 行の ⋯ メニューを開いたとき、次の行の下に隠れて「削除」が押せなくなる不具合の回帰テスト。
// content-visibility: auto の行は描画が閉じ込められるため、開いている間は解除して前面に出す。
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const css = readFileSync(resolve(process.cwd(), 'src/style.css'), 'utf-8');

describe('row menu stays in front', () => {
  it('rows are painted lazily by default', () => {
    expect(css).toMatch(/\.request-item\s*{[^}]*content-visibility:\s*auto/);
  });
  it('an open row menu lifts its row above the rows below', () => {
    expect(css).toMatch(/\.request-item:has\(\.row-menu\[open\]\)\s*{[^}]*content-visibility:\s*visible[^}]*z-index:\s*6/);
  });
});
