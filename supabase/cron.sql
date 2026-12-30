-- 每日自动备份和逾期费。部署 API 后执行一次。密钥由 Vault 读取，不写在这里。
create extension if not exists pg_cron;
create extension if not exists pg_net;

-- 每小时第 17 分钟触发。资料备份一天只做一次（失败会在下一小时重试），其余时间复制新照片。
select cron.schedule('rooma-manage-hourly', '17 * * * *', $$
  select net.http_post(
    url := 'https://umrsafvsnnraxfagksee.supabase.co/functions/v1/api/cron',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'rooma_cron_secret')),
    body := '{}'::jsonb, timeout_milliseconds := 120000);
$$);
