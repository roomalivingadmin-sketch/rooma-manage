# ROOMA MANAGE

出租房屋管理与维修系统。屋主、师傅、管理员用各自账户登入，手机和电脑共用同一份云端资料。

- [部署步骤](docs/DEPLOY.md)
- [管理员操作手册](docs/ADMIN_MANUAL.md)
- [备份与故障还原](docs/RECOVERY.md)
- [验收和测试结果](docs/ACCEPTANCE.md)

## 架构

| 层 | 做法 | 位置 |
|---|---|---|
| 网页 | React，中文／马来文／英文，浅色／深色 | `web/` |
| API | Supabase Edge Function（函数名 `api`） | `server/src/` → 打包到 `supabase/functions/api/index.js` |
| 资料库 | PostgreSQL，schema `rooma`（不公开） | `supabase/migrations/` |
| 照片、收据 | Supabase Storage 私有空间 `rooma-files` | `server/src/storage.ts` |
| 备份 | 私有空间 `rooma-backup`；可加第二位置（S3 相容） | `server/src/backup.ts` |
| Email | Resend | `server/src/mail.ts` |
| 排程 | pg_cron 每小时呼叫 `/cron` | `supabase/cron.sql` |

## 资料表

| 范围 | 资料表 |
|---|---|
| 账户 | `users` `sessions` `email_tokens` `rate_limits` |
| 房屋、服务期 | `units` `unit_contacts` `plans` `service_periods` `referral_rewards` |
| 维修 | `tickets` `visits` `ticket_items` `approvals` `price_items` `price_history` `files` |
| 行程 | `itineraries` `itinerary_stops` |
| 账单、财务 | `bills` `bill_items` `payments` `ledger_entries` `staff` `payouts` |
| 系统 | `settings` `audit_logs` `backups` `job_runs` |

金额全部以「仙」整数保存。日期以马来西亚时间计算。

## 角色权限

| 资料 | 管理员 | 屋主 | 师傅 |
|---|---|---|---|
| 房屋、工单 | 全部 | 自己的 | 获派的；待接工单最多 10 张，只看地区和问题 |
| 门锁／进门资料 | 可看，每次留纪录 | 可填、可更新，不回显 | 获派而且还未完工才可看，每次留纪录 |
| 联络人电话 | 全部 | 自己的 | 获派而且还未完工 |
| 维修价目 | 建立、修改 | 看账单上的收费 | 只能选，不能改价 |
| 材料／特殊报价同意 | 看纪录，不能代屋主同意 | 同意或不同意 | 看状态 |
| 账单、收据 | 全部、核对 | 自己的 | 无 |
| 收支、师傅分账、地区、设定、备份、操作纪录 | 全部 | 无 | 无 |

资料库直接保证的规则（即使程式出错也挡得住）：每张账单只有一笔逾期费、同一工单只有一张有效维修账单、工钱必须来自价目表、
收支和操作纪录只能新增、每笔账只能冲销一次、每位新屋主只发一次介绍奖励。

## 开发

需要 Node 22 和 PostgreSQL 16。

```
npm ci
npm run typecheck
npm test          # 自动测试；TEST_PG=postgres://账号:密码@127.0.0.1:5432（会建立并删除 rooma_test）
npm run build     # 网页 + API
npm run e2e       # 真浏览器完整流程；CHROME=Chrome 路径
```

改了 `server/src` 之后必须 `npm run build:api` 再部署。测试账户只存在测试资料库，正式迁移档不含任何客户、房屋或账单。
