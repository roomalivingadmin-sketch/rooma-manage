# 部署步骤

`<REF>` 是 Supabase 专案代码，`<网址>` 是网页网址，例如 `https://manage.roomaliving.my`。

## 1. Supabase（资料库、照片、API）

正式专案：`rooma-manage`（新加坡，代码 `umrsafvsnnraxfagksee`）。不要用 rooma-prod。

1. 依次执行 `supabase/migrations/` 内的档案。第三个会自动产生两把钥匙，存入 Supabase Vault：
   - `rooma_data_key`：加密门锁资料。**到 Dashboard → Integrations → Vault 看一次，抄一份放在密码管理器。** 遗失后已保存的门锁资料无法解开。
   - `rooma_cron_secret`：排程用，不用理会。
2. 部署 Edge Function `api`，关闭 JWT 检查（登入由系统自己的 API 检查）：

```
npx supabase link --project-ref umrsafvsnnraxfagksee
npx supabase functions deploy api --no-verify-jwt
```

3. 开 `https://umrsafvsnnraxfagksee.supabase.co/functions/v1/api/health`，看到 `{"ok":true}` 才算成功。

Edge Functions → Secrets 可以放的设定（不放就用预设值）：

| 名称 | 用途 |
|---|---|
| `APP_URL` `ALLOWED_ORIGINS` | 换网域时填新网址 |
| `RESEND_API_KEY` `EMAIL_FROM` | 寄 Email，见第 3 步 |
| `DATA_KEY` `CRON_SECRET` | 不想用 Vault 时才填 |
| `S3_*` | 第二备份位置，见第 6 步 |

## 2. 网页

推送到 `main` 后，GitHub Actions「Deploy web」会自动更新 GitHub Pages。API 网址写在 `web/public/config.js`。

## 3. Email（Resend）

1. 开 Resend 账户，新增你的网域，依它的指示到网域 DNS 加记录，等状态变成 Verified。
2. 建立 API key，填回第 1 步的 `RESEND_API_KEY`；`EMAIL_FROM` 例如 `ROOMA MANAGE <noreply@roomaliving.my>`。

这步可以不做：注册本来就用一次性链接。未接通时，忘记密码要由管理员建立重设链接。

## 4. 第一位管理员

SQL Editor 执行（只有系统还没有管理员时才有效）：

```sql
select rooma.bootstrap_admin('你的 Email', '<网址>');
```

打开回传的链接设定密码。链接 24 小时内有效，只能用一次。

## 5. 每日备份和逾期费

把 `supabase/cron.sql` 内两个值换成你的，在 SQL Editor 执行一次。隔天到「备份还原」页确认出现一份「自动」备份。

## 6. 第二备份位置（建议）

开 Cloudflare R2、Backblaze B2 或 AWS S3 的私有 bucket，把 `S3_*` 五个值加到 Secrets。「备份还原」页的黄色提示消失才算接通。

## 7. 上线前检查

- [ ] 管理员登入，填收款银行资料、维修价目、账单到期天数
- [ ] 用自己的另一个 Email 走一次：一次性链接注册 → 新增单位 → 报修 → 派工 → 完工 → 账单 → 收据
- [ ] 用真 iPhone 和 Android 各拍照上传一次
- [ ] 做一次备份，并用 `scripts/download-backup.mjs` 下载到电脑
- [ ] 正式开放前还原到测试之前的备份，清走试用资料
