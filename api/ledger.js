import crypto from 'node:crypto';

// 台帳の閲覧・ステータス操作API（管理キー必須）
//   GET   /api/ledger?month=YYYY-MM&status=未払   一覧（引数は任意、最新50件）
//   PATCH /api/ledger { id, action: paid|unpaid|hold|return, reason? }
//     return(差戻し)は理由必須。取引先へ再提出案内メールを送る（Resend設定時）
const NOTION_VERSION = '2022-06-28';
const FORM_BASE = 'https://sigma-invoice.vercel.app/?t=';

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

const txt = (p, k) => p[k]?.rich_text?.[0]?.plain_text || '';
function toEntry(page) {
  const p = page.properties;
  return {
    id: page.id,
    title: p['名前'].title[0]?.plain_text || '',
    vendor: txt(p, '取引先名'),
    invoiceNo: txt(p, '請求書番号'),
    issueDate: p['発行日'].date?.start || '',
    dueDate: p['支払期日'].date?.start || '',
    month: txt(p, '対象月'),
    amountInc: p['税込金額'].number || 0,
    withholding: p['源泉徴収税額']?.number || 0,
    netAmount: p['差引支払額']?.number || p['税込金額'].number || 0,
    status: p['支払ステータス'].select?.name || '未払',
    needsReview: p['要確認']?.checkbox || false,
    filePath: txt(p, 'ファイルパス'),
    email: p['連絡先メール'].email || '',
    returnReason: txt(p, '差戻し理由'),
    url: page.url,
  };
}

async function sendMail(to, subject, text) {
  if (!process.env.RESEND_API_KEY || !to?.length || !to.every(Boolean)) return;
  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: process.env.NOTIFY_FROM || 'SiG INVOICE <onboarding@resend.dev>', to, subject, text }),
    });
    if (!r.ok) console.error('Resend error:', await r.text());
  } catch (e) { console.error('Resend error:', e); }
}

// 差戻しメール用に、取引先マスタから有効トークンを引く
async function vendorToken(name) {
  const r = await fetch(`https://api.notion.com/v1/databases/${process.env.VENDORS_DB_ID}/query`, {
    method: 'POST',
    headers: notionHeaders(),
    body: JSON.stringify({
      filter: { and: [
        { property: '取引先名', title: { equals: name } },
        { property: 'ステータス', select: { equals: '有効' } },
      ] },
      page_size: 1,
    }),
  });
  if (!r.ok) return '';
  const page = (await r.json()).results?.[0];
  return page ? (page.properties['トークン'].rich_text[0]?.plain_text || '') : '';
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!authed(req)) return res.status(401).json({ error: '管理キーが正しくありません。' });

  const db = process.env.NOTION_DATABASE_ID;

  if (req.method === 'GET') {
    const and = [];
    if (/^\d{4}-\d{2}$/.test(String(req.query.month || ''))) {
      and.push({ property: '対象月', rich_text: { equals: req.query.month } });
    }
    if (['未払', '支払済', '保留', '差戻し'].includes(String(req.query.status || ''))) {
      and.push({ property: '支払ステータス', select: { equals: req.query.status } });
    }
    const r = await fetch(`https://api.notion.com/v1/databases/${db}/query`, {
      method: 'POST',
      headers: notionHeaders(),
      body: JSON.stringify({
        ...(and.length ? { filter: { and } } : {}),
        sorts: [{ property: '受領日', direction: 'descending' }],
        page_size: 50,
      }),
    });
    if (!r.ok) return res.status(500).json({ error: '台帳の取得に失敗しました。' });
    return res.status(200).json({ entries: (await r.json()).results.map(toEntry) });
  }

  if (req.method === 'PATCH') {
    const { id, action, reason } = req.body || {};
    if (!id || !/^[0-9a-f-]{32,36}$/.test(id)) return res.status(400).json({ error: 'idが不正です。' });

    const STATUS = { paid: '支払済', unpaid: '未払', hold: '保留', return: '差戻し' };
    const status = STATUS[action];
    if (!status) return res.status(400).json({ error: 'actionが不正です。' });
    const cleanReason = String(reason || '').trim().slice(0, 500);
    if (action === 'return' && !cleanReason) return res.status(400).json({ error: '差戻し理由を入力してください。' });

    const properties = { '支払ステータス': { select: { name: status } } };
    if (action === 'return') properties['差戻し理由'] = { rich_text: [{ text: { content: cleanReason } }] };

    const r = await fetch(`https://api.notion.com/v1/pages/${id}`, {
      method: 'PATCH',
      headers: notionHeaders(),
      body: JSON.stringify({ properties }),
    });
    if (!r.ok) {
      console.error('ledger update failed:', await r.text());
      return res.status(500).json({ error: '更新に失敗しました。' });
    }
    const entry = toEntry(await r.json());

    if (action === 'return' && entry.email) {
      const token = await vendorToken(entry.vendor);
      await sendMail(
        [entry.email],
        `【差戻し】請求書の修正をお願いします（${entry.invoiceNo}）`,
        `${entry.vendor} 様\n\nご提出いただいた請求書（請求書番号 ${entry.invoiceNo} / 受付番号 ${entry.title}）について、以下の理由により差し戻しいたします。\n\n理由: ${cleanReason}\n\nお手数ですが、修正のうえ下記フォームから再提出をお願いします。\n${token ? FORM_BASE + token : '（提出URLは別途ご案内済みのものをご利用ください）'}\n\n※本メールは SiG INVOICE FORM から自動送信されています。`
      );
    }
    return res.status(200).json({ entry });
  }

  return res.status(405).json({ error: 'Method Not Allowed' });
}
