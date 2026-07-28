import crypto from 'node:crypto';
import { get } from '@vercel/blob';

// POST /api/file { p: pathname } — private Blob を認証付きでストリーム返却
// 台帳の「ファイル」リンク → file.html → このAPI という流れで閲覧する。
function authed(req) {
  const given = String(req.headers['x-admin-key'] || '');
  const expected = process.env.ADMIN_KEY || '';
  if (!given || !expected) return false;
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

const TYPES = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png' };

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method Not Allowed' });
  if (!authed(req)) return res.status(401).json({ error: '管理キーが正しくありません。' });

  const p = String((req.body || {}).p || '');
  if (!/^invoices\/\d{4}\/\d{2}\/[^\s]+\.(pdf|jpg|jpeg|png)$/u.test(p)) {
    return res.status(400).json({ error: 'パスが不正です。' });
  }

  const result = await get(p, { access: 'private' });
  if (!result) return res.status(404).json({ error: 'ファイルが見つかりません。' });

  const ext = p.split('.').pop().toLowerCase();
  res.setHeader('Content-Type', TYPES[ext] || 'application/octet-stream');
  res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(p.split('/').pop())}`);

  const reader = result.stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    res.write(Buffer.from(value));
  }
  res.end();
}
