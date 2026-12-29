// clock_hook 模块入口
// 用日历小面板替换 Windows 系统时钟面板（非注入、退出还原、多屏支持）

pub mod clock_finder;
pub mod flyout_guard;
pub mod hook;
pub mod manager;
pub mod popup_controller;
pub mod region_updater;
pub mod toggle;

pub use manager::{ClockHookManager, ClockHookStatus};
