# SiG INVOICE ADMIN

SiG INVOICE FORM の管理コンソール。**SiGMa HUB には掲載しない**(管理者専用)。

- 取引先の新規登録と提出トークンの発行(URLコピー付き)
- トークンの失効 / 有効化 / 再発行(再デプロイ不要・即時反映 ※フォーム側キャッシュ最大60秒)
- テンプレート設定(登録番号・連絡先メール・税率区分・支払期日ルール・源泉対象)
  → 提出フォームに自動プリフィルされ、取引先は毎回入力しなくてよい
- **受領一覧**(`api/ledger.js`): 台帳の閲覧、支払済/保留/未払の切替、理由付き差戻し(取引先へ再提出案内メール ※Resend設定時)
- **ファイルビューワ**(`file.html` + `api/file.js`): private Blob の請求書を管理キー認証付きでストリーム表示・ダウンロード。台帳の「ファイル」リンクの行き先

データの実体は Notion の「取引先マスタ」「請求書台帳」DB。Notion 上で直接編集しても同じように動く。

## 認証

`ADMIN_KEY` 環境変数との一致を全APIで要求(タイミングセーフ比較)。
キーはブラウザの sessionStorage にのみ保持(タブを閉じると消える)。

## 環境変数

| 変数 | 内容 |
|---|---|
| `ADMIN_KEY` | 管理キー(`openssl rand -hex 24` で生成) |
| `NOTION_TOKEN` | Notion インテグレーションシークレット(フォームと同じ) |
| `VENDORS_DB_ID` | 取引先マスタDBのID(フォームと同じ) |
| `NOTION_DATABASE_ID` | 請求書台帳DBのID(受領一覧用) |
| `BLOB_READ_WRITE_TOKEN` | private Blob ストア `sigma-invoice-docs` のトークン(ビューワ用) |
| `RESEND_API_KEY` / `NOTIFY_FROM` | 差戻しメール送信(任意) |

## デプロイ

```bash
vercel link --yes --project sigma-invoice-admin
vercel deploy --prod --yes
```
