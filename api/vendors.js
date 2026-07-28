import crypto from 'node:crypto';

// 取引先マスタの管理API。全メソッドで x-admin-key ヘッダを要求する。
//   GET    /api/vendors            一覧
//   POST   /api/vendors            作成 { name, regNumber?, email?, taxRate?, dueRule?, note? }
//   PATCH  /api/vendors            更新 { id, action: revoke|activate|reissue|update, fields? }
const NOTION_VERSION = '2022-06-28';

const notionHeaders = () => ({
  Authorization: `Bearer ${process.env.NOTION_TOKEN}`,
  'Notion-Version': NOTION_VERSION,
  'Content-Type': 'application/json',
});

function authed(req) {
  const given = String(req.headers['x-admin-key'] || '');
  const expected = process.env.ADMIN_KEY || '';
  if (!given || !expected) return false;
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

const text = (arr) => arr?.[0]?.plain_text || '';
function toVendor(page) {
  const p = page.properties;
  return {
    id: page.id,
    name: text(p['取引先名'].title),
    token: text(p['トークン'].rich_text),
    status: p['ステータス'].select?.name || '有効',
    regNumber: text(p['登録番号'].rich_text),
    email: p['連絡先メール'].email || '',
    taxRate: p['税率区分'].select?.name || '10%',
    dueRule: p['支払期日ルール'].select?.name || '手動',
    withholding: p['源泉対象']?.checkbox || false,
    note: text(p['備考'].rich_text),
    created: page.created_time,
  };
}

const rt = (v) => (v ? [{ text: { content: v } }] : []);
function templateProps(f) {
  const props = {};
  if ('name' in f) props['取引先名'] = { title: rt(f.name) };
  if ('regNumber' in f) props['登録番号'] = { rich_text: rt(f.regNumber) };
  if ('email' in f) props['連絡先メール'] = { email: f.email || null };
  if ('taxRate' in f && ['10%', '8%', '0%', '混在'].includes(f.taxRate)) props['税率区分'] = { select: { name: f.taxRate } };
  if ('dueRule' in f && ['翌月末', '翌々月末', '手動'].includes(f.dueRule)) props['支払期日ルール'] = { select: { name: f.dueRule } };
  if ('withholding' in f) props['源泉対象'] = { checkbox: !!f.withholding };
  if ('note' in f) props['備考'] = { rich_text: rt(f.note) };
  return props;
}

function validate(f, { requireName }) {
  if (requireName && !String(f.name || '').trim()) return '取引先名は必須です。';
  if (f.regNumber && !/^T\d{13}$/.test(f.regNumber)) return '登録番号は T + 13桁の数字で入力してください。';
  if (f.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.email)) return 'メールアドレスが不正です。';
  return null;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!authed(req)) return res.status(401).json({ error: '管理キーが正しくありません。' });

  const db = process.env.VENDORS_DB_ID;

  if (req.method === 'GET') {
    const r = await fetch(`https://api.notion.com/v1/databases/${db}/query`, {
      method: 'POST',
      headers: notionHeaders(),
      body: JSON.stringify({ page_size: 100, sorts: [{ timestamp: 'created_time', direction: 'descending' }] }),
    });
    if (!r.ok) return res.status(500).json({ error: 'マスタの取得に失敗しました。' });
    const json = await r.json();
    return res.status(200).json({ vendors: json.results.map(toVendor) });
  }

  if (req.method === 'POST') {
    const f = req.body || {};
    const err = validate(f, { requireName: true });
    if (err) return res.status(400).json({ error: err });
    const token = crypto.randomBytes(16).toString('hex');
    const r = await fetch('https://api.notion.com/v1/pages', {
      method: 'POST',
      headers: notionHeaders(),
      body: JSON.stringify({
        parent: { database_id: db },
        properties: {
          ...templateProps({ taxRate: '10%', dueRule: '手動', ...f, name: String(f.name).trim() }),
          'トークン': { rich_text: rt(token) },
          'ステータス': { select: { name: '有効' } },
        },
      }),
    });
    if (!r.ok) {
      console.error('create failed:', await r.text());
      return res.status(500).json({ error: '作成に失敗しました。' });
    }
    return res.status(200).json({ vendor: toVendor(await r.json()) });
  }

  if (req.method === 'PATCH') {
    const { id, action, fields } = req.body || {};
    if (!id || !/^[0-9a-f-]{32,36}$/.test(id)) return res.status(400).json({ error: 'idが不正です。' });

    let properties;
    let reply = {};
    if (action === 'revoke') {
      properties = { 'ステータス': { select: { name: '失効' } } };
    } else if (action === 'activate') {
      properties = { 'ステータス': { select: { name: '有効' } } };
    } else if (action === 'reissue') {
      const token = crypto.randomBytes(16).toString('hex');
      properties = { 'トークン': { rich_text: rt(token) } };
      reply = { token };
    } else if (action === 'update') {
      const err = validate(fields || {}, { requireName: false });
      if (err) return res.status(400).json({ error: err });
      properties = templateProps(fields || {});
      if (!Object.keys(properties).length) return res.status(400).json({ error: '更新項目がありません。' });
    } else {
      return res.status(400).json({ error: 'actionが不正です。' });
    }

    const r = await fetch(`https://api.notion.com/v1/pages/${id}`, {
      method: 'PATCH',
      headers: notionHeaders(),
      body: JSON.stringify({ properties }),
    });
    if (!r.ok) {
      console.error('update failed:', await r.text());
      return res.status(500).json({ error: '更新に失敗しました。' });
    }
    return res.status(200).json({ vendor: toVendor(await r.json()), ...reply });
  }

  return res.status(405).json({ error: 'Method Not Allowed' });
}
