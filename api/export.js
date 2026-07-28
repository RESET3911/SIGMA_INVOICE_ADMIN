import crypto from 'node:crypto';

// GET /api/export?month=YYYY-MM — 台帳の明細CSV（UTF-8 BOM付き・Excel/会計ソフト取込用）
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

const esc = (v) => {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
};

export default async function handler(req, res) {
  if (!authed(req)) return res.status(401).json({ error: '管理キーが正しくありません。' });
  const month = String(req.query.month || '');
  if (!/^\d{4}-\d{2}$/.test(month)) return res.status(400).json({ error: 'month は YYYY-MM 形式で指定してください。' });

  const rows = [];
  let cursor;
  do {
    const r = await fetch(`https://api.notion.com/v1/databases/${process.env.NOTION_DATABASE_ID}/query`, {
      method: 'POST',
      headers: notionHeaders(),
      body: JSON.stringify({
        filter: { property: '対象月', rich_text: { equals: month } },
        sorts: [{ property: '発行日', direction: 'ascending' }],
        page_size: 100,
        ...(cursor ? { start_cursor: cursor } : {}),
      }),
    });
    if (!r.ok) return res.status(500).json({ error: '台帳の照会に失敗しました。' });
    const json = await r.json();
    rows.push(...json.results);
    cursor = json.has_more ? json.next_cursor : undefined;
  } while (cursor);

  const txt = (p, k) => p[k]?.rich_text?.[0]?.plain_text || '';
  const header = [
    '受領日', '取引先名', '請求書番号', '発行日', '支払期日', '対象月',
    '税抜金額', '消費税額', '税込金額', '源泉徴収税額', '差引支払額',
    '税率区分', '登録番号', '免税事業者', '支払ステータス', '要確認', '備考',
  ];
  const lines = [header.join(',')];
  for (const page of rows) {
    const p = page.properties;
    lines.push([
      (p['受領日'].date?.start || '').slice(0, 10),
      txt(p, '取引先名'),
      txt(p, '請求書番号'),
      p['発行日'].date?.start || '',
      p['支払期日'].date?.start || '',
      txt(p, '対象月'),
      p['税抜金額'].number ?? '',
      p['消費税額'].number ?? '',
      p['税込金額'].number ?? '',
      p['源泉徴収税額']?.number ?? 0,
      p['差引支払額']?.number ?? '',
      p['税率区分'].select?.name || '',
      txt(p, '登録番号'),
      p['免税事業者'].checkbox ? '1' : '0',
      p['支払ステータス'].select?.name || '',
      p['要確認']?.checkbox ? '1' : '0',
      txt(p, '備考'),
    ].map(esc).join(','));
  }

  const csv = '﻿' + lines.join('\r\n'); // BOM付きUTF-8（Excelの文字化け防止）
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename=invoice_${month}.csv`);
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).send(csv);
}
