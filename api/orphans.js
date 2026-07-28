import crypto from 'node:crypto';
import { list, del } from '@vercel/blob';

// 孤児ファイル管理（管理キー必須）
//   GET    /api/orphans           台帳に紐づかないBlobを検出
//   DELETE /api/orphans { p }     指定した孤児ファイルを削除
const NOTION_VERSION = '2022-06-28';

function authed(req) {
  const given = String(req.headers['x-admin-key'] || '');
  const expected = process.env.ADMIN_KEY || '';
  if (!given || !expected) return false;
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

const notionHeaders = () => ({
  Authorization: `Bearer ${process.env.NOTION_TOKEN}`,
  'Notion-Version': NOTION_VERSION,
  'Content-Type': 'application/json',
});

// 台帳の全ファイルパスを収集（ページネーション対応）
async function ledgerPaths() {
  const paths = new Set();
  let cursor;
  do {
    const r = await fetch(`https://api.notion.com/v1/databases/${process.env.NOTION_DATABASE_ID}/query`, {
      method: 'POST',
      headers: notionHeaders(),
      body: JSON.stringify({ page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) }),
    });
    if (!r.ok) throw new Error(await r.text());
    const json = await r.json();
    for (const page of json.results) {
      const p = page.properties['ファイルパス']?.rich_text?.[0]?.plain_text;
      if (p) paths.add(p);
    }
    cursor = json.has_more ? json.next_cursor : undefined;
  } while (cursor);
  return paths;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!authed(req)) return res.status(401).json({ error: '管理キーが正しくありません。' });

  if (req.method === 'GET') {
    let known;
    try { known = await ledgerPaths(); }
    catch (e) { console.error(e); return res.status(500).json({ error: '台帳の照会に失敗しました。' }); }

    const orphans = [];
    let cursor;
    do {
      const page = await list({ access: 'private', limit: 1000, ...(cursor ? { cursor } : {}) });
      for (const b of page.blobs) {
        if (!known.has(b.pathname)) {
          orphans.push({ pathname: b.pathname, size: b.size, uploadedAt: b.uploadedAt });
        }
      }
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);

    return res.status(200).json({ orphans, ledgerCount: known.size });
  }

  if (req.method === 'DELETE') {
    const p = String((req.body || {}).p || '');
    if (!/^invoices\/\d{4}\/\d{2}\/[^\s]+\.(pdf|jpg|jpeg|png)$/u.test(p)) {
      return res.status(400).json({ error: 'パスが不正です。' });
    }
    // 念のため台帳に紐づいていないことを再確認してから消す
    let known;
    try { known = await ledgerPaths(); }
    catch (e) { console.error(e); return res.status(500).json({ error: '台帳の照会に失敗しました。' }); }
    if (known.has(p)) return res.status(400).json({ error: 'このファイルは台帳に紐づいています。削除できません。' });

    await del(p, { access: 'private' });
    return res.status(200).json({ ok: true });
  }

  return res.status(405).json({ error: 'Method Not Allowed' });
}
