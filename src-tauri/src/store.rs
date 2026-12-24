//! 本地 JSON 文件存储模块，提供内存缓存与原子落盘，兼容 1.x 数据格式

use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// 维护内存缓存与序列化落盘锁的 JSON 存储句柄
#[derive(Clone)]
pub struct Store {
    data_dir: PathBuf,
    memory: Arc<Mutex<HashMap<String, Value>>>,
    dirty: Arc<Mutex<HashSet<String>>>,
    flush_lock: Arc<tokio::sync::Mutex<()>>,
}

impl Store {
    /// 创建指向指定数据目录的存储实例
    pub fn new(data_dir: PathBuf) -> Self {
        Self {
            data_dir,
            memory: Arc::new(Mutex::new(HashMap::new())),
            dirty: Arc::new(Mutex::new(HashSet::new())),
            flush_lock: Arc::new(tokio::sync::Mutex::new(())),
        }
    }

    /// 返回当前数据目录路径
    pub fn data_dir(&self) -> &PathBuf {
        &self.data_dir
    }

    /// 返回指定集合名对应的 JSON 文件路径
    pub fn file_of(&self, name: &str) -> PathBuf {
        self.data_dir.join(format!("{name}.json"))
    }

    /// 优先从内存缓存读取原始 JSON 值，未命中时从磁盘加载
    pub fn read_raw(&self, name: &str) -> Option<Value> {
        {
            let mem = self.memory.lock().unwrap();
            if let Some(val) = mem.get(name) {
                return Some(val.clone());
            }
        }
        let path = self.file_of(name);
        let parsed = std::fs::read_to_string(&path)
            .ok()
            .and_then(|text| serde_json::from_str::<Value>(&text).ok());
        if let Some(val) = &parsed {
            let mut mem = self.memory.lock().unwrap();
            mem.insert(name.to_string(), val.clone());
        }
        parsed
    }

    /// 读取并反序列化指定集合，缺失或解析失败时返回 `fallback`
    pub fn read<T: DeserializeOwned + Clone>(&self, name: &str, fallback: T) -> T {
        match self.read_raw(name) {
            Some(val) => serde_json::from_value::<T>(val).unwrap_or(fallback),
            None => fallback,
        }
    }

    /// 更新内存缓存并标记为待落盘
    pub fn write<T: Serialize>(&self, name: &str, value: &T) -> Result<(), String> {
        let json = serde_json::to_value(value).map_err(|e| format!("序列化 {name} 失败: {e}"))?;
        {
            let mut mem = self.memory.lock().unwrap();
            mem.insert(name.to_string(), json);
        }
        {
            let mut dirty = self.dirty.lock().unwrap();
            dirty.insert(name.to_string());
        }
        Ok(())
    }

    /// 将指定或全部待落盘集合原子写入磁盘
    pub async fn flush(&self, target: Option<&str>) -> Result<(), String> {
        let _guard = self.flush_lock.lock().await;
        let names: Vec<String> = {
            let mut dirty = self.dirty.lock().unwrap();
            match target {
                Some(n) => {
                    if dirty.remove(n) {
                        vec![n.to_string()]
                    } else {
                        Vec::new()
                    }
                }
                None => dirty.drain().collect(),
            }
        };
        if names.is_empty() {
            return Ok(());
        }
        tokio::fs::create_dir_all(&self.data_dir)
            .await
            .map_err(|e| format!("创建数据目录失败: {e}"))?;

        let mut first_err: Option<String> = None;
        for name in names {
            let content = {
                let mem = self.memory.lock().unwrap();
                match mem.get(&name) {
                    Some(v) => serde_json::to_string_pretty(v)
                        .map_err(|e| format!("序列化 {name}.json 失败: {e}"))?,
                    None => continue,
                }
            };
            let dest = self.file_of(&name);
            let tmp = self.data_dir.join(format!("{name}.json.tmp"));
            if let Err(e) = tokio::fs::write(&tmp, content.as_bytes()).await {
                self.dirty.lock().unwrap().insert(name.clone());
                if first_err.is_none() {
                    first_err = Some(format!("写入 {name}.json.tmp 失败: {e}"));
                }
                continue;
            }

            let mut renamed = false;
            let mut last_err = None;
            for attempt in 0..5u64 {
                match tokio::fs::rename(&tmp, &dest).await {
                    Ok(()) => {
                        renamed = true;
                        break;
                    }
                    Err(e) => {
                        last_err = Some(e);
                        // Windows 杀软或并发句柄可能导致 rename 瞬时 EPERM，短退避重试
                        tokio::time::sleep(Duration::from_millis(15 * (attempt + 1))).await;
                    }
                }
            }
            if !renamed {
                self.dirty.lock().unwrap().insert(name.clone());
                let msg = format!(
                    "重命名 {name}.json 失败: {}",
                    last_err.map(|e| e.to_string()).unwrap_or_default()
                );
                if first_err.is_none() {
                    first_err = Some(msg);
                }
            }
        }
        match first_err {
            Some(err) => Err(err),
            None => Ok(()),
        }
    }

    /// 更新内存缓存并立即刷新到磁盘
    pub async fn write_and_flush<T: Serialize>(&self, name: &str, value: &T) -> Result<(), String> {
        self.write(name, value)?;
        self.flush(Some(name)).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::{Deserialize, Serialize};

    #[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
    struct Sample {
        count: u32,
        label: String,
    }

    #[tokio::test]
    async fn round_trip_persists_and_reloads() {
        let dir = std::env::temp_dir().join(format!("tvbox-store-test-{}", uuid::Uuid::new_v4()));
        let store = Store::new(dir.clone());
        assert_eq!(
            store.read(
                "sample",
                Sample {
                    count: 1,
                    label: "init".into()
                }
            ),
            Sample {
                count: 1,
                label: "init".into()
            }
        );

        let data = Sample {
            count: 42,
            label: "你好".into(),
        };
        store.write_and_flush("sample", &data).await.unwrap();

        let reloaded = Store::new(dir.clone());
        assert_eq!(
            reloaded.read(
                "sample",
                Sample {
                    count: 0,
                    label: String::new()
                }
            ),
            data
        );
        let _ = tokio::fs::remove_dir_all(&dir).await;
    }

    #[tokio::test]
    async fn corrupted_json_falls_back_gracefully() {
        let dir = std::env::temp_dir().join(format!("tvbox-store-bad-{}", uuid::Uuid::new_v4()));
        tokio::fs::create_dir_all(&dir).await.unwrap();
        tokio::fs::write(dir.join("sample.json"), "{broken json")
            .await
            .unwrap();
        let store = Store::new(dir.clone());
        let fallback = Sample {
            count: 7,
            label: "fallback".into(),
        };
        assert_eq!(store.read("sample", fallback.clone()), fallback);
        let _ = tokio::fs::remove_dir_all(&dir).await;
    }
}
