#![cfg_attr(all(windows, not(test)), windows_subsystem = "windows")]

// The mock updater links Windows dialogs; only this binary has Tauri's Common Controls manifest.
#[cfg(all(test, windows))]
#[allow(dead_code)]
mod app_update;
#[cfg(all(test, windows))]
mod app_update_test;

fn main() {
    dayweave_lib::run();
}
