-- 每日自動備份和逾期費。部署 API 後執行一次。密鑰由 Vault 讀取，不寫在這裡。
create extension if not exists pg_cron;
create extension if not exists pg_net;

-- 每小時第 17 分鐘觸發。資料備份一天只做一次（失敗會在下一小時重試），其餘時間複製新照片。
select cron.schedule('rooma-manage-hourly', '17 * * * *', $$
  select net.http_post(
    url := 'https://umrsafvsnnraxfagksee.supabase.co/functions/v1/api/cron',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'rooma_cron_secret')),
    body := '{}'::jsonb, timeout_milliseconds := 120000);
$$);
