import {
  type CSSProperties,
  PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  beginPomodoroDrag,
  beginPomodoroMiniResize,
  closePomodoroWindow,
  endPomodoroDrag,
  endPomodoroMiniResize,
  getPomodoroWindowState,
  getWorkspaceSnapshot,
  isDesktopRuntime,
  listRecurringOccurrencesRange,
  onMainThemeSynced,
  onPomodoroCompleted,
  onPomodoroWindowState,
  onWorkspaceUpdated,
  playPomodoroChime,
  pomodoroAddMinutes,
  pomodoroBindTask,
  pomodoroReset,
  pomodoroSkip,
  pomodoroToggle,
  resetPomodoroMiniSize,
  setPomodoroDockCollapsed,
  setPomodoroWindowHeight,
  setPomodoroWindowMini,
  setPomodoroWindowMiniWidth,
  setRecurringOccurrenceState,
  setSubtaskDone,
  updatePomodoroDrag,
  updatePomodoroMiniResize,
  updatePomodoroSettings,
  updateTask,
  type PomodoroMiniResizeEdge,
} from "../tauri";
import {
  DEFAULT_SETTINGS,
  EVENT_COLOR_CSS,
  parseSettingsMap,
  resolveTaskColor,
} from "../types/dayweave";
import type {
  AppSettings,
  FloatingTheme,
  PomodoroBinding,
  PomodoroCompleted,
  PomodoroPhase,
  PomodoroSettings,
  PomodoroWindowState,
  Priority,
  RecurringOccurrence,
  ResolvedTheme,
  Subtask,
  Tag,
  Task,
  TaskInput,
} from "../types/dayweave";
import { fmtMinutes, isDateInRange, shanghaiNowParts } from "../utils/dateUtils";
import {
  applyDocumentTheme,
  FLOATING_THEME_LABELS,
  nextFloatingTheme,
  normalizeFloatingTheme,
  readThemeBootCache,
  resolveFloatingTheme,
  resolveThemeMode,
  useSystemPrefersDark,
} from "../utils/theme";
import { isTimerEnding, phases, timerText, usePomodoro } from "./FloatingPomodoro";
import { ThemeModeIcon } from "./ThemeModeIcon";
import { TooltipHost, tip } from "./TooltipHost";

type MonolithView = "timer" | "tasks" | "settings";

interface QueueEntry {
  kind: "task" | "occurrence" | "subtask";
  id: string;
  taskId?: string;
  subtaskId?: string;
  title: string;
  meta: string;
  color: string;
  priority: Priority;
  done: boolean;
  task?: Task;
  subtask?: Subtask;
  occ?: RecurringOccurrence;
}

interface InlineConfirmState {
  text: string;
  confirmLabel: string;
  action: () => Promise<void>;
}

const DEFAULT_WIN_STATE: PomodoroWindowState = {
  visible: true,
  mini: false,
  alwaysOnTop: true,
  avoidSidebar: true,
  dodging: false,
};

const WINDOW_OUTER_PAD = 24; // 12px transparent outer padding per side for shadows and the countdown outline
const MINI_MIN_CARD_WIDTH = 228;
const MINI_MAX_CARD_WIDTH = 360;
const MINI_CUSTOM_MIN_CARD_WIDTH = 208;
const MINI_CUSTOM_MAX_CARD_WIDTH = 520;
const MINI_MIN_CARD_HEIGHT = 42;
const MINI_DEFAULT_CARD_HEIGHT = 50;
const MINI_MAX_CARD_HEIGHT = 74;
const MINI_RESIZE_EDGES: readonly PomodoroMiniResizeEdge[] = ["n", "s", "e", "w", "nw", "ne", "sw", "se"];

function minCardWidthForHeight(cardH: number): number {
  const clampedH = Math.min(MINI_MAX_CARD_HEIGHT, Math.max(MINI_MIN_CARD_HEIGHT, cardH));
  return Math.max(MINI_CUSTOM_MIN_CARD_WIDTH, Math.round(216 * (clampedH / MINI_DEFAULT_CARD_HEIGHT)));
}

const POMODORO_THEME_BOOT_KEY = "dayweave.pomodoro_theme_boot";
const POMODORO_THEME_OPTIONS: readonly { value: FloatingTheme; label: string }[] = [
  { value: "follow_main", label: "跟随" },
  { value: "light", label: "浅色" },
  { value: "dark", label: "暗色" },
];

function readPomodoroThemeBootCache(): FloatingTheme {
  if (typeof window === "undefined") return "follow_main";
  try {
    const raw = window.localStorage.getItem(POMODORO_THEME_BOOT_KEY);
    if (raw === "light" || raw === "dark" || raw === "follow_main") return raw;
  } catch {
    // ignore storage read errors
  }
  return "follow_main";
}

function writePomodoroThemeBootCache(theme: FloatingTheme): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(POMODORO_THEME_BOOT_KEY, theme);
  } catch {
    // ignore storage write errors
  }
}

const RHYTHM_PRESETS = [
  { id: "sprint", name: "短冲", focusMinutes: 15, shortBreakMinutes: 3, longBreakMinutes: 10, roundsPerCycle: 4 },
  { id: "classic", name: "经典", focusMinutes: 25, shortBreakMinutes: 5, longBreakMinutes: 15, roundsPerCycle: 4 },
  { id: "deep", name: "深度", focusMinutes: 45, shortBreakMinutes: 10, longBreakMinutes: 20, roundsPerCycle: 3 },
] as const;

const SETTING_STEPPER_ROWS = [
  { key: "focusMinutes", label: "专注时长", min: 1, max: 90, step: 5, unit: "分钟" },
  { key: "shortBreakMinutes", label: "短休时长", min: 1, max: 30, step: 1, unit: "分钟" },
  { key: "longBreakMinutes", label: "长休时长", min: 1, max: 60, step: 5, unit: "分钟" },
  { key: "roundsPerCycle", label: "每轮番茄", min: 1, max: 12, step: 1, unit: "个" },
] as const;

const RULER_TICKS = Array.from({ length: 25 }, (_, i) => i);

function phaseDurationKey(phase: PomodoroPhase): "focusMinutes" | "shortBreakMinutes" | "longBreakMinutes" {
  if (phase === "short") return "shortBreakMinutes";
  if (phase === "long") return "longBreakMinutes";
  return "focusMinutes";
}

function phaseBounds(phase: PomodoroPhase): { min: number; max: number } {
  if (phase === "short") return { min: 1, max: 30 };
  if (phase === "long") return { min: 1, max: 60 };
  return { min: 1, max: 90 };
}

function quickDurationOptions(phase: PomodoroPhase): readonly number[] {
  if (phase === "short") return [3, 5, 10, 15];
  if (phase === "long") return [10, 15, 20, 30];
  return [15, 25, 45, 60];
}

function formatEta(remainingSeconds: number): string {
  const end = new Date(Date.now() + remainingSeconds * 1000);
  return `${String(end.getHours()).padStart(2, "0")}:${String(end.getMinutes()).padStart(2, "0")}`;
}

function toTaskInput(task: Task): TaskInput {
  return {
    title: task.title,
    note: task.note,
    mode: task.mode,
    tagId: task.tagId,
    priority: task.priority,
    done: task.done,
    date: task.date,
    startMin: task.startMin,
    duration: task.duration,
    dateStart: task.dateStart,
    dateEnd: task.dateEnd,
    subtasks: task.subtasks.map((s) => ({ id: s.id, text: s.text, done: s.done })),
  };
}

function MonolithIcon({
  name,
}: {
  name: "play" | "pause" | "reset" | "skip" | "pin" | "sliders" | "minimize" | "expand" | "back" | "chevronDown" | "chevronUp";
}) {
  switch (name) {
    case "play":
      return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M7.5 4.8a1.2 1.2 0 0 1 1.82-1.03l11.2 6.72a1.2 1.2 0 0 1 0 2.06l-11.2 6.72A1.2 1.2 0 0 1 7.5 18.24V4.8Z" />
        </svg>
      );
    case "pause":
      return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <rect x="6" y="4.5" width="4.4" height="15" rx="1.6" />
          <rect x="13.6" y="4.5" width="4.4" height="15" rx="1.6" />
        </svg>
      );
    case "reset":
      return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
          <path d="M3 3v5h5" />
        </svg>
      );
    case "skip":
      return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M5 5l10 7-10 7V5Z" />
          <path d="M19 5v14" />
        </svg>
      );
    case "pin":
      return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 17v5" />
          <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16h14v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6a1 1 0 0 1 1-1h.5a1 1 0 0 0 0-2h-9a1 1 0 0 0 0 2H8a1 1 0 0 1 1 1v4.76Z" />
        </svg>
      );
    case "sliders":
      return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4 7h6M14 7h6M4 17h10M18 17h2" />
          <circle cx="12" cy="7" r="2" />
          <circle cx="16" cy="17" r="2" />
        </svg>
      );
    case "minimize":
      return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4 14h6v6M20 10h-6V4M14 10l7-7M10 14l-7 7" />
        </svg>
      );
    case "expand":
      return (
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
        </svg>
      );
    case "back":
      return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M15 18l-6-6 6-6" />
        </svg>
      );
    case "chevronDown":
      return (
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 9l6 6 6-6" />
        </svg>
      );
    case "chevronUp":
      return (
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M18 15l-6-6-6 6" />
        </svg>
      );
  }
}

