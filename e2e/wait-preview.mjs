// ステージングプレビューがこのコミットの内容で配信されるまで待つ
// (staging.yml の e2e ジョブから使う。固定 sleep 60 の置き換え)。
//
// GitHub Pages への反映は非同期の別ワークフローで、CDN (Fastly) は
// HTML/404 を max-age=600 でキャッシュする。固定時間では待ちきれず、
// 古い内容や空ボディの404の上でテストが走り、原因の分からない
// タイムアウトで落ちていた (2026-12-14 の e2e 失敗)。
//
// 確認すること:
// 1. version.json — ビルド時に workflow が埋め込むコミット SHA と
//    配信中のものが一致する (自分のブランチのビルドであることの証明)。
// 2. 深リンクの 404 — SPA 復元スクリプト入りの 404.html が返ること。
//    空ボディや別の404が返る間はアプリは起動できない。
//
// 上限 (既定12分: CDN の max-age=600 + Pages 反映の待ち) を超えたら
// 理由を表示して終了コード 1 で止める (fail fast)。

const BASE = (process.env.PREVIEW_BASE || 'https://freddiefujiwara.com/ai/staging').replace(/\/+$/, '');
const EXPECT_COMMIT = process.env.EXPECT_COMMIT || '';
const TIMEOUT_MS = Number(process.env.WAIT_PREVIEW_TIMEOUT_MS || 12 * 60 * 1000);
const INTERVAL_MS = Number(process.env.WAIT_PREVIEW_INTERVAL_MS || 15 * 1000);

// 1回分の確認。両方そろっていれば ready。そうでなければ detail に理由。
export async function checkPreview({
  base = BASE,
  expectCommit = EXPECT_COMMIT,
  fetchImpl = fetch,
  now = () => Date.now(),
} = {}) {
  const res = { ready: false, versionOk: false, deepLinkOk: false, detail: [] };
  try {
    const vres = await fetchImpl(`${base}/version.json?ts=${now()}`, { cache: 'no-store' });
    if (!vres.ok) {
      res.detail.push(`version.json: HTTP ${vres.status}`);
    } else {
      const body = await vres.json().catch(() => null);
      if (!body || typeof body.commit !== 'string') {
        res.detail.push('version.json: commit フィールドなし (旧ビルド)');
      } else if (expectCommit && body.commit !== expectCommit) {
        res.detail.push(`version.json: 配信中は ${body.commit.slice(0, 7)} (期待 ${expectCommit.slice(0, 7)})`);
      } else {
        res.versionOk = true;
      }
    }
  } catch (e) {
    res.detail.push(`version.json: ${e.message}`);
  }
  try {
    // 必ず存在しないパスへ。CDN キャッシュを避けるため毎回変える。
    const dres = await fetchImpl(`${base}/e2e-probe-${now()}`, { cache: 'no-store' });
    const text = await dres.text().catch(() => '');
    if (dres.status !== 404) {
      res.detail.push(`深リンク: HTTP ${dres.status} (404 のはず)`);
    } else if (!text.includes('spa-github-pages') || !text.includes("'staging'")) {
      res.detail.push(`深リンク: SPA復元用の404.htmlではない (本文 ${text.length} バイト)`);
    } else {
      res.deepLinkOk = true;
    }
  } catch (e) {
    res.detail.push(`深リンク: ${e.message}`);
  }
  res.ready = res.versionOk && res.deepLinkOk;
  return res;
}

async function main() {
  const deadline = Date.now() + TIMEOUT_MS;
  for (let attempt = 1; ; attempt += 1) {
    const r = await checkPreview();
    if (r.ready) {
      console.log(`preview ready (attempt ${attempt}): ${EXPECT_COMMIT.slice(0, 7)} を配信確認`);
      return;
    }
    if (Date.now() >= deadline) {
      const waited = Math.round(TIMEOUT_MS / 1000);
      console.error(`preview not propagated: ${waited} 秒待ってもプレビューがこのコミットになりません。${r.detail.join('; ')}`);
      process.exit(1);
    }
    console.log(`attempt ${attempt}: 未伝播 (${r.detail.join('; ')})。${INTERVAL_MS / 1000} 秒後に再確認`);
    await new Promise((resolve) => { setTimeout(resolve, INTERVAL_MS); });
  }
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  main();
}
