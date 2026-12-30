# 部署步驟

`<REF>` 是 Supabase 專案代碼，`<網址>` 是網頁網址，例如 `https://manage.roomaliving.my`。

## 1. Supabase（資料庫、照片、API）

正式專案：`rooma-manage`（新加坡，代碼 `umrsafvsnnraxfagksee`）。不要用 rooma-prod。

1. 依次執行 `supabase/migrations/` 內的檔案。第三個會自動產生兩把鑰匙，存入 Supabase Vault：
   - `rooma_data_key`：加密門鎖資料。**到 Dashboard → Integrations → Vault 看一次，抄一份放在密碼管理器。** 遺失後已儲存的門鎖資料無法解開。
   - `rooma_cron_secret`：排程用，不用理會。
2. 部署 Edge Function `api`，關閉 JWT 檢查（登入由系統自己的 API 檢查）：

```
npx supabase link --project-ref umrsafvsnnraxfagksee
npx supabase functions deploy api --no-verify-jwt
```

3. 開 `https://umrsafvsnnraxfagksee.supabase.co/functions/v1/api/health`，看到 `{"ok":true}` 才算成功。

Edge Functions → Secrets 可以放的設定（不放就用預設值）：

| 名稱 | 用途 |
|---|---|
| `APP_URL` `ALLOWED_ORIGINS` | 換網域時填新網址 |
| `RESEND_API_KEY` `EMAIL_FROM` | 寄 Email，見第 3 步 |
| `DATA_KEY` `CRON_SECRET` | 不想用 Vault 時才填 |
| `S3_*` | 第二備份位置，見第 6 步 |

## 2. 網頁

推送到 `main` 後，GitHub Actions「Deploy web」會自動更新 GitHub Pages。API 網址寫在 `web/public/config.js`。

## 3. Email（Resend）

1. 開 Resend 帳戶，新增你的網域，依它的指示到網域 DNS 加記錄，等狀態變成 Verified。
2. 建立 API key，填回第 1 步的 `RESEND_API_KEY`；`EMAIL_FROM` 例如 `ROOMA MANAGE <noreply@roomaliving.my>`。

未完成這步之前：屋主不能自行註冊或自行重設密碼，畫面會明確說明。管理員仍可建立邀請和重設連結，自己傳給對方。

## 4. 第一位管理員

SQL Editor 執行（只有系統還沒有管理員時才有效）：

```sql
select rooma.bootstrap_admin('你的 Email', '<網址>');
```

打開回傳的連結設定密碼。連結 24 小時內有效，只能用一次。

## 5. 每日備份和逾期費

把 `supabase/cron.sql` 內兩個值換成你的，在 SQL Editor 執行一次。隔天到「備份還原」頁確認出現一份「自動」備份。

## 6. 第二備份位置（建議）

開 Cloudflare R2、Backblaze B2 或 AWS S3 的私有 bucket，把 `S3_*` 五個值加到 Secrets。「備份還原」頁的黃色提示消失才算接通。

## 7. 上線前檢查

- [ ] 管理員登入，填收款銀行資料、維修價目、帳單到期天數
- [ ] 用自己的另一個 Email 走一次：註冊 → 批准 → 新增單位 → 報修 → 派工 → 完工 → 帳單 → 收據
- [ ] 用真 iPhone 和 Android 各拍照上載一次
- [ ] 做一次備份，並用 `scripts/download-backup.mjs` 下載到電腦
- [ ] 正式開放前還原到測試之前的備份，清走試用資料
