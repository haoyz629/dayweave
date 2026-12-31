use crate::database::{Database, PomodoroDailyStatDto, PomodoroScope, PomodoroSession, PomodoroTargetStat};
use crate::domain::shanghai_offset;
use crate::error::{AppError, AppResult};
use crate::{desktop_notifications, pomodoro_sound, pomodoro_window, with_database, AppState};
use chrono::{DateTime, TimeDelta, Utc};
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Listener, Manager, State};

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Phase { Focus, Short, Long }

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Status { Idle, Running, Paused, Grace, Flow }

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AfterFocusMode { Flow, Break, Manual }

const ENDING_WARNING_SECONDS: u32 = 5;
const FLOW_GRACE_SECONDS: i64 = 3;
const MAX_UNATTENDED_FLOW_MINUTES: i64 = 10;

fn default_true() -> bool { true }
fn default_theme() -> String { "follow_main".to_string() }
fn default_after_focus() -> AfterFocusMode { AfterFocusMode::Flow }

fn normalize_after_focus(raw: &str) -> Option<AfterFocusMode> {
    match raw {
        "flow" => Some(AfterFocusMode::Flow),
        "break" => Some(AfterFocusMode::Break),
        "manual" => Some(AfterFocusMode::Manual),
        _ => None,
    }
}

fn after_focus_str(mode: AfterFocusMode) -> &'static str {
    match mode {
        AfterFocusMode::Flow => "flow",
        AfterFocusMode::Break => "break",
        AfterFocusMode::Manual => "manual",
    }
}

