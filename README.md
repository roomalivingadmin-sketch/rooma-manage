# ROOMA MANAGE

出租房屋管理與維修系統。屋主、師傅、管理員用各自帳戶登入，手機和電腦共用同一份雲端資料。

- [部署步驟](docs/DEPLOY.md)
- [管理員操作手冊](docs/ADMIN_MANUAL.md)
- [備份與故障還原](docs/RECOVERY.md)
- [驗收和測試結果](docs/ACCEPTANCE.md)

## 架構

| 層 | 做法 | 位置 |
|---|---|---|
| 網頁 | React，中文／馬來文／英文，淺色／深色 | `web/` |
| API | Supabase Edge Function（函數名 `api`） | `server/src/` → 打包到 `supabase/functions/api/index.js` |
| 資料庫 | PostgreSQL，schema `rooma`（不公開） | `supabase/migrations/` |
| 照片、收據 | Supabase Storage 私有空間 `rooma-files` | `server/src/storage.ts` |
| 備份 | 私有空間 `rooma-backup`；可加第二位置（S3 相容） | `server/src/backup.ts` |
| Email | Resend | `server/src/mail.ts` |
| 排程 | pg_cron 每小時呼叫 `/cron` | `supabase/cron.sql` |

## 資料表

| 範圍 | 資料表 |
|---|---|
| 帳戶 | `users` `sessions` `email_tokens` `rate_limits` |
| 房屋、服務期 | `units` `unit_contacts` `plans` `service_periods` `referral_rewards` |
| 維修 | `tickets` `visits` `ticket_items` `approvals` `price_items` `price_history` `files` |
| 行程 | `itineraries` `itinerary_stops` |
| 帳單、財務 | `bills` `bill_items` `payments` `ledger_entries` `staff` `payouts` |
| 系統 | `settings` `audit_logs` `backups` `job_runs` |

金額全部以「仙」整數保存。日期以馬來西亞時間計算。

## 角色權限

| 資料 | 管理員 | 屋主 | 師傅 |
|---|---|---|---|
| 房屋、工單 | 全部 | 自己的 | 獲派的；待接工單最多 10 張，只看地區和問題 |
| 門鎖／進門資料 | 可看，每次留紀錄 | 可填、可更新，不回顯 | 獲派而且還未完工才可看，每次留紀錄 |
| 聯絡人電話 | 全部 | 自己的 | 獲派而且還未完工 |
| 維修價目 | 建立、修改 | 看帳單上的收費 | 只能選，不能改價 |
| 材料／特殊報價同意 | 看紀錄，不能代屋主同意 | 同意或不同意 | 看狀態 |
| 帳單、收據 | 全部、核對 | 自己的 | 無 |
| 收支、員工、設定、備份、操作紀錄 | 全部 | 無 | 無 |

資料庫直接保證的規則（即使程式出錯也擋得住）：每張帳單只有一筆逾期費、同一工單只有一張有效維修帳單、工錢必須來自價目表、
收支和操作紀錄只能新增、每筆帳只能沖銷一次、每位新屋主只發一次介紹獎勵。

## 開發

需要 Node 22 和 PostgreSQL 16。

```
npm ci
npm run typecheck
npm test          # 自動測試；TEST_PG=postgres://帳號:密碼@127.0.0.1:5432（會建立並刪除 rooma_test）
npm run build     # 網頁 + API
npm run e2e       # 真瀏覽器完整流程；CHROME=Chrome 路徑
```

改了 `server/src` 之後必須 `npm run build:api` 再部署。測試帳戶只存在測試資料庫，正式遷移檔不含任何客戶、房屋或帳單。
