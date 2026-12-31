import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { HolidayCalendarSnapshot } from "./official-holiday-calendar";
import type {
  AppModule,
  CalendarView,
  Draft,
  DraftInput,
  Note,
  NoteGroup,
  NoteInput,
  TrashKind,
  FloatingDockEdge,
  FloatingLayer,
  FloatingState,
  FloatingTheme,
  FloatingView,
  PomodoroBinding,
  PomodoroCompleted,
  PomodoroDailyStat,
  PomodoroScope,
  PomodoroSession,
  PomodoroTargetStat,
  PomodoroPhase,
  PomodoroSettings,
  PomodoroState,
  PomodoroWindowState,
  McpStatus,
  PostponeRecurringOccurrenceInput,
  PostponeRecurringResult,
  RecurringOccurrence,
  RecurringOccurrenceStateInput,
  RecurringRule,
  RecurringRuleInput,
  RescheduleRecurringOccurrenceInput,
  RescheduleRecurringResult,
  ResolvedTheme,
  Tag,
  TagColor,
  Task,
  TaskInput,
  Subtask,
  SubtaskSchedule,
  UndoPostponeRecurringOccurrenceInput,
  UndoRestartTaskInput,
  WorkspaceSnapshot,
} from "./types/dayweave";
import { DEFAULT_FLOATING_STATE } from "./types/dayweave";
import { isStatutoryWorkday, parseDateParts, shiftDate, todayDateStr } from "./utils/dateUtils";
import { normalizeRecurringInterval, ruleOccursOn } from "./utils/recurring";
import { applyParentDoneToRecurringSubtasks, applyParentDoneToSubtasks } from "./utils/subtaskSchedule";
import { getTaskCancelBlockReason, planRestartTask } from "./utils/taskCancel";

export function isDesktopRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function invokeDesktop<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  return invoke<T>(command, args);
}

// =========================================================================
// DEV BROWSER PREVIEW ADAPTER (localStorage-backed; desktop uses SQLite!)
// =========================================================================
const DEV_STORE_KEY = "dayweave_v2_dev_preview_store";

interface DevStore {
  tags: Tag[];
  tasks: Task[];
  trash: Task[];
  drafts: Draft[];
  noteGroups: NoteGroup[];
  notes: Note[];
  trashedNotes: Note[];
  recurringRules: RecurringRule[];
  archivedRecurringRules: RecurringRule[];
  occurrenceRecords: Record<string, DevOccurrenceRecord>;
  settings: Record<string, string>;
  autostart: boolean;
}

interface DevOccurrenceRecord {
  occurrence: RecurringOccurrence;
  overrideStartMin: number | null;
  overrideDuration: number | null;
  overrideNote?: string | null;
}