fn normalize_pomodoro_theme(raw: &str) -> Option<&'static str> {
    match raw {
        "follow_main" => Some("follow_main"),
        "light" => Some("light"),
        "dark" => Some("dark"),
        _ => None,
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PomodoroSettingsDto {
    focus_minutes: u32,
    short_break_minutes: u32,
    long_break_minutes: u32,
    rounds_per_cycle: u32,
    auto_start_break: bool,
    #[serde(default = "default_after_focus")]
    after_focus: AfterFocusMode,
    #[serde(default)]
    keep_docked_visible: bool,
    #[serde(default = "default_true")]
    always_on_top: bool,
    #[serde(default = "default_true")]
    avoid_sidebar: bool,
    sound_enabled: bool,
    mute_schedule_reminder: bool,
    #[serde(default = "default_theme")]
    theme: String,
}

impl PomodoroSettingsDto {
    fn load(db: &Database) -> AppResult<Self> {
        fn read<T: std::str::FromStr>(db: &Database, key: &str, default: T) -> AppResult<T> {
            Ok(db.get_ui_setting(key)?.and_then(|v| v.parse().ok()).unwrap_or(default))
        }
        let after_focus = db
            .get_ui_setting("pomodoro.after_focus")?
            .and_then(|v| normalize_after_focus(&v))
            .unwrap_or_else(default_after_focus);
        let auto_start_break = after_focus == AfterFocusMode::Break;
        Ok(Self {
            focus_minutes: read(db, "pomodoro.focus_minutes", 25u32)?.clamp(1,90),
            short_break_minutes: read(db, "pomodoro.short_break_minutes", 5u32)?.clamp(1,30),
            long_break_minutes: read(db, "pomodoro.long_break_minutes", 15u32)?.clamp(1,60),
            rounds_per_cycle: read(db, "pomodoro.rounds_per_cycle", 4u32)?.clamp(1,12),
            auto_start_break,
            after_focus,
            keep_docked_visible: read(db, "pomodoro.keep_docked_visible", false)?,
            always_on_top: read(db, "pomodoro.always_on_top", true)?,
            avoid_sidebar: read(db, "pomodoro.avoid_sidebar", true)?,
            sound_enabled: read(db, "pomodoro.sound_enabled", true)?,
            mute_schedule_reminder: read(db, "pomodoro.mute_schedule_reminder", true)?,
            theme: db
                .get_ui_setting("pomodoro.theme")?
                .and_then(|v| normalize_pomodoro_theme(&v).map(str::to_string))
                .unwrap_or_else(default_theme),
        })
    }

    fn save(&self, db: &mut Database) -> AppResult<()> {
        if !(1..=90).contains(&self.focus_minutes) || !(1..=30).contains(&self.short_break_minutes)
            || !(1..=60).contains(&self.long_break_minutes) || !(1..=12).contains(&self.rounds_per_cycle) {
            return Err(AppError::Domain("番茄时长或轮数超出范围".into()));
        }
        let theme = normalize_pomodoro_theme(&self.theme)
            .ok_or_else(|| AppError::Domain("番茄主题模式无效".into()))?;
        let auto_start_break = self.after_focus == AfterFocusMode::Break;
        db.save_pomodoro_settings(&[
            ("pomodoro.focus_minutes", self.focus_minutes.to_string()),
            ("pomodoro.short_break_minutes", self.short_break_minutes.to_string()),
            ("pomodoro.long_break_minutes", self.long_break_minutes.to_string()),
            ("pomodoro.rounds_per_cycle", self.rounds_per_cycle.to_string()),
            ("pomodoro.auto_start_break", auto_start_break.to_string()),
            ("pomodoro.after_focus", after_focus_str(self.after_focus).to_string()),
            ("pomodoro.keep_docked_visible", self.keep_docked_visible.to_string()),
            ("pomodoro.always_on_top", self.always_on_top.to_string()),
            ("pomodoro.avoid_sidebar", self.avoid_sidebar.to_string()),
            ("pomodoro.sound_enabled", self.sound_enabled.to_string()),
            ("pomodoro.mute_schedule_reminder", self.mute_schedule_reminder.to_string()),
            ("pomodoro.theme", theme.to_string()),
        ])
    }

    fn seconds(&self, phase: Phase) -> u32 {
        60 * match phase {
            Phase::Focus => self.focus_minutes,
            Phase::Short => self.short_break_minutes,
            Phase::Long => self.long_break_minutes,
        }
    }
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Input {
    task_id: Option<String>,
    subtask_id: Option<String>,
    title: Option<String>,
    meta: Option<String>,
    phase: Option<Phase>,
    #[serde(default)]
    open_floating: bool,
    /// The caller confirmed stopping the running phase or moving it to another task.
    #[serde(default)]
    replace: bool,
    #[serde(default)]
    expected_generation: Option<u64>,
    expected_phase_id: Option<u64>,
}

#[derive(Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PomodoroStateDto {
    revision: u64,
    // Invalidate history only on persisted changes, never on a countdown tick.
    history_revision: u64,
    /// Advances on phase/status/binding/completion/settings transitions, stable across countdown ticks.
    generation: u64,
    // Stable across pause/resume so two rapid toggles can both apply.
    phase_id: u64,
    ready: bool,
    phase: Phase,
    status: Status,
    total_seconds: u32,
    remaining_seconds: u32,
    grace_remaining_seconds: u32,
    flow_seconds: u32,
    bound_task_id: Option<String>,
    bound_subtask_id: Option<String>,
    bound_title: Option<String>,
    bound_meta: Option<String>,
    today_completed_count: u32,
    today_focus_minutes: u32,
    settings: PomodoroSettingsDto,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Completed {
    completed_phase: Phase,
    next_phase: Phase,
    next_phase_id: u64,
    bound_task_id: Option<String>,
    bound_title: Option<String>,
    sound_enabled: bool,
    minutes: u32,
}

pub struct PomodoroRuntime(Mutex<Timer>);

impl PomodoroRuntime {
    // Same lock order as dispatch. A start/resume cannot race the database swap.
    pub(crate) fn while_idle_for_restore<T>(&self, restore: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
        let timer = self.0.lock().map_err(|_| "无法检查计时状态")?;
        if timer.state.status != Status::Idle {
            return Err("请先结束当前计时，再恢复备份。".into());
        }
        restore()
    }

    pub fn new(db: &Database) -> AppResult<Self> {
        Ok(Self(Mutex::new(Timer::new(db, Utc::now())?)))
    }

    pub fn mutes(&self, task: &str, block: &str) -> bool {
        self.0.lock().is_ok_and(|timer| timer.mutes(task, block))
    }

    pub fn is_task_actively_bound(&self, task_id: &str) -> bool {
        self.0.lock().is_ok_and(|timer| {
            timer.state.status != Status::Idle
                && timer.state.bound_task_id.as_deref() == Some(task_id)
        })
    }

    pub fn window_prefs(&self) -> (bool, bool) {
        self.0
            .lock()
            .map(|timer| (timer.state.settings.always_on_top, timer.state.settings.avoid_sidebar))
            .unwrap_or((true, true))
    }

    pub fn prefers_slim_dock_fin(&self) -> bool {
        self.0
            .lock()
            .is_ok_and(|timer| timer.state.prefers_slim_dock_fin())
    }

    #[allow(dead_code)]
    pub fn dock_mode(&self) -> DockMode {
        self.0.lock().map_or(DockMode::Hold, |timer| timer.state.dock_mode())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DockMode { Normal, Retract, Hold, Ending, Ready }

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TrayPomodoroLabels {
    pub primary_text: String,
    pub skip_text: String,
    pub reset_text: String,
    pub reset_enabled: bool,
    pub tooltip: String,
}

fn phase_label_cn(phase: Phase) -> &'static str {
    match phase {
        Phase::Focus => "专注",
        Phase::Short => "短休",
        Phase::Long => "长休",
    }
}

fn format_mmss(secs: u32) -> String {
    format!("{:02}:{:02}", secs / 60, secs % 60)
}

impl PomodoroStateDto {
    pub fn prefers_slim_dock_fin(&self) -> bool {
        matches!(self.status, Status::Idle | Status::Paused)
    }

    fn dock_mode(&self) -> DockMode {
        match self.status {
            Status::Idle if self.ready => DockMode::Ready,
            Status::Idle => DockMode::Normal,
            Status::Paused => DockMode::Hold,
            Status::Grace => DockMode::Ready,
            Status::Flow if self.settings.keep_docked_visible => DockMode::Hold,
            Status::Flow => DockMode::Retract,
            Status::Running if self.remaining_seconds <= ENDING_WARNING_SECONDS => DockMode::Ending,
            Status::Running if self.settings.keep_docked_visible => DockMode::Hold,
            Status::Running => DockMode::Retract,
        }
    }

    pub fn tray_labels(&self) -> TrayPomodoroLabels {
        let phase_cn = phase_label_cn(self.phase);
        let primary_text = match self.status {
            Status::Idle => format!("开始{} ({})", phase_cn, format_mmss(self.remaining_seconds)),
            Status::Running => format!("暂停{} ({})", phase_cn, format_mmss(self.remaining_seconds)),
            Status::Paused => format!("继续{} ({})", phase_cn, format_mmss(self.remaining_seconds)),
            Status::Flow => format!("结束心流并休息 (+{})", format_mmss(self.flow_seconds)),
            Status::Grace => format!("立即进入休息 ({}s)", self.grace_remaining_seconds),
        };
        let skip_text = match self.status {
            Status::Flow | Status::Grace => "结束本轮并待命".to_string(),
            _ => match self.phase {
                Phase::Focus => "跳过专注，切到休息".to_string(),
                Phase::Short => "跳过短休，切回专注".to_string(),
                Phase::Long => "跳过长休，切回专注".to_string(),
            },
        };
        let reset_text = format!("重置{}", phase_cn);
        let reset_enabled = !(self.status == Status::Idle
            && self.remaining_seconds == self.total_seconds
            && !self.ready);
        let title_suffix = self
            .bound_title
            .as_deref()
            .map(str::trim)
            .filter(|t| !t.is_empty())
            .map(|t| {
                let clipped: String = t.chars().take(18).collect();
                if t.chars().count() > 18 {
                    format!(" · {clipped}…")
                } else {
                    format!(" · {clipped}")
                }
            })
            .unwrap_or_default();
        let tooltip = match self.status {
            Status::Idle => "今序 · Dayweave".to_string(),
            Status::Running => format!(
                "今序 · 番茄{}中 {}{}",
                phase_cn,
                format_mmss(self.remaining_seconds),
                title_suffix
            ),
            Status::Paused => format!(
                "今序 · 番茄{}已暂停 {}{}",
                phase_cn,
                format_mmss(self.remaining_seconds),
                title_suffix
            ),
            Status::Flow => format!(
                "今序 · 番茄心流延伸 +{}{}",
                format_mmss(self.flow_seconds),
                title_suffix
            ),
            Status::Grace => format!(
                "今序 · 番茄专注完成 ({}s){}",
                self.grace_remaining_seconds,
                title_suffix
            ),
        };
        TrayPomodoroLabels {
            primary_text,
            skip_text,
            reset_text,
            reset_enabled,
            tooltip,
        }
    }
}

struct Timer {
    state: PomodoroStateDto,
    date: String,
    started: DateTime<Utc>,
    deadline: DateTime<Utc>,
    remaining: TimeDelta,
    active_flow_session_id: Option<String>,
    flow_started_at: Option<DateTime<Utc>>,
    grace_deadline: Option<DateTime<Utc>>,
    grace_hold: bool,
}

fn date_at(at: DateTime<Utc>) -> String {
    at.with_timezone(&shanghai_offset()).date_naive().to_string()
}

impl Timer {
    fn new(db: &Database, now: DateTime<Utc>) -> AppResult<Self> {
        let settings = PomodoroSettingsDto::load(db)?;
        let total = settings.seconds(Phase::Focus);
        let mut timer = Self {
            state: PomodoroStateDto {
                revision: 0, history_revision: 0, generation: 0, phase_id: 0, ready: false, phase: Phase::Focus, status: Status::Idle,
                total_seconds: total, remaining_seconds: total,
                grace_remaining_seconds: 0, flow_seconds: 0,
                bound_task_id: None, bound_subtask_id: None, bound_title: None, bound_meta: None,
                today_completed_count: 0, today_focus_minutes: 0, settings,
            },
            date: String::new(), started: now, deadline: now, remaining: TimeDelta::seconds(total.into()),
            active_flow_session_id: None, flow_started_at: None, grace_deadline: None, grace_hold: false,
        };
        timer.refresh(db, date_at(now))?;
        Ok(timer)
    }

    fn refresh(&mut self, db: &Database, date: String) -> AppResult<()> {
        let stats = db.list_pomodoro_daily_stats(&date, &date)?.pop();
        self.state.today_completed_count = stats.as_ref().map_or(0, |s| s.completed_count);
        self.state.today_focus_minutes = stats.map_or(0, |s| s.focus_minutes);
        self.date = date;
        Ok(())
    }

    fn mutes(&self, task: &str, block: &str) -> bool {
        let s = &self.state;
        s.phase == Phase::Focus
            && matches!(s.status, Status::Running | Status::Grace | Status::Flow)
            && s.settings.mute_schedule_reminder
            && match s.bound_subtask_id.as_deref() {
                Some(id) => block.strip_prefix("subtask:") == Some(id) && s.bound_task_id.as_deref() == Some(task),
                None => s.bound_task_id.as_deref().is_some_and(|id| id == task || id == block),
            }
    }

    fn bind(&mut self, input: Input) {
        self.state.bound_task_id = input.task_id;
        self.state.bound_subtask_id = input.subtask_id;
        self.state.bound_title = input.title;
        self.state.bound_meta = input.meta;
    }

    /// Whether `input` points the timer at another task (a title-only rename is not a switch).
    fn target_changed(&self, input: &Input) -> bool {
        (input.task_id.is_some() || input.title.is_some())
            && (self.state.bound_task_id != input.task_id || self.state.bound_subtask_id != input.subtask_id)
    }

    fn clear_flow_runtime(&mut self) {
        self.active_flow_session_id = None;
        self.flow_started_at = None;
        self.grace_deadline = None;
        self.grace_hold = false;
        self.state.grace_remaining_seconds = 0;
        self.state.flow_seconds = 0;
    }

    fn reset(&mut self, phase: Phase) {
        self.clear_flow_runtime();
        self.state.phase_id += 1;
        self.state.phase = phase;
        self.state.status = Status::Idle;
        self.state.total_seconds = self.state.settings.seconds(phase);
        self.state.remaining_seconds = self.state.total_seconds;
        self.remaining = TimeDelta::seconds(self.state.total_seconds.into());
    }

    fn commit_flow_overtime(&mut self, db: &Database, now: DateTime<Utc>) -> AppResult<()> {
        if let Some(session_id) = &self.active_flow_session_id {
            let overtime = self
                .flow_started_at
                .map_or(self.state.flow_seconds, |st| (now - st).num_seconds().max(0) as u32);
            if overtime > 0 {
                let actual = self.state.total_seconds.saturating_add(overtime);
                db.update_pomodoro_session_duration(session_id, actual, &now.to_rfc3339())?;
                self.state.history_revision += 1;
            }
            self.refresh(db, date_at(now))?;
        }
        Ok(())
    }

    fn finish_flow(
        &mut self,
        db: &Database,
        now: DateTime<Utc>,
        start_break: bool,
        target_phase: Option<Phase>,
    ) -> AppResult<()> {
        self.commit_flow_overtime(db, now)?;
        let next = target_phase.unwrap_or_else(|| {
            if start_break {
                if self.state.today_completed_count % self.state.settings.rounds_per_cycle == 0 {
                    Phase::Long
                } else {
                    Phase::Short
                }
            } else {
                Phase::Focus
            }
        });
        self.reset(next);
        self.state.ready = false;
        if start_break && next != Phase::Focus {
            self.start(now);
        } else if next == Phase::Focus {
            self.clear_completed_binding(db);
        }
        Ok(())
    }

    fn start(&mut self, now: DateTime<Utc>) {
        if self.state.status == Status::Running { return; }
        if self.state.status == Status::Idle { self.started = now; }
        self.state.ready = false;
        self.state.status = Status::Running;
        self.deadline = now + self.remaining;
    }

    fn clear_completed_binding(&mut self, db: &Database) {
        if self.state.bound_task_id.as_deref()
            .is_some_and(|id| db.pomodoro_target_done(id, self.state.bound_subtask_id.as_deref())) {
            self.bind(Input::default());
        }
    }

    fn advance(&mut self, db: &Database, now: DateTime<Utc>) -> AppResult<Option<Completed>> {
        let today = date_at(now);
        if self.date != today {
            let restored = self.date.is_empty();
            self.refresh(db, today)?;
            if restored { self.state.history_revision += 1; }
        }
        match self.state.status {
            Status::Grace => {
                if self.grace_hold {
                    self.grace_deadline = Some(now + TimeDelta::seconds(FLOW_GRACE_SECONDS));
                    self.state.grace_remaining_seconds = FLOW_GRACE_SECONDS as u32;
                    return Ok(None);
                }
                if let Some(gd) = self.grace_deadline {
                    if now < gd {
                        self.state.grace_remaining_seconds =
                            ((gd - now).num_milliseconds().max(1) as u64).div_ceil(1000) as u32;
                        return Ok(None);
                    }
                    let elapsed = self
                        .flow_started_at
                        .map_or(FLOW_GRACE_SECONDS, |st| (now - st).num_seconds().max(1)) as u32;
                    self.state.status = Status::Flow;
                    self.state.ready = false;
                    self.state.grace_remaining_seconds = 0;
                    self.state.flow_seconds = elapsed;
                    self.grace_deadline = None;
                    self.state.generation += 1;
                }
                return Ok(None);
            }
            Status::Flow => {
                let elapsed = self
                    .flow_started_at
                    .map_or(self.state.flow_seconds.saturating_add(1), |st| {
                        (now - st).num_seconds().max(1) as u32
                    });
                self.state.flow_seconds = elapsed;
                return Ok(None);
            }
            Status::Running => {}
            Status::Idle | Status::Paused => return Ok(None),
        }
        if now < self.deadline {
            self.remaining = self.deadline - now;
            self.state.remaining_seconds = (self.remaining.num_milliseconds().max(1) as u64).div_ceil(1000) as u32;
            return Ok(None);
        }
        let ended = self.deadline;
        let s = &mut self.state;
        let minutes = s.total_seconds / 60;
        let mut inserted_session_id: Option<String> = None;
        let next = if s.phase == Phase::Focus {
            let date = date_at(ended);
            let count = if date == self.date { s.today_completed_count } else {
                db.list_pomodoro_daily_stats(&date, &date)?.first().map_or(0, |stat| stat.completed_count)
            };
            // No state transition until the insert commits. Retry a failed write on the next tick.
            inserted_session_id = Some(db.insert_pomodoro_session(&PomodoroSession {
                date: date.clone(), task_id: s.bound_task_id.clone(), subtask_id: s.bound_subtask_id.clone(),
                task_title_snapshot: s.bound_title.clone(), planned_minutes: minutes, actual_seconds: s.total_seconds,
                started_at: self.started.to_rfc3339(), ended_at: ended.to_rfc3339(),
            })?);
            s.history_revision += 1;
            if date == self.date {
                s.today_completed_count += 1;
                s.today_focus_minutes += minutes;
            }
            if (count + 1) % s.settings.rounds_per_cycle == 0 { Phase::Long } else { Phase::Short }
        } else { Phase::Focus };
        let completed_phase = s.phase;
        let after_focus = s.settings.after_focus;
        let slept_past_flow = now - ended > TimeDelta::minutes(MAX_UNATTENDED_FLOW_MINUTES);

        if completed_phase == Phase::Focus && after_focus == AfterFocusMode::Flow && !slept_past_flow {
            self.state.phase_id += 1;
            self.state.status = Status::Grace;
            self.state.remaining_seconds = 0;
            self.state.ready = true;
            self.state.grace_remaining_seconds = FLOW_GRACE_SECONDS as u32;
            self.state.flow_seconds = 0;
            self.active_flow_session_id = inserted_session_id;
            self.flow_started_at = Some(ended);
            self.grace_deadline = Some(now + TimeDelta::seconds(FLOW_GRACE_SECONDS));
            self.grace_hold = false;
            self.state.generation += 1;
            return Ok(Some(Completed {
                completed_phase,
                next_phase: next,
                next_phase_id: self.state.phase_id,
                bound_task_id: self.state.bound_task_id.clone(),
                bound_title: self.state.bound_title.clone(),
                sound_enabled: self.state.settings.sound_enabled,
                minutes,
            }));
        }

        self.reset(next);
        if next != Phase::Focus && after_focus == AfterFocusMode::Break {
            self.start(ended);
            if now >= self.deadline {
                // A break elapsed during sleep. Never count an unattended focus.
                self.reset(Phase::Focus);
            } else {
                self.remaining = self.deadline - now;
                self.state.remaining_seconds = (self.remaining.num_milliseconds().max(1) as u64).div_ceil(1000) as u32;
            }
        }
        self.state.ready = self.state.status == Status::Idle;
        let completed = Completed {
            completed_phase, next_phase: self.state.phase, next_phase_id: self.state.phase_id,
            bound_task_id: self.state.bound_task_id.clone(), bound_title: self.state.bound_title.clone(),
            sound_enabled: self.state.settings.sound_enabled, minutes,
        };
        if self.state.phase == Phase::Focus { self.clear_completed_binding(db); }
        // Invalidate controls from the previous phase even if their IPC triggered this tick.
        self.state.generation += 1;
        Ok(Some(completed))
    }

    fn apply(&mut self, action: Action, db: &mut Database, now: DateTime<Utc>) -> AppResult<()> {
        if let Action::Toggle(Some(input)) = &action {
            if input.expected_phase_id.is_some_and(|id| id != self.state.phase_id) {
                return Err(AppError::Domain("计时阶段已改变".into()));
            }
        }
        let expected_gen = match &action {
            Action::Start(Some(i)) | Action::Toggle(Some(i)) => i.expected_generation,
            Action::Bind(i) => i.expected_generation,
            Action::Pause { expected_generation }
            | Action::Resume { expected_generation }
            | Action::Reset { expected_generation, .. }
            | Action::Skip { expected_generation }
            | Action::Add { expected_generation, .. }
            | Action::EnterFlow { expected_generation }
            | Action::FinishFlow { expected_generation, .. } => *expected_generation,
            _ => None,
        };
        if let Some(expected) = expected_gen {
            if expected != self.state.generation {
                return Err(AppError::Domain("计时状态已变化，请重新确认".into()));
            }
        }
        if let Action::Start(Some(input)) | Action::Bind(input) | Action::Toggle(Some(input)) = &action {
            if input.task_id.as_ref().is_some_and(|id| id.trim().is_empty())
                || input.subtask_id.as_ref().is_some_and(|id| id.trim().is_empty() || input.task_id.is_none()) {
                return Err(AppError::Domain("无效的专注任务编号".into()));
            }
        }
        let busy = self.state.status != Status::Idle;
        match &action {
            Action::Start(Some(input))
                if !input.replace && busy
                    && (input.phase.is_some_and(|phase| phase != self.state.phase) || self.target_changed(input)) =>
            {
                return Err(AppError::Domain("计时进行中，切换前需要确认".into()));
            }
            Action::Bind(input)
                if !input.replace && busy && self.state.phase == Phase::Focus && self.target_changed(input) =>
            {
                return Err(AppError::Domain("专注进行中，切换任务前需要确认".into()));
            }
            _ => {}
        }
        match action {
            Action::Tick => (),
            // Resolve rapid key presses against the locked clock, not the previous WebView frame.
            Action::Toggle(_) if self.state.status == Status::Running => self.state.status = Status::Paused,
            Action::Toggle(_) if self.state.status == Status::Paused => self.start(now),
            Action::Start(input) | Action::Toggle(input) => {
                // Starting from another window must settle the existing session before reset.
                if matches!(self.state.status, Status::Flow | Status::Grace) {
                    self.finish_flow(db, now, false, None)?;
                }
                if let Some(input) = input {
                    let restart = input.replace || self.state.status == Status::Idle;
                    if let Some(phase) = input.phase {
                        if restart || phase != self.state.phase { self.reset(phase); }
                    }
                    if input.task_id.is_some() || input.title.is_some() { self.bind(input); }
                }
                self.start(now);
            }
            Action::Bind(input) => self.bind(input),
            Action::Pause { .. } if self.state.status == Status::Running => self.state.status = Status::Paused,
            Action::Resume { .. } if self.state.status == Status::Paused => self.start(now),
            Action::Pause { .. } | Action::Resume { .. } => (),
            Action::Reset { phase, .. } => {
                if matches!(self.state.status, Status::Grace | Status::Flow) {
                    self.finish_flow(db, now, false, phase)?;
                } else {
                    self.reset(phase.unwrap_or(self.state.phase));
                    self.state.ready = false;
                }
            }
            Action::Skip { .. } => {
                if matches!(self.state.status, Status::Grace | Status::Flow) {
                    self.finish_flow(db, now, false, None)?;
                    return Ok(());
                }
                // Skipping a focus round still moves along the cycle: the break it leads to is the
                // one a completed round would have earned.
                let next = match self.state.phase {
                    Phase::Focus if (self.state.today_completed_count + 1) % self.state.settings.rounds_per_cycle == 0 => Phase::Long,
                    Phase::Focus => Phase::Short,
                    _ => Phase::Focus,
                };
                self.reset(next);
                if next == Phase::Focus { self.clear_completed_binding(db); }
                self.state.ready = true;
            }
            Action::EnterFlow { .. } => {
                if self.state.status == Status::Grace {
                    let elapsed = self
                        .flow_started_at
                        .map_or(1, |st| (now - st).num_seconds().max(1)) as u32;
                    self.state.status = Status::Flow;
                    self.state.ready = false;
                    self.state.grace_remaining_seconds = 0;
                    self.state.flow_seconds = elapsed;
                    self.grace_deadline = None;
                    self.grace_hold = false;
                }
            }
            Action::FinishFlow { start_break, .. } => {
                if matches!(self.state.status, Status::Grace | Status::Flow) {
                    self.finish_flow(db, now, start_break, None)?;
                }
            }
            Action::HoldGrace { hold } => {
                if self.state.status == Status::Grace {
                    self.grace_hold = hold;
                    if !hold {
                        self.grace_deadline = Some(now + TimeDelta::seconds(FLOW_GRACE_SECONDS));
                        self.state.grace_remaining_seconds = FLOW_GRACE_SECONDS as u32;
                    }
                }
            }
            Action::Add { minutes, .. } => {
                if minutes == 0 || minutes > 999 - self.state.total_seconds / 60 {
                    return Err(AppError::Domain("无法再延长当前阶段".into()));
                }
                let delta = TimeDelta::minutes(minutes.into());
                self.remaining += delta;
                self.deadline += delta;
                self.state.remaining_seconds += minutes * 60;
                self.state.total_seconds += minutes * 60;
            }
            Action::Settings(mut settings) => {
                // Keep legacy auto_start_break callers synced when after_focus wasn't explicitly changed
                if settings.after_focus == self.state.settings.after_focus
                    && settings.auto_start_break != self.state.settings.auto_start_break
                {
                    settings.after_focus = if settings.auto_start_break {
                        AfterFocusMode::Break
                    } else {
                        AfterFocusMode::Manual
                    };
                } else {
                    settings.auto_start_break = settings.after_focus == AfterFocusMode::Break;
                }
                settings.save(db)?;
                let phase = self.state.phase;
                let changed = self.state.settings.seconds(phase) != settings.seconds(phase);
                self.state.settings = settings;
                if changed && self.state.status == Status::Idle { self.reset(phase); }
            }
        }
        Ok(())
    }
}

enum Action {
    Tick,
    Start(Option<Input>),
    Toggle(Option<Input>),
    Bind(Input),
    Pause { expected_generation: Option<u64> },
    Resume { expected_generation: Option<u64> },
    Reset { phase: Option<Phase>, expected_generation: Option<u64> },
    Skip { expected_generation: Option<u64> },
    Add { minutes: u32, expected_generation: Option<u64> },
    EnterFlow { expected_generation: Option<u64> },
    FinishFlow { start_break: bool, expected_generation: Option<u64> },
    HoldGrace { hold: bool },
    Settings(PomodoroSettingsDto),
}

fn dispatch(app: &AppHandle, action: Action) -> Result<PomodoroStateDto, String> {
    let runtime = app.state::<PomodoroRuntime>();
    let mut timer = runtime.0.lock().map_err(|_| "计时器不可用")?;
    let is_tick = matches!(action, Action::Tick);
    let is_hold = matches!(action, Action::HoldGrace { .. });
    if is_tick
        && !matches!(timer.state.status, Status::Running | Status::Grace | Status::Flow)
        && timer.date == date_at(Utc::now())
    {
        return Ok(timer.state.clone());
    }
    let before = timer.state.clone();
    let (completed, result) = with_database(&app.state::<AppState>(), |db| {
        let now = Utc::now();
        let completed = timer.advance(db, now)?;
        let result = timer.apply(action, db, now);
        Ok((completed, result))
    })?;
    if timer.state != before {
        timer.state.revision += 1;
        if !is_tick && !is_hold && completed.is_none() {
            timer.state.generation += 1;
        }
    }
    let state = timer.state.clone();
    drop(timer);
    if state.settings.always_on_top != before.settings.always_on_top
        || state.settings.avoid_sidebar != before.settings.avoid_sidebar
    {
        pomodoro_window::apply_settings(app, state.settings.always_on_top, state.settings.avoid_sidebar);
    }
    let entered_ending = before.dock_mode() != DockMode::Ending && state.dock_mode() == DockMode::Ending;
    if state != before {
        let _ = app.emit("pomodoro:state-updated", &state);
        crate::sync_tray_pomodoro_menu(app, &state);
        if completed.is_none() && before.prefers_slim_dock_fin() != state.prefers_slim_dock_fin() {
            pomodoro_window::sync_dock_collapsed_surface(app);
        }
    }
    if entered_ending && completed.is_none() {
        pomodoro_window::reveal_for_ending(app);
    }
    if let Some(event) = completed {
        let _ = app.emit("pomodoro:phase-completed", &event);
        if event.sound_enabled { pomodoro_sound::play(event.completed_phase == Phase::Focus); }
        if !pomodoro_window::show_phase_notice(app, state.ready) {
            let minutes = (event.completed_phase == Phase::Focus).then_some(event.minutes);
            if let Err(err) = desktop_notifications::pomodoro_completed(app, minutes, event.bound_title.as_deref()) {
                eprintln!("番茄通知发送失败：{err}");
            }
        }
    }
    result.map_err(|e| e.to_string())?;
    Ok(state)
}

pub fn launch(app: AppHandle) {
    let handle = app.clone();
    app.listen("workspace-updated", move |event| {
        if matches!(event.payload(), "\"restored\"" | "\"synced\"") {
            if let Ok(mut timer) = handle.state::<PomodoroRuntime>().0.lock() { timer.date.clear(); }
        }
    });
    std::thread::spawn(move || loop {
        if let Err(error) = dispatch(&app, Action::Tick) { eprintln!("番茄计时失败：{error}"); }
        std::thread::sleep(Duration::from_millis(250));
    });
}

pub fn current_tray_labels(app: &AppHandle) -> Option<TrayPomodoroLabels> {
    app.try_state::<PomodoroRuntime>()
        .and_then(|rt| rt.0.lock().ok().map(|timer| timer.state.tray_labels()))
}

pub fn tray_primary_action(app: &AppHandle) -> Result<PomodoroStateDto, String> {
    let status = app
        .try_state::<PomodoroRuntime>()
        .and_then(|rt| rt.0.lock().ok().map(|timer| timer.state.status));
    match status {
        Some(Status::Flow | Status::Grace) => dispatch(
            app,
            Action::FinishFlow {
                start_break: true,
                expected_generation: None,
            },
        ),
        _ => dispatch(app, Action::Toggle(None)),
    }
}

pub fn tray_skip_action(app: &AppHandle) -> Result<PomodoroStateDto, String> {
    dispatch(app, Action::Skip { expected_generation: None })
}

pub fn tray_reset_action(app: &AppHandle) -> Result<PomodoroStateDto, String> {
    dispatch(
        app,
        Action::Reset {
            phase: None,
            expected_generation: None,
        },
    )
}

#[tauri::command]
pub fn get_pomodoro_state(app: AppHandle) -> Result<PomodoroStateDto,String> { dispatch(&app,Action::Tick) }

#[tauri::command]
pub async fn pomodoro_start(app: AppHandle, input: Option<Input>) -> Result<PomodoroStateDto,String> {
    tauri::async_runtime::spawn_blocking(move || {
        let open = input.as_ref().is_some_and(|i| i.open_floating);
        let state = dispatch(&app, Action::Start(input))?;
        if open {
            pomodoro_window::open_window(&app, false)?;
        }
        Ok(state)
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn play_pomodoro_chime(focus_done: bool) { pomodoro_sound::play(focus_done) }
#[tauri::command]
pub fn pomodoro_pause(app: AppHandle, expected_generation: Option<u64>) -> Result<PomodoroStateDto,String> {
    dispatch(&app, Action::Pause { expected_generation })
}
#[tauri::command]
pub async fn pomodoro_toggle(app: AppHandle, input: Option<Input>) -> Result<PomodoroStateDto, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let open = input.as_ref().is_some_and(|i| i.open_floating);
        let state = dispatch(&app, Action::Toggle(input))?;
        if open && state.status == Status::Running {
            pomodoro_window::open_window(&app, false)?;
        }
        Ok(state)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub fn pomodoro_resume(app: AppHandle, expected_generation: Option<u64>) -> Result<PomodoroStateDto,String> {
    dispatch(&app, Action::Resume { expected_generation })
}
#[tauri::command]
pub fn pomodoro_reset(app: AppHandle, phase: Option<Phase>, expected_generation: Option<u64>) -> Result<PomodoroStateDto,String> {
    dispatch(&app, Action::Reset { phase, expected_generation })
}
#[tauri::command]
pub fn pomodoro_skip(app: AppHandle, expected_generation: Option<u64>) -> Result<PomodoroStateDto,String> {
    dispatch(&app, Action::Skip { expected_generation })
}
#[tauri::command]
pub fn pomodoro_add_minutes(app: AppHandle, minutes: u32, expected_generation: Option<u64>) -> Result<PomodoroStateDto,String> {
    dispatch(&app, Action::Add { minutes, expected_generation })
}
#[tauri::command]
pub fn pomodoro_enter_flow(app: AppHandle, expected_generation: Option<u64>) -> Result<PomodoroStateDto, String> {
    dispatch(&app, Action::EnterFlow { expected_generation })
}
#[tauri::command]
pub fn pomodoro_finish_flow(app: AppHandle, start_break: bool, expected_generation: Option<u64>) -> Result<PomodoroStateDto, String> {
    dispatch(&app, Action::FinishFlow { start_break, expected_generation })
}
#[tauri::command]
pub fn pomodoro_hold_grace(app: AppHandle, hold: bool) -> Result<PomodoroStateDto, String> {
    dispatch(&app, Action::HoldGrace { hold })
}
#[tauri::command]
pub fn pomodoro_bind_task(app: AppHandle, input: Input) -> Result<PomodoroStateDto,String> { dispatch(&app, Action::Bind(input)) }
#[tauri::command]
pub fn update_pomodoro_settings(app: AppHandle, settings: PomodoroSettingsDto) -> Result<PomodoroStateDto,String> { dispatch(&app, Action::Settings(settings)) }
#[tauri::command]
pub fn list_pomodoro_daily_stats(state: State<'_,AppState>, from_date: String, to_date: String) -> Result<Vec<PomodoroDailyStatDto>,String> {
    with_database(&state, |db| db.list_pomodoro_daily_stats(&from_date,&to_date))
}

#[tauri::command]
pub fn pomodoro_target_stats(state: State<'_, AppState>, today: String) -> Result<Vec<PomodoroTargetStat>, String> {
    with_database(&state, |db| db.pomodoro_target_stats(&today))
}

#[tauri::command]
pub fn pomodoro_history(state: State<'_, AppState>, scope: PomodoroScope) -> Result<Vec<PomodoroSession>, String> {
    with_database(&state, |db| db.pomodoro_history(scope))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restore_requires_idle_and_keeps_timer_locked() {
        let db = Database::in_memory().unwrap();
        let runtime = PomodoroRuntime::new(&db).unwrap();
        for status in [Status::Running, Status::Paused, Status::Grace, Status::Flow] {
            runtime.0.lock().unwrap().state.status = status;
            assert!(runtime.while_idle_for_restore::<()>(|| panic!("unexpected restore")).is_err());
        }
        runtime.0.lock().unwrap().state.status = Status::Idle;
        runtime.while_idle_for_restore(|| {
            assert!(runtime.0.try_lock().is_err());
            Ok(())
        }).unwrap();
    }

    fn noon() -> DateTime<Utc> { "2026-12-12T04:00:00Z".parse().unwrap() }

    #[test]
    fn pause_resume_extension_and_skip_do_not_count_partial_work() {
        let mut db = Database::in_memory().unwrap();
        let mut t = Timer::new(&db, noon()).unwrap();
        t.apply(Action::Start(None), &mut db, noon()).unwrap();
        let paused = noon() + TimeDelta::milliseconds(396500);
        t.advance(&db, paused).unwrap();
        assert_eq!(t.state.remaining_seconds, 1104);
        t.apply(Action::Pause { expected_generation: None }, &mut db, paused).unwrap();
        let later = paused + TimeDelta::minutes(50);
        t.advance(&db, later).unwrap();
        t.apply(Action::Add { minutes: 5, expected_generation: None }, &mut db, later).unwrap();
        assert_eq!(t.state.remaining_seconds, 1404);
        t.apply(Action::Resume { expected_generation: None }, &mut db, later).unwrap();
        assert_eq!(t.deadline, noon() + TimeDelta::minutes(80));
        t.apply(Action::Reset { phase: None, expected_generation: None }, &mut db, later).unwrap();
        assert_eq!(t.state.remaining_seconds, 1500);
        t.start(later);
        t.apply(Action::Skip { expected_generation: None }, &mut db, later).unwrap();
        assert_eq!((t.state.phase, t.state.status), (Phase::Short, Status::Idle));
        assert_eq!(Timer::new(&db,later).unwrap().state.today_completed_count, 0);
    }

    #[test]
    fn automatic_breaks_and_restart_restore_actual_daily_minutes() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("sessions.sqlite3");
        let mut db = Database::open(&file).unwrap();
        let mut now = noon();
        let mut t = Timer::new(&db, now).unwrap();
        let mut settings = t.state.settings.clone();
        settings.focus_minutes = 12;
        settings.after_focus = AfterFocusMode::Break;
        settings.auto_start_break = true;
        settings.sound_enabled = false;
        settings.theme = "dark".to_string();
        t.apply(Action::Settings(settings.clone()), &mut db, now).unwrap();

        let mut bad_theme = settings.clone();
        bad_theme.theme = "neon".to_string();
        assert!(t.apply(Action::Settings(bad_theme), &mut db, now).is_err());
        for round in 1..=4 {
            t.start(now);
            if round == 1 { t.apply(Action::Add { minutes: 5, expected_generation: None }, &mut db, now).unwrap(); }
            now = t.deadline;
            let event = t.advance(&db, now).unwrap().unwrap();
            assert!(!event.sound_enabled);
            assert_eq!(event.next_phase, if round == 4 { Phase::Long } else { Phase::Short });
            assert_eq!(event.next_phase_id, t.state.phase_id);
            assert_eq!((t.state.status, t.state.ready), (Status::Running, false));
            assert!(t.advance(&db, now).unwrap().is_none());
            now = t.deadline;
            t.advance(&db, now).unwrap();
            assert_eq!((t.state.phase,t.state.status), (Phase::Focus, Status::Idle));
        }
        drop(db);
        let db = Database::open(&file).unwrap();
        let saved = Timer::new(&db, now).unwrap().state;
        assert_eq!(saved.settings, settings);
        assert_eq!((saved.today_completed_count, saved.today_focus_minutes), (4,53));
    }

    #[test]
    fn delayed_tick_records_shanghai_finish_day_not_wake_day() {
        let db = Database::in_memory().unwrap();
        let now = noon() + TimeDelta::minutes(690);
        let mut t = Timer::new(&db,now).unwrap();
        t.state.settings.after_focus = AfterFocusMode::Manual;
        t.state.settings.auto_start_break = false;
        t.start(now);
        t.advance(&db, now + TimeDelta::hours(1)).unwrap();
        assert_eq!(t.state.status, Status::Idle);
        assert_eq!(t.state.today_completed_count, 0);
        assert_eq!(db.list_pomodoro_daily_stats("2026-12-12","2026-12-12").unwrap()[0].focus_minutes,25);
    }

    #[test]
    fn rapid_toggle_keeps_deadline_and_rejects_bad_bindings() {
        let mut db = Database::in_memory().unwrap();
        let mut t = Timer::new(&db, noon()).unwrap();
        let invalid = Input { task_id: Some(" ".into()), ..Default::default() };
        assert!(t.apply(Action::Start(Some(invalid)), &mut db, noon()).is_err());
        for status in [Status::Running, Status::Paused, Status::Running] {
            t.apply(Action::Toggle(None), &mut db, noon()).unwrap();
            assert_eq!(t.state.status, status);
            assert_eq!(t.deadline, noon() + TimeDelta::minutes(25));
        }
    }

    fn task(id: &str, replace: bool) -> Input {
        Input { task_id: Some(id.into()), title: Some(id.into()), phase: Some(Phase::Focus), replace, ..Default::default() }
    }

    #[test]
    fn switching_a_running_phase_needs_confirmation_and_restarts_when_confirmed() {
        let mut db = Database::in_memory().unwrap();
        let mut t = Timer::new(&db, noon()).unwrap();
        t.apply(Action::Start(Some(task("a", false))), &mut db, noon()).unwrap();
        let later = noon() + TimeDelta::minutes(10);
        t.advance(&db, later).unwrap();
        // The same task keeps its progress.
        t.apply(Action::Start(Some(task("a", false))), &mut db, later).unwrap();
        assert_eq!(t.deadline, noon() + TimeDelta::minutes(25));
        // Another task, or a rename-free bind, is rejected until the caller confirms.
        assert!(t.apply(Action::Start(Some(task("b", false))), &mut db, later).is_err());
        assert!(t.apply(Action::Bind(task("b", false)), &mut db, later).is_err());
        assert_eq!(t.state.bound_task_id.as_deref(), Some("a"));
        // A title-only change on the same task is not a switch.
        let rename = Input { task_id: Some("a".into()), title: Some("a2".into()), ..Default::default() };
        t.apply(Action::Bind(rename), &mut db, later).unwrap();
        let mut next_b = task("b", true);
        next_b.expected_generation = Some(999);
        assert!(t.apply(Action::Start(Some(next_b)), &mut db, later).is_err());
        t.apply(Action::Start(Some(task("b", true))), &mut db, later).unwrap();
        assert_eq!(t.state.bound_task_id.as_deref(), Some("b"));
        assert_eq!((t.state.status, t.deadline), (Status::Running, later + TimeDelta::minutes(25)));
    }

    #[test]
    fn manual_break_can_start_or_skip_without_confirmation() {
        let mut db = Database::in_memory().unwrap();
        let mut t = Timer::new(&db, noon()).unwrap();
        t.state.settings.after_focus = AfterFocusMode::Manual;
        t.state.settings.auto_start_break = false;
        t.apply(Action::Start(Some(task("a", false))), &mut db, noon()).unwrap();
        let end = t.deadline;
        let event = t.advance(&db, end).unwrap().unwrap();
        assert_eq!((event.completed_phase, event.next_phase, event.minutes), (Phase::Focus, Phase::Short, 25));
        assert_eq!(event.next_phase_id, t.state.phase_id);
        assert_eq!((t.state.phase, t.state.status, t.state.ready), (Phase::Short, Status::Idle, true));
        assert_eq!(t.state.dock_mode(), DockMode::Ready);
        t.apply(Action::Toggle(None), &mut db, end).unwrap();
        assert_eq!(t.state.status, Status::Running);
        t.apply(Action::Skip { expected_generation: None }, &mut db, end).unwrap();
        assert_eq!((t.state.phase, t.state.status), (Phase::Focus, Status::Idle));
        assert_eq!(t.state.bound_task_id.as_deref(), Some("a"));
        assert_eq!(t.state.today_completed_count, 1);
    }

    #[test]
    fn dock_mode_tracks_the_deadline_pause_extension_and_preference() {
        let mut db = Database::in_memory().unwrap();
        let mut t = Timer::new(&db, noon()).unwrap();
        assert_eq!(t.state.dock_mode(), DockMode::Normal);
        t.start(noon());
        let now = t.deadline - TimeDelta::seconds(ENDING_WARNING_SECONDS.into());
        t.advance(&db, now - TimeDelta::seconds(1)).unwrap();
        assert_eq!(t.state.dock_mode(), DockMode::Retract);
        t.advance(&db, now).unwrap();
        assert_eq!(t.state.dock_mode(), DockMode::Ending);
        t.apply(Action::Toggle(None), &mut db, now).unwrap();
        assert_eq!(t.state.dock_mode(), DockMode::Hold);
        t.apply(Action::Toggle(None), &mut db, now).unwrap();
        t.apply(Action::Add { minutes: 5, expected_generation: None }, &mut db, now).unwrap();
        assert_eq!(t.state.dock_mode(), DockMode::Retract);
        let mut settings = t.state.settings.clone();
        settings.keep_docked_visible = true;
        t.apply(Action::Settings(settings), &mut db, now).unwrap();
        assert_eq!(t.state.dock_mode(), DockMode::Hold);
        assert!(Timer::new(&db, noon()).unwrap().state.settings.keep_docked_visible);
    }

    #[test]
    fn stale_controls_cannot_change_the_next_phase() {
        let mut db = Database::in_memory().unwrap();
        let mut t = Timer::new(&db, noon()).unwrap();
        t.state.settings.after_focus = AfterFocusMode::Break;
        t.state.settings.auto_start_break = true;
        t.start(noon());
        let id = t.state.phase_id;
        let generation = Some(t.state.generation);
        let old_toggle = || Action::Toggle(Some(Input { expected_phase_id: Some(id), ..Input::default() }));
        t.apply(old_toggle(), &mut db, noon()).unwrap();
        t.apply(old_toggle(), &mut db, noon()).unwrap();
        let now = t.deadline;
        t.advance(&db, now).unwrap();
        for action in [old_toggle(), Action::Add { minutes: 5, expected_generation: generation },
            Action::Reset { phase: None, expected_generation: generation }, Action::Skip { expected_generation: generation }] {
            assert!(t.apply(action, &mut db, now).is_err());
        }
        assert_eq!((t.state.phase, t.state.status, t.state.remaining_seconds), (Phase::Short, Status::Running, 300));
        t.apply(Action::Toggle(None), &mut db, now).unwrap();
        assert_eq!(t.state.status, Status::Paused);
    }

    #[test]
    fn breaks_warn_at_five_seconds_then_wait_for_explicit_focus() {
        for phase in [Phase::Short, Phase::Long] {
            let mut db = Database::in_memory().unwrap();
            let mut t = Timer::new(&db, noon()).unwrap();
            t.state.settings.after_focus = AfterFocusMode::Break;
            t.state.settings.auto_start_break = true;
            t.apply(Action::Start(Some(task("a", false))), &mut db, noon()).unwrap();
            t.state.today_completed_count = if phase == Phase::Long { 3 } else { 0 };
            t.advance(&db, t.deadline).unwrap();
            assert_eq!((t.state.phase, t.state.status), (phase, Status::Running));
            let end = t.deadline;
            t.advance(&db, end - TimeDelta::seconds(6)).unwrap();
            assert_eq!(t.state.dock_mode(), DockMode::Retract);
            t.advance(&db, end - TimeDelta::seconds(5)).unwrap();
            assert_eq!(t.state.dock_mode(), DockMode::Ending);
            assert_eq!(t.advance(&db, end).unwrap().unwrap().completed_phase, phase);
            assert_eq!((t.state.phase, t.state.status, t.state.ready), (Phase::Focus, Status::Idle, true));
            assert_eq!(t.state.dock_mode(), DockMode::Ready);
            assert!(t.advance(&db, end + TimeDelta::hours(1)).unwrap().is_none());
            assert_eq!(t.state.bound_task_id.as_deref(), Some("a"));
            t.apply(Action::Toggle(None), &mut db, end + TimeDelta::hours(1)).unwrap();
            assert_eq!(t.state.status, Status::Running);
        }
    }

    #[test]
    fn slept_through_break_waits_for_focus() {
        let mut db = Database::in_memory().unwrap();
        let mut t = Timer::new(&db, noon()).unwrap();
        t.state.settings.after_focus = AfterFocusMode::Break;
        t.state.settings.auto_start_break = true;
        t.apply(Action::Start(None), &mut db, noon()).unwrap();
        let event = t.advance(&db, noon() + TimeDelta::minutes(40)).unwrap().unwrap();
        assert_eq!((t.state.phase, t.state.status, t.state.ready), (Phase::Focus, Status::Idle, true));
        assert_eq!(event.next_phase, Phase::Focus);
        assert_eq!(event.next_phase_id, t.state.phase_id);
    }

    #[test]
    fn focus_grace_transitions_into_flow_and_commits_total_overtime() {
        let mut db = Database::in_memory().unwrap();
        let mut t = Timer::new(&db, noon()).unwrap();
        assert_eq!(t.state.settings.after_focus, AfterFocusMode::Flow);
        t.apply(Action::Start(Some(task("a", false))), &mut db, noon()).unwrap();
        let end = t.deadline;

        // Reaching zero enters 3-second Grace and records base 25m immediately
        let ev = t.advance(&db, end).unwrap().unwrap();
        assert_eq!(ev.completed_phase, Phase::Focus);
        assert_eq!(t.state.status, Status::Grace);
        assert_eq!(t.state.grace_remaining_seconds, 3);
        assert_eq!(t.state.today_completed_count, 1);
        assert_eq!(t.state.today_focus_minutes, 25);

        // Hover hold pauses the 3-second grace countdown
        t.apply(Action::HoldGrace { hold: true }, &mut db, end + TimeDelta::seconds(2)).unwrap();
        t.advance(&db, end + TimeDelta::seconds(5)).unwrap();
        assert_eq!(t.state.status, Status::Grace);
        t.apply(Action::HoldGrace { hold: false }, &mut db, end + TimeDelta::seconds(5)).unwrap();

        // After 3s unattended, seamlessly enters Flow counting up from full elapsed overtime
        let flow_enter = end + TimeDelta::seconds(8);
        t.advance(&db, flow_enter).unwrap();
        assert_eq!(t.state.status, Status::Flow);
        assert_eq!(t.state.flow_seconds, 8);
        assert!(t.mutes("a", "a"));

        // Staying in Flow for 3 more minutes updates SQLite actual_seconds on finish
        let flow_end = end + TimeDelta::seconds(188);
        t.advance(&db, flow_end).unwrap();
        assert_eq!(t.state.flow_seconds, 188);
        assert_eq!(t.state.history_revision, 1);
        t.apply(Action::FinishFlow { start_break: true, expected_generation: None }, &mut db, flow_end).unwrap();
        assert_eq!(t.state.history_revision, 2);
        assert_eq!((t.state.phase, t.state.status), (Phase::Short, Status::Running));
        assert_eq!(t.state.today_completed_count, 1);
        assert_eq!(t.state.today_focus_minutes, 28);
        let stats = db.list_pomodoro_daily_stats("2026-12-12", "2026-12-12").unwrap();
        assert_eq!((stats[0].completed_count, stats[0].focus_minutes), (1, 28));
    }

    #[test]
    fn starting_another_task_during_flow_keeps_overtime_on_the_original_session() {
        let mut db = Database::in_memory().unwrap();
        let mut timer = Timer::new(&db, noon()).unwrap();
        timer.apply(Action::Start(Some(task("a", false))), &mut db, noon()).unwrap();
        let end = timer.deadline;
        timer.advance(&db, end).unwrap();
        let now = end + TimeDelta::seconds(45);
        timer.advance(&db, now).unwrap();
        timer.apply(Action::Start(Some(task("b", true))), &mut db, now).unwrap();
        assert_eq!(timer.state.bound_task_id.as_deref(), Some("b"));
        assert_eq!(timer.state.remaining_seconds, 1500);
        let rows = db.pomodoro_history(PomodoroScope::Task { task_id: "a".into() }).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].actual_seconds, 1545);
        assert_eq!(timer.state.today_completed_count, 1);
    }

    #[test]
    fn skipping_the_last_round_leads_to_the_long_break() {
        let mut db = Database::in_memory().unwrap();
        let mut t = Timer::new(&db, noon()).unwrap();
        t.state.today_completed_count = 3;
        t.apply(Action::Skip { expected_generation: None }, &mut db, noon()).unwrap();
        assert_eq!(t.state.phase, Phase::Long);
        t.apply(Action::Skip { expected_generation: None }, &mut db, noon()).unwrap();
        assert_eq!(t.state.phase, Phase::Focus);
    }

    #[test]
    fn only_matching_running_focus_mutes_notifications() {
        let db = Database::in_memory().unwrap();
        let mut t = Timer::new(&db, noon()).unwrap();
        t.start(noon());
        assert!(!t.mutes("a","a"));
        t.state.bound_task_id = Some("a".into());
        assert!(t.mutes("a","a"));
        assert!(!t.mutes("b","b"));
        t.state.bound_subtask_id = Some("s".into());
        assert!(!t.mutes("a","subtask:other"));
        assert!(t.mutes("a","subtask:s"));
        t.state.settings.mute_schedule_reminder = false;
        assert!(!t.mutes("a","subtask:s"));
        t.state.settings.mute_schedule_reminder = true;
        t.state.status = Status::Paused;
        assert!(!t.mutes("a","subtask:s"));
        t.start(noon());
        t.state.phase = Phase::Long;
        assert!(!t.mutes("a","subtask:s"));
    }

    #[test]
    fn tray_labels_reflect_all_pomodoro_statuses_and_phases() {
        let mut db = Database::in_memory().unwrap();
        let mut t = Timer::new(&db, noon()).unwrap();

        // Idle fresh focus: reset disabled, default tooltip
        let idle = t.state.tray_labels();
        assert_eq!(idle.primary_text, "开始专注 (25:00)");
        assert_eq!(idle.skip_text, "跳过专注，切到休息");
        assert_eq!(idle.reset_text, "重置专注");
        assert!(!idle.reset_enabled);
        assert_eq!(idle.tooltip, "今序 · Dayweave");

        // Running focus with bound task: pause primary, reset enabled, live tooltip
        t.apply(
            Action::Start(Some(Input {
                title: Some("整理年度产品复盘材料与下季度规划".into()),
                ..Default::default()
            })),
            &mut db,
            noon(),
        )
        .unwrap();
        t.advance(&db, noon() + TimeDelta::seconds(95)).unwrap();
        let running = t.state.tray_labels();
        assert_eq!(running.primary_text, "暂停专注 (23:25)");
        assert_eq!(running.skip_text, "跳过专注，切到休息");
        assert_eq!(running.reset_text, "重置专注");
        assert!(running.reset_enabled);
        assert_eq!(running.tooltip, "今序 · 番茄专注中 23:25 · 整理年度产品复盘材料与下季度规划");

        // Paused focus: resume primary, reset enabled
        t.apply(Action::Toggle(None), &mut db, noon() + TimeDelta::seconds(95)).unwrap();
        let paused = t.state.tray_labels();
        assert_eq!(paused.primary_text, "继续专注 (23:25)");
        assert!(paused.reset_enabled);
        assert_eq!(paused.tooltip, "今序 · 番茄专注已暂停 23:25 · 整理年度产品复盘材料与下季度规划");

        // Resume to completion -> Grace -> Flow
        t.apply(Action::Toggle(None), &mut db, noon() + TimeDelta::seconds(95)).unwrap();
        let end = t.deadline;
        t.advance(&db, end).unwrap();
        let grace = t.state.tray_labels();
        assert_eq!(grace.primary_text, "立即进入休息 (3s)");
        assert_eq!(grace.skip_text, "结束本轮并待命");
        assert!(grace.reset_enabled);
        assert!(grace.tooltip.starts_with("今序 · 番茄专注完成 (3s)"));

        t.advance(&db, end + TimeDelta::seconds(65)).unwrap();
        let flow = t.state.tray_labels();
        assert_eq!(flow.primary_text, "结束心流并休息 (+01:05)");
        assert_eq!(flow.skip_text, "结束本轮并待命");
        assert!(flow.reset_enabled);
        assert!(flow.tooltip.starts_with("今序 · 番茄心流延伸 +01:05"));

        // Finish flow into short break
        t.apply(
            Action::FinishFlow {
                start_break: true,
                expected_generation: None,
            },
            &mut db,
            end + TimeDelta::seconds(65),
        )
        .unwrap();
        let short_break = t.state.tray_labels();
        assert_eq!(short_break.primary_text, "暂停短休 (05:00)");
        assert_eq!(short_break.skip_text, "跳过短休，切回专注");
        assert_eq!(short_break.reset_text, "重置短休");
        assert!(short_break.reset_enabled);

        // Long break labels
        t.state.phase = Phase::Long;
        t.state.status = Status::Idle;
        t.state.remaining_seconds = 900;
        t.state.total_seconds = 900;
        t.state.ready = false;
        let long_idle = t.state.tray_labels();
        assert_eq!(long_idle.primary_text, "开始长休 (15:00)");
        assert_eq!(long_idle.skip_text, "跳过长休，切回专注");
        assert_eq!(long_idle.reset_text, "重置长休");
        assert!(!long_idle.reset_enabled);
    }

    #[test]
    fn slim_dock_fin_applies_to_paused_and_all_idle_states_including_after_break_or_skip() {
        let mut db = Database::in_memory().unwrap();
        let mut now = noon();
        let mut t = Timer::new(&db, now).unwrap();

        // Fresh idle prefers the 10px slim fin
        assert!(t.state.prefers_slim_dock_fin());

        // Running focus uses the live countdown tab; pausing switches to the slim fin
        t.apply(Action::Start(None), &mut db, now).unwrap();
        assert!(!t.state.prefers_slim_dock_fin());
        t.apply(Action::Pause { expected_generation: None }, &mut db, now).unwrap();
        assert!(t.state.prefers_slim_dock_fin());
        t.apply(Action::Resume { expected_generation: None }, &mut db, now).unwrap();
        assert!(!t.state.prefers_slim_dock_fin());

        // Grace and Flow keep the live tab
        now = t.deadline;
        t.advance(&db, now).unwrap();
        assert_eq!(t.state.status, Status::Grace);
        assert!(!t.state.prefers_slim_dock_fin());
        now += TimeDelta::seconds(FLOW_GRACE_SECONDS);
        t.advance(&db, now).unwrap();
        assert_eq!(t.state.status, Status::Flow);
        assert!(!t.state.prefers_slim_dock_fin());

        // Finishing flow into an automatic break keeps the live tab; when the break ends
        // naturally (ready = true, status = Idle), collapsing must still return to the slim fin.
        t.apply(Action::FinishFlow { start_break: true, expected_generation: None }, &mut db, now).unwrap();
        assert_eq!((t.state.phase, t.state.status), (Phase::Short, Status::Running));
        assert!(!t.state.prefers_slim_dock_fin());
        now = t.deadline;
        t.advance(&db, now).unwrap();
        assert_eq!((t.state.phase, t.state.status, t.state.ready), (Phase::Focus, Status::Idle, true));
        assert!(t.state.prefers_slim_dock_fin());

        // Skipping any phase leaves status = Idle (with ready = true) and still collapses to the slim fin
        t.apply(Action::Skip { expected_generation: None }, &mut db, now).unwrap();
        assert_eq!((t.state.phase, t.state.status, t.state.ready), (Phase::Short, Status::Idle, true));
        assert!(t.state.prefers_slim_dock_fin());
        t.apply(Action::Skip { expected_generation: None }, &mut db, now).unwrap();
        assert_eq!((t.state.phase, t.state.status, t.state.ready), (Phase::Focus, Status::Idle, true));
        assert!(t.state.prefers_slim_dock_fin());
    }
}
