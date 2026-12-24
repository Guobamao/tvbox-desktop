//! 程序入口，委托 `tvbox_desktop_lib::run` 启动 Tauri 2 应用。

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

/// 启动桌面应用进程。
fn main() {
    tvbox_desktop_lib::run()
}