export function PomodoroWindowApp() {
  const [todayDate, setTodayDate] = useState(() => shanghaiNowParts().date);
  const [winState, setWinState] = useState<PomodoroWindowState>(DEFAULT_WIN_STATE);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [liveMainTheme, setLiveMainTheme] = useState<ResolvedTheme | null>(() => readThemeBootCache());
  const systemDark = useSystemPrefersDark();

  const [tags, setTags] = useState<Tag[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [occurrences, setOccurrences] = useState<RecurringOccurrence[]>([]);

  const [view, setView] = useState<MonolithView>("timer");
  const [tools, setTools] = useState<"phase" | "duration" | null>(null);
  const [hovered, setHovered] = useState(false);
  const [dragging, setDragging] = useState(false);
  const suppressHoverRef = useRef(false);
  const docked = Boolean(winState.dockedEdge);
  const collapsed = docked && Boolean(winState.dockCollapsed);
  const [searchQuery, setSearchQuery] = useState("");
  const [kbdIndex, setKbdIndex] = useState(-1);
  const [lastCompletion, setLastCompletion] = useState<PomodoroCompleted | null>(null);
  const [inlineConfirm, setInlineConfirm] = useState<InlineConfirmState | null>(null);
  const [toast, setToast] = useState<{ text: string; isError?: boolean } | null>(null);
  const [miniResizingEdge, setMiniResizingEdge] = useState<PomodoroMiniResizeEdge | null>(null);
  const [miniLiveCardSize, setMiniLiveCardSize] = useState<{ w: number; h: number } | null>(null);
  const miniNativeResizedRef = useRef(false);

  const toastTimerRef = useRef<number | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const miniPillRef = useRef<HTMLDivElement>(null);
  const miniStackRef = useRef<HTMLDivElement>(null);
  const miniTimeRowRef = useRef<HTMLDivElement>(null);
  const miniProbeRef = useRef<HTMLSpanElement>(null);
  const lastMiniWidthRef = useRef(0);

  const rulerRef = useRef<HTMLDivElement>(null);
  const rulerFillRef = useRef<HTMLDivElement>(null);
  const rulerNeedleRef = useRef<HTMLDivElement>(null);
  const liveClockRef = useRef<HTMLDivElement>(null);
  const chipRowRef = useRef<HTMLDivElement>(null);

  const dragActiveRef = useRef(false);
  const dragMovedRef = useRef(false);
  const dragStartRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const savesRef = useRef(Promise.resolve());

  const showToast = useCallback((text: string, isError = false) => {
    setToast({ text, isError });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2200);
  }, []);

  const { state: pomo, run } = usePomodoro(showToast);
  // State ticks and completion events arrive separately. Never cover a running timer.
  const completion = lastCompletion && lastCompletion.nextPhaseId === pomo?.phaseId ? lastCompletion : null;
  const completionAlert = pomo?.ready && pomo.status === "idle" ? completion : null;
  const breakStarted = pomo?.status === "running" && pomo.phase !== "focus" && completion?.completedPhase === "focus"
    && pomo.totalSeconds - pomo.remainingSeconds < 5;
  const latestPomoSettingsRef = useRef<PomodoroSettings | undefined>(pomo?.settings);
  useEffect(() => {
    latestPomoSettingsRef.current = pomo?.settings;
  }, [pomo?.settings]);

  // Stale confirmation from an expired phase must never act on its successor
  useEffect(() => {
    setInlineConfirm(null);
    setTools(null);
  }, [pomo?.phaseId]);

  const [cachedPomoTheme] = useState<FloatingTheme>(() => readPomodoroThemeBootCache());
  const mainResolvedTheme: ResolvedTheme = liveMainTheme ?? resolveThemeMode(settings.themeMode, systemDark);
  const pomodoroTheme: FloatingTheme = normalizeFloatingTheme(pomo?.settings.theme ?? cachedPomoTheme);
  const effectiveTheme: ResolvedTheme = resolveFloatingTheme(pomodoroTheme, mainResolvedTheme);

  useEffect(() => {
    if (pomo?.settings.theme) {
      writePomodoroThemeBootCache(normalizeFloatingTheme(pomo.settings.theme));
    }
  }, [pomo?.settings.theme]);

  useLayoutEffect(() => {
    applyDocumentTheme(effectiveTheme);
  }, [effectiveTheme]);

  // Refresh workspace snapshot & today's recurring occurrences
  const refreshWorkspace = useCallback(async () => {
    try {
      const nowDate = shanghaiNowParts().date;
      setTodayDate(nowDate);
      const [snap, occs] = await Promise.all([
        getWorkspaceSnapshot(),
        listRecurringOccurrencesRange(nowDate, nowDate).catch(() => [] as RecurringOccurrence[]),
      ]);
      setTags(snap.tags);
      setTasks(snap.tasks);
      setSettings(parseSettingsMap(snap.settings));
      setOccurrences(occs);
    } catch {
      // ignore transient read errors
    }
  }, []);

  useEffect(() => {
    void refreshWorkspace();
    if (!isDesktopRuntime()) return;
    let disposed = false;
    void getPomodoroWindowState()
      .then((s) => {
        if (!disposed) setWinState(s);
      })
      .catch(() => {});

    const unlistenWin = onPomodoroWindowState((s) => {
      if (!disposed) {
        setWinState(s);
        if (s.mini || s.dockCollapsed || !s.visible) {
          setView("timer");
          setTools(null);
          setInlineConfirm(null);
        }
      }
    });
    const unlistenTheme = onMainThemeSynced((isDark) => {
      if (!disposed) setLiveMainTheme(isDark ? "dark" : "light");
    });
    const unlistenWorkspace = onWorkspaceUpdated(() => {
      if (!disposed) void refreshWorkspace();
    });
    const unlistenCompleted = onPomodoroCompleted((ev) => {
      if (disposed) return;
      setLastCompletion(ev);
    });

    const dayTick = window.setInterval(() => {
      const next = shanghaiNowParts().date;
      setTodayDate((prev) => {
        if (prev !== next) {
          void refreshWorkspace();
          return next;
        }
        return prev;
      });
    }, 30_000);

    return () => {
      disposed = true;
      window.clearInterval(dayTick);
      void unlistenWin.then((u) => u());
      void unlistenTheme.then((u) => u());
      void unlistenWorkspace.then((u) => u());
      void unlistenCompleted.then((u) => u());
    };
  }, [refreshWorkspace]);

  useEffect(() => {
    if (completionAlert || (docked && breakStarted)) {
      setView("timer");
      setTools(null);
    }
  }, [completionAlert, docked, breakStarted]);

  const changeDock = useCallback(async (fold: boolean) => {
    if (!isDesktopRuntime() || dragActiveRef.current) return;
    try {
      setWinState(await setPomodoroDockCollapsed(fold));
    } catch (error) {
      showToast(String(error), true);
    }
  }, [showToast]);

  // Leave enough time to grab the tab before hover expansion. The timer is
  // independent of the one-second clock ticks and cancelled during a drag.
  const holdOpen = view !== "timer" || !!tools || !!inlineConfirm || !!completionAlert || breakStarted
    || !!pomo?.settings.keepDockedVisible;
  const connected = !!pomo;
  useEffect(() => {
    if (!docked || !winState.visible || !connected || dragging) return;
    if (collapsed ? !hovered || suppressHoverRef.current : hovered || holdOpen) return;
    const id = window.setTimeout(() => void changeDock(!collapsed), collapsed ? 180 : 420);
    return () => window.clearTimeout(id);
  }, [docked, winState.visible, connected, dragging, collapsed, hovered, holdOpen, changeDock]);

  const dockEvents = {
    onPointerEnter: () => setHovered(true),
    onPointerMove: () => setHovered(true),
    onPointerLeave: () => {
      suppressHoverRef.current = false;
      setHovered(false);
    },
  };

  // Keep native expanded window height synced to card + 24px transparent margin
  useEffect(() => {
    if (!isDesktopRuntime() || winState.mini || collapsed) return;
    const el = cardRef.current;
    if (!el) return;
    let raf = 0;
    const syncHeight = () => {
      window.cancelAnimationFrame(raf);
      raf = window.requestAnimationFrame(() => {
        if (el.offsetHeight > 100) {
          void setPomodoroWindowHeight(el.offsetHeight + WINDOW_OUTER_PAD).catch(() => {});
        }
      });
    };
    syncHeight();
    const ro = new ResizeObserver(syncHeight);
    ro.observe(el);
    return () => {
      window.cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [winState.mini, collapsed, view, completionAlert, inlineConfirm, pomo?.status]);

  // Native smooth dragging
  const handleDragPointerDown = useCallback((e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0 || dragActiveRef.current) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, input, label, select, textarea, [data-no-drag='true']")) return;
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    dragActiveRef.current = true;
    setDragging(true);
    dragMovedRef.current = false;
    dragStartRef.current = { x: e.screenX, y: e.screenY };
    if (isDesktopRuntime()) void beginPomodoroDrag().catch(() => {});

    const onMove = (ev: PointerEvent) => {
      if (!dragActiveRef.current) return;
      if (Math.hypot(ev.screenX - dragStartRef.current.x, ev.screenY - dragStartRef.current.y) > 3) {
        dragMovedRef.current = true;
      }
      if (dragMovedRef.current && isDesktopRuntime()) void updatePomodoroDrag().catch(() => {});
    };
    const onUp = () => {
      if (!dragActiveRef.current) return;
      dragActiveRef.current = false;
      setDragging(false);
      if (dragMovedRef.current) suppressHoverRef.current = true;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      handle.removeEventListener("lostpointercapture", onUp);
      window.removeEventListener("blur", onUp);
      if (isDesktopRuntime()) void endPomodoroDrag().catch(() => {});
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    handle.addEventListener("lostpointercapture", onUp);
    window.addEventListener("blur", onUp);
  }, []);

  const tagMap = useMemo(() => new Map(tags.map((t) => [t.id, t])), [tags]);

  const queue = useMemo<QueueEntry[]>(() => {
    const list: QueueEntry[] = [];
    for (const t of tasks) {
      if (t.deletedAt) continue;
      if (t.mode === "timeline" && t.date === todayDate) {
        const startMin = t.startMin ?? 0;
        list.push({
          kind: "task",
          id: t.id,
          taskId: t.id,
          title: t.title,
          meta: `${fmtMinutes(startMin)}–${fmtMinutes(startMin + t.duration)}`,
          color: EVENT_COLOR_CSS[resolveTaskColor(tagMap.get(t.tagId))],
          priority: t.priority,
          done: t.done,
          task: t,
        });
      } else if (t.mode === "flex" && isDateInRange(todayDate, t.dateStart, t.dateEnd)) {
        list.push({
          kind: "task",
          id: t.id,
          taskId: t.id,
          title: t.title,
          meta: "全天",
          color: EVENT_COLOR_CSS[resolveTaskColor(tagMap.get(t.tagId))],
          priority: t.priority,
          done: t.done,
          task: t,
        });
        for (const sub of t.subtasks) {
          if (sub.schedule?.date === todayDate) {
            list.push({
              kind: "subtask",
              id: `subtask:${t.id}:${sub.id}`,
              taskId: t.id,
              subtaskId: sub.id,
              title: sub.text,
              meta: `${fmtMinutes(sub.schedule.startMin)}–${fmtMinutes(sub.schedule.startMin + sub.schedule.duration)}`,
              color: EVENT_COLOR_CSS[resolveTaskColor(tagMap.get(t.tagId))],
              priority: t.priority,
              done: sub.done,
              task: t,
              subtask: sub,
            });
          }
        }
      }
    }
    for (const occ of occurrences) {
      if (occ.skipped) continue;
      list.push({
        kind: "occurrence",
        id: occ.id,
        taskId: occ.id,
        title: occ.title,
        meta: occ.startMin != null ? `${fmtMinutes(occ.startMin)}–${fmtMinutes(occ.startMin + occ.duration)}` : "全天",
        color: EVENT_COLOR_CSS[resolveTaskColor(tagMap.get(occ.tagId))],
        priority: occ.priority,
        done: occ.done,
        occ,
      });
    }
    return list;
  }, [tasks, occurrences, todayDate, tagMap]);

  const boundEntry = useMemo(() => {
    if (!pomo?.boundTaskId) return null;
    return (
      queue.find((item) =>
        pomo.boundSubtaskId
          ? item.kind === "subtask" && item.taskId === pomo.boundTaskId && item.subtaskId === pomo.boundSubtaskId
          : item.kind !== "subtask" && item.taskId === pomo.boundTaskId,
      ) ?? null
    );
  }, [queue, pomo?.boundTaskId, pomo?.boundSubtaskId]);

  const filteredQueue = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return queue.filter((item) => !q || item.title.toLowerCase().includes(q));
  }, [queue, searchQuery]);

  const handleToggleEntryDone = useCallback(
    async (entry: QueueEntry) => {
      try {
        if (entry.kind === "task" && entry.task) {
          await updateTask(entry.task.id, { ...toTaskInput(entry.task), done: !entry.task.done });
        } else if (entry.kind === "subtask" && entry.task && entry.subtask) {
          await setSubtaskDone(entry.task.id, entry.subtask.id, !entry.subtask.done);
        } else if (entry.kind === "occurrence" && entry.occ) {
          await setRecurringOccurrenceState({
            ruleId: entry.occ.ruleId,
            occurrenceDate: entry.occ.occurrenceDate,
            done: !entry.occ.done,
          });
        }
        await refreshWorkspace();
      } catch (err) {
        showToast(`更新任务失败：${String(err)}`, true);
      }
    },
    [refreshWorkspace, showToast],
  );

  const savePomoSettings = useCallback(
    (patch: Partial<PomodoroSettings>) => {
      savesRef.current = savesRef.current.then(async () => {
        const cur = latestPomoSettingsRef.current;
        if (!cur) return;
        const next = { ...cur, ...patch };
        if (await run(updatePomodoroSettings(next))) {
          latestPomoSettingsRef.current = next;
        }
      });
    },
    [run],
  );

  const handleCycleMiniTheme = useCallback(() => {
    savesRef.current = savesRef.current.then(async () => {
      const cur = latestPomoSettingsRef.current;
      if (!cur) return;
      const nextTheme = nextFloatingTheme(normalizeFloatingTheme(cur.theme));
      const next = { ...cur, theme: nextTheme };
      if (await run(updatePomodoroSettings(next))) {
        latestPomoSettingsRef.current = next;
      }
    });
  }, [run]);

  const requestBindTask = useCallback(
    async (binding: PomodoroBinding, closeSheetOnDone = true) => {
      if (!pomo) return false;
      const sameTarget =
        (binding.taskId ?? null) === pomo.boundTaskId &&
        (binding.subtaskId ?? null) === pomo.boundSubtaskId;
      if (sameTarget) {
        setInlineConfirm(null);
        if (closeSheetOnDone) {
          setView("timer");
          setKbdIndex(-1);
        }
        return true;
      }
      if (pomo.status !== "idle" && pomo.phase === "focus") {
        const expectedGeneration = pomo.generation;
        const targetLabel = binding.title ?? "自由专注";
        setInlineConfirm({
          text: `改绑到「${targetLabel}」继续？`,
          confirmLabel: "切换",
          action: async () => {
            if (await run(pomodoroBindTask({ ...binding, replace: true, expectedGeneration }))) {
              if (closeSheetOnDone) {
                setView("timer");
                setKbdIndex(-1);
              }
            }
          },
        });
        return false;
      }
      const ok = await run(pomodoroBindTask({ ...binding, expectedGeneration: pomo.generation }));
      if (ok && closeSheetOnDone) {
        setView("timer");
        setKbdIndex(-1);
      }
      return ok;
    },
    [pomo, run],
  );

  const requestPhaseSwitch = useCallback(
    (target: PomodoroPhase) => {
      if (!pomo) return;
      if (target === pomo.phase) {
        setInlineConfirm(null);
        return;
      }
      setLastCompletion(null);
      const expectedGeneration = pomo.generation;
      if (pomo.status === "idle") {
        setInlineConfirm(null);
        void run(pomodoroReset(target, expectedGeneration));
        return;
      }
      const curLabel = phases[pomo.phase];
      const nextLabel = phases[target];
      setInlineConfirm({
        text: pomo.phase === "focus" ? `放弃当前专注，切到${nextLabel}？` : `结束当前${curLabel}，切到${nextLabel}？`,
        confirmLabel: `切到${nextLabel}`,
        action: async () => {
          await run(pomodoroReset(target, expectedGeneration));
        },
      });
    },
    [pomo, run],
  );

  const requestReset = useCallback(() => {
    if (!pomo) return;
    setLastCompletion(null);
    const expectedGeneration = pomo.generation;
    if (pomo.status === "idle") {
      setInlineConfirm(null);
      void run(pomodoroReset(undefined, expectedGeneration));
      return;
    }
    setInlineConfirm({
      text: pomo.phase === "focus" ? "放弃当前专注并重置？" : `结束当前${phases[pomo.phase]}并重置？`,
      confirmLabel: "重置",
      action: async () => {
        await run(pomodoroReset(undefined, expectedGeneration));
      },
    });
  }, [pomo, run]);

  const requestSkip = useCallback(() => {
    if (!pomo) return;
    setLastCompletion(null);
    const expectedGeneration = pomo.generation;
    if (pomo.status === "idle") {
      setInlineConfirm(null);
      void run(pomodoroSkip(expectedGeneration));
      return;
    }
    setInlineConfirm({
      text: pomo.phase === "focus" ? "放弃当前专注，跳到下一段？" : `结束当前${phases[pomo.phase]}并跳过？`,
      confirmLabel: "跳过",
      action: async () => {
        await run(pomodoroSkip(expectedGeneration));
      },
    });
  }, [pomo, run]);

  const handleToggleRun = useCallback(() => {
    if (!pomo) return;
    setInlineConfirm(null);
    setTools(null);
    setLastCompletion(null);
    void run(pomodoroToggle({ expectedPhaseId: pomo.phaseId }));
  }, [pomo, run]);

  const handleToggleMini = useCallback(async (nextMini: boolean) => {
    setView("timer");
    setTools(null);
    setInlineConfirm(null);
    if (docked) {
      suppressHoverRef.current = nextMini;
      if (nextMini && pomo?.settings.keepDockedVisible) savePomoSettings({ keepDockedVisible: false });
      await changeDock(nextMini);
      return;
    }
    setWinState((prev) => ({ ...prev, mini: nextMini }));
    if (isDesktopRuntime()) {
      try {
        const next = await setPomodoroWindowMini(nextMini);
        setWinState(next);
      } catch {
        // ignore
      }
    }
  }, [docked, changeDock, pomo?.settings.keepDockedVisible, savePomoSettings]);

  const handleCloseWindow = useCallback(async () => {
    if (isDesktopRuntime()) {
      await closePomodoroWindow().catch(() => {});
    }
  }, []);

  // Keyboard shortcuts: Esc (confirm -> alert -> subview), Space (toggle), Up/Down + Enter (tasks)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const activeTag = document.activeElement?.tagName;
      const inInput = activeTag === "INPUT" || activeTag === "TEXTAREA";

      if (e.key === "Escape") {
        if (tools) {
          e.preventDefault();
          setTools(null);
          return;
        }
        if (inlineConfirm) {
          e.preventDefault();
          setInlineConfirm(null);
          return;
        }
        if (completionAlert) {
          e.preventDefault();
          setLastCompletion(null);
          return;
        }
        if (view !== "timer") {
          e.preventDefault();
          setView("timer");
          setKbdIndex(-1);
          return;
        }
      }

      if (view === "tasks" && !winState.mini && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
        if (!filteredQueue.length) return;
        e.preventDefault();
        setKbdIndex((prev) =>
          e.key === "ArrowDown"
            ? (prev + 1) % filteredQueue.length
            : (prev - 1 + filteredQueue.length) % filteredQueue.length,
        );
        return;
      }

      if (view === "tasks" && !winState.mini && e.key === "Enter" && kbdIndex >= 0) {
        const picked = filteredQueue[kbdIndex];
        if (picked) {
          e.preventDefault();
          void requestBindTask(
            { taskId: picked.taskId, subtaskId: picked.subtaskId, title: picked.title, meta: picked.meta },
            true,
          );
        }
        return;
      }

      if (e.key === " " && !inInput && view === "timer" && !inlineConfirm && !winState.mini && !collapsed) {
        if (completionAlert && activeTag === "BUTTON") return;
        e.preventDefault();
        if (!e.repeat) handleToggleRun();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [tools, collapsed, inlineConfirm, completionAlert, view, winState.mini, filteredQueue, kbdIndex, requestBindTask, handleToggleRun]);

  // Idle mouse wheel fine-tuning on precision ruler (1m per tick, Shift = 5m)
  useEffect(() => {
    const ruler = rulerRef.current;
    if (!ruler || !pomo || pomo.status !== "idle" || winState.mini || view !== "timer" || completionAlert) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const key = phaseDurationKey(pomo.phase);
      const bounds = phaseBounds(pomo.phase);
      const step = e.shiftKey ? 5 : 1;
      const delta = e.deltaY < 0 ? step : -step;
      const cur = latestPomoSettingsRef.current?.[key] ?? pomo.settings[key];
      const next = Math.min(bounds.max, Math.max(bounds.min, cur + delta));
      if (next !== cur) savePomoSettings({ [key]: next });
    };
    ruler.addEventListener("wheel", onWheel, { passive: false });
    return () => ruler.removeEventListener("wheel", onWheel);
  }, [pomo, winState.mini, tools, view, completionAlert, savePomoSettings]);

  // 60fps direct-DOM continuous ruler pointer scrubbing (zero React re-renders mid-drag!)
  const handleRulerPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 || !pomo || pomo.status !== "idle") return;
      const ruler = rulerRef.current;
      if (!ruler) return;
      e.preventDefault();
      const lockedRect = ruler.getBoundingClientRect();
      const bounds = phaseBounds(pomo.phase);
      const key = phaseDurationKey(pomo.phase);
      let latestMinutes = latestPomoSettingsRef.current?.[key] ?? pomo.settings[key];

      ruler.classList.add("is-scrubbing");
      try {
        ruler.setPointerCapture(e.pointerId);
      } catch {
        // ignore synthetic events
      }

      const updateVisual = (clientX: number) => {
        const pad = 10;
        const usable = Math.max(1, lockedRect.width - pad * 2);
        const ratio = Math.min(1, Math.max(0, (clientX - (lockedRect.left + pad)) / usable));
        const pct = ratio * 100;
        const mins = Math.min(bounds.max, Math.max(bounds.min, Math.round(bounds.min + ratio * (bounds.max - bounds.min))));
        latestMinutes = mins;

        if (rulerFillRef.current) rulerFillRef.current.style.width = `${pct.toFixed(2)}%`;
        if (rulerNeedleRef.current) rulerNeedleRef.current.style.left = `${Math.min(98.5, Math.max(1.5, pct)).toFixed(2)}%`;
        if (liveClockRef.current) liveClockRef.current.textContent = timerText(mins * 60);
        if (chipRowRef.current) {
          chipRowRef.current.querySelectorAll<HTMLButtonElement>("[data-quick-min]").forEach((btn) => {
            btn.classList.toggle("is-selected", Number(btn.dataset.quickMin) === mins);
          });
        }
      };

      updateVisual(e.clientX);

      const onMove = (ev: PointerEvent) => updateVisual(ev.clientX);
      const onFinish = () => {
        ruler.classList.remove("is-scrubbing");
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onFinish);
        window.removeEventListener("pointercancel", onFinish);
        if (latestMinutes !== (latestPomoSettingsRef.current?.[key] ?? pomo.settings[key])) {
          savePomoSettings({ [key]: latestMinutes });
        }
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onFinish);
      window.addEventListener("pointercancel", onFinish);
    },
    [pomo, savePomoSettings],
  );

  const boundLabel = pomo?.boundTitle ?? "自由专注";
  const ending = isTimerEnding(pomo);

  // 8-edge / corner native capsule resize (left/top anchor opposite edge via atomic Win32 SetWindowPos)
  const handleMiniResizePointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>, edge: PomodoroMiniResizeEdge) => {
      if (e.button !== 0 || !winState.mini) return;
      e.preventDefault();
      e.stopPropagation();
      const pill = miniPillRef.current;
      if (!pill) return;

      const startRect = pill.getBoundingClientRect();
      const startW = Math.round(startRect.width);
      const startH = Math.round(startRect.height);
      const startClientX = e.clientX;
      const startClientY = e.clientY;
      const startWinW = window.innerWidth;
      const startWinH = window.innerHeight;
      miniNativeResizedRef.current = false;

      const handleEl = e.currentTarget;
      try {
        handleEl.setPointerCapture(e.pointerId);
      } catch {
        // ignore synthetic events
      }

      setMiniResizingEdge(edge);
      if (isDesktopRuntime()) {
        void beginPomodoroMiniResize(edge).catch(() => {});
      }

      let rafPending = false;
      const applyLiveFallbackSize = (clientX: number, clientY: number) => {
        if (window.innerWidth !== startWinW || window.innerHeight !== startWinH) {
          miniNativeResizedRef.current = true;
          setMiniLiveCardSize(null);
          return;
        }
        const dx = clientX - startClientX;
        const dy = clientY - startClientY;
        const hasN = edge.includes("n");
        const hasS = edge.includes("s");
        const hasW = edge.includes("w");
        const hasE = edge.includes("e");

        let nextH = startH;
        if (hasS) nextH = startH + dy;
        else if (hasN) nextH = startH - dy;
        nextH = Math.min(MINI_MAX_CARD_HEIGHT, Math.max(MINI_MIN_CARD_HEIGHT, Math.round(nextH)));

        const minW = minCardWidthForHeight(nextH);
        let nextW = startW;
        if (hasE) nextW = startW + dx;
        else if (hasW) nextW = startW - dx;
        else if (startW < minW) nextW = minW;
        nextW = Math.min(MINI_CUSTOM_MAX_CARD_WIDTH, Math.max(minW, Math.round(nextW)));

        setMiniLiveCardSize({ w: nextW, h: nextH });
      };

      const onMove = (ev: PointerEvent) => {
        if (isDesktopRuntime() && !rafPending) {
          rafPending = true;
          window.requestAnimationFrame(() => {
            rafPending = false;
            void updatePomodoroMiniResize().catch(() => {});
          });
        }
        applyLiveFallbackSize(ev.clientX, ev.clientY);
      };

      const onEnd = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onEnd);
        window.removeEventListener("pointercancel", onEnd);
        setMiniResizingEdge(null);
        if (isDesktopRuntime()) {
          void endPomodoroMiniResize()
            .then((next) => {
              setWinState(next);
              if (miniNativeResizedRef.current || next.miniCustomSize) {
                setMiniLiveCardSize(null);
              }
            })
            .catch(() => {});
        }
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onEnd);
      window.addEventListener("pointercancel", onEnd);
    },
    [winState.mini],
  );

  const handleResetMiniSize = useCallback(async () => {
    lastMiniWidthRef.current = 0;
    setMiniLiveCardSize(null);
    setWinState((prev) => ({
      ...prev,
      miniCustomSize: false,
      miniHeight: MINI_DEFAULT_CARD_HEIGHT + WINDOW_OUTER_PAD,
    }));
    if (isDesktopRuntime()) {
      try {
        const next = await resetPomodoroMiniSize();
        setWinState(next);
      } catch {
        // ignore
      }
    }
  }, []);

  // Keep --mini-scale synced 1:1 to live mini capsule height (60fps, zero React re-renders)
  useLayoutEffect(() => {
    if (!winState.mini) return;
    const pill = miniPillRef.current;
    if (!pill) return;
    const syncScale = () => {
      const h = pill.offsetHeight || MINI_DEFAULT_CARD_HEIGHT;
      const scale = Math.min(1.48, Math.max(0.84, h / MINI_DEFAULT_CARD_HEIGHT));
      pill.style.setProperty("--mini-scale", scale.toFixed(3));
    };
    syncScale();
    const ro = new ResizeObserver(syncScale);
    ro.observe(pill);
    return () => ro.disconnect();
  }, [winState.mini, winState.miniHeight, miniLiveCardSize?.h]);

  // Sync dynamic native window width for mini capsule (228–360px card + 24px margin) when in auto-fit mode
  useLayoutEffect(() => {
    if (!isDesktopRuntime() || !winState.mini || !pomo || winState.miniCustomSize || miniResizingEdge) {
      if (!winState.mini) lastMiniWidthRef.current = 0;
      return;
    }
    let raf = 0;
    const syncMiniWidth = () => {
      window.cancelAnimationFrame(raf);
      raf = window.requestAnimationFrame(() => {
        const pill = miniPillRef.current;
        const stack = miniStackRef.current;
        const timeRow = miniTimeRowRef.current;
        const probe = miniProbeRef.current;
        if (!pill || !stack || !timeRow || !probe) return;
        const nonStackWidth = Math.max(142, pill.offsetWidth - stack.clientWidth);
        const contentWidth = Math.max(
          Math.ceil(timeRow.getBoundingClientRect().width),
          Math.ceil(probe.getBoundingClientRect().width),
        );
        const desiredCardWidth = Math.min(
          MINI_MAX_CARD_WIDTH,
          Math.max(MINI_MIN_CARD_WIDTH, Math.ceil(nonStackWidth + contentWidth + 1)),
        );
        const targetWinWidth = desiredCardWidth + WINDOW_OUTER_PAD;
        if (lastMiniWidthRef.current !== targetWinWidth) {
          lastMiniWidthRef.current = targetWinWidth;
          void setPomodoroWindowMiniWidth(targetWinWidth).catch(() => {});
        }
      });
    };
    syncMiniWidth();
    const ro = miniPillRef.current ? new ResizeObserver(syncMiniWidth) : null;
    if (ro && miniPillRef.current) ro.observe(miniPillRef.current);
    return () => {
      window.cancelAnimationFrame(raf);
      ro?.disconnect();
    };
  }, [winState.mini, winState.miniCustomSize, miniResizingEdge, boundLabel, completionAlert, pomo?.phase, pomo?.status]);

  if (!pomo) {
    return (
      <div className="dw-pw-root" data-theme={effectiveTheme} data-phase="focus">
        <div className="dw-pw-loading">正在连接番茄计时器…</div>
      </div>
    );
  }

  const running = pomo.status === "running";
  const progress =
    pomo.totalSeconds > 0
      ? Math.min(100, Math.max(0, ((pomo.totalSeconds - pomo.remainingSeconds) / pomo.totalSeconds) * 100))
      : 0;
  const roundPos = pomo.todayCompletedCount % pomo.settings.roundsPerCycle;
  const phaseLabel = phases[pomo.phase];
  const nextBreak = roundPos + 1 === pomo.settings.roundsPerCycle ? "long" : "short";
  const automatic = pomo.phase === "focus" && pomo.settings.autoStartBreak;
  const endingHint = automatic
    ? `即将自动${phases[nextBreak]} ${pomo.settings[phaseDurationKey(nextBreak)]} 分钟`
    : pomo.phase === "focus" ? "专注即将结束，准备休息" : "休息即将结束，下一轮手动开始";
  const noticeClass = ending ? " is-ending" : completionAlert || breakStarted ? " is-phase-change" : "";
  const waitingForBreak = pomo.phase !== "focus" && pomo.status === "idle";
  const completedLabel = completionAlert?.completedPhase === "focus" ? "专注完成" : "休息结束";
  const curPhaseKey = phaseDurationKey(pomo.phase);
  const curMins = pomo.settings[curPhaseKey];
  const bounds = phaseBounds(pomo.phase);
  const idleRulerPct = Math.min(100, Math.max(0, ((curMins - bounds.min) / (bounds.max - bounds.min)) * 100));

  const quickOptions = quickDurationOptions(pomo.phase);

  const adjustIdleMinutes = (delta: number) => {
    const next = Math.min(bounds.max, Math.max(bounds.min, curMins + delta));
    if (next !== curMins) savePomoSettings({ [curPhaseKey]: next });
  };

  const rounds = pomo.settings.roundsPerCycle;
  const done = pomo.phase === "long" && roundPos === 0 && pomo.todayCompletedCount > 0 ? rounds : roundPos;
  const dots = (
    <span className="dw-pw-dots" aria-hidden="true" data-dense={rounds > 8}>
      {Array.from({ length: rounds }, (_, i) => (
        <i key={i} className={i < done ? "is-done" : i === done && pomo.phase === "focus" ? "is-current" : ""} />
      ))}
    </span>
  );
  const statusText = completionAlert ? completedLabel : running ? `${phaseLabel}中`
    : pomo.status === "paused" ? `${phaseLabel}已暂停` : phaseLabel;
  const track = (
    <span className="dw-pw-track" aria-hidden="true">
      <i style={{ height: `${completionAlert ? 100 : 100 - progress}%` }} />
    </span>
  );
  const rootProps = {
    "data-theme": effectiveTheme,
    "data-phase": pomo.phase,
    "data-edge": winState.dockedEdge,
    "data-dodging": winState.dodging,
    "data-running": running,
    "data-complete": !!completionAlert,
    ...dockEvents,
  };
  if (collapsed) {
    return (
      <div className="dw-pw-root is-dock-tab" {...rootProps}>
        <div className="dw-pw-frame">
          <div
            className={`dw-pw-edge-tab${noticeClass}`}
            role="button"
            tabIndex={0}
            aria-label={`${statusText}，展开番茄时钟`}
            title="悬停展开，沿边拖动调整位置，向内拖动取消吸附"
            onPointerDown={handleDragPointerDown}
            onClick={() => { if (!dragMovedRef.current) void handleToggleMini(false); }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                void handleToggleMini(false);
              }
            }}
          >
            {track}
            <span className="dw-pw-edge-time">
              <i className="dw-pw-live-dot" />
              <span role="timer">{completionAlert ? "00:00" : timerText(pomo.remainingSeconds)}</span>
            </span>
            {dots}
          </div>
        </div>
      </div>
    );
  }

  // Free-floating capsule keeps its independent, user-adjustable size.
  if (winState.mini) {
    const circ = 2 * Math.PI * 11;
    const dashOffset = circ * (1 - (ending ? pomo.remainingSeconds / 10 : progress / 100));
    const isCustom = Boolean(winState.miniCustomSize || miniLiveCardSize);
    const isResizing = miniResizingEdge !== null;
    const miniThemeIconMode = pomodoroTheme === "follow_main" ? "system" : pomodoroTheme;
    const nextMiniTheme = nextFloatingTheme(pomodoroTheme);
    const miniThemeCurrentText =
      pomodoroTheme === "follow_main"
        ? `跟随主应用 · ${effectiveTheme === "dark" ? "暗色" : "浅色"}`
        : FLOATING_THEME_LABELS[pomodoroTheme];
    const miniThemeLabel = `切换为${FLOATING_THEME_LABELS[nextMiniTheme]}（当前：${miniThemeCurrentText}）`;
    const customW = miniLiveCardSize
      ? miniLiveCardSize.w
      : winState.miniCustomSize && winState.miniWidth
        ? Math.max(MINI_CUSTOM_MIN_CARD_WIDTH, Math.round(winState.miniWidth - WINDOW_OUTER_PAD))
        : null;
    const customH = miniLiveCardSize
      ? miniLiveCardSize.h
      : winState.miniCustomSize && winState.miniHeight
        ? Math.max(MINI_MIN_CARD_HEIGHT, Math.round(winState.miniHeight - WINDOW_OUTER_PAD))
        : null;
    const miniStyle: CSSProperties | undefined =
      isResizing && miniNativeResizedRef.current
        ? { width: "calc(100vw - 24px)", height: "calc(100vh - 24px)" }
        : customW !== null && customH !== null
          ? {
              width: `min(${customW}px, calc(100vw - 24px))`,
              height: `min(${customH}px, calc(100vh - 24px))`,
            }
          : undefined;
    const miniAction = running ? "暂停" : pomo.status === "paused" ? "继续" : `开始${phaseLabel}`;
    const miniSubtitle = completionAlert
      ? `可开始${phaseLabel}`
      : ending
        ? automatic ? `即将自动${phases[nextBreak]}` : `${phaseLabel}即将结束`
        : breakStarted ? "专注已完成" : boundLabel;
    return (
      <div className="dw-pw-root is-mini" data-theme={effectiveTheme} data-phase={pomo.phase}>
        <span ref={miniProbeRef} className="dw-pw-mini-probe" aria-hidden="true">
          {boundLabel}
        </span>
        <div className="dw-pw-frame" key="clock">
          <div
            ref={miniPillRef}
            className={`dw-pw-mini${noticeClass}${completionAlert ? " is-completed-alert" : ""}${isCustom ? " is-custom-size" : ""}${isResizing ? " is-resizing" : ""}`}
            style={miniStyle}
            onPointerDown={handleDragPointerDown}
            onClick={(e) => {
              if (!completionAlert || dragMovedRef.current || (e.target as HTMLElement).closest("button, [data-resize-edge]")) {
                return;
              }
              void handleToggleMini(false);
            }}
            onDoubleClick={(e) => {
              if (dragMovedRef.current || (e.target as HTMLElement).closest("button, [data-resize-edge]")) return;
              void handleToggleMini(false);
            }}
          >
            <div className="dw-pw-mini-ring" aria-hidden="true">
              <svg width="28" height="28" viewBox="0 0 28 28">
                <circle cx="14" cy="14" r="11" fill="none" stroke="var(--p-soft)" strokeWidth="2.5" />
                <circle
                  cx="14"
                  cy="14"
                  r="11"
                  fill="none"
                  stroke="var(--p-color)"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeDasharray={circ.toFixed(1)}
                  strokeDashoffset={dashOffset.toFixed(1)}
                />
              </svg>
              <span className="dw-pw-mini-core" />
            </div>

            <div ref={miniStackRef} className="dw-pw-mini-stack">
              <div ref={miniTimeRowRef} className="dw-pw-mini-time-row">
                {completionAlert ? (
                  <span className="dw-pw-mini-complete-badge" role="status">{completedLabel}</span>
                ) : (
                  <>
                    <span className={`dw-pw-mini-time dw-pw-tabular${ending ? " is-ending" : ""}`} role="timer">
                      {timerText(pomo.remainingSeconds)}
                    </span>
                    <span className="dw-pw-mini-phase">{phaseLabel}</span>
                  </>
                )}
              </div>
              <span className="dw-pw-mini-task" role="status" title={miniSubtitle}>
                {miniSubtitle}
              </span>
            </div>

            <div className="dw-pw-mini-ctrl" data-no-drag="true">
              <button
                type="button"
                className={`dw-pw-mini-play${running ? " is-running" : ""}`}
                aria-label={miniAction}
                title={miniAction}
                onClick={handleToggleRun}
              >
                <MonolithIcon name={running ? "pause" : "play"} />
              </button>
              <button
                type="button"
                className="dw-pw-mini-theme"
                aria-label={miniThemeLabel}
                title={miniThemeLabel}
                data-theme-mode={pomodoroTheme}
                onClick={handleCycleMiniTheme}
              >
                <ThemeModeIcon mode={miniThemeIconMode} size={14} />
              </button>
              <button
                type="button"
                className="dw-pw-mini-exp"
                aria-label="展开专注卡"
                title="展开专注卡"
                onClick={() => void handleToggleMini(false)}
              >
                <MonolithIcon name="expand" />
              </button>
            </div>
          </div>

          {MINI_RESIZE_EDGES.map((edge) => (
            <div
              key={edge}
              className={`dw-pw-resize-edge is-${edge}${miniResizingEdge === edge ? " is-active" : ""}`}
              data-resize-edge={edge}
              data-no-drag="true"
              title="拖动调整胶囊大小，双击恢复自动适配"
              onPointerDown={(e) => handleMiniResizePointerDown(e, edge)}
              onDoubleClick={(e) => {
                e.stopPropagation();
                void handleResetMiniSize();
              }}
            />
          ))}
        </div>
        <TooltipHost />
      </div>
    );
  }

  const pinned = docked ? pomo.settings.keepDockedVisible : pomo.settings.alwaysOnTop;
  const pinLabel = docked ? (pinned ? "恢复自动收起" : "固定展开") : (pinned ? "取消置顶" : "置顶浮窗");
  const foldLabel = docked ? "收起到屏幕边缘" : "收起为迷你胶囊";
  const dragHint = docked ? "上下拖动调整位置，向内拖动取消吸附" : "拖动到屏幕左侧或右侧吸附";
  const toggleTasks = () => {
    setInlineConfirm(null);
    setTools(null);
    setView(view === "tasks" ? "timer" : "tasks");
    setKbdIndex(-1);
  };
  const taskSlot = (
    <div className="dw-pw-task-slot">
      {boundEntry && (
        <input
          type="checkbox"
          className="dw-checkbox"
          checked={boundEntry.done}
          aria-label="完成当前任务"
          title="直接完成当前任务"
          onChange={() => void handleToggleEntryDone(boundEntry)}
        />
      )}
      <button type="button" onClick={toggleTasks} aria-expanded={view === "tasks"}
        title={`${boundLabel} · 切换今日任务`}>
        <span className={boundEntry?.done ? "is-done" : undefined}>{boundLabel}</span>
        <MonolithIcon name={view === "tasks" ? "chevronUp" : "chevronDown"} />
      </button>
    </div>
  );
  const activePreset = RHYTHM_PRESETS.find(
    (p) =>
      p.focusMinutes === pomo.settings.focusMinutes &&
      p.shortBreakMinutes === pomo.settings.shortBreakMinutes &&
      p.longBreakMinutes === pomo.settings.longBreakMinutes &&
      p.roundsPerCycle === pomo.settings.roundsPerCycle,
  );

  const alertTargetEntry = completionAlert?.boundTaskId === pomo.boundTaskId ? boundEntry : null;
  const confirmRow = inlineConfirm && (
    <div className="dw-pw-inline-confirm" role="alertdialog" aria-label="操作确认">
      <span className="dw-pw-inline-confirm-text" title={inlineConfirm.text}>{inlineConfirm.text}</span>
      <div className="dw-pw-inline-confirm-btns">
        <button type="button" className="dw-pw-ic-btn" onClick={() => setInlineConfirm(null)}>取消</button>
        <button type="button" className="dw-pw-ic-btn is-ok" onClick={() => {
          setInlineConfirm(null);
          void inlineConfirm.action();
        }}>{inlineConfirm.confirmLabel}</button>
      </div>
    </div>
  );
  const cycle = (
    <div className="dw-pw-cycle" title={`今日完成 ${pomo.todayCompletedCount} 轮 · 共 ${pomo.todayFocusMinutes} 分钟`}>
      {dots}
      <span>
        {pomo.phase === "focus" ? `第 ${roundPos + 1} / ${rounds} 轮` : `已完成 ${done} / ${rounds} 轮`}
        <span className="dw-pw-divider">·</span>
        {waitingForBreak && completionAlert
          ? `建议${phaseLabel} ${curMins} 分钟`
          : pomo.phase === "focus" && nextBreak === "long"
            ? "完成后长休" : `今日专注 ${pomo.todayFocusMinutes} 分钟`}
      </span>
    </div>
  );
  const idle = pomo.status === "idle";


  return (
    <div className="dw-pw-root" {...rootProps}>
      <div className="dw-pw-frame" key="clock">
        <div
          ref={cardRef}
          className={`dw-pw-win${noticeClass}`}
          data-view={view}
        >
          {track}
          {view === "settings" ? (
            <>
              <header className="dw-pw-settings-head" onPointerDown={handleDragPointerDown}>
                <button
                  type="button"
                  className="dw-pw-back-btn"
                  data-no-drag="true"
                  onClick={() => setView("timer")}
                >
                  <MonolithIcon name="back" />
                  <span>节奏设置</span>
                </button>
              </header>

              <div className="dw-pw-settings-body">
                <div className="dw-pw-preset-seg" role="tablist" aria-label="节奏预设">
                  {RHYTHM_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      role="tab"
                      aria-selected={activePreset?.id === preset.id}
                      className={`dw-pw-preset-tab${activePreset?.id === preset.id ? " is-active" : ""}`}
                      onClick={() =>
                        savePomoSettings({
                          focusMinutes: preset.focusMinutes,
                          shortBreakMinutes: preset.shortBreakMinutes,
                          longBreakMinutes: preset.longBreakMinutes,
                          roundsPerCycle: preset.roundsPerCycle,
                        })
                      }
                    >
                      {preset.name}
                      <span className="dw-pw-tabular">
                        {preset.focusMinutes}/{preset.shortBreakMinutes}
                      </span>
                    </button>
                  ))}
                </div>

                <div className="dw-pw-group-card">
                  {SETTING_STEPPER_ROWS.map(({ key, label, min, max, step, unit }) => {
                    const value = pomo.settings[key];
                    return (
                      <div key={key} className="dw-pw-group-row">
                        <span className="dw-pw-row-label">{label}</span>
                        <div className="dw-pw-stepper-inline">
                          <button
                            type="button"
                            className="dw-pw-step-ghost"
                            disabled={value <= min}
                            aria-label={`减少${label}`}
                            onClick={() => savePomoSettings({ [key]: Math.max(min, value - step) })}
                          >
                            −
                          </button>
                          <span className="dw-pw-step-readout dw-pw-tabular">
                            {value}
                            <small>{unit}</small>
                          </span>
                          <button
                            type="button"
                            className="dw-pw-step-ghost"
                            disabled={value >= max}
                            aria-label={`增加${label}`}
                            onClick={() => savePomoSettings({ [key]: Math.min(max, value + step) })}
                          >
                            +
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="dw-pw-group-card">
                  <div className="dw-pw-group-row is-control">
                    <span className="dw-pw-row-label">浮窗外观</span>
                    <div className="dw-pw-theme-seg" role="radiogroup" aria-label="番茄浮窗外观">
                      {POMODORO_THEME_OPTIONS.map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          role="radio"
                          aria-checked={pomodoroTheme === opt.value}
                          className={`dw-pw-theme-opt${pomodoroTheme === opt.value ? " is-active" : ""}`}
                          onClick={() => savePomoSettings({ theme: opt.value })}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="dw-pw-group-row is-control">
                    <span className="dw-pw-row-label">窗口始终置顶</span>
                    <button
                      type="button"
                      role="switch"
                      aria-label="窗口始终置顶"
                      aria-checked={pomo.settings.alwaysOnTop}
                      className={`sw-track${pomo.settings.alwaysOnTop ? " on" : ""}`}
                      onClick={() => savePomoSettings({ alwaysOnTop: !pomo.settings.alwaysOnTop })}
                    >
                      <span className="sw-thumb" />
                    </button>
                  </div>
                  <div className="dw-pw-group-row is-control">
                    <span className="dw-pw-row-label">专注后自动休息</span>
                    <button
                      type="button"
                      role="switch"
                      aria-label="专注后自动休息"
                      aria-checked={pomo.settings.autoStartBreak}
                      className={`sw-track${pomo.settings.autoStartBreak ? " on" : ""}`}
                      onClick={() => savePomoSettings({ autoStartBreak: !pomo.settings.autoStartBreak })}
                    >
                      <span className="sw-thumb" />
                    </button>
                  </div>

                  <div className="dw-pw-group-row is-control">
                    <span className="dw-pw-row-label">
                      <span>结束提示音</span>
                      <button
                        type="button"
                        className="dw-pw-chime-link"
                        onClick={() =>
                          void playPomodoroChime(true).catch((err) => showToast(`播放失败：${String(err)}`, true))
                        }
                      >
                        试听
                      </button>
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-label="结束提示音"
                      aria-checked={pomo.settings.soundEnabled}
                      className={`sw-track${pomo.settings.soundEnabled ? " on" : ""}`}
                      onClick={() => savePomoSettings({ soundEnabled: !pomo.settings.soundEnabled })}
                    >
                      <span className="sw-thumb" />
                    </button>
                  </div>
                </div>

                <div className="dw-pw-settings-foot">
                  <span>{dragHint}</span>
                  <button
                    type="button"
                    className="dw-pw-hide-link"
                    onClick={() => void handleCloseWindow()}
                  >
                    隐藏浮窗
                  </button>
                </div>
              </div>
            </>
          ) : (
            <>
              <header className="dw-pw-head" onPointerDown={handleDragPointerDown}>
                <button
                  type="button"
                  className="dw-pw-mode"
                  aria-label="切换计时阶段"
                  aria-expanded={tools === "phase"}
                  disabled={!!completionAlert}
                  onClick={() => {
                    setInlineConfirm(null);
                    setView("timer");
                    setTools(tools === "phase" ? null : "phase");
                  }}
                >
                  <i className="dw-pw-live-dot" />
                  <span className={completionAlert ? "dw-pw-inflow-title" : undefined}>{statusText}</span>
                  {!completionAlert && <MonolithIcon name="chevronDown" />}
                </button>
                <span className="dw-pw-grip" title={dragHint} aria-hidden="true">
                  <svg width="18" height="10" viewBox="0 0 18 10" fill="currentColor">
                    {[3, 9, 15].map((x) => <g key={x}><circle cx={x} cy="2" r="1.25" /><circle cx={x} cy="8" r="1.25" /></g>)}
                  </svg>
                </span>
                <div className="dw-pw-head-actions" data-no-drag="true">
                  <button
                    type="button"
                    className={`dw-pw-icon-btn${pinned ? " is-active" : ""}`}
                    aria-label={pinLabel}
                    aria-pressed={pinned}
                    {...tip(pinLabel, { side: "bottom" })}
                    onClick={() => savePomoSettings(docked ? { keepDockedVisible: !pinned } : { alwaysOnTop: !pinned })}
                  >
                    <MonolithIcon name="pin" />
                  </button>
                  <button
                    type="button"
                    className="dw-pw-icon-btn"
                    aria-label="节奏设置"
                    {...tip("节奏设置", { side: "bottom" })}
                    onClick={() => {
                      setInlineConfirm(null);
                      setTools(null);
                      setView("settings");
                    }}
                  >
                    <MonolithIcon name="sliders" />
                  </button>
                  <button
                    type="button"
                    className="dw-pw-icon-btn"
                    aria-label={foldLabel}
                    {...tip(foldLabel, { side: "bottom" })}
                    onClick={() => void handleToggleMini(true)}
                  >
                    <MonolithIcon name="minimize" />
                  </button>
                </div>
              </header>

              {view === "tasks" ? (
                <div className="dw-pw-sheet">
                  {taskSlot}
                  <div className="dw-pw-search">
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => {
                        setSearchQuery(e.target.value);
                        setKbdIndex(-1);
                      }}
                      placeholder="搜索今日任务…"
                      aria-label="搜索今日任务"
                    />
                    {searchQuery && (
                      <button
                        type="button"
                        className="dw-pw-search-clear"
                        aria-label="清空搜索"
                        onClick={() => {
                          setSearchQuery("");
                          setKbdIndex(-1);
                        }}
                      >
                        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
                          <path d="M4.5 4.5 11.5 11.5M11.5 4.5 4.5 11.5" />
                        </svg>
                      </button>
                    )}
                  </div>

                  <div className="dw-pw-list win-scroll">
                    {filteredQueue.map((item, idx) => {
                      const isSel = item === boundEntry;
                      return (
                        <div
                          key={item.id}
                          className={`dw-pw-list-item${isSel ? " is-selected" : ""}${
                            idx === kbdIndex ? " is-kbd-focus" : ""
                          }${item.done ? " is-done" : ""}`}
                          onClick={() =>
                            void requestBindTask(
                              {
                                taskId: item.taskId,
                                subtaskId: item.subtaskId,
                                title: item.title,
                                meta: item.meta,
                              },
                              true,
                            )
                          }
                        >
                          <input
                            type="checkbox"
                            className="dw-checkbox"
                            checked={item.done}
                            aria-label={`完成 ${item.title}`}
                            onClick={(e) => e.stopPropagation()}
                            onChange={() => void handleToggleEntryDone(item)}
                          />
                          <div className="dw-pw-li-main">
                            <div className="dw-pw-li-title-row">
                              <span className="dw-pw-task-tag-dot" style={{ background: item.color }} />
                              <span className="dw-pw-li-title" title={item.title}>
                                {item.title}
                              </span>
                            </div>
                            <div className="dw-pw-li-meta">
                              {item.priority && (
                                <span className={`dw-pw-prio is-${item.priority.toLowerCase()}`}>
                                  {item.priority}
                                </span>
                              )}
                              <span className="dw-pw-tabular">{item.meta}</span>
                            </div>
                          </div>
                          {isSel && <span className="dw-pw-li-current">{running ? "专注中" : "当前"}</span>}
                        </div>
                      );
                    })}
                    {filteredQueue.length === 0 && (
                      <div className="dw-pw-list-empty">
                        {searchQuery.trim()
                          ? `未找到匹配「${searchQuery.trim()}」的今日任务`
                          : "今天还没有待办，可直接开始自由专注"}
                      </div>
                    )}
                  </div>

                  {confirmRow ?? (
                    <div className="dw-pw-sheet-foot">
                      <span className="dw-pw-sheet-mini-timer">
                        <i className="dw-pw-live-dot" />
                        <strong className="dw-pw-tabular">{timerText(pomo.remainingSeconds)}</strong>
                        <span>{phaseLabel}</span>
                      </span>
                      <button
                        type="button"
                        className={`dw-pw-free-link${!pomo.boundTaskId ? " is-active" : ""}`}
                        onClick={() => void requestBindTask({ title: "自由专注" }, true)}
                      >
                        自由专注
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="dw-pw-body">
                  <div className="dw-pw-clock-block">
                    <div className="dw-pw-clock-row" onPointerDown={handleDragPointerDown}>
                      {!completionAlert && (idle ? [-5, 5] : [5, 10]).map((minutes, index) => (
                        <button
                          key={minutes}
                          type="button"
                          className={`dw-pw-chip dw-pw-flank-btn is-${index === 0 ? "left" : "right"}`}
                          aria-label={`${minutes < 0 ? "减少" : "增加"} ${Math.abs(minutes)} 分钟`}
                          onClick={() => idle ? adjustIdleMinutes(minutes) : void run(pomodoroAddMinutes(minutes, pomo.generation))}
                        >
                          {minutes < 0 ? "−" : "+"}{Math.abs(minutes)}
                        </button>
                      ))}
                      <div ref={liveClockRef} className="dw-pw-clock-num dw-pw-tabular" role="timer">
                        {completionAlert ? "00:00" : timerText(pomo.remainingSeconds)}
                      </div>
                    </div>
                    <div className="dw-pw-clock-sub">
                      {ending ? (
                        <span className="dw-pw-ending-pill" role="status">
                          <span className="dw-pw-ending-steps" aria-hidden="true">
                            {Array.from({ length: 10 }, (_, i) => (
                              <i key={i} className={i < pomo.remainingSeconds ? "is-left" : ""} />
                            ))}
                          </span>
                          {endingHint}
                        </span>
                      ) : breakStarted ? (
                        <span className="dw-pw-break-started" role="status">
                          已专注 {completion.minutes} 分钟 · {phaseLabel}已开始
                        </span>
                      ) : completionAlert ? (
                        waitingForBreak && alertTargetEntry ? (
                          <label className="dw-pw-inflow-task">
                            <input type="checkbox" className="dw-checkbox" checked={alertTargetEntry.done}
                              onChange={() => void handleToggleEntryDone(alertTargetEntry)} />
                            <span title={alertTargetEntry.title}>完成「{alertTargetEntry.title}」</span>
                          </label>
                        ) : waitingForBreak ? `已专注 ${completionAlert.minutes} 分钟，休息一下吧` : "准备好开始下一轮了吗？"
                      ) : (
                        <>
                          {taskSlot}
                          {running && <span className="dw-pw-eta">预计 {formatEta(pomo.remainingSeconds)} 结束</span>}
                        </>
                      )}
                    </div>
                  </div>

                  {tools === "phase" ? (
                    <div className="dw-pw-phase-tools">
                      <div className="dw-pw-phase-seg" role="group" aria-label="阶段切换">
                        {(["focus", "short", "long"] as const).map((key) => (
                          <button key={key} type="button" aria-pressed={pomo.phase === key}
                            className={`dw-pw-phase-tab${pomo.phase === key ? " is-active" : ""}`}
                            onClick={() => { setTools(null); requestPhaseSwitch(key); }}>
                            {phases[key]}
                          </button>
                        ))}
                      </div>
                      <button type="button" className="dw-pw-phase-tab" onClick={() => { setTools(null); requestReset(); }}>
                        <MonolithIcon name="reset" />重置
                      </button>
                    </div>
                  ) : tools === "duration" && idle ? (
                    <div className="dw-pw-scale-wrap">
                      <div
                        ref={rulerRef}
                        className="dw-pw-ruler is-interactive"
                        role="slider"
                        tabIndex={0}
                        aria-label="调节时长（分钟）"
                        aria-valuemin={bounds.min}
                        aria-valuemax={bounds.max}
                        aria-valuenow={curMins}
                        title="拖动或滚轮调节时长"
                        onPointerDown={handleRulerPointerDown}
                        onKeyDown={(e) => {
                          if (e.key === "ArrowRight" || e.key === "ArrowUp") adjustIdleMinutes(1);
                          if (e.key === "ArrowLeft" || e.key === "ArrowDown") adjustIdleMinutes(-1);
                        }}
                      >
                        <div ref={rulerFillRef} className="dw-pw-ruler-fill" style={{ width: `${idleRulerPct}%` }} />
                        <div ref={rulerNeedleRef} className="dw-pw-ruler-needle"
                          style={{ left: `${Math.min(98.5, Math.max(1.5, idleRulerPct))}%` }} />
                        {RULER_TICKS.map((idx) => (
                          <i key={idx} className={`dw-pw-tick${idx % 6 === 0 ? " is-major" : ""}`} />
                        ))}
                      </div>
                      <div ref={chipRowRef} className="dw-pw-preset-pills">
                        {quickOptions.map((m) => (
                          <button key={m} type="button" data-quick-min={m}
                            className={`dw-pw-chip dw-pw-tabular${curMins === m ? " is-selected" : ""}`}
                            onClick={() => savePomoSettings({ [curPhaseKey]: m })}>
                            {m} 分
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : confirmRow ?? cycle}

                  {completionAlert ? (
                    <div className="dw-pw-footer dw-pw-inflow-card" role="status">
                      <button type="button" className="dw-pw-inflow-btn"
                        onClick={waitingForBreak ? requestSkip : () => setLastCompletion(null)}>
                        {waitingForBreak ? "跳过休息" : "稍后"}
                      </button>
                      <button type="button" className="dw-pw-inflow-btn is-primary" onClick={handleToggleRun}>
                        <MonolithIcon name="play" />
                        {waitingForBreak ? "开始休息" : "开始专注"}
                      </button>
                    </div>
                  ) : (
                    <div className="dw-pw-footer">
                      <button type="button" className={`dw-pw-main-cta${running ? " is-running" : ""}`}
                        title="快捷键：空格" onClick={handleToggleRun}>
                        <MonolithIcon name={running ? "pause" : "play"} />
                        {running ? "暂停" : idle ? `开始${phaseLabel}` : `继续${phaseLabel}`}
                      </button>
                      {idle && tools !== "phase" && !(waitingForBreak && pomo.ready) ? (
                        <button type="button" aria-expanded={tools === "duration"}
                          onClick={() => setTools(tools === "duration" ? null : "duration")}>
                          {tools === "duration" ? "完成调整" : "调整时长"}
                        </button>
                      ) : (
                        <button type="button" onClick={() => { setTools(null); requestSkip(); }}>
                          {pomo.phase === "focus" ? "跳过本轮" : "跳过休息"}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          {toast && (
            <div className={`dw-pw-toast${toast.isError ? " is-error" : ""}`} role="status">
              {toast.text}
            </div>
          )}
        </div>
      </div>
      <TooltipHost />
    </div>
  );
}