function createInitialDevStore(): DevStore {
  const today = todayDateStr();
  const yesterday = shiftDate(today, -1);
  const plus2 = shiftDate(today, 2);
  const plus3 = shiftDate(today, 3);
  const nowIso = new Date().toISOString();

  return {
    tags: [
      { id: "work", name: "工作", color: "blue" },
      { id: "focus", name: "专注项目", color: "indigo" },
      { id: "study", name: "学习", color: "emerald" },
      { id: "life", name: "生活健康", color: "amber" },
      { id: "urgent", name: "重要跟进", color: "rose" },
    ],
    tasks: [
      {
        id: "t1",
        title: "产品需求同步与版本排期",
        note: "确认 Win11 浅色云母与任务编织台交付清单",
        mode: "timeline",
        tagId: "work",
        priority: "P1",
        done: true,
        date: today,
        startMin: 10 * 60,
        duration: 60,
        dateStart: today,
        dateEnd: today,
        subtasks: [
          { id: "st-1", text: "对齐左侧图标栏信息层级", done: true },
          { id: "st-2", text: "敲定草稿箱交互边界", done: true },
        ],
        deletedAt: null,
        cancelledAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      {
        id: "t2",
        title: "Dayweave 交互原型走查",
        note: "验收拖拽入轴与边缘拉伸手势",
        mode: "timeline",
        tagId: "study",
        priority: "P2",
        done: true,
        date: today,
        startMin: 14 * 60,
        duration: 60,
        dateStart: today,
        dateEnd: today,
        subtasks: [],
        deletedAt: null,
        cancelledAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      {
        id: "t3",
        title: "客户端内存占用排查与优化",
        note: "重点检查月视图大量节点复用情况",
        mode: "timeline",
        tagId: "focus",
        priority: "P1",
        done: false,
        date: today,
        startMin: 16 * 60,
        duration: 90,
        dateStart: today,
        dateEnd: today,
        subtasks: [
          { id: "st-3", text: "采集堆内存快照", done: true },
          { id: "st-4", text: "优化时间轴滚动帧率", done: false },
        ],
        deletedAt: null,
        cancelledAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      {
        id: "t3b",
        title: "同步安装器签名证书进度",
        note: "与运维同学核对时间戳服务器",
        mode: "timeline",
        tagId: "urgent",
        priority: "P2",
        done: false,
        date: today,
        startMin: 16 * 60 + 30,
        duration: 60,
        dateStart: today,
        dateEnd: today,
        subtasks: [],
        deletedAt: null,
        cancelledAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      {
        id: "t4",
        title: "健身房有氧与拉伸",
        note: "跑步机 35 分钟 + 核心训练",
        mode: "timeline",
        tagId: "life",
        priority: "",
        done: false,
        date: today,
        startMin: 19 * 60,
        duration: 60,
        dateStart: today,
        dateEnd: today,
        subtasks: [],
        deletedAt: null,
        cancelledAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      {
        id: "t5",
        title: "版本封板与回归测试",
        note: "",
        mode: "timeline",
        tagId: "focus",
        priority: "P1",
        done: false,
        date: plus2,
        startMin: 10 * 60,
        duration: 90,
        dateStart: plus2,
        dateEnd: plus2,
        subtasks: [],
        deletedAt: null,
        cancelledAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      {
        id: "f1",
        title: "补齐 Windows 安装包代码签名流程",
        note: "联系证书供应商完成签名验证",
        mode: "flex",
        tagId: "urgent",
        priority: "P1",
        done: false,
        date: today,
        startMin: 17 * 60,
        duration: 60,
        dateStart: yesterday,
        dateEnd: plus2,
        subtasks: [],
        deletedAt: null,
        cancelledAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      {
        id: "f2",
        title: "整理 Q4 复盘框架与数据素材",
        note: "按任务编织完成率汇总",
        mode: "flex",
        tagId: "work",
        priority: "P2",
        done: false,
        date: today,
        startMin: 17 * 60,
        duration: 60,
        dateStart: today,
        dateEnd: plus3,
        subtasks: [],
        deletedAt: null,
        cancelledAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      {
        id: "p1",
        title: "打磨浅色 Mica 层级与文字对比度",
        note: "确保小字号在浅灰云母下保持高可读性",
        mode: "pool",
        tagId: "focus",
        priority: "P1",
        done: false,
        date: today,
        startMin: 17 * 60,
        duration: 60,
        dateStart: today,
        dateEnd: today,
        subtasks: [],
        deletedAt: null,
        cancelledAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      {
        id: "p2",
        title: "核对月视图农历与法定节假日角标",
        note: "",
        mode: "pool",
        tagId: "urgent",
        priority: "P1",
        done: false,
        date: today,
        startMin: 17 * 60,
        duration: 45,
        dateStart: today,
        dateEnd: today,
        subtasks: [],
        deletedAt: null,
        cancelledAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      {
        id: "p3",
        title: "撰写 2.0 重构更新日志与截图",
        note: "",
        mode: "pool",
        tagId: "work",
        priority: "P2",
        done: false,
        date: today,
        startMin: 17 * 60,
        duration: 30,
        dateStart: today,
        dateEnd: today,
        subtasks: [],
        deletedAt: null,
        cancelledAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      {
        id: "p4",
        title: "精读 Fluent Design 2 动效文档",
        note: "",
        mode: "pool",
        tagId: "study",
        priority: "",
        done: false,
        date: today,
        startMin: 17 * 60,
        duration: 30,
        dateStart: today,
        dateEnd: today,
        subtasks: [],
        deletedAt: null,
        cancelledAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    ],
    trash: [
      {
        id: "tr1",
        title: "旧版顶部双按钮文案调研",
        note: "已改用统一智能快录栏",
        mode: "pool",
        tagId: "work",
        priority: "",
        done: false,
        date: yesterday,
        startMin: 15 * 60,
        duration: 30,
        dateStart: yesterday,
        dateEnd: yesterday,
        subtasks: [],
        deletedAt: nowIso,
        cancelledAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    ],
    drafts: [
      {
        id: "d1",
        title: "规划桌面小组件贴边吸附接口",
        note: "确认双屏下贴边坐标与失焦自动隐藏策略...",
        mode: "pool",
        tagId: "focus",
        priority: "P1",
        duration: 90,
        startMin: 17 * 60,
        dateStart: today,
        dateEnd: today,
        updatedAt: nowIso,
      },
    ],
    noteGroups: [
      {
        id: "ng-work",
        name: "工作笔记",
        sortOrder: 0,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      {
        id: "ng-ideas",
        name: "灵感收集",
        sortOrder: 1,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    ],
    notes: [],
    trashedNotes: [],
    recurringRules: [
      {
        id: "r1",
        title: "晨间站会与今日编织",
        note: "梳理当日 P1 事项与空档",
        tagId: "work",
        priority: "P2",
        frequency: "weekdays",
        interval: 1,
        weekdays: [1, 2, 3, 4, 5],
        monthDay: null,
        mode: "timeline",
        startMin: 9 * 60 + 30,
        duration: 30,
        startsOn: shiftDate(today, -14),
        endsOn: null,
        active: true,
        subtasks: [],
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      {
        id: "r2",
        title: "本周进度回顾与草稿清理",
        note: "",
        tagId: "study",
        priority: "",
        frequency: "weekly",
        interval: 1,
        weekdays: [5],
        monthDay: null,
        mode: "timeline",
        startMin: 17 * 60,
        duration: 45,
        startsOn: shiftDate(today, -14),
        endsOn: null,
        active: true,
        subtasks: [
          { id: "rs-demo-1", text: "复盘本周 P1 完成情况" },
          { id: "rs-demo-2", text: "清理草稿箱与待安排池" },
        ],
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    ],
    archivedRecurringRules: [],
    occurrenceRecords: {},
    settings: {
      "ui.theme_style": "skylight",
      "ui.show_lunar": "true",
      "ui.snap_step": "15",
      "ui.default_duration": "0",
      "ui.enable_drag_create": "true",
      "ui.auto_draft": "true",
      "ui.reminder.enabled": "true",
      "ui.reminder.task_lead": "5",
      "ui.desktop.close_to_tray": "true",
    },
    autostart: false,
  };
}

function readDevStore(): DevStore {
  try {
    const raw = window.localStorage.getItem(DEV_STORE_KEY);
    if (raw) {
      const parsed = { occurrenceRecords: {}, archivedRecurringRules: [], ...JSON.parse(raw) } as DevStore;
      parsed.tags = (parsed.tags ?? []).map((t) => ({ ...t, parentId: t.parentId ?? "" }));
      parsed.tasks = (parsed.tasks ?? []).map((t) => ({ ...t, cancelledAt: t.cancelledAt ?? null }));
      parsed.trash = (parsed.trash ?? []).map((t) => ({ ...t, cancelledAt: t.cancelledAt ?? null }));
      return parsed;
    }
  } catch {
    // ignore storage errors
  }
  const init = createInitialDevStore();
  writeDevStore(init);
  return init;
}

function writeDevStore(store: DevStore) {
  window.localStorage.setItem(DEV_STORE_KEY, JSON.stringify(store));
}

function normalizeDevRule(rule: RecurringRule): RecurringRule {
  return {
    ...rule,
    interval: normalizeRecurringInterval(rule.frequency, rule.interval),
    subtasks: Array.isArray(rule.subtasks) ? rule.subtasks : [],
  };
}

function devRuleOccursOn(rule: RecurringRule, dateStr: string): boolean {
  return ruleOccursOn(normalizeDevRule(rule), dateStr, isStatutoryWorkday);
}

function devOccurrenceFromRule(rule: RecurringRule, date: string): RecurringOccurrence {
  const norm = normalizeDevRule(rule);
  return {
    id: `ro:${norm.id}:${date}`,
    ruleId: norm.id,
    occurrenceDate: date,
    title: norm.title,
    note: norm.note,
    noteOverridden: false,
    tagId: norm.tagId,
    priority: norm.priority,
    mode: norm.mode,
    startMin: norm.startMin,
    duration: norm.duration,
    done: false,
    skipped: false,
    subtasks: norm.subtasks.map((sub) => ({
      id: sub.id,
      text: sub.text,
      done: false,
      completedAt: null,
      autoCompletedByParent: false,
    })),
  };
}

function resolveDevOccurrence(record: DevOccurrenceRecord, liveRule?: RecurringRule): RecurringOccurrence {
  const hasNoteOverride = typeof record.overrideNote === "string";
  const resolvedNote = hasNoteOverride
    ? record.overrideNote!
    : !record.occurrence.done && !record.occurrence.skipped && liveRule?.active
      ? liveRule.note
      : record.occurrence.note;
  return {
    ...record.occurrence,
    note: resolvedNote,
    noteOverridden: hasNoteOverride,
    subtasks: Array.isArray(record.occurrence.subtasks) ? record.occurrence.subtasks : [],
    startMin: record.overrideStartMin ?? record.occurrence.startMin,
    duration: record.overrideDuration ?? record.occurrence.duration,
  };
}

// =========================================================================
// PUBLIC API
// =========================================================================

export type ReminderTarget = { date: string; blockId: string; taskId: string };
export type ReminderAction = { target: ReminderTarget; action: "open" | "completed" };
export type SystemNotificationStatus = {
  authorization: "authorized" | "denied" | "notDetermined" | "provisional" | "unbundled";
  alertStyle: "alert" | "banner" | "none" | "unknown";
  alertEnabled: boolean;
  soundEnabled: boolean;
  canDisplayAlert: boolean;
  appName: string;
  canOpenSettings: boolean;
};

export function setAppWindowTitle(title: string): Promise<void> {
  document.title = title;
  if (!isDesktopRuntime()) return Promise.resolve();
  return invokeDesktop<void>("set_app_window_title", { title });
}

export function onReminderActivated(handler: (event: ReminderAction) => void): Promise<() => void> {
  if (!isDesktopRuntime()) return Promise.resolve(() => {});
  return listen<ReminderAction>("reminder-activated", (event) => handler(event.payload));
}

export function onNotificationPermissionChanged(handler: () => void): Promise<() => void> {
  if (!isDesktopRuntime()) return Promise.resolve(() => {});
  return listen<void>("notification-permission-changed", () => handler());
}

export async function getWorkspaceSnapshot(): Promise<WorkspaceSnapshot> {
  if (isDesktopRuntime()) return invokeDesktop<WorkspaceSnapshot>("get_workspace_snapshot");
  const s = readDevStore();
  return {
    tags: s.tags,
    tasks: s.tasks,
    trash: s.trash,
    drafts: s.drafts,
    noteGroups: (s.noteGroups ?? []).slice().sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt)),
    notes: (s.notes ?? []).map((n) => ({ ...n, groupId: n.groupId ?? "" })),
    trashedNotes: (s.trashedNotes ?? []).map((n) => ({ ...n, groupId: n.groupId ?? "" })),
    recurringRules: s.recurringRules.map(normalizeDevRule),
    archivedRecurringRules: (s.archivedRecurringRules ?? []).map(normalizeDevRule),
    settings: s.settings,
  };
}

export async function createTag(name: string, color: TagColor, parentId?: string): Promise<Tag> {
  if (isDesktopRuntime()) {
    return invokeDesktop<Tag>("create_tag", {
      name,
      color,
      ...(parentId !== undefined ? { parentId } : {}),
    });
  }
  const s = readDevStore();
  const created = insertDevTag(s, name, color, parentId);
  writeDevStore(s);
  return created;
}

export async function createTagWithParent(name: string, color: TagColor, parentId?: string, parentName?: string) {
  if (!parentName || parentId) {
    const created = await createTag(name, color, parentId);
    return { created, added: [created] };
  }
  let pair: [Tag, Tag];
  if (isDesktopRuntime()) {
    pair = await invokeDesktop<[Tag, Tag]>("create_tag_pair", { parentName, name, color });
  } else {
    const s = readDevStore();
    const parent = insertDevTag(s, parentName, color);
    pair = [parent, insertDevTag(s, name, color, parent.id)];
    writeDevStore(s);
  }
  return { created: pair[1], added: pair };
}

function insertDevTag(s: DevStore, name: string, color: TagColor, parentId?: string): Tag {
  const clean = name.trim().replace(/^#/, "").trim();
  if (!clean || [...clean].length > 24) throw new Error("标签名称必须为 1 至 24 个字符");
  if (s.tags.some((t) => t.name.toLowerCase() === clean.toLowerCase())) {
    throw new Error(`标签「${clean}」已存在`);
  }
  const cleanParent = parentId?.trim() ?? "";
  let resolvedColor: TagColor = color;
  if (cleanParent) {
    const parent = s.tags.find((t) => t.id === cleanParent);
    if (!parent) throw new Error("找不到指定的父标签");
    if (parent.parentId) throw new Error("二级标签下不能再创建子标签");
    resolvedColor = parent.color;
  }
  const created: Tag = { id: `tg-${crypto.randomUUID()}`, name: clean, color: resolvedColor, parentId: cleanParent };
  s.tags.push(created);
  return created;
}

export async function updateTag(
  tagId: string,
  name: string,
  color: TagColor,
  parentId?: string,
): Promise<Tag> {
  if (isDesktopRuntime()) {
    return invokeDesktop<Tag>("update_tag", {
      tagId,
      name,
      color,
      ...(parentId !== undefined ? { parentId } : {}),
    });
  }
  const s = readDevStore();
  const clean = name.trim().replace(/^#/, "").trim();
  if (!clean || clean.length > 24) throw new Error("标签名称必须为 1 至 24 个字符");
  const idx = s.tags.findIndex((t) => t.id === tagId);
  if (idx < 0) throw new Error("找不到指定标签");
  if (s.tags.some((t) => t.id !== tagId && t.name.toLowerCase() === clean.toLowerCase())) {
    throw new Error(`标签「${clean}」已存在`);
  }
  const existing = s.tags[idx];
  const finalParentId = parentId !== undefined ? parentId.trim() : (existing.parentId ?? "");
  if (finalParentId === tagId) throw new Error("标签不能将自身设为父标签");
  let resolvedColor: TagColor = color;
  if (finalParentId) {
    if (s.tags.some((t) => t.parentId === tagId)) {
      throw new Error("该标签下已有二级标签，无法转为二级标签");
    }
    const parent = s.tags.find((t) => t.id === finalParentId);
    if (!parent) throw new Error("找不到指定的父标签");
    if (parent.parentId) throw new Error("不能将标签移动到二级标签下");
    resolvedColor = parent.color;
  }
  const updated: Tag = { id: tagId, name: clean, color: resolvedColor, parentId: finalParentId };
  s.tags[idx] = updated;
  if (!finalParentId) {
    s.tags = s.tags.map((t) => (t.parentId === tagId ? { ...t, color: resolvedColor } : t));
  }
  writeDevStore(s);
  return updated;
}

export async function deleteTag(tagId: string): Promise<void> {
  if (isDesktopRuntime()) return invokeDesktop<void>("delete_tag", { tagId });
  const s = readDevStore();
  const target = s.tags.find((t) => t.id === tagId);
  if (!target) throw new Error("找不到指定标签");
  const parentId = target.parentId ?? "";
  if (parentId) {
    if (s.tags.length <= 1) throw new Error("至少保留 1 个任务标签");
    const fallback = s.tags.some((t) => t.id === parentId) ? parentId : "";
    s.tags = s.tags.filter((t) => t.id !== tagId);
    s.tasks.forEach((t) => { if (t.tagId === tagId) t.tagId = fallback; });
    s.trash.forEach((t) => { if (t.tagId === tagId) t.tagId = fallback; });
    s.drafts.forEach((d) => { if (d.tagId === tagId) d.tagId = fallback; });
    (s.notes ?? []).forEach((n) => { if (n.tagId === tagId) n.tagId = fallback; });
    (s.trashedNotes ?? []).forEach((n) => { if (n.tagId === tagId) n.tagId = fallback; });
    s.recurringRules.forEach((r) => { if (r.tagId === tagId) r.tagId = fallback; });
    (s.archivedRecurringRules ?? []).forEach((r) => { if (r.tagId === tagId) r.tagId = fallback; });
  } else {
    const removed = new Set<string>([tagId, ...s.tags.filter((t) => t.parentId === tagId).map((t) => t.id)]);
    if (s.tags.length <= removed.size) throw new Error("至少保留 1 个任务标签");
    s.tags = s.tags.filter((t) => !removed.has(t.id));
    s.tasks.forEach((t) => { if (removed.has(t.tagId)) t.tagId = ""; });
    s.trash.forEach((t) => { if (removed.has(t.tagId)) t.tagId = ""; });
    s.drafts.forEach((d) => { if (removed.has(d.tagId)) d.tagId = ""; });
    (s.notes ?? []).forEach((n) => { if (removed.has(n.tagId)) n.tagId = ""; });
    (s.trashedNotes ?? []).forEach((n) => { if (removed.has(n.tagId)) n.tagId = ""; });
    s.recurringRules.forEach((r) => { if (removed.has(r.tagId)) r.tagId = ""; });
    (s.archivedRecurringRules ?? []).forEach((r) => { if (removed.has(r.tagId)) r.tagId = ""; });
  }
  writeDevStore(s);
}

export async function createTask(input: TaskInput, fromDraftId: string | null = null): Promise<Task> {
  if (isDesktopRuntime()) return invokeDesktop<Task>("create_task", { input, fromDraftId });
  const s = readDevStore();
  if (fromDraftId !== null) {
    if (!s.drafts.some((draft) => draft.id === fromDraftId)) throw new Error("找不到待转换的草稿");
    s.drafts = s.drafts.filter((draft) => draft.id !== fromDraftId);
  }
  const now = new Date().toISOString();
  const dateStart = input.mode === "flex" ? input.dateStart : input.date;
  const dateEnd = input.mode === "flex" && input.dateEnd >= dateStart ? input.dateEnd : dateStart;
  const task: Task = {
    ...input,
    dateStart,
    dateEnd,
    id: `t-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    subtasks: input.subtasks.map((st, idx) => ({
      id: st.id || `st-${Date.now()}-${idx}`,
      text: st.text,
      done: st.done,
      completedAt: st.done ? now : null,
      schedule: null,
      autoCompletedByParent: false,
    })),
    cancelledAt: null,
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
  };
  s.tasks.unshift(task);
  writeDevStore(s);
  return task;
}

export async function updateTaskSchedules(changes: import("./utils/overdueRollover").TaskScheduleChange[]): Promise<Task[]> {
  if (isDesktopRuntime()) return invokeDesktop<Task[]>("update_task_schedules", { changes });
  const store = readDevStore();
  const saved = changes.map(({ taskId, expectedUpdatedAt, schedule }) => {
    const task = store.tasks.find((item) => item.id === taskId && !item.deletedAt);
    if (!task || task.updatedAt !== expectedUpdatedAt) throw new Error("任务已变更，请刷新后重试");
    if (task.cancelledAt) throw new Error("已取消的任务不可编辑，请先重启任务");
    if (task.subtasks.some(({ schedule: child }) => child &&
      (schedule.mode !== "flex" || child.date < schedule.dateStart || child.date > schedule.dateEnd))) {
      throw new Error("请先调整或取消子任务的时间安排");
    }
    const nowIso = new Date().toISOString();
    const subtasks =
      task.done !== schedule.done
        ? applyParentDoneToSubtasks(task.subtasks, schedule.done, nowIso)
        : task.subtasks;
    return { ...task, ...schedule, subtasks, updatedAt: nowIso };
  });
  const byId = new Map(saved.map((task) => [task.id, task]));
  store.tasks = store.tasks.map((task) => byId.get(task.id) ?? task);
  writeDevStore(store);
  return saved;
}

export async function updateTask(taskId: string, input: TaskInput): Promise<Task> {
  if (isDesktopRuntime()) return invokeDesktop<Task>("update_task", { taskId, input });
  const s = readDevStore();
  const idx = s.tasks.findIndex((t) => t.id === taskId);
  if (idx === -1) throw new Error("找不到指定任务");
  const prev = s.tasks[idx];
  if (prev.cancelledAt) throw new Error("已取消的任务不可编辑，请先重启任务");
  const { changedSubtaskDoneIds = [], clearConflictingSubtaskSchedules = false, ...taskInput } = input;
  const dateStart = taskInput.mode === "flex" ? taskInput.dateStart : taskInput.date;
  const dateEnd = taskInput.mode === "flex" && taskInput.dateEnd >= dateStart ? taskInput.dateEnd : dateStart;
  const keptIds = new Set(taskInput.subtasks.filter((st) => st.text.trim()).map((st, i) => st.id || `st-${Date.now()}-${i}`));
  const conflicts = prev.subtasks.filter((old) => {
    if (!old.schedule) return false;
    return !keptIds.has(old.id) || taskInput.mode !== "flex" || old.schedule.date < dateStart || old.schedule.date > dateEnd;
  });
  if (conflicts.length > 0 && !clearConflictingSubtaskSchedules) {
    throw new Error(`请先调整或取消以下子任务的时间安排：${conflicts.map((c) => c.text).join("、")}`);
  }
  const nowIso = new Date().toISOString();
  const explicitIds = new Set<string>();
  const syncedSubtasks: Subtask[] = taskInput.subtasks.filter((st) => st.text.trim()).map((st, i) => {
    const id = st.id || `st-${Date.now()}-${i}`;
    const old = prev.subtasks.find((item) => item.id === id);
    if (!old) {
      explicitIds.add(id);
      const autoByParent = Boolean(st.done && taskInput.done && st.autoCompletedByParent);
      return {
        id,
        text: st.text.trim(),
        done: st.done,
        completedAt: st.done ? nowIso : null,
        schedule: null,
        autoCompletedByParent: autoByParent,
      };
    }
    const doneChanged = input.changedSubtaskDoneIds !== undefined
      ? changedSubtaskDoneIds.includes(id)
      : st.done !== old.done;
    if (doneChanged) explicitIds.add(id);
    const done = doneChanged ? st.done : old.done;
    const completedAt = doneChanged && done !== old.done ? (done ? nowIso : null) : old.completedAt ?? null;
    const autoCompletedByParent = doneChanged ? false : Boolean(old.autoCompletedByParent);
    const keepSchedule = old.schedule && taskInput.mode === "flex" && old.schedule.date >= dateStart && old.schedule.date <= dateEnd;
    return { id, text: st.text.trim(), done, completedAt, schedule: keepSchedule ? old.schedule : null, autoCompletedByParent };
  });
  const subtasks =
    prev.done !== taskInput.done
      ? syncedSubtasks.map((sub) =>
          explicitIds.has(sub.id) ? sub : applyParentDoneToSubtasks([sub], taskInput.done, nowIso)[0],
        )
      : syncedSubtasks;
  const updated: Task = {
    ...prev,
    ...taskInput,
    dateStart,
    dateEnd,
    subtasks,
    updatedAt: nowIso,
  };
  s.tasks[idx] = updated;
  writeDevStore(s);
  return updated;
}
export async function setSubtaskDone(taskId: string, subtaskId: string, done: boolean): Promise<Task> {
  if (isDesktopRuntime()) return invokeDesktop<Task>("set_subtask_done", { taskId, subtaskId, done });
  const s = readDevStore();
  const task = s.tasks.find((item) => item.id === taskId);
  const subtask = task?.subtasks.find((item) => item.id === subtaskId);
  if (!task || !subtask) throw new Error("找不到指定子任务");
  if (task.cancelledAt) throw new Error("已取消的任务不可编辑，请先重启任务");
  if (subtask.done !== done) {
    subtask.done = done;
    subtask.completedAt = done ? new Date().toISOString() : null;
    subtask.autoCompletedByParent = false;
    task.updatedAt = new Date().toISOString();
    writeDevStore(s);
  }
  return structuredClone(task);
}

export async function setSubtaskSchedule(taskId: string, subtaskId: string, schedule: SubtaskSchedule | null): Promise<Task> {
  if (isDesktopRuntime()) return invokeDesktop<Task>("set_subtask_schedule", { taskId, subtaskId, schedule });
  const s = readDevStore();
  const task = s.tasks.find((item) => item.id === taskId);
  const subtask = task?.subtasks.find((item) => item.id === subtaskId);
  if (!task || !subtask) throw new Error("找不到指定子任务");
  if (task.cancelledAt) throw new Error("已取消的任务不可编辑，请先重启任务");
  if (task.mode !== "flex" || subtask.done) throw new Error("仅可安排未完成的全天／多日子任务");
  if (schedule && (schedule.date < task.dateStart || schedule.date > task.dateEnd || schedule.startMin < 0 || schedule.duration < 15 || schedule.startMin + schedule.duration > 1440 || schedule.startMin % 5 || schedule.duration % 5)) throw new Error("子任务排期无效或超出母任务日期范围");
  subtask.schedule = schedule;
  task.updatedAt = new Date().toISOString();
  writeDevStore(s);
  return structuredClone(task);
}

export async function cancelTask(taskId: string): Promise<Task> {
  if (isDesktopRuntime()) return invokeDesktop<Task>("cancel_task", { taskId });
  const s = readDevStore();
  const task = s.tasks.find((t) => t.id === taskId);
  if (!task) throw new Error("找不到指定任务");
  const reason = getTaskCancelBlockReason(task);
  if (reason) throw new Error(reason);
  const now = new Date().toISOString();
  task.cancelledAt = now;
  task.updatedAt = now;
  writeDevStore(s);
  return structuredClone(task);
}

export async function undoCancelTask(taskId: string, expectedUpdatedAt?: string): Promise<Task> {
  if (isDesktopRuntime()) {
    return invokeDesktop<Task>("undo_cancel_task", { taskId, expectedUpdatedAt: expectedUpdatedAt ?? null });
  }
  const s = readDevStore();
  const task = s.tasks.find((t) => t.id === taskId);
  if (!task) throw new Error("找不到指定任务");
  if (!task.cancelledAt) throw new Error("该任务未处于已取消状态");
  if (expectedUpdatedAt && task.updatedAt !== expectedUpdatedAt) throw new Error("任务已变更，无法撤销取消");
  task.cancelledAt = null;
  task.updatedAt = new Date().toISOString();
  writeDevStore(s);
  return structuredClone(task);
}

export async function restartTask(taskId: string): Promise<Task> {
  if (isDesktopRuntime()) return invokeDesktop<Task>("restart_task", { taskId });
  const s = readDevStore();
  const task = s.tasks.find((t) => t.id === taskId);
  if (!task) throw new Error("找不到指定任务");
  if (!task.cancelledAt) throw new Error("该任务未处于已取消状态");
  const nextSchedule = planRestartTask(task, todayDateStr());
  Object.assign(task, nextSchedule, {
    cancelledAt: null,
    done: false,
    updatedAt: new Date().toISOString(),
  });
  writeDevStore(s);
  return structuredClone(task);
}

export async function undoRestartTask(input: UndoRestartTaskInput): Promise<Task> {
  if (isDesktopRuntime()) return invokeDesktop<Task>("undo_restart_task", { input });
  const s = readDevStore();
  const task = s.tasks.find((t) => t.id === input.taskId);
  if (!task) throw new Error("找不到指定任务");
  if (task.cancelledAt || task.updatedAt !== input.expectedUpdatedAt) {
    throw new Error("任务已变更，无法撤销重启");
  }
  const reason = getTaskCancelBlockReason(task);
  if (reason) throw new Error(reason);
  Object.assign(task, {
    mode: input.mode,
    date: input.date,
    dateStart: input.dateStart,
    dateEnd: input.dateEnd,
    cancelledAt: input.cancelledAt,
    updatedAt: new Date().toISOString(),
  });
  writeDevStore(s);
  return structuredClone(task);
}

export async function softDeleteTask(taskId: string): Promise<Task> {
  if (isDesktopRuntime()) return invokeDesktop<Task>("soft_delete_task", { taskId });
  const s = readDevStore();
  const idx = s.tasks.findIndex((t) => t.id === taskId);
  if (idx === -1) throw new Error("找不到指定任务");
  const [removed] = s.tasks.splice(idx, 1);
  removed.deletedAt = new Date().toISOString();
  s.trash.unshift(removed);
  writeDevStore(s);
  return removed;
}

export async function restoreTask(taskId: string): Promise<Task> {
  if (isDesktopRuntime()) return invokeDesktop<Task>("restore_task", { taskId });
  const s = readDevStore();
  const idx = s.trash.findIndex((t) => t.id === taskId);
  if (idx === -1) throw new Error("回收站中找不到该任务");
  const [restored] = s.trash.splice(idx, 1);
  restored.deletedAt = null;
  s.tasks.unshift(restored);
  writeDevStore(s);
  return restored;
}

export async function purgeTask(taskId: string): Promise<void> {
  if (isDesktopRuntime()) return invokeDesktop<void>("purge_task", { taskId });
  const s = readDevStore();
  s.trash = s.trash.filter((t) => t.id !== taskId);
  writeDevStore(s);
}

export async function emptyTrash(kind: TrashKind): Promise<number> {
  if (isDesktopRuntime()) return invokeDesktop<number>("empty_trash", { kind });
  const s = readDevStore();
  const list = kind === "task" ? s.trash : kind === "note" ? s.trashedNotes : undefined;
  if (!list) return 0;
  const count = list.length;
  list.length = 0;
  writeDevStore(s);
  return count;
}

export async function upsertDraft(input: DraftInput): Promise<Draft> {
  if (isDesktopRuntime()) return invokeDesktop<Draft>("upsert_draft", { input });
  const s = readDevStore();
  const now = new Date().toISOString();
  const dateStart = input.dateStart;
  const dateEnd = input.mode === "flex" && input.dateEnd >= dateStart ? input.dateEnd : dateStart;
  const draft: Draft = {
    ...input,
    dateStart,
    dateEnd,
    id: input.id || `d-${Date.now()}`,
    title: input.title.trim() || "未命名草稿",
    updatedAt: now,
  };
  const idx = s.drafts.findIndex((d) => d.id === draft.id);
  if (idx >= 0) s.drafts[idx] = draft;
  else s.drafts.unshift(draft);
  writeDevStore(s);
  return draft;
}

export async function deleteDraft(draftId: string): Promise<void> {
  if (isDesktopRuntime()) return invokeDesktop<void>("delete_draft", { draftId });
  const s = readDevStore();
  s.drafts = s.drafts.filter((d) => d.id !== draftId);
  writeDevStore(s);
}

export async function createNoteGroup(name: string): Promise<NoteGroup> {
  if (isDesktopRuntime()) return invokeDesktop<NoteGroup>("create_note_group", { name });
  const s = readDevStore();
  const clean = name.trim();
  if (!clean) throw new Error("分组名称不能为空");
  if (clean.length > 32) throw new Error("分组名称最多 32 个字符");
  const groups = s.noteGroups ?? [];
  if (groups.some((g) => g.name.toLowerCase() === clean.toLowerCase())) {
    throw new Error("已存在同名分组");
  }
  const now = new Date().toISOString();
  const nextOrder = groups.reduce((max, g) => Math.max(max, g.sortOrder), -1) + 1;
  const created: NoteGroup = {
    id: `ng-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: clean,
    sortOrder: nextOrder,
    createdAt: now,
    updatedAt: now,
  };
  s.noteGroups = [...groups, created];
  writeDevStore(s);
  return created;
}

export async function updateNoteGroup(groupId: string, name: string): Promise<NoteGroup> {
  if (isDesktopRuntime()) return invokeDesktop<NoteGroup>("update_note_group", { groupId, name });
  const s = readDevStore();
  const clean = name.trim();
  if (!clean) throw new Error("分组名称不能为空");
  if (clean.length > 32) throw new Error("分组名称最多 32 个字符");
  const groups = s.noteGroups ?? [];
  const idx = groups.findIndex((g) => g.id === groupId);
  if (idx < 0) throw new Error("找不到指定笔记分组");
  if (groups.some((g) => g.id !== groupId && g.name.toLowerCase() === clean.toLowerCase())) {
    throw new Error("已存在同名分组");
  }
  const updated: NoteGroup = { ...groups[idx], name: clean, updatedAt: new Date().toISOString() };
  groups[idx] = updated;
  s.noteGroups = groups;
  writeDevStore(s);
  return updated;
}

export async function deleteNoteGroup(groupId: string): Promise<void> {
  if (isDesktopRuntime()) return invokeDesktop<void>("delete_note_group", { groupId });
  const s = readDevStore();
  const groups = s.noteGroups ?? [];
  if (!groups.some((g) => g.id === groupId)) throw new Error("找不到指定笔记分组");
  s.noteGroups = groups.filter((g) => g.id !== groupId);
  s.notes = (s.notes ?? []).map((n) => (n.groupId === groupId ? { ...n, groupId: "" } : n));
  s.trashedNotes = (s.trashedNotes ?? []).map((n) => (n.groupId === groupId ? { ...n, groupId: "" } : n));
  writeDevStore(s);
}

export async function reorderNoteGroups(groupIds: string[]): Promise<NoteGroup[]> {
  if (isDesktopRuntime()) return invokeDesktop<NoteGroup[]>("reorder_note_groups", { groupIds });
  const s = readDevStore();
  const groups = s.noteGroups ?? [];
  const byId = new Map(groups.map((g) => [g.id, g]));
  const ordered: NoteGroup[] = [];
  for (const id of groupIds) {
    const found = byId.get(id);
    if (found && !ordered.some((g) => g.id === id)) ordered.push(found);
  }
  for (const g of groups) {
    if (!ordered.some((o) => o.id === g.id)) ordered.push(g);
  }
  const now = new Date().toISOString();
  s.noteGroups = ordered.map((g, idx) => ({ ...g, sortOrder: idx, updatedAt: now }));
  writeDevStore(s);
  return s.noteGroups;
}

export async function createNote(input: NoteInput): Promise<Note> {
  if (isDesktopRuntime()) return invokeDesktop<Note>("create_note", { input });
  const s = readDevStore();
  const now = new Date().toISOString();
  const validGroup = (s.noteGroups ?? []).some((g) => g.id === (input.groupId ?? ""))
    ? (input.groupId ?? "")
    : "";
  const note: Note = {
    id: `n-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    title: input.title.trim(),
    content: input.content,
    tagId: input.tagId,
    groupId: validGroup,
    pinned: input.pinned,
    linkedDate: input.linkedDate.trim(),
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
  };
  s.notes = [note, ...(s.notes ?? [])];
  writeDevStore(s);
  return note;
}

export async function appendNote(noteId: string, content: string): Promise<Note> {
  if (isDesktopRuntime()) return invokeDesktop<Note>("append_note", { noteId, content });
  if (!content.trim()) throw new Error("请输入要追加的内容");
  const note = readDevStore().notes?.find((n) => n.id === noteId && !n.deletedAt);
  if (!note) throw new Error("找不到可追加的便签");
  return updateNote(noteId, { ...note, content: note.content ? note.content + "\n\n" + content : content }, note.updatedAt);
}

export async function updateNote(noteId: string, input: NoteInput, expectedUpdatedAt: string): Promise<Note> {
  if (isDesktopRuntime()) return invokeDesktop<Note>("update_note", { noteId, input, expectedUpdatedAt });
  const s = readDevStore();
  const list = s.notes ?? [];
  const idx = list.findIndex((n) => n.id === noteId);
  if (idx < 0) throw new Error("找不到指定便签");
  if (list[idx].updatedAt !== expectedUpdatedAt) {
    return createNote({ ...input, title: input.title.trim() + "（冲突副本）" });
  }
  const nextGroupRaw = input.groupId !== undefined ? input.groupId : (list[idx].groupId ?? "");
  const validGroup = (s.noteGroups ?? []).some((g) => g.id === nextGroupRaw) ? nextGroupRaw : "";
  const updated: Note = {
    ...list[idx],
    title: input.title.trim(),
    content: input.content,
    tagId: input.tagId,
    groupId: validGroup,
    pinned: input.pinned,
    linkedDate: input.linkedDate.trim(),
    updatedAt: new Date().toISOString(),
  };
  list[idx] = updated;
  s.notes = list.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt));
  writeDevStore(s);
  return updated;
}

export async function moveNoteToGroup(noteId: string, groupId: string): Promise<Note> {
  if (isDesktopRuntime()) return invokeDesktop<Note>("move_note_to_group", { noteId, groupId });
  const s = readDevStore();
  const list = s.notes ?? [];
  const idx = list.findIndex((n) => n.id === noteId);
  if (idx < 0) throw new Error("找不到指定便签");
  const cleanGroup = groupId.trim();
  if (cleanGroup && !(s.noteGroups ?? []).some((g) => g.id === cleanGroup)) {
    throw new Error("找不到指定笔记分组");
  }
  const updated: Note = {
    ...list[idx],
    groupId: cleanGroup,
    updatedAt: new Date().toISOString(),
  };
  list[idx] = updated;
  s.notes = list.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt));
  writeDevStore(s);
  return updated;
}

export async function softDeleteNote(noteId: string): Promise<Note> {
  if (isDesktopRuntime()) return invokeDesktop<Note>("soft_delete_note", { noteId });
  const s = readDevStore();
  const list = s.notes ?? [];
  const target = list.find((n) => n.id === noteId);
  if (!target) throw new Error("找不到指定便签");
  const now = new Date().toISOString();
  const deleted: Note = { ...target, deletedAt: now, updatedAt: now };
  s.notes = list.filter((n) => n.id !== noteId);
  s.trashedNotes = [deleted, ...(s.trashedNotes ?? [])];
  writeDevStore(s);
  return deleted;
}

export async function restoreNote(noteId: string): Promise<Note> {
  if (isDesktopRuntime()) return invokeDesktop<Note>("restore_note", { noteId });
  const s = readDevStore();
  const trashed = s.trashedNotes ?? [];
  const target = trashed.find((n) => n.id === noteId);
  if (!target) throw new Error("回收站中找不到该便签");
  const restored: Note = { ...target, deletedAt: null, updatedAt: new Date().toISOString() };
  s.trashedNotes = trashed.filter((n) => n.id !== noteId);
  s.notes = [restored, ...(s.notes ?? [])].sort(
    (a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt),
  );
  writeDevStore(s);
  return restored;
}

export async function purgeNote(noteId: string): Promise<void> {
  if (isDesktopRuntime()) return invokeDesktop<void>("purge_note", { noteId });
  const s = readDevStore();
  s.trashedNotes = (s.trashedNotes ?? []).filter((n) => n.id !== noteId);
  writeDevStore(s);
}

export async function openExternalUrl(url: string): Promise<void> {
  const clean = url.trim();
  if (!/^https?:\/\/\S+$/i.test(clean)) {
    throw new Error("仅支持打开 http:// 或 https:// 链接");
  }
  if (isDesktopRuntime()) {
    return invokeDesktop<void>("open_external_url", { url: clean });
  }
  window.open(clean, "_blank", "noopener,noreferrer");
}

export async function createRecurringRule(input: RecurringRuleInput): Promise<RecurringRule> {
  if (isDesktopRuntime()) return invokeDesktop<RecurringRule>("create_recurring_rule", { input });
  const s = readDevStore();
  const now = new Date().toISOString();
  const subtasks = (input.subtasks ?? [])
    .map((sub, i) => ({ id: sub.id?.trim() || `rs-${Date.now()}-${i}`, text: sub.text.trim() }))
    .filter((sub) => sub.text.length > 0);
  const rule: RecurringRule = {
    ...input,
    interval: normalizeRecurringInterval(input.frequency, input.interval),
    subtasks,
    id: `r-${Date.now()}`,
    createdAt: now,
    updatedAt: now,
  };
  s.recurringRules.unshift(rule);
  writeDevStore(s);
  return rule;
}

export async function updateRecurringRule(ruleId: string, input: RecurringRuleInput): Promise<RecurringRule> {
  if (isDesktopRuntime()) return invokeDesktop<RecurringRule>("update_recurring_rule", { ruleId, input });
  const s = readDevStore();
  const idx = s.recurringRules.findIndex((r) => r.id === ruleId);
  if (idx === -1) throw new Error("找不到指定重复规则");
  const subtasks = (input.subtasks ?? [])
    .map((sub, i) => ({ id: sub.id?.trim() || `rs-${Date.now()}-${i}`, text: sub.text.trim() }))
    .filter((sub) => sub.text.length > 0);
  const updated: RecurringRule = {
    ...s.recurringRules[idx],
    ...input,
    interval: normalizeRecurringInterval(input.frequency, input.interval),
    subtasks,
    updatedAt: new Date().toISOString(),
  };
  s.recurringRules[idx] = updated;
  writeDevStore(s);
  return updated;
}

function deleteUncompletedDevOccurrences(store: DevStore, ruleId: string) {
  for (const [key, rec] of Object.entries(store.occurrenceRecords)) {
    if (rec.occurrence.ruleId === ruleId && !rec.occurrence.done && !rec.occurrence.skipped) {
      delete store.occurrenceRecords[key];
    }
  }
}

export async function toggleRecurringRule(ruleId: string, active: boolean): Promise<RecurringRule> {
  if (isDesktopRuntime()) return invokeDesktop<RecurringRule>("toggle_recurring_rule", { ruleId, active });
  const s = readDevStore();
  const rule = s.recurringRules.find((r) => r.id === ruleId);
  if (!rule) throw new Error("找不到指定重复规则");
  rule.active = active;
  rule.updatedAt = new Date().toISOString();
  if (!active) deleteUncompletedDevOccurrences(s, ruleId);
  writeDevStore(s);
  return { ...rule };
}

export async function archiveRecurringRule(ruleId: string): Promise<RecurringRule> {
  if (isDesktopRuntime()) return invokeDesktop<RecurringRule>("archive_recurring_rule", { ruleId });
  const s = readDevStore();
  const target = s.recurringRules.find((r) => r.id === ruleId);
  if (!target) throw new Error("找不到指定重复规则");
  const archived: RecurringRule = { ...target, active: false, updatedAt: new Date().toISOString() };
  s.recurringRules = s.recurringRules.filter((r) => r.id !== ruleId);
  s.archivedRecurringRules = [archived, ...(s.archivedRecurringRules ?? []).filter((r) => r.id !== ruleId)];
  deleteUncompletedDevOccurrences(s, ruleId);
  writeDevStore(s);
  return archived;
}

export async function restoreRecurringRule(ruleId: string): Promise<RecurringRule> {
  if (isDesktopRuntime()) return invokeDesktop<RecurringRule>("restore_recurring_rule", { ruleId });
  const s = readDevStore();
  const list = s.archivedRecurringRules ?? [];
  const target = list.find((r) => r.id === ruleId);
  if (!target) throw new Error("找不到指定已归档规则");
  const restored: RecurringRule = { ...target, active: true, updatedAt: new Date().toISOString() };
  s.archivedRecurringRules = list.filter((r) => r.id !== ruleId);
  s.recurringRules = [restored, ...s.recurringRules.filter((r) => r.id !== ruleId)];
  writeDevStore(s);
  return restored;
}

export async function deleteRecurringRule(ruleId: string): Promise<void> {
  if (isDesktopRuntime()) return invokeDesktop<void>("delete_recurring_rule", { ruleId });
  const s = readDevStore();
  const inActive = s.recurringRules.some((r) => r.id === ruleId);
  const inArchived = (s.archivedRecurringRules ?? []).some((r) => r.id === ruleId);
  if (!inActive && !inArchived) throw new Error("找不到指定重复规则");
  s.recurringRules = s.recurringRules.filter((r) => r.id !== ruleId);
  s.archivedRecurringRules = (s.archivedRecurringRules ?? []).filter((r) => r.id !== ruleId);
  for (const [key, rec] of Object.entries(s.occurrenceRecords)) {
    if (rec.occurrence.ruleId === ruleId) {
      delete s.occurrenceRecords[key];
    }
  }
  writeDevStore(s);
}

export async function listRecurringOccurrencesRange(fromDate: string, toDate: string): Promise<RecurringOccurrence[]> {
  if (isDesktopRuntime()) return invokeDesktop<RecurringOccurrence[]>("list_recurring_occurrences_range", { fromDate, toDate });
  const s = readDevStore();
  const rulesById = new Map(s.recurringRules.map((r) => [r.id, r]));
  const activeRuleIds = new Set(s.recurringRules.filter((r) => r.active).map((r) => r.id));
  const list = Object.values(s.occurrenceRecords)
    .filter(
      ({ occurrence }) =>
        !occurrence.skipped &&
        (occurrence.done || activeRuleIds.has(occurrence.ruleId)) &&
        occurrence.occurrenceDate >= fromDate &&
        occurrence.occurrenceDate <= toDate,
    )
    .map((record) => resolveDevOccurrence(record, rulesById.get(record.occurrence.ruleId)));
  let cur = fromDate;
  let guard = 0;
  while (cur <= toDate && guard++ < 405) {
    for (const rule of s.recurringRules) {
      if (!devRuleOccursOn(rule, cur)) continue;
      const occurrence = devOccurrenceFromRule(rule, cur);
      if (!s.occurrenceRecords[occurrence.id]) list.push(occurrence);
    }
    cur = shiftDate(cur, 1);
  }
  return list.sort((a, b) => a.occurrenceDate.localeCompare(b.occurrenceDate));
}

export async function setRecurringOccurrenceState(input: RecurringOccurrenceStateInput): Promise<RecurringOccurrence> {
  if (isDesktopRuntime()) return invokeDesktop<RecurringOccurrence>("set_recurring_occurrence_state", { input });
  const s = readDevStore();
  const key = `ro:${input.ruleId}:${input.occurrenceDate}`;
  const liveRule = s.recurringRules.find((r) => r.id === input.ruleId);
  const ruleIsActive = Boolean(liveRule?.active);
  let record = s.occurrenceRecords[key];
  if (!record) {
    if (!liveRule || !devRuleOccursOn(liveRule, input.occurrenceDate)) {
      throw new Error("指定日期没有可记录的重复事项");
    }
    record = {
      occurrence: devOccurrenceFromRule(liveRule, input.occurrenceDate),
      overrideStartMin: null,
      overrideDuration: null,
      overrideNote: null,
    };
  }
  const prevDone = record.occurrence.done;
  if (input.done !== undefined) {
    if (input.done && !prevDone && typeof record.overrideNote !== "string" && liveRule?.active) {
      record.occurrence.note = liveRule.note;
    }
    record.occurrence.done = input.done;
  }
  if (input.done !== undefined && input.done !== prevDone) {
    record.occurrence.subtasks = applyParentDoneToRecurringSubtasks(
      record.occurrence.subtasks ?? [],
      input.done,
      new Date().toISOString(),
    );
  }
  record.occurrence.skipped = input.skipped ?? record.occurrence.skipped;
  if (input.overrideStartMin !== undefined) record.overrideStartMin = input.overrideStartMin;
  if (input.overrideDuration !== undefined) record.overrideDuration = input.overrideDuration;
  if (input.overrideNote !== undefined) {
    if (input.overrideNote === null) {
      record.overrideNote = null;
      if (liveRule) {
        record.occurrence.note = liveRule.note;
      }
    } else {
      const matchesActiveRule = !record.occurrence.done && Boolean(liveRule?.active && liveRule.note === input.overrideNote);
      const matchesDoneSnapshot =
        record.occurrence.done && typeof record.overrideNote !== "string" && record.occurrence.note === input.overrideNote;
      if (matchesActiveRule) {
        record.overrideNote = null;
        record.occurrence.note = input.overrideNote;
      } else if (matchesDoneSnapshot) {
        record.overrideNote = null;
      } else {
        record.overrideNote = input.overrideNote;
      }
    }
  }
  const hasOverrides =
    record.overrideStartMin !== null || record.overrideDuration !== null || typeof record.overrideNote === "string";
  const hasSubtaskProgress = (record.occurrence.subtasks ?? []).some((sub) => sub.done);
  if (
    !record.occurrence.done &&
    !record.occurrence.skipped &&
    (!hasOverrides || !ruleIsActive) &&
    (!hasSubtaskProgress || !ruleIsActive)
  ) {
    delete s.occurrenceRecords[key];
  } else {
    s.occurrenceRecords[key] = record;
  }
  writeDevStore(s);
  return resolveDevOccurrence(record, liveRule);
}

export async function setRecurringOccurrenceSubtaskDone(
  ruleId: string,
  occurrenceDate: string,
  subtaskId: string,
  done: boolean,
): Promise<RecurringOccurrence> {
  if (isDesktopRuntime()) {
    return invokeDesktop<RecurringOccurrence>("set_recurring_occurrence_subtask_done", {
      ruleId,
      occurrenceDate,
      subtaskId,
      done,
    });
  }
  const s = readDevStore();
  const key = `ro:${ruleId}:${occurrenceDate}`;
  const liveRule = s.recurringRules.find((r) => r.id === ruleId);
  const ruleIsActive = Boolean(liveRule?.active);
  let record = s.occurrenceRecords[key];
  if (!record) {
    if (!liveRule || !devRuleOccursOn(liveRule, occurrenceDate)) {
      throw new Error("指定日期没有可记录的重复事项");
    }
    record = {
      occurrence: devOccurrenceFromRule(liveRule, occurrenceDate),
      overrideStartMin: null,
      overrideDuration: null,
      overrideNote: null,
    };
  }
  const subs = record.occurrence.subtasks ?? [];
  const sub = subs.find((item) => item.id === subtaskId);
  if (!sub) throw new Error("该重复事项中找不到指定子任务");
  if (sub.done === done) return resolveDevOccurrence(record, liveRule);
  sub.done = done;
  sub.completedAt = done ? new Date().toISOString() : null;
  sub.autoCompletedByParent = false;
  const hasOverrides =
    record.overrideStartMin !== null || record.overrideDuration !== null || typeof record.overrideNote === "string";
  const hasSubtaskProgress = subs.some((item) => item.done);
  if (
    !record.occurrence.done &&
    !record.occurrence.skipped &&
    (!hasOverrides || !ruleIsActive) &&
    (!hasSubtaskProgress || !ruleIsActive)
  ) {
    delete s.occurrenceRecords[key];
  } else {
    s.occurrenceRecords[key] = record;
  }
  writeDevStore(s);
  return resolveDevOccurrence(record, liveRule);
}

export async function rescheduleRecurringOccurrence(
  input: RescheduleRecurringOccurrenceInput,
): Promise<RescheduleRecurringResult> {
  if (isDesktopRuntime()) {
    return invokeDesktop<RescheduleRecurringResult>("reschedule_recurring_occurrence", { input });
  }
  const nextStartMin = Math.max(0, Math.min(24 * 60 - 15, Math.round(input.startMin)));
  const nextDuration = Math.max(15, Math.min(24 * 60, Math.round(input.duration)));
  if (input.scope === "single") {
    const occurrence = await setRecurringOccurrenceState({
      ruleId: input.ruleId,
      occurrenceDate: input.occurrenceDate,
      overrideStartMin: nextStartMin,
      overrideDuration: nextDuration,
    });
    const s = readDevStore();
    return {
      scope: "single",
      recurringRules: s.recurringRules,
      occurrence,
    };
  }

  const s = readDevStore();
  const idx = s.recurringRules.findIndex((r) => r.id === input.ruleId);
  if (idx === -1) throw new Error("原重复规则已归档或不存在，仅支持调整本次安排");
  const rule = s.recurringRules[idx];
  const now = new Date().toISOString();

  // 1. Freeze unrecorded past dates (< occurrenceDate) at the old time so history never drifts
  const timeChanged =
    rule.mode !== "timeline" || rule.startMin !== nextStartMin || rule.duration !== nextDuration;
  if (timeChanged && input.occurrenceDate > rule.startsOn) {
    const windowFloor = shiftDate(input.occurrenceDate, -366);
    let cur = rule.startsOn > windowFloor ? rule.startsOn : windowFloor;
    let guard = 0;
    while (cur < input.occurrenceDate && guard++ < 370) {
      if (devRuleOccursOn(rule, cur)) {
        const pastKey = `ro:${rule.id}:${cur}`;
        if (!s.occurrenceRecords[pastKey]) {
          s.occurrenceRecords[pastKey] = {
            occurrence: devOccurrenceFromRule(rule, cur),
            overrideStartMin: rule.startMin,
            overrideDuration: rule.duration,
          };
        }
      }
      cur = shiftDate(cur, 1);
    }
  }

  // 2. Update the SINGLE existing rule in-place (never duplicate into 2 rules!)
  const updatedRule: RecurringRule = {
    ...rule,
    mode: "timeline",
    startMin: nextStartMin,
    duration: nextDuration,
    updatedAt: now,
  };
  s.recurringRules[idx] = updatedRule;

  // 3. Reconcile existing records on >= occurrenceDate
  const futureKeys = Object.keys(s.occurrenceRecords).filter((k) => {
    const rec = s.occurrenceRecords[k];
    return rec.occurrence.ruleId === rule.id && rec.occurrence.occurrenceDate >= input.occurrenceDate;
  });
  for (const k of futureKeys) {
    const rec = s.occurrenceRecords[k];
    const hasSubtaskProgress = (rec.occurrence.subtasks ?? []).some((sub) => sub.done);
    const hasNoteOverride = typeof rec.overrideNote === "string";
    if (!rec.occurrence.done && !rec.occurrence.skipped && !hasSubtaskProgress && !hasNoteOverride) {
      delete s.occurrenceRecords[k];
    } else if (rec.occurrence.done || (!rec.occurrence.skipped && (hasSubtaskProgress || hasNoteOverride))) {
      rec.overrideStartMin = null;
      rec.overrideDuration = null;
      if (rec.occurrence.occurrenceDate === input.occurrenceDate || !rec.occurrence.done) {
        rec.occurrence.mode = "timeline";
        rec.occurrence.startMin = nextStartMin;
        rec.occurrence.duration = nextDuration;
      }
    }
  }

  writeDevStore(s);
  const savedKey = `ro:${updatedRule.id}:${input.occurrenceDate}`;
  const saved = s.occurrenceRecords[savedKey];
  const occurrence = saved
    ? resolveDevOccurrence(saved, updatedRule)
    : devOccurrenceFromRule(updatedRule, input.occurrenceDate);
  return {
    scope: "this_and_future",
    recurringRules: s.recurringRules,
    occurrence,
  };
}

export async function postponeRecurringOccurrence(
  input: PostponeRecurringOccurrenceInput,
): Promise<PostponeRecurringResult> {
  if (isDesktopRuntime()) {
    return invokeDesktop<PostponeRecurringResult>("postpone_recurring_occurrence", { input });
  }
  const s = readDevStore();
  const targetDate = shiftDate(input.occurrenceDate, 1);
  const rule = s.recurringRules.find((r) => r.id === input.ruleId && r.active);
  if (!rule) throw new Error("原重复规则已暂停或归档，无法推迟");

  const sourceKey = `ro:${input.ruleId}:${input.occurrenceDate}`;
  let record = s.occurrenceRecords[sourceKey];
  if (!record) {
    if (!devRuleOccursOn(rule, input.occurrenceDate)) {
      throw new Error("指定日期没有可推迟的重复事项");
    }
    record = {
      occurrence: devOccurrenceFromRule(rule, input.occurrenceDate),
      overrideStartMin: null,
      overrideDuration: null,
    };
  }
  if (record.occurrence.done) throw new Error("已完成的重复事项无需推迟");
  if (record.occurrence.skipped) throw new Error("该重复事项已从当日移除");

  const targetKey = `ro:${input.ruleId}:${targetDate}`;
  const targetRecord = s.occurrenceRecords[targetKey];
  const hasTargetOccurrence = targetRecord ? !targetRecord.occurrence.skipped : devRuleOccursOn(rule, targetDate);
  if (hasTargetOccurrence) {
    const parts = parseDateParts(targetDate);
    return {
      status: "blocked_duplicate",
      targetDate,
      message: `${parts.month}月${parts.day}日已有同一重复事项，无需推迟`,
      occurrence: null,
      createdTask: null,
    };
  }

  const resolved = resolveDevOccurrence(record, rule);
  const now = new Date().toISOString();
  record.occurrence.skipped = true;
  s.occurrenceRecords[sourceKey] = record;

  const isTimeline = resolved.mode === "timeline";
  const createdTask: Task = {
    id: `t-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    title: resolved.title,
    note: resolved.note,
    mode: isTimeline ? "timeline" : "flex",
    tagId: resolved.tagId,
    priority: resolved.priority,
    done: false,
    date: targetDate,
    startMin: isTimeline ? (resolved.startMin ?? 9 * 60 + 30) : 9 * 60 + 30,
    duration: resolved.duration,
    dateStart: targetDate,
    dateEnd: targetDate,
    subtasks: (resolved.subtasks ?? []).map((sub, i) => ({
      id: `st-${Date.now()}-${i}`,
      text: sub.text,
      done: sub.done,
      completedAt: sub.done ? (sub.completedAt ?? now) : null,
      schedule: null,
    })),
    cancelledAt: null,
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
  };
  s.tasks.unshift(createdTask);
  writeDevStore(s);

  return {
    status: "postponed",
    targetDate,
    message: null,
    occurrence: resolveDevOccurrence(record, rule),
    createdTask,
  };
}

export async function undoPostponeRecurringOccurrence(
  input: UndoPostponeRecurringOccurrenceInput,
): Promise<RecurringOccurrence> {
  if (isDesktopRuntime()) {
    return invokeDesktop<RecurringOccurrence>("undo_postpone_recurring_occurrence", { input });
  }
  const s = readDevStore();
  const key = `ro:${input.ruleId}:${input.occurrenceDate}`;
  const record = s.occurrenceRecords[key];
  if (!record) throw new Error("找不到可撤销的重复事项记录");
  record.occurrence.skipped = false;
  const liveRule = s.recurringRules.find((r) => r.id === input.ruleId);
  const hasOverrides =
    record.overrideStartMin !== null || record.overrideDuration !== null || typeof record.overrideNote === "string";
  const hasSubtaskProgress = (record.occurrence.subtasks ?? []).some((sub) => sub.done);
  const ruleIsActive = Boolean(liveRule?.active);
  if (
    !record.occurrence.done &&
    !record.occurrence.skipped &&
    (!hasOverrides || !ruleIsActive) &&
    (!hasSubtaskProgress || !ruleIsActive)
  ) {
    delete s.occurrenceRecords[key];
  } else {
    s.occurrenceRecords[key] = record;
  }
  s.tasks = s.tasks.filter((t) => t.id !== input.taskId);
  writeDevStore(s);
  return resolveDevOccurrence(record, liveRule);
}

export async function setUiSetting(key: string, value: string): Promise<void> {
  if (isDesktopRuntime()) return invokeDesktop<void>("set_ui_setting", { key, value });
  const s = readDevStore();
  s.settings[key] = value;
  writeDevStore(s);
}

export async function syncMainWindowTheme(resolvedTheme: ResolvedTheme): Promise<void> {
  if (isDesktopRuntime()) {
    return invokeDesktop<void>("sync_main_window_theme", { resolvedTheme });
  }
}

export async function getAutostartEnabled(): Promise<boolean> {
  if (isDesktopRuntime()) return invokeDesktop<boolean>("get_autostart_enabled");
  return readDevStore().autostart;
}

export async function setAutostartEnabled(enabled: boolean): Promise<boolean> {
  if (isDesktopRuntime()) return invokeDesktop<boolean>("set_autostart_enabled", { enabled });
  const s = readDevStore();
  s.autostart = enabled;
  writeDevStore(s);
  return enabled;
}

export async function getNotificationStatus(): Promise<SystemNotificationStatus> {
  if (isDesktopRuntime()) {
    return invokeDesktop<SystemNotificationStatus>("get_notification_status");
  }
  return {
    authorization: "authorized",
    alertStyle: "banner",
    alertEnabled: true,
    soundEnabled: true,
    canDisplayAlert: true,
    appName: "Dayweave",
    canOpenSettings: false,
  };
}

export async function requestNotificationPermission(): Promise<SystemNotificationStatus> {
  if (isDesktopRuntime()) {
    return invokeDesktop<SystemNotificationStatus>("request_notification_permission");
  }
  return getNotificationStatus();
}

export async function openNotificationSettings(): Promise<void> {
  if (isDesktopRuntime()) return invokeDesktop<void>("open_notification_settings");
}

export async function sendTestNotification(): Promise<void> {
  if (isDesktopRuntime()) return invokeDesktop<void>("send_test_notification");
}

export async function getHolidayCalendar(): Promise<HolidayCalendarSnapshot> {
  return invokeDesktop<HolidayCalendarSnapshot>("get_holiday_calendar");
}

export async function checkHolidayUpdates(years: number[] = [], force = false): Promise<HolidayCalendarSnapshot> {
  return invokeDesktop<HolidayCalendarSnapshot>("check_holiday_updates", { years, force });
}

export async function openProjectHomepage() {
  const url = "https://github.com/haoyz629/dayweave";
  if (isDesktopRuntime()) {
    await invokeDesktop<void>("plugin:opener|open_url", { url });
  } else {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

export function getAppUpdateInfo() {
  return isDesktopRuntime()
    ? invokeDesktop<{ version: string; enabled: boolean }>("get_app_update_info")
    : Promise.resolve({ version: null, enabled: false });
}

export function checkAppUpdate() {
  return invokeDesktop<string | null>("check_app_update");
}

export function downloadAppUpdate(version: string) {
  return invokeDesktop<void>("download_app_update", { version });
}

export function installAppUpdate(version: string) {
  return invokeDesktop<void>("install_app_update", { version });
}

// =========================================================================
// Desktop Floating Window APIs & Cross-Window Events
// =========================================================================

const DEV_FLOATING_KEY = "dayweave_v2_dev_floating_state";

function readDevFloatingState(): FloatingState {
  try {
    const raw = localStorage.getItem(DEV_FLOATING_KEY);
    if (raw) {
      return { ...DEFAULT_FLOATING_STATE, ...(JSON.parse(raw) as Partial<FloatingState>) };
    }
  } catch {
    // ignore storage errors
  }
  return { ...DEFAULT_FLOATING_STATE };
}

function writeDevFloatingState(next: FloatingState): FloatingState {
  try {
    localStorage.setItem(DEV_FLOATING_KEY, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent("dayweave-dev-floating-state", { detail: next }));
  } catch {
    // ignore
  }
  return next;
}

function normalizeDockEdge(raw: unknown): FloatingDockEdge {
  return raw === "left" || raw === "right" || raw === "top" || raw === "bottom" ? raw : "none";
}

function isFloatingExpandedView(raw: unknown): raw is FloatingState["lastExpandedView"] {
  return (
    raw === "today" ||
    raw === "week-compact" ||
    raw === "week-board" ||
    raw === "month-compact" ||
    raw === "month-board"
  );
}

function isCompactNotesHostView(view: FloatingView): boolean {
  return view === "today" || view === "week-compact" || view === "month-compact";
}

function normalizeFloatingState(raw: unknown): FloatingState {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_FLOATING_STATE };
  const partial = raw as Partial<FloatingState>;
  const view: FloatingView =
    partial.view === "capsule" || isFloatingExpandedView(partial.view)
      ? partial.view
      : "today";
  const lastExpandedView = isFloatingExpandedView(partial.lastExpandedView)
    ? partial.lastExpandedView
    : view !== "capsule"
      ? view
      : "today";
  const edgeSnap = partial.edgeSnap !== false;
  const dockedEdge = edgeSnap ? normalizeDockEdge(partial.dockedEdge) : "none";
  const layer: FloatingLayer = partial.layer === "desktop" ? "desktop" : "top";
  const theme: FloatingTheme =
    partial.theme === "dark" ? "dark" : partial.theme === "follow_main" ? "follow_main" : "light";
  const notesOpen = Boolean(partial.notesOpen) && isCompactNotesHostView(view);
  const notesSide =
    edgeSnap && dockedEdge === "left"
      ? "right"
      : edgeSnap && dockedEdge === "right"
        ? "left"
        : partial.notesSide === "right"
          ? "right"
          : "left";
  return {
    visible: partial.visible !== false,
    view,
    lastExpandedView,
    layer,
    theme,
    opacity:
      typeof partial.opacity === "number" && Number.isFinite(partial.opacity)
        ? Math.max(0, Math.min(75, Math.round(partial.opacity)))
        : DEFAULT_FLOATING_STATE.opacity,
    hoverClarify: partial.hoverClarify !== false,
    locked: Boolean(partial.locked),
    edgeSnap,
    dockedEdge,
    dockCollapsed: Boolean(partial.dockCollapsed) && edgeSnap && dockedEdge !== "none",
    notesOpen,
    notesSide,
    notesBridged: Boolean(partial.notesBridged),
    shortcut: typeof partial.shortcut === "string" ? partial.shortcut : DEFAULT_FLOATING_STATE.shortcut,
    launchOnStart: partial.launchOnStart !== false,
  };
}

export async function getFloatingState(): Promise<FloatingState> {
  if (isDesktopRuntime()) return normalizeFloatingState(await invokeDesktop<FloatingState>("get_floating_state"));
  return readDevFloatingState();
}

export async function setFloatingVisible(visible: boolean): Promise<FloatingState> {
  if (isDesktopRuntime()) {
    return normalizeFloatingState(await invokeDesktop<FloatingState>("set_floating_visible", { visible }));
  }
  return writeDevFloatingState({ ...readDevFloatingState(), visible });
}

export async function toggleFloatingWindow(): Promise<FloatingState> {
  if (isDesktopRuntime()) return normalizeFloatingState(await invokeDesktop<FloatingState>("toggle_floating_window"));
  const cur = readDevFloatingState();
  return writeDevFloatingState({ ...cur, visible: !cur.visible });
}

export async function setFloatingView(view: FloatingView): Promise<FloatingState> {
  if (isDesktopRuntime()) {
    return normalizeFloatingState(await invokeDesktop<FloatingState>("set_floating_view", { view }));
  }
  const cur = readDevFloatingState();
  const lastExpandedView =
    view !== "capsule"
      ? view
      : cur.view !== "capsule"
        ? cur.view
        : cur.lastExpandedView;
  const notesOpen = isCompactNotesHostView(view) ? cur.notesOpen : false;
  return writeDevFloatingState({ ...cur, view, lastExpandedView, notesOpen });
}

export type FloatingNotesAnimPhase = "prep" | "slide" | "snap" | "reveal" | "shrink" | "finish";

export async function setFloatingNotesOpen(open: boolean): Promise<FloatingState> {
  if (isDesktopRuntime()) {
    return normalizeFloatingState(await invokeDesktop<FloatingState>("set_floating_notes_open", { open }));
  }
  const cur = readDevFloatingState();
  if (open && (!isCompactNotesHostView(cur.view) || !cur.visible || cur.dockCollapsed)) {
    return cur;
  }
  return writeDevFloatingState({ ...cur, notesOpen: open });
}

export async function animateFloatingNotesWing(
  phase: FloatingNotesAnimPhase,
  open: boolean,
): Promise<FloatingState> {
  if (isDesktopRuntime()) {
    return normalizeFloatingState(
      await invokeDesktop<FloatingState>("animate_floating_notes_wing", { phase, open }),
    );
  }
  const cur = readDevFloatingState();
  if (open && (phase === "prep" || phase === "snap") && (!isCompactNotesHostView(cur.view) || !cur.visible || cur.dockCollapsed)) {
    return cur;
  }
  if (
    (open && (phase === "prep" || phase === "snap")) ||
    (!open && (phase === "slide" || phase === "snap" || phase === "shrink")) ||
    phase === "finish"
  ) {
    return writeDevFloatingState({ ...cur, notesOpen: open });
  }
  return cur;
}

export const getPomodoroState = () => invokeDesktop<PomodoroState>("get_pomodoro_state");
export const pomodoroStart = (input?: PomodoroBinding & { phase?: PomodoroPhase; openFloating?: boolean; replace?: boolean; expectedGeneration?: number }) =>
  invokeDesktop<PomodoroState>("pomodoro_start", { input });
export const pomodoroPause = (expectedGeneration?: number) => invokeDesktop<PomodoroState>("pomodoro_pause", { expectedGeneration });
export const pomodoroToggle = (input?: PomodoroBinding & { phase?: PomodoroPhase; expectedPhaseId?: number; openFloating?: boolean }) =>
  invokeDesktop<PomodoroState>("pomodoro_toggle", { input });
export const pomodoroResume = (expectedGeneration?: number) => invokeDesktop<PomodoroState>("pomodoro_resume", { expectedGeneration });
export const pomodoroReset = (phase?: PomodoroPhase, expectedGeneration?: number) => invokeDesktop<PomodoroState>("pomodoro_reset", { phase, expectedGeneration });
export const pomodoroSkip = (expectedGeneration?: number) => invokeDesktop<PomodoroState>("pomodoro_skip", { expectedGeneration });
export const pomodoroAddMinutes = (minutes: number, expectedGeneration?: number) => invokeDesktop<PomodoroState>("pomodoro_add_minutes", { minutes, expectedGeneration });
export const pomodoroEnterFlow = (expectedGeneration?: number) => invokeDesktop<PomodoroState>("pomodoro_enter_flow", { expectedGeneration });
export const pomodoroFinishFlow = (startBreak: boolean, expectedGeneration?: number) => invokeDesktop<PomodoroState>("pomodoro_finish_flow", { startBreak, expectedGeneration });
export const pomodoroHoldGrace = (hold: boolean) => invokeDesktop<PomodoroState>("pomodoro_hold_grace", { hold });
export const pomodoroBindTask = (input: PomodoroBinding & { replace?: boolean; expectedGeneration?: number }) =>
  invokeDesktop<PomodoroState>("pomodoro_bind_task", { input });
export const playPomodoroChime = (focusDone: boolean) => invokeDesktop<void>("play_pomodoro_chime", { focusDone });
export const updatePomodoroSettings = (settings: PomodoroSettings) =>
  invokeDesktop<PomodoroState>("update_pomodoro_settings", { settings });
export const listPomodoroDailyStats = (fromDate: string, toDate: string) =>
  invokeDesktop<PomodoroDailyStat[]>("list_pomodoro_daily_stats", { fromDate, toDate });
export const pomodoroTargetStats = (today: string): Promise<PomodoroTargetStat[]> =>
  isDesktopRuntime() ? invokeDesktop("pomodoro_target_stats", { today }) : Promise.resolve([]);
export const pomodoroHistory = (scope: PomodoroScope): Promise<PomodoroSession[]> =>
  isDesktopRuntime() ? invokeDesktop("pomodoro_history", { scope }) : Promise.resolve([]);
export const onPomodoroState = (handler: (state: PomodoroState) => void) =>
  listen<PomodoroState>("pomodoro:state-updated", ({ payload }) => handler(payload));
export const onPomodoroCompleted = (handler: (event: PomodoroCompleted) => void) =>
  listen<PomodoroCompleted>("pomodoro:phase-completed", ({ payload }) => handler(payload));

export const getPomodoroWindowState = () =>
  invokeDesktop<PomodoroWindowState>("get_pomodoro_window_state");
export const openPomodoroWindow = (expand = false) =>
  invokeDesktop<PomodoroWindowState>("open_pomodoro_window", { expand });
export const closePomodoroWindow = () =>
  invokeDesktop<PomodoroWindowState>("close_pomodoro_window");
export const togglePomodoroWindow = () =>
  invokeDesktop<PomodoroWindowState>("toggle_pomodoro_window");
export const setPomodoroWindowMini = (mini: boolean) =>
  invokeDesktop<PomodoroWindowState>("set_pomodoro_window_mini", { mini });
export const setPomodoroDockCollapsed = (collapsed: boolean) =>
  invokeDesktop<PomodoroWindowState>("set_pomodoro_dock_collapsed", { collapsed });
export const setPomodoroWindowHeight = (height: number) =>
  invokeDesktop<void>("set_pomodoro_window_height", { height });
export const setPomodoroWindowMiniWidth = (width: number) =>
  invokeDesktop<void>("set_pomodoro_window_mini_width", { width });
export const beginPomodoroDrag = () => invokeDesktop<void>("begin_pomodoro_drag");
export const updatePomodoroDrag = () => invokeDesktop<void>("update_pomodoro_drag");
export const endPomodoroDrag = () => invokeDesktop<void>("end_pomodoro_drag");
export type PomodoroMiniResizeEdge = "n" | "s" | "e" | "w" | "nw" | "ne" | "sw" | "se";
export const beginPomodoroMiniResize = (edge: PomodoroMiniResizeEdge) =>
  invokeDesktop<void>("begin_pomodoro_mini_resize", { edge });
export const updatePomodoroMiniResize = () => invokeDesktop<void>("update_pomodoro_mini_resize");
export const endPomodoroMiniResize = () => invokeDesktop<PomodoroWindowState>("end_pomodoro_mini_resize");
export const resetPomodoroMiniSize = () => invokeDesktop<PomodoroWindowState>("reset_pomodoro_mini_size");
export const onPomodoroWindowState = (handler: (state: PomodoroWindowState) => void) =>
  listen<PomodoroWindowState>("pomodoro-window-state-updated", ({ payload }) => handler(payload));
export const onPomodoroNativeHover = (handler: (hovered: boolean) => void) =>
  listen<boolean>("pomodoro-native-hover", ({ payload }) => handler(Boolean(payload)));

export async function setFloatingCapsuleQuickOpen(open: boolean, menu = false): Promise<void> {
  if (isDesktopRuntime()) return invokeDesktop<void>("set_floating_capsule_quick_open", { open, menu });
}

export async function setFloatingLayer(layer: FloatingLayer): Promise<FloatingState> {
  if (isDesktopRuntime()) {
    return normalizeFloatingState(await invokeDesktop<FloatingState>("set_floating_layer", { layer }));
  }
  return writeDevFloatingState({ ...readDevFloatingState(), layer });
}

export async function setFloatingLocked(locked: boolean): Promise<FloatingState> {
  if (isDesktopRuntime()) {
    return normalizeFloatingState(await invokeDesktop<FloatingState>("set_floating_locked", { locked }));
  }
  return writeDevFloatingState({ ...readDevFloatingState(), locked });
}

export async function setFloatingEdgeSnap(enabled: boolean): Promise<FloatingState> {
  if (isDesktopRuntime()) {
    return normalizeFloatingState(await invokeDesktop<FloatingState>("set_floating_edge_snap", { enabled }));
  }
  const cur = readDevFloatingState();
  return writeDevFloatingState({
    ...cur,
    edgeSnap: enabled,
    dockedEdge: enabled ? cur.dockedEdge : "none",
    dockCollapsed: enabled ? cur.dockCollapsed : false,
  });
}

export async function setFloatingDockHold(hold: boolean, seq?: number): Promise<void> {
  if (isDesktopRuntime()) {
    return invokeDesktop<void>("set_floating_dock_hold", { hold, seq: seq ?? null });
  }
}

export async function expandFloatingDock(): Promise<FloatingState> {
  if (isDesktopRuntime()) {
    return normalizeFloatingState(await invokeDesktop<FloatingState>("expand_floating_dock"));
  }
  return writeDevFloatingState({ ...readDevFloatingState(), dockCollapsed: false });
}

export async function undockFloatingWindow(): Promise<FloatingState> {
  if (isDesktopRuntime()) {
    return normalizeFloatingState(await invokeDesktop<FloatingState>("undock_floating_window"));
  }
  return writeDevFloatingState({ ...readDevFloatingState(), dockedEdge: "none", dockCollapsed: false });
}

export async function setFloatingAppearance(opacity: number, hoverClarify: boolean): Promise<FloatingState> {
  const clamped = Math.max(0, Math.min(75, Math.round(opacity)));
  if (isDesktopRuntime()) {
    return normalizeFloatingState(
      await invokeDesktop<FloatingState>("set_floating_appearance", {
        opacity: clamped,
        hoverClarify,
      }),
    );
  }
  return writeDevFloatingState({
    ...readDevFloatingState(),
    opacity: clamped,
    hoverClarify,
  });
}

export async function setFloatingTheme(theme: FloatingTheme): Promise<FloatingState> {
  const normalized: FloatingTheme =
    theme === "dark" ? "dark" : theme === "follow_main" ? "follow_main" : "light";
  if (isDesktopRuntime()) {
    return normalizeFloatingState(
      await invokeDesktop<FloatingState>("set_floating_theme", { theme: normalized }),
    );
  }
  return writeDevFloatingState({
    ...readDevFloatingState(),
    theme: normalized,
  });
}

export async function setFloatingLaunchOnStart(enabled: boolean): Promise<FloatingState> {
  if (isDesktopRuntime()) {
    return normalizeFloatingState(await invokeDesktop<FloatingState>("set_floating_launch_on_start", { enabled }));
  }
  return writeDevFloatingState({ ...readDevFloatingState(), launchOnStart: enabled });
}

export type FloatingShortcutCheck = "available" | "active" | "occupied" | "reserved" | "unsupported";

export async function checkFloatingShortcut(shortcut: string): Promise<FloatingShortcutCheck> {
  if (!isDesktopRuntime()) return "unsupported";
  return invokeDesktop<FloatingShortcutCheck>("check_floating_shortcut", { shortcut });
}

export async function setFloatingShortcut(shortcut: string): Promise<FloatingState> {
  if (isDesktopRuntime()) {
    return normalizeFloatingState(await invokeDesktop<FloatingState>("set_floating_shortcut", { shortcut }));
  }
  return writeDevFloatingState({ ...readDevFloatingState(), shortcut: shortcut.trim() });
}

export async function resetFloatingPosition(): Promise<FloatingState> {
  if (isDesktopRuntime()) return normalizeFloatingState(await invokeDesktop<FloatingState>("reset_floating_position"));
  return writeDevFloatingState({
    ...readDevFloatingState(),
    visible: true,
    dockedEdge: "none",
    dockCollapsed: false,
  });
}

export async function openMainWindowFocus(
  date?: string,
  taskId?: string,
  calendarView?: CalendarView,
  module?: AppModule,
  noteId?: string,
): Promise<void> {
  if (isDesktopRuntime()) {
    return invokeDesktop<void>("open_main_window_focus", {
      date: date ?? null,
      taskId: taskId ?? null,
      calendarView: calendarView ?? null,
      module: module ?? null,
      noteId: noteId ?? null,
    });
  }
}

export async function beginFloatingDrag(): Promise<void> {
  if (isDesktopRuntime()) return invokeDesktop<void>("begin_floating_drag");
}

export async function updateFloatingDrag(): Promise<FloatingDockEdge> {
  if (isDesktopRuntime()) {
    return normalizeDockEdge(await invokeDesktop<string>("update_floating_drag"));
  }
  return "none";
}

export async function endFloatingDrag(): Promise<void> {
  if (isDesktopRuntime()) return invokeDesktop<void>("end_floating_drag");
}

export type FloatingResizeEdge =
  | "left"
  | "right"
  | "top"
  | "bottom"
  | "top-left"
  | "top-right"
  | "bottom-left"
  | "bottom-right";

export async function beginFloatingResize(edge: FloatingResizeEdge = "bottom"): Promise<void> {
  if (isDesktopRuntime()) return invokeDesktop<void>("begin_floating_resize", { edge });
}

export async function updateFloatingResize(): Promise<void> {
  if (isDesktopRuntime()) return invokeDesktop<void>("update_floating_resize");
}

export async function endFloatingResize(): Promise<void> {
  if (isDesktopRuntime()) return invokeDesktop<void>("end_floating_resize");
}

export async function onWorkspaceUpdated(handler: (restored: boolean) => void): Promise<() => void> {
  if (isDesktopRuntime()) {
    return listen<"restored" | "synced" | null>("workspace-updated", (event) => handler(event.payload === "restored"));
  }
  const onStorage = (e: StorageEvent) => {
    if (e.key === DEV_STORE_KEY) handler(false);
  };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}

export async function onFloatingStateUpdated(handler: (state: FloatingState) => void): Promise<() => void> {
  if (isDesktopRuntime()) {
    return listen<FloatingState>("floating-state-updated", (ev) => handler(normalizeFloatingState(ev.payload)));
  }
  const onCustom = (ev: Event) => {
    handler((ev as CustomEvent<FloatingState>).detail);
  };
  const onStorage = (e: StorageEvent) => {
    if (e.key === DEV_FLOATING_KEY) handler(readDevFloatingState());
  };
  window.addEventListener("dayweave-dev-floating-state", onCustom);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener("dayweave-dev-floating-state", onCustom);
    window.removeEventListener("storage", onStorage);
  };
}

export async function onFloatingQuickCapture(handler: () => void): Promise<() => void> {
  if (isDesktopRuntime()) {
    return listen("floating-quick-capture", () => handler());
  }
  return () => {};
}

export async function onFloatingQuickCaptureDismiss(handler: () => void): Promise<() => void> {
  if (isDesktopRuntime()) {
    return listen("floating-quick-capture-dismiss", () => handler());
  }
  return () => {};
}

export async function onFloatingSurfaceRefresh(handler: () => void): Promise<() => void> {
  if (isDesktopRuntime()) {
    return listen("floating-surface-refresh", () => handler());
  }
  return () => {};
}

export interface MainFocusRequestPayload {
  date?: string | null;
  taskId?: string | null;
  calendarView?: CalendarView | null;
  module?: AppModule | null;
  noteId?: string | null;
}

export async function onMainFocusRequest(handler: (payload: MainFocusRequestPayload) => void): Promise<() => void> {
  if (isDesktopRuntime()) {
    return listen<MainFocusRequestPayload>("main-focus-request", (ev) => handler(ev.payload));
  }
  return () => {};
}

export async function onOpenSettings(handler: () => void): Promise<() => void> {
  if (isDesktopRuntime()) {
    return listen("open-settings", () => handler());
  }
  return () => {};
}

export async function onMainThemeSynced(handler: (isDark: boolean) => void): Promise<() => void> {
  if (isDesktopRuntime()) {
    return listen<boolean>("main-theme-synced", (ev) => handler(Boolean(ev.payload)));
  }
  return () => {};
}

export async function exportTextFile(
  filename: string,
  content: string,
): Promise<{ path: string | null; fileName: string }> {
  if (isDesktopRuntime()) {
    const savedPath = await invokeDesktop<string | null>("export_text_to_downloads", {
      filename,
      content,
    });
    if (typeof savedPath === "string" && savedPath.length > 0) {
      const fileName = savedPath.split(/[/\\]/).pop() || filename;
      return { path: savedPath, fileName };
    }
  }
  const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return { path: null, fileName: filename };
}

export async function revealExportedFile(path: string): Promise<void> {
  if (!path.trim()) return;
  if (isDesktopRuntime()) {
    await invokeDesktop<void>("reveal_exported_file", { path });
  }
}

export interface WorkspaceBackupPreview {
  token: string;
  fileName: string;
  exportedAt: string;
  tasks: number;
  trash: number;
  drafts: number;
  recurringRules: number;
  notes?: number;
  noteGroups?: number;
}

export function exportWorkspaceBackup() {
  return invokeDesktop<string | null>("export_workspace_backup");
}

export function previewWorkspaceBackup() {
  return invokeDesktop<WorkspaceBackupPreview | null>("preview_workspace_backup");
}

export function cancelWorkspaceRestore(token: string) {
  return invokeDesktop<void>("cancel_workspace_restore", { token });
}

export function restoreWorkspaceBackup(token: string) {
  return invokeDesktop<string>("restore_workspace_backup", { token });
}

// ---- Local MCP Server ----

const DEV_MCP_KEY = "dayweave_v2_dev_mcp_state";
const DEFAULT_MCP_PORT = 38471;

function createDevMcpToken(): string {
  const bytes = new Uint8Array(32);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return `dw_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

function readDevMcpStatus(): McpStatus {
  try {
    const raw = localStorage.getItem(DEV_MCP_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<McpStatus>;
      const port =
        typeof parsed.port === "number" && Number.isInteger(parsed.port) && parsed.port >= 1024 && parsed.port <= 65535
          ? parsed.port
          : DEFAULT_MCP_PORT;
      const enabled = Boolean(parsed.enabled);
      return {
        enabled,
        running: enabled,
        port,
        endpointUrl: `http://127.0.0.1:${port}/mcp`,
        token: typeof parsed.token === "string" ? parsed.token : "",
        lastError: null,
      };
    }
  } catch {
    // ignore corrupted dev storage
  }
  return {
    enabled: false,
    running: false,
    port: DEFAULT_MCP_PORT,
    endpointUrl: `http://127.0.0.1:${DEFAULT_MCP_PORT}/mcp`,
    token: "",
    lastError: null,
  };
}

function writeDevMcpStatus(next: McpStatus): McpStatus {
  try {
    localStorage.setItem(DEV_MCP_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
  return next;
}

export async function getMcpStatus(): Promise<McpStatus> {
  if (isDesktopRuntime()) {
    return invokeDesktop<McpStatus>("get_mcp_status");
  }
  return readDevMcpStatus();
}

export async function setMcpEnabled(enabled: boolean): Promise<McpStatus> {
  if (isDesktopRuntime()) {
    return invokeDesktop<McpStatus>("set_mcp_enabled", { enabled });
  }
  const current = readDevMcpStatus();
  const token = enabled ? (current.token || createDevMcpToken()) : current.token;
  return writeDevMcpStatus({
    ...current,
    enabled,
    running: enabled,
    token,
    lastError: null,
  });
}

export async function setMcpPort(port: number): Promise<McpStatus> {
  if (isDesktopRuntime()) {
    return invokeDesktop<McpStatus>("set_mcp_port", { port });
  }
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error("端口必须在 1024 至 65535 之间");
  }
  const current = readDevMcpStatus();
  return writeDevMcpStatus({
    ...current,
    port,
    endpointUrl: `http://127.0.0.1:${port}/mcp`,
    lastError: null,
  });
}

export async function regenerateMcpToken(): Promise<McpStatus> {
  if (isDesktopRuntime()) {
    return invokeDesktop<McpStatus>("regenerate_mcp_token");
  }
  const current = readDevMcpStatus();
  return writeDevMcpStatus({
    ...current,
    token: createDevMcpToken(),
  });
}
