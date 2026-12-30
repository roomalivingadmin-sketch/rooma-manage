-- 加密鑰匙和排程密鑰：在資料庫內隨機產生，存入 Vault，不經任何人手。已存在就不改。
do $$ begin
  if to_regclass('vault.secrets') is not null then
    if not exists (select 1 from vault.secrets where name = 'rooma_data_key') then
      perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'base64'), 'rooma_data_key', 'ROOMA MANAGE 門鎖資料加密鑰匙：必須另外保存');
    end if;
    if not exists (select 1 from vault.secrets where name = 'rooma_cron_secret') then
      perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'rooma_cron_secret', 'ROOMA MANAGE 排程密鑰');
    end if;
  end if;
end $$;
