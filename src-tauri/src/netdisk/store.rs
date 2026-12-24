//! 网盘账号与临时缓存账本持久化模块（`netdisk.json`），所有对外状态严格脱敏

use crate::netdisk::types::{CacheLedgerEntry, NetdiskStoreData, StoredNetdiskAccount};
use crate::store::Store;
use crate::types::{NetdiskAccountStatus, NetdiskProviderId};
use std::collections::HashSet;

/// 网盘持久化存储集合名（`netdisk.json`）
const STORE_NAME: &str = "netdisk";

/// 读取完整的网盘账号与缓存账本数据
pub fn read_netdisk_store(store: &Store) -> NetdiskStoreData {
    store.read(STORE_NAME, NetdiskStoreData::default())
}

/// 读取单个网盘账号信息
pub fn get_account(store: &Store, provider: NetdiskProviderId) -> Option<StoredNetdiskAccount> {
    read_netdisk_store(store).accounts.remove(&provider)
}

/// 保存或覆盖单个网盘账号信息
pub async fn save_account(store: &Store, account: StoredNetdiskAccount) -> Result<(), String> {
    let mut data = read_netdisk_store(store);
    data.accounts.insert(account.provider, account);
    store.write_and_flush(STORE_NAME, &data).await
}

/// 更新已存在网盘账号的部分字段
pub async fn update_account_patch<F>(
    store: &Store,
    provider: NetdiskProviderId,
    mutate: F,
) -> Result<Option<StoredNetdiskAccount>, String>
where
    F: FnOnce(&mut StoredNetdiskAccount),
{
    let mut data = read_netdisk_store(store);
    let Some(cur) = data.accounts.get_mut(&provider) else {
        return Ok(None);
    };
    mutate(cur);
    cur.provider = provider;
    let next = cur.clone();
    store.write_and_flush(STORE_NAME, &data).await?;
    Ok(Some(next))
}

/// 删除指定网盘账号及其关联的缓存账本
pub async fn remove_account(store: &Store, provider: NetdiskProviderId) -> Result<(), String> {
    let mut data = read_netdisk_store(store);
    data.accounts.remove(&provider);
    data.cache_files.retain(|f| f.provider != provider);
    store.write_and_flush(STORE_NAME, &data).await
}

/// 读取指定网盘或全部网盘的临时转存账本
pub fn get_cache_ledger(
    store: &Store,
    provider: Option<NetdiskProviderId>,
) -> Vec<CacheLedgerEntry> {
    let data = read_netdisk_store(store);
    match provider {
        Some(p) => data.cache_files.into_iter().filter(|f| f.provider == p).collect(),
        None => data.cache_files,
    }
}

/// 写入或更新一条临时转存账本记录
pub async fn record_cache_entry(store: &Store, entry: CacheLedgerEntry) -> Result<(), String> {
    let mut data = read_netdisk_store(store);
    data.cache_files
        .retain(|f| !(f.provider == entry.provider && f.file_id == entry.file_id));
    data.cache_files.push(entry);
    store.write_and_flush(STORE_NAME, &data).await
}

/// 从账本中批量移除指定网盘的已清理文件 ID
pub async fn remove_cache_entries(
    store: &Store,
    provider: NetdiskProviderId,
    file_ids: &[String],
) -> Result<(), String> {
    if file_ids.is_empty() {
        return Ok(());
    }
    let drop: HashSet<&str> = file_ids.iter().map(String::as_str).collect();
    let mut data = read_netdisk_store(store);
    data.cache_files
        .retain(|f| !(f.provider == provider && drop.contains(f.file_id.as_str())));
    store.write_and_flush(STORE_NAME, &data).await
}

/// 对 Cookie / Token 做脱敏提示，严禁输出明文凭证
pub fn mask_secret(secret: Option<&str>) -> Option<String> {
    let s = secret?.trim();
    if s.is_empty() {
        return None;
    }
    let chars: Vec<char> = s.chars().collect();
    if chars.len() <= 8 {
        Some("已配置（****）".to_string())
    } else {
        let tail: String = chars[chars.len() - 4..].iter().collect();
        Some(format!("已配置（...{tail}）"))
    }
}

/// 将内部账号结构转换为对外暴露的脱敏状态对象
pub fn to_public_account_status(
    provider: NetdiskProviderId,
    name: &str,
    supported: bool,
    account: Option<&StoredNetdiskAccount>,
    cache_file_count: usize,
    cache_dir_name: &str,
    error: Option<String>,
) -> NetdiskAccountStatus {
    let has_cred = account
        .map(|a| {
            a.cookie.as_deref().map(|s| !s.is_empty()).unwrap_or(false)
                || a.refresh_token.as_deref().map(|s| !s.is_empty()).unwrap_or(false)
        })
        .unwrap_or(false);
    let expired = account.and_then(|a| a.expired).unwrap_or(false);
    let raw_secret = account.and_then(|a| a.cookie.as_deref().or(a.refresh_token.as_deref()));

    NetdiskAccountStatus {
        provider,
        name: name.to_string(),
        supported,
        logged_in: has_cred && !expired,
        expired,
        nickname: account.and_then(|a| a.nickname.clone()),
        used_bytes: account.and_then(|a| a.used_bytes),
        total_bytes: account.and_then(|a| a.total_bytes),
        vip_type: account.and_then(|a| a.vip_type.clone()),
        credential_hint: mask_secret(raw_secret),
        cache_dir_name: cache_dir_name.to_string(),
        cache_file_count,
        checked_at: account.and_then(|a| a.checked_at),
        error,
    }
}
