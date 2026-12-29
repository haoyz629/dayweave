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
  onPomodoroNativeHover,
  onPomodoroWindowState,
  onWorkspaceUpdated,
  playPomodoroChime,
  pomodoroAddMinutes,
  pomodoroBindTask,
  pomodoroEnterFlow,
  pomodoroFinishFlow,
  pomodoroHoldGrace,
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
import { isMacOS } from "../utils/platform";
import type {
  AppSettings,
  FloatingTheme,
  PomodoroAfterFocus,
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
  applyDocumentThemeStyle,
  normalizeFloatingTheme,
  readThemeBootCache,
  readThemeStyleBootCache,
  resolveFloatingTheme,
  resolveThemeMode,
  THEME_BOOT_STORAGE_KEY,
  useSystemPrefersDark,
} from "../utils/theme";
import { DockDragGrip } from "./DockDragGrip";
import {
  ENDING_WARNING_SECONDS,
  flowTimerText,
  isTimerEnding,
  phases,
  timerText,
  usePomodoro,
} from "./FloatingPomodoro";
import { TooltipHost, tip } from "./TooltipHost";

type InstrumentView = "timer" | "tasks" | "settings";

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
  dockSlim: false,
  alwaysOnTop: true,
  avoidSidebar: true,
  dodging: false,
};

interface PomodoroFinGeometry {
  w: number;
  h: number;
  organicFill: string;
  organicEdge: string;
  organicRim: string;
  chamferFill: string;
  chamferEdge: string;
}

function buildPomodoroFinGeometry(edge: "left" | "right" | "top" | "bottom"): PomodoroFinGeometry {
  if (edge === "top") {
    return {
      w: 108,
      h: 10,
      organicFill: "M 0,0 C 5.5,0 8,8 15,8 L 93,8 C 100,8 102.5,0 108,0 Z",
      organicEdge: "M 0.5,0 C 5.8,0 8.2,8 15,8 L 93,8 C 99.8,8 102.2,0 107.5,0",
      organicRim: "M 15.5,7 L 92.5,7",
      chamferFill: "M 0,0 L 8,8 L 100,8 L 108,0 Z",
      chamferEdge: "M 0.6,0 L 8,8 L 100,8 L 107.4,0",
    };
  }
  if (edge === "bottom") {
    return {
      w: 108,
      h: 10,
      organicFill: "M 0,10 C 5.5,10 8,2 15,2 L 93,2 C 100,2 102.5,10 108,10 Z",
      organicEdge: "M 0.5,10 C 5.8,10 8.2,2 15,2 L 93,2 C 99.8,2 102.2,10 107.5,10",
      organicRim: "M 15.5,3 L 92.5,3",
      chamferFill: "M 0,10 L 8,2 L 100,2 L 108,10 Z",
      chamferEdge: "M 0.6,10 L 8,2 L 100,2 L 107.4,10",
    };
  }
  const h = 84;
  const s = 14;
  const c1 = 5.5;
  const c2 = 7.5;
  const ch = 7;
  if (edge === "left") {
    return {
      w: 10,
      h,
      organicFill: `M 0,0 C 0,${c1} 8,${c2} 8,${s} L 8,${h - s} C 8,${h - c2} 0,${h - c1} 0,${h} Z`,
      organicEdge: `M 0,0.5 C 0,${c1 + 0.2} 8,${c2 + 0.3} 8,${s} L 8,${h - s} C 8,${h - c2 - 0.3} 0,${h - c1 - 0.2} 0,${h - 0.5}`,
      organicRim: `M 7,${s + 0.5} L 7,${h - s - 0.5}`,
      chamferFill: `M 0,0 L 8,${ch} L 8,${h - ch} L 0,${h} Z`,
      chamferEdge: `M 0,0.6 L 8,${ch} L 8,${h - ch} L 0,${h - 0.6}`,
    };
  }
  return {
    w: 10,
    h,
    organicFill: `M 10,0 C 10,${c1} 2,${c2} 2,${s} L 2,${h - s} C 2,${h - c2} 10,${h - c1} 10,${h} Z`,
    organicEdge: `M 10,0.5 C 10,${c1 + 0.2} 2,${c2 + 0.3} 2,${s} L 2,${h - s} C 2,${h - c2 - 0.3} 10,${h - c1 - 0.2} 10,${h - 0.5}`,
    organicRim: `M 3,${s + 0.5} L 3,${h - s - 0.5}`,
    chamferFill: `M 10,0 L 2,${ch} L 2,${h - ch} L 10,${h} Z`,
    chamferEdge: `M 10,0.6 L 2,${ch} L 2,${h - ch} L 10,${h - 0.6}`,
  };
}

const WINDOW_OUTER_PAD = 24;
const MINI_MIN_CARD_WIDTH = 236;
const MINI_MAX_CARD_WIDTH = 360;
const MINI_CUSTOM_MIN_CARD_WIDTH = 216;
const MINI_CUSTOM_MAX_CARD_WIDTH = 560;
const MINI_MIN_CARD_HEIGHT = 54;
const MINI_DEFAULT_CARD_HEIGHT = 62;
const MINI_MAX_CARD_HEIGHT = 112;
const MINI_RESIZE_EDGES: readonly PomodoroMiniResizeEdge[] = ["n", "s", "e", "w", "nw", "ne", "sw", "se"];
const FLOW_AUTO_COLLAPSE_MS = 2000;

function minCardWidthForHeight(cardH: number): number {
  const clampedH = Math.min(MINI_MAX_CARD_HEIGHT, Math.max(MINI_MIN_CARD_HEIGHT, cardH));
  return Math.max(MINI_CUSTOM_MIN_CARD_WIDTH, Math.round(224 * (clampedH / MINI_DEFAULT_CARD_HEIGHT)));
}

const POMODORO_THEME_BOOT_KEY = "dayweave.pomodoro_theme_boot";
const POMODORO_THEME_OPTIONS: readonly { value: FloatingTheme; label: string }[] = [
  { value: "follow_main", label: "跟随" },
  { value: "light", label: "浅色" },
  { value: "dark", label: "暗色" },
];

const AFTER_FOCUS_OPTIONS: readonly { value: PomodoroAfterFocus; label: string }[] = [
  { value: "flow", label: "进心流" },
  { value: "break", label: "自动休" },
  { value: "manual", label: "等手动" },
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

function resolveAfterFocus(settings?: PomodoroSettings): PomodoroAfterFocus {
  if (!settings) return "flow";
  return settings.afterFocus ?? (settings.autoStartBreak ? "break" : "manual");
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
    subtasks: task.subtasks.map((s) => ({
      id: s.id,
      text: s.text,
      done: s.done,
      autoCompletedByParent: Boolean(s.autoCompletedByParent),
    })),
    changedSubtaskDoneIds: [],
  };
}

function InstrumentIcon({
  name,
}: {
  name:
    | "play"
    | "pause"
    | "stop"
    | "reset"
    | "skip"
    | "pin"
    | "sliders"
    | "minimize"
    | "expand"
    | "back"
    | "chevronDown"
    | "swap"
    | "check"
    | "close";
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
          <rect x="6" y="4.5" width="4.4" height="15" rx="1.4" />
          <rect x="13.6" y="4.5" width="4.4" height="15" rx="1.4" />
        </svg>
      );
    case "stop":
      return (
        <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <rect x="5" y="5" width="14" height="14" rx="2" />
        </svg>
      );
    case "reset":
      return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.95" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
          <path d="M3 3v5h5" />
        </svg>
      );
    case "skip":
      return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.95" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M5 5l10 7-10 7V5Z" />
          <path d="M19 5v14" />
        </svg>
      );
    case "pin":
      return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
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
    case "swap":
      return (
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M7 16V4m0 0L3.5 7.5M7 4l3.5 3.5" />
          <path d="M17 8v12m0 0 3.5-3.5M17 20l-3.5-3.5" />
        </svg>
      );
    case "check":
      return (
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M5 12.5l4.5 4.5L19 7.5" />
        </svg>
      );
    case "close":
      return (
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" aria-hidden="true">
          <path d="M4.5 4.5 11.5 11.5M11.5 4.5 4.5 11.5" />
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
  const [workspaceError, setWorkspaceError] = useState(false);

  const [view, setView] = useState<InstrumentView>("timer");
  const [hovered, setHovered] = useState(false);
  const [dragging, setDragging] = useState(false);
  const suppressHoverRef = useRef(false);
  const suppressHoverUntilRef = useRef(0);
  const docked = Boolean(winState.dockedEdge);
  const collapsed = docked && Boolean(winState.dockCollapsed);
  const [searchQuery, setSearchQuery] = useState("");
  const [kbdIndex, setKbdIndex] = useState(-1);
  const [lastCompletion, setLastCompletion] = useState<PomodoroCompleted | null>(null);
  const [inlineConfirm, setInlineConfirm] = useState<InlineConfirmState | null>(null);
  const [pendingSwitchId, setPendingSwitchId] = useState<string | null>(null);
  const [justSwitchedTask, setJustSwitchedTask] = useState(false);
  const switchedTimerRef = useRef<number | null>(null);
  const [toast, setToast] = useState<{ text: string; isError?: boolean } | null>(null);
  const [miniResizingEdge, setMiniResizingEdge] = useState<PomodoroMiniResizeEdge | null>(null);
  const [miniLiveCardSize, setMiniLiveCardSize] = useState<{ w: number; h: number } | null>(null);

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
  const scrubbingRef = useRef(false);
  const [scrubPreview, setScrubPreview] = useState<{ phase: PomodoroPhase; minutes: number } | null>(null);

  const dragActiveRef = useRef(false);
  const dragMovedRef = useRef(false);
  const dragStartRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const savesRef = useRef(Promise.resolve());
  const prevStatusRef = useRef<string | undefined>(undefined);
  const [flowPendingCollapse, setFlowPendingCollapse] = useState(false);
  const [startHoldActive, setStartHoldActive] = useState(false);
  const startHoldTimerRef = useRef<number | null>(null);
  const dockHoverTimerRef = useRef<number | null>(null);

  const showToast = useCallback((text: string, isError = false) => {
    setToast({ text, isError });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2200);
  }, []);

  const { state: pomo, run } = usePomodoro(showToast);
  const completion = lastCompletion && lastCompletion.nextPhaseId === pomo?.phaseId ? lastCompletion : null;
  const completionAlert = pomo?.ready && pomo.status === "idle" ? completion : null;
  const breakStarted =
    pomo?.status === "running" &&
    pomo.phase !== "focus" &&
    completion?.completedPhase === "focus" &&
    pomo.totalSeconds - pomo.remainingSeconds < 5;
  const isGrace = pomo?.status === "grace";
  const isFlow = pomo?.status === "flow";

  const latestPomoSettingsRef = useRef<PomodoroSettings | undefined>(pomo?.settings);
  useEffect(() => {
    latestPomoSettingsRef.current = pomo?.settings;
  }, [pomo?.settings]);

  const clearConfirm = useCallback(() => {
    setInlineConfirm(null);
    setPendingSwitchId(null);
  }, []);

  const flashTaskSwitched = useCallback(() => {
    setJustSwitchedTask(true);
    if (switchedTimerRef.current) window.clearTimeout(switchedTimerRef.current);
    switchedTimerRef.current = window.setTimeout(() => setJustSwitchedTask(false), 1600);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      if (switchedTimerRef.current) window.clearTimeout(switchedTimerRef.current);
      if (startHoldTimerRef.current) window.clearTimeout(startHoldTimerRef.current);
      if (dockHoverTimerRef.current !== null) window.clearTimeout(dockHoverTimerRef.current);
    };
  }, []);

  useEffect(() => {
    clearConfirm();
    setScrubPreview(null);
  }, [pomo?.phaseId, clearConfirm]);

  useEffect(() => {
    if (pomo?.status !== "idle") {
      setScrubPreview(null);
    }
  }, [pomo?.status]);

  // Track automatic transition into Flow to trigger 2-second auto-collapse ONLY when edge-docked
  useEffect(() => {
    const prev = prevStatusRef.current;
    const cur = pomo?.status;
    prevStatusRef.current = cur;
    if (docked && cur === "flow" && prev && prev !== "flow") {
      setFlowPendingCollapse(true);
    } else if (!docked || cur !== "flow") {
      setFlowPendingCollapse(false);
    }
  }, [pomo?.status, docked]);

  // Hold the 3-second Grace countdown while the user hovers over the card
  useEffect(() => {
    if (!isDesktopRuntime() || !isGrace) return;
    void pomodoroHoldGrace(hovered).catch(() => {});
  }, [isGrace, hovered]);

  const [cachedPomoTheme] = useState<FloatingTheme>(() => readPomodoroThemeBootCache());
  const mainResolvedTheme: ResolvedTheme = liveMainTheme ?? resolveThemeMode(settings.themeMode, systemDark);
  const pomodoroTheme: FloatingTheme = normalizeFloatingTheme(pomo?.settings.theme ?? cachedPomoTheme);
  const effectiveTheme: ResolvedTheme = resolveFloatingTheme(pomodoroTheme, mainResolvedTheme);

  useEffect(() => {
    if (pomo?.settings.theme) {
      writePomodoroThemeBootCache(normalizeFloatingTheme(pomo.settings.theme));
    }
  }, [pomo?.settings.theme]);

  const [settingsLoaded, setSettingsLoaded] = useState(false);

  useLayoutEffect(() => {
    applyDocumentTheme(effectiveTheme);
  }, [effectiveTheme]);

  useLayoutEffect(() => {
    applyDocumentThemeStyle(settingsLoaded ? settings.themeStyle : readThemeStyleBootCache());
  }, [settingsLoaded, settings.themeStyle]);

  useEffect(() => {
    const onStorage = (ev: StorageEvent) => {
      if (ev.key === THEME_BOOT_STORAGE_KEY) {
        applyDocumentThemeStyle(readThemeStyleBootCache());
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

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
      setSettingsLoaded(true);
      setOccurrences(occs);
      setWorkspaceError(false);
    } catch {
      setWorkspaceError(true);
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
        setWinState((prev) => {
          if (prev.dodging !== s.dodging || prev.dockedEdge !== s.dockedEdge) {
            suppressHoverRef.current = false;
          }
          return s;
        });
        if (s.mini || s.dockCollapsed || !s.visible) {
          setView("timer");
          setInlineConfirm(null);
        }
      }
    });
    const unlistenNativeHover = isMacOS()
      ? onPomodoroNativeHover((nativeHovered) => {
          if (disposed || dragActiveRef.current) return;
          if (nativeHovered) {
            if (performance.now() < suppressHoverUntilRef.current) return;
            suppressHoverRef.current = false;
            setHovered(true);
          } else {
            suppressHoverRef.current = false;
            setHovered(false);
          }
        })
      : null;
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
      void unlistenNativeHover?.then((u) => u());
      void unlistenTheme.then((u) => u());
      void unlistenWorkspace.then((u) => u());
      void unlistenCompleted.then((u) => u());
    };
  }, [refreshWorkspace]);

  useEffect(() => {
    if (completionAlert || isGrace || (docked && breakStarted)) {
      setView("timer");
    }
  }, [completionAlert, isGrace, docked, breakStarted]);

  const changeDock = useCallback(
    async (fold: boolean) => {
      if (!isDesktopRuntime() || dragActiveRef.current) return;
      try {
        setWinState(await setPomodoroDockCollapsed(fold));
      } catch (error) {
        showToast(String(error), true);
      }
    },
    [showToast],
  );

  const savePomoSettings = useCallback(
    (patch: Partial<PomodoroSettings>) => {
      savesRef.current = savesRef.current.then(async () => {
        const cur = latestPomoSettingsRef.current;
        if (!cur) return;
        const next: PomodoroSettings = { ...cur, ...patch };
        if (patch.afterFocus !== undefined) {
          next.autoStartBreak = patch.afterFocus === "break";
        }
        if (await run(updatePomodoroSettings(next))) {
          latestPomoSettingsRef.current = next;
        }
      });
    },
    [run],
  );

  const handleToggleMini = useCallback(
    async (nextMini: boolean) => {
      setView("timer");
      clearConfirm();
      setFlowPendingCollapse(false);
      if (docked) {
        if (nextMini) {
          setLastCompletion(null);
          setStartHoldActive(false);
          if (startHoldTimerRef.current) {
            window.clearTimeout(startHoldTimerRef.current);
            startHoldTimerRef.current = null;
          }
          setHovered(false);
          suppressHoverUntilRef.current = performance.now() + 220;
        }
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
    },
    [docked, changeDock, clearConfirm, pomo?.settings.keepDockedVisible, savePomoSettings],
  );

  // Auto-collapse 2s after entering Flow ONLY when edge-docked and not pinned open;
  // free-floating (non-docked) mode never auto-collapses into a mini capsule.
  useEffect(() => {
    if (!flowPendingCollapse) return;
    if (!docked || winState.mini || collapsed || pomo?.settings.keepDockedVisible) {
      setFlowPendingCollapse(false);
      return;
    }
    if (!isFlow || !winState.visible || dragging || hovered || view !== "timer" || inlineConfirm) {
      return;
    }
    const id = window.setTimeout(() => {
      setFlowPendingCollapse(false);
      void handleToggleMini(true);
    }, FLOW_AUTO_COLLAPSE_MS);
    return () => window.clearTimeout(id);
  }, [
    flowPendingCollapse,
    isFlow,
    winState.visible,
    winState.mini,
    dragging,
    hovered,
    view,
    inlineConfirm,
    collapsed,
    docked,
    pomo?.settings.keepDockedVisible,
    handleToggleMini,
  ]);

  const holdOpen =
    view !== "timer" ||
    !!inlineConfirm ||
    !!completionAlert ||
    isGrace ||
    breakStarted ||
    startHoldActive ||
    !!pomo?.settings.keepDockedVisible;
  const connected = !!pomo;
  useEffect(() => {
    if (!docked || !winState.visible || !connected || dragging) return;
    if (collapsed ? !hovered || suppressHoverRef.current : hovered || holdOpen) return;
    const id = window.setTimeout(() => {
      dockHoverTimerRef.current = null;
      if (dragActiveRef.current) return;
      void changeDock(!collapsed);
    }, collapsed ? 180 : 420);
    dockHoverTimerRef.current = id;
    return () => {
      window.clearTimeout(id);
      if (dockHoverTimerRef.current === id) dockHoverTimerRef.current = null;
    };
  }, [docked, winState.visible, connected, dragging, collapsed, hovered, holdOpen, changeDock]);

  const clearHover = useCallback(() => {
    suppressHoverRef.current = false;
    setHovered(false);
  }, []);

  useEffect(() => {
    const docEl = document.documentElement;
    docEl.addEventListener("pointerleave", clearHover);
    return () => docEl.removeEventListener("pointerleave", clearHover);
  }, [clearHover]);

  const dockEvents = {
    onPointerEnter: () => {
      suppressHoverRef.current = false;
      setHovered(true);
    },
    onPointerMove: () => {
      suppressHoverRef.current = false;
      setHovered(true);
    },
    onPointerLeave: clearHover,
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
  }, [winState.mini, collapsed, view, completionAlert, isGrace, isFlow, inlineConfirm, pomo?.status]);

  // Native smooth dragging
  const handleDragPointerDown = useCallback((e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0 || dragActiveRef.current) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("button:not([data-drag-handle='true']), input, label, select, textarea, [data-no-drag='true']")) return;
    e.preventDefault();
    if (dockHoverTimerRef.current !== null) {
      window.clearTimeout(dockHoverTimerRef.current);
      dockHoverTimerRef.current = null;
    }
    const handle = e.currentTarget;
    const pointerId = e.pointerId;
    try {
      handle.setPointerCapture(pointerId);
    } catch {
      // ignore capture error
    }
    dragActiveRef.current = true;
    setDragging(true);
    dragMovedRef.current = false;
    dragStartRef.current = { x: e.screenX, y: e.screenY };
    if (isDesktopRuntime()) void beginPomodoroDrag().catch(() => {});

    let rafId: number | null = null;
    let pendingUpdate = false;
    const scheduleUpdate = () => {
      if (pendingUpdate || !isDesktopRuntime()) return;
      pendingUpdate = true;
      rafId = window.requestAnimationFrame(() => {
        pendingUpdate = false;
        if (!dragActiveRef.current) return;
        void updatePomodoroDrag().catch(() => {});
      });
    };

    const mac = isMacOS();
    const onMove = (ev: PointerEvent) => {
      if (!dragActiveRef.current) return;
      if (Math.hypot(ev.screenX - dragStartRef.current.x, ev.screenY - dragStartRef.current.y) > 3) {
        dragMovedRef.current = true;
      }
      if (dragMovedRef.current) scheduleUpdate();
    };
    const onUp = () => {
      if (!dragActiveRef.current) return;
      dragActiveRef.current = false;
      setDragging(false);
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (dragMovedRef.current) {
        suppressHoverRef.current = true;
        suppressHoverUntilRef.current = performance.now() + 180;
      }
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      if (!mac) handle.removeEventListener("lostpointercapture", onUp);
      window.removeEventListener("blur", onUp);
      try {
        if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
      } catch {
        // ignore
      }
      if (isDesktopRuntime()) void endPomodoroDrag().catch(() => {});
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    if (!mac) handle.addEventListener("lostpointercapture", onUp);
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

  const requestBindTask = useCallback(
    async (binding: PomodoroBinding, closeSheetOnDone = true, entryId?: string) => {
      if (!pomo) return false;
      const sameTarget =
        (binding.taskId ?? null) === pomo.boundTaskId &&
        (binding.subtaskId ?? null) === pomo.boundSubtaskId;
      if (sameTarget) {
        clearConfirm();
        if (closeSheetOnDone) {
          setView("timer");
          setKbdIndex(-1);
        }
        return true;
      }
      if (pomo.status !== "idle" && pomo.phase === "focus") {
        const expectedGeneration = pomo.generation;
        const targetLabel = binding.title ?? "自由专注";
        setPendingSwitchId(entryId ?? (binding.taskId ? `${binding.taskId}:${binding.subtaskId ?? ""}` : "__free__"));
        setInlineConfirm({
          text: `改绑到「${targetLabel}」继续？`,
          confirmLabel: "确认切换",
          action: async () => {
            setPendingSwitchId(null);
            if (await run(pomodoroBindTask({ ...binding, replace: true, expectedGeneration }))) {
              flashTaskSwitched();
              if (closeSheetOnDone) {
                setView("timer");
                setKbdIndex(-1);
              }
            }
          },
        });
        return false;
      }
      clearConfirm();
      const ok = await run(pomodoroBindTask({ ...binding, expectedGeneration: pomo.generation }));
      if (ok) {
        flashTaskSwitched();
        if (closeSheetOnDone) {
          setView("timer");
          setKbdIndex(-1);
        }
      }
      return ok;
    },
    [pomo, run, clearConfirm, flashTaskSwitched],
  );

  const requestPhaseSwitch = useCallback(
    (target: PomodoroPhase) => {
      if (!pomo) return;
      if (target === pomo.phase && pomo.status !== "flow" && pomo.status !== "grace") {
        setInlineConfirm(null);
        return;
      }
      setLastCompletion(null);
      const expectedGeneration = pomo.generation;
      if (pomo.status === "flow" || pomo.status === "grace") {
        setInlineConfirm(null);
        void run(pomodoroFinishFlow(target !== "focus", expectedGeneration)).then(async (ok) => {
          if (ok && target !== "focus" && target !== (pomo.todayCompletedCount % pomo.settings.roundsPerCycle === 0 ? "long" : "short")) {
            await run(pomodoroReset(target));
          }
        });
        return;
      }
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
    if (docked && !collapsed && pomo.status !== "running") {
      // Starting focus removes the idle ruler and shrinks card height under the cursor;
      // hold the docked card open briefly so the user sees the active timer before it retracts.
      setStartHoldActive(true);
      if (startHoldTimerRef.current) window.clearTimeout(startHoldTimerRef.current);
      startHoldTimerRef.current = window.setTimeout(() => {
        startHoldTimerRef.current = null;
        setStartHoldActive(false);
      }, 1600);
    }
    setInlineConfirm(null);
    setLastCompletion(null);
    void run(pomodoroToggle({ expectedPhaseId: pomo.phaseId }));
  }, [pomo, run, docked, collapsed]);

  const handleFinishFlow = useCallback(
    (startBreak: boolean) => {
      if (!pomo) return;
      setInlineConfirm(null);
      setLastCompletion(null);
      setFlowPendingCollapse(false);
      void run(pomodoroFinishFlow(startBreak, pomo.generation));
    },
    [pomo, run],
  );

  const handleEnterFlowNow = useCallback(() => {
    if (!pomo) return;
    setInlineConfirm(null);
    void run(pomodoroEnterFlow(pomo.generation));
  }, [pomo, run]);

  const handleCloseWindow = useCallback(async () => {
    if (isDesktopRuntime()) {
      await closePomodoroWindow().catch(() => {});
    }
  }, []);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const activeTag = document.activeElement?.tagName;
      const inInput = activeTag === "INPUT" || activeTag === "TEXTAREA";

      if (e.key === "Escape") {
        if (inlineConfirm) {
          e.preventDefault();
          clearConfirm();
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
            picked.id,
          );
        }
        return;
      }

      if (e.key === " " && !inInput && view === "timer" && !inlineConfirm && !winState.mini && !collapsed) {
        if ((completionAlert || isGrace || isFlow) && activeTag === "BUTTON") return;
        e.preventDefault();
        if (!e.repeat) {
          if (isFlow || isGrace) handleFinishFlow(true);
          else handleToggleRun();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [
    collapsed,
    inlineConfirm,
    clearConfirm,
    completionAlert,
    isGrace,
    isFlow,
    view,
    winState.mini,
    filteredQueue,
    kbdIndex,
    requestBindTask,
    handleToggleRun,
    handleFinishFlow,
  ]);

  // Idle mouse wheel fine-tuning on precision vernier ruler (1m per tick, Shift = 5m)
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
  }, [pomo, winState.mini, view, completionAlert, savePomoSettings]);

  // Keep vernier needle and fill locked to the exact same centerX via GPU transform (zero gap/overshoot)
  const updateVernierVisual = useCallback((ratio: number) => {
    const ruler = rulerRef.current;
    const needle = rulerNeedleRef.current;
    const fill = rulerFillRef.current;
    if (!ruler || !needle) return;
    const clamped = Math.min(1, Math.max(0, ratio));
    const width = Math.max(1, ruler.clientWidth);
    const pad = 12;
    const usable = Math.max(1, width - pad * 2);
    const centerX = pad + clamped * usable;
    needle.style.transform = `translateX(${(centerX - 1.5).toFixed(1)}px)`;
    if (fill) {
      fill.style.transform = `scaleX(${Math.min(1, Math.max(0, centerX / width)).toFixed(4)})`;
    }
  }, []);

  // 60fps direct-DOM continuous needle/fill scrubbing; text & chip state stays React-owned
  // so mutating DOM text nodes can never desync React's fiber tree on unmount.
  const handleRulerPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 || !pomo || pomo.status !== "idle") return;
      const ruler = rulerRef.current;
      if (!ruler) return;
      e.preventDefault();
      const lockedRect = ruler.getBoundingClientRect();
      const innerLeft = lockedRect.left + ruler.clientLeft;
      const innerWidth = Math.max(1, ruler.clientWidth);
      const phase = pomo.phase;
      const bounds = phaseBounds(phase);
      const key = phaseDurationKey(phase);
      let latestMinutes = latestPomoSettingsRef.current?.[key] ?? pomo.settings[key];
      let lastCommittedPreview = latestMinutes;
      let finished = false;

      scrubbingRef.current = true;
      ruler.classList.add("is-scrubbing");
      try {
        ruler.setPointerCapture(e.pointerId);
      } catch {
        // ignore synthetic events
      }

      const updateVisual = (clientX: number) => {
        const pad = 12;
        const usable = Math.max(1, innerWidth - pad * 2);
        const ratio = Math.min(1, Math.max(0, (clientX - (innerLeft + pad)) / usable));
        const mins = Math.min(bounds.max, Math.max(bounds.min, Math.round(bounds.min + ratio * (bounds.max - bounds.min))));
        latestMinutes = mins;
        const centerX = pad + ratio * usable;

        if (rulerFillRef.current) {
          rulerFillRef.current.style.transform = `scaleX(${Math.min(1, Math.max(0, centerX / innerWidth)).toFixed(4)})`;
        }
        if (rulerNeedleRef.current) {
          rulerNeedleRef.current.style.transform = `translateX(${(centerX - 1.5).toFixed(1)}px)`;
        }
        if (mins !== lastCommittedPreview) {
          lastCommittedPreview = mins;
          setScrubPreview({ phase, minutes: mins });
        }
      };

      updateVisual(e.clientX);

      const onMove = (ev: PointerEvent) => updateVisual(ev.clientX);
      const onFinish = () => {
        if (finished) return;
        finished = true;
        scrubbingRef.current = false;
        ruler.classList.remove("is-scrubbing");
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onFinish);
        window.removeEventListener("pointercancel", onFinish);
        window.removeEventListener("blur", onFinish);
        try {
          if (ruler.hasPointerCapture(e.pointerId)) ruler.releasePointerCapture(e.pointerId);
        } catch {
          // ignore
        }
        const snappedRatio = (latestMinutes - bounds.min) / (bounds.max - bounds.min);
        updateVernierVisual(snappedRatio);
        if (latestMinutes !== (latestPomoSettingsRef.current?.[key] ?? pomo.settings[key])) {
          savePomoSettings({ [key]: latestMinutes });
          void savesRef.current.finally(() => {
            setScrubPreview((prev) =>
              prev && prev.phase === phase && prev.minutes === latestMinutes ? null : prev,
            );
          });
        } else {
          setScrubPreview(null);
        }
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onFinish);
      window.addEventListener("pointercancel", onFinish);
      window.addEventListener("blur", onFinish);
    },
    [pomo, savePomoSettings, updateVernierVisual],
  );

  const boundLabel = pomo?.boundTitle ?? "自由专注";
  const ending = isTimerEnding(pomo);

  // 8-edge / corner native capsule resize
  const handleMiniResizePointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>, edge: PomodoroMiniResizeEdge) => {
      if (e.button !== 0 || !winState.mini) return;
      e.preventDefault();
      e.stopPropagation();
      const pill = miniPillRef.current;
      if (!pill) return;

      const desktop = isDesktopRuntime();
      const startRect = pill.getBoundingClientRect();
      const startW = Math.round(startRect.width);
      const startH = Math.round(startRect.height);
      const startScreenX = e.screenX;
      const startScreenY = e.screenY;

      const handleEl = e.currentTarget;
      try {
        handleEl.setPointerCapture(e.pointerId);
      } catch {
        // ignore synthetic events
      }

      let active = true;
      let beginReady = false;
      let pendingUpdate = false;
      let rafId = 0;

      setMiniResizingEdge(edge);
      if (desktop) {
        void beginPomodoroMiniResize(edge)
          .then(() => {
            beginReady = true;
            if (active && pendingUpdate) {
              pendingUpdate = false;
              void updatePomodoroMiniResize().catch(() => {});
            }
          })
          .catch(() => {});
      }

      const applyBrowserFallbackSize = (screenX: number, screenY: number) => {
        const dx = screenX - startScreenX;
        const dy = screenY - startScreenY;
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
        if (!active) return;
        if (desktop) {
          if (!beginReady) {
            pendingUpdate = true;
            return;
          }
          if (!rafId) {
            rafId = window.requestAnimationFrame(() => {
              rafId = 0;
              if (active) void updatePomodoroMiniResize().catch(() => {});
            });
          }
          return;
        }
        applyBrowserFallbackSize(ev.screenX, ev.screenY);
      };

      const onEnd = () => {
        if (!active) return;
        active = false;
        if (rafId) {
          window.cancelAnimationFrame(rafId);
          rafId = 0;
        }
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onEnd);
        window.removeEventListener("pointercancel", onEnd);
        handleEl.removeEventListener("lostpointercapture", onEnd);
        window.removeEventListener("blur", onEnd);
        setMiniResizingEdge(null);
        if (desktop) {
          void endPomodoroMiniResize()
            .then((next) => {
              setWinState(next);
              setMiniLiveCardSize(null);
            })
            .catch(() => {});
        }
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onEnd);
      window.addEventListener("pointercancel", onEnd);
      handleEl.addEventListener("lostpointercapture", onEnd);
      window.addEventListener("blur", onEnd);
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

  // Keep --mini-scale synced 1:1 to live mini capsule height
  useLayoutEffect(() => {
    if (!winState.mini) return;
    const pill = miniPillRef.current;
    if (!pill) return;
    const syncScale = () => {
      const h = pill.offsetHeight || MINI_DEFAULT_CARD_HEIGHT;
      const scale = Math.min(1.72, Math.max(0.8, h / MINI_DEFAULT_CARD_HEIGHT));
      pill.style.setProperty("--mini-scale", scale.toFixed(3));
    };
    syncScale();
    const ro = new ResizeObserver(syncScale);
    ro.observe(pill);
    return () => ro.disconnect();
  }, [winState.mini, winState.miniHeight, miniLiveCardSize?.h]);

  // Sync dynamic native window width for mini capsule when in auto-fit mode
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
        const nonStackWidth = Math.max(96, pill.offsetWidth - stack.clientWidth);
        const contentWidth = Math.max(
          Math.ceil(timeRow.scrollWidth),
          Math.ceil(probe.getBoundingClientRect().width),
        );
        const desiredCardWidth = Math.min(
          MINI_MAX_CARD_WIDTH,
          Math.max(MINI_MIN_CARD_WIDTH, Math.ceil(nonStackWidth + contentWidth + 8)),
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
  }, [
    winState.mini,
    winState.miniCustomSize,
    miniResizingEdge,
    boundLabel,
    completionAlert,
    pomo?.phase,
    pomo?.status,
    pomo?.flowSeconds,
  ]);

  const elapsedSeconds = pomo ? Math.max(0, pomo.totalSeconds - pomo.remainingSeconds) : 0;
  const progress = pomo
    ? pomo.totalSeconds > 0
      ? Math.min(100, Math.max(0, (elapsedSeconds / pomo.totalSeconds) * 100))
      : 0
    : 0;
  const curPhaseKey = pomo ? phaseDurationKey(pomo.phase) : "focusMinutes";
  const curMins = pomo ? pomo.settings[curPhaseKey] : 25;
  const displayMins =
    pomo && pomo.status === "idle" && !completionAlert && scrubPreview?.phase === pomo.phase
      ? scrubPreview.minutes
      : curMins;
  const bounds = pomo ? phaseBounds(pomo.phase) : { min: 1, max: 90 };
  const idleRulerRatio = Math.min(1, Math.max(0, (displayMins - bounds.min) / (bounds.max - bounds.min)));

  useLayoutEffect(() => {
    if (!pomo || winState.mini || collapsed || view !== "timer" || pomo.status !== "idle" || completionAlert) return;
    if (!scrubbingRef.current) {
      updateVernierVisual(idleRulerRatio);
    }
    const ruler = rulerRef.current;
    if (!ruler || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (!scrubbingRef.current) updateVernierVisual(idleRulerRatio);
    });
    ro.observe(ruler);
    return () => ro.disconnect();
  }, [pomo, winState.mini, collapsed, view, completionAlert, idleRulerRatio, updateVernierVisual]);

  // Same-shape instrument loading skeleton
  if (!pomo) {
    return (
      <div className="dw-pw-root" data-theme={effectiveTheme} data-phase="focus">
        <div className="dw-pw-frame">
          <div className="dw-pw-win dw-pw-loading-card" aria-busy="true" aria-label="正在连接番茄计时器">
            <div className="dw-pw-head">
              <div className="dw-pw-sk" style={{ width: 156, height: 32 }} />
              <div className="dw-pw-sk" style={{ width: 92, height: 28 }} />
            </div>
            <div className="dw-pw-readout-deck">
              <div className="dw-pw-readout-row">
                <div className="dw-pw-sk" style={{ width: 148, height: 48 }} />
                <div className="dw-pw-telemetry">
                  <div className="dw-pw-sk" style={{ width: 84, height: 14 }} />
                  <div className="dw-pw-sk" style={{ width: 108, height: 14 }} />
                </div>
              </div>
              <div className="dw-pw-sk" style={{ width: "100%", height: 32 }} />
            </div>
            <div className="dw-pw-task-band">
              <div className="dw-pw-sk" style={{ width: "100%", height: 32 }} />
            </div>
            <div className="dw-pw-footer">
              <div className="dw-pw-sk" style={{ flex: 1.5, height: 40 }} />
              <div className="dw-pw-sk" style={{ flex: 1, height: 40 }} />
            </div>
          </div>
        </div>
      </div>
    );
  }

  const running = pomo.status === "running";
  const paused = pomo.status === "paused";
  const idle = pomo.status === "idle";
  const isPhaseFinished = Boolean(completionAlert || isGrace || isFlow);
  const progressRatio = isPhaseFinished ? 1 : idle ? 0 : progress / 100;
  const progressPct = isPhaseFinished
    ? 100
    : idle || elapsedSeconds === 0
      ? 0
      : pomo.remainingSeconds === 0
        ? 100
        : Math.min(99, Math.max(1, Math.round(progress)));
  const renderGauge = (extraClass: string, ariaLabel: string) => (
    <div
      className={`dw-pw-gauge ${extraClass}`}
      role="progressbar"
      aria-label={ariaLabel}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={progressPct}
      data-paused={paused || undefined}
      data-complete={isPhaseFinished || undefined}
    >
      <span
        className="dw-pw-gauge-fill"
        style={{ transform: `scaleX(${Math.max(0, Math.min(1, progressRatio)).toFixed(4)})` }}
        aria-hidden="true"
      />
      {progressRatio > 0 && progressRatio < 1 && (
        <span
          className="dw-pw-gauge-head-track"
          style={{ transform: `translateX(${(progressRatio * 100).toFixed(2)}%)` }}
          aria-hidden="true"
        >
          <i className="dw-pw-gauge-head" />
        </span>
      )}
      <span className="dw-pw-gauge-ticks" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
    </div>
  );
  const afterFocus = resolveAfterFocus(pomo.settings);
  const flowSecs = pomo.flowSeconds ?? 0;
  const graceLeft = Math.max(1, pomo.graceRemainingSeconds ?? 3);
  const flowAccumulatedMins = pomo.settings.focusMinutes + Math.floor(flowSecs / 60);
  const rounds = pomo.settings.roundsPerCycle;
  const roundPos = pomo.todayCompletedCount % rounds;
  const phaseLabel = phases[pomo.phase];
  const nextBreak: PomodoroPhase =
    isGrace || isFlow
      ? pomo.todayCompletedCount % rounds === 0
        ? "long"
        : "short"
      : (roundPos + 1) % rounds === 0
        ? "long"
        : "short";
  const nextBreakMins = pomo.settings[phaseDurationKey(nextBreak)];
  const endingHint =
    pomo.phase === "focus"
      ? afterFocus === "flow"
        ? "归零 3 秒无操作自动进心流"
        : afterFocus === "break"
          ? `即将自动${phases[nextBreak]} ${nextBreakMins} 分钟`
          : "专注即将结束，准备休息"
      : "休息即将结束，下一轮手动开始";
  const noticeClass = ending
    ? " is-ending"
    : completionAlert || isGrace || breakStarted
      ? " is-phase-change"
      : "";
  const waitingForBreak = pomo.phase !== "focus" && pomo.status === "idle";
  const completedLabel = completionAlert?.completedPhase === "focus" ? "专注完成" : "休息结束";
  const quickOptions = quickDurationOptions(pomo.phase);

  const adjustIdleMinutes = (delta: number) => {
    const next = Math.min(bounds.max, Math.max(bounds.min, curMins + delta));
    if (next !== curMins) savePomoSettings({ [curPhaseKey]: next });
  };

  const done = pomo.phase === "long" && roundPos === 0 && pomo.todayCompletedCount > 0 ? rounds : roundPos;
  const dots = (
    <span className="dw-pw-dots" aria-hidden="true" data-dense={rounds > 6}>
      {Array.from({ length: rounds }, (_, i) => (
        <i key={i} className={i < done ? "is-done" : i === done && pomo.phase === "focus" ? "is-current" : ""} />
      ))}
    </span>
  );

  const statusText = isFlow
    ? "心流延续中"
    : isGrace
      ? "专注完成"
      : completionAlert
        ? completedLabel
        : running
          ? `${phaseLabel}中`
          : paused
            ? `${phaseLabel}已暂停`
            : `${phaseLabel}就绪`;

  const rootDataProps = {
    "data-theme": effectiveTheme,
    "data-phase": pomo.phase,
    "data-edge": winState.dockedEdge,
    "data-dodging": winState.dodging,
    "data-running": running || isFlow,
    "data-complete": !!(completionAlert || isGrace),
    "data-flow": isFlow,
  };

  const rootProps = {
    ...rootDataProps,
    ...dockEvents,
  };

  // FORM 3: Edge-Docked Collapsed States
  // - Paused / Idle: 10px sculpted edge fin (Left/Right 10x84, Top 108x10)
  // - Top running / flow: 214x36 single-row slim bar (6-dot drag grip on right)
  // - Side running / flow: 118x52 compact tab (vertical 6-dot drag grip on desktop-facing outer side)
  if (collapsed) {
    const edge = winState.dockedEdge ?? "right";
    const isSlimFin = winState.dockSlim ?? (paused || idle);
    const expandHoverHandlers = {
      onPointerEnter: () => {
        if (performance.now() < suppressHoverUntilRef.current) return;
        suppressHoverRef.current = false;
        setHovered(true);
      },
      onPointerMove: () => {
        if (performance.now() < suppressHoverUntilRef.current) return;
        suppressHoverRef.current = false;
        setHovered(true);
      },
      onPointerLeave: clearHover,
      onClick: () => void handleToggleMini(false),
    };

    if (isSlimFin) {
      const fin = buildPomodoroFinGeometry(edge);
      const isHorizontal = edge === "top" || edge === "bottom";
      const finState = paused ? "paused" : "idle";
      const finProgress = Math.max(0.08, Math.min(1, progressRatio));
      const finAriaLabel = paused
        ? `${statusText}（剩余 ${timerText(pomo.remainingSeconds)}，进度 ${progressPct}%），悬停或点击展开番茄时钟`
        : `${statusText}（${timerText(pomo.remainingSeconds)}），悬停或点击展开番茄时钟`;

      return (
        <div className="dw-pw-root is-dock-fin" {...rootDataProps}>
          <button
            type="button"
            className={`dw-pw-dock-fin-btn is-edge-${edge} ${isHorizontal ? "is-horizontal" : "is-vertical"}`}
            data-fin-state={finState}
            aria-label={finAriaLabel}
            title={finAriaLabel}
            {...expandHoverHandlers}
          >
            <span className="dw-pw-dock-fin-body" aria-hidden="true">
              <svg
                className="dw-pw-dock-fin-svg"
                viewBox={`0 0 ${fin.w} ${fin.h}`}
                width={fin.w}
                height={fin.h}
                fill="none"
              >
                <path className="dw-pw-fin-fill dw-pw-fin-organic" d={fin.organicFill} />
                <path className="dw-pw-fin-rim dw-pw-fin-organic" d={fin.organicRim} />
                <path className="dw-pw-fin-edge dw-pw-fin-organic" d={fin.organicEdge} />
                <path className="dw-pw-fin-fill dw-pw-fin-chamfer" d={fin.chamferFill} />
                <path className="dw-pw-fin-edge dw-pw-fin-chamfer" d={fin.chamferEdge} />
              </svg>
              <span className="dw-pw-fin-spine">
                {finState === "paused" && (
                  <i
                    className="dw-pw-fin-progress"
                    style={{
                      transform: isHorizontal
                        ? `scaleX(${finProgress.toFixed(3)})`
                        : `scaleY(${finProgress.toFixed(3)})`,
                    }}
                  />
                )}
              </span>
            </span>
          </button>
        </div>
      );
    }

    const collapsedTimerDisplay = isFlow
      ? flowTimerText(flowSecs)
      : completionAlert || isGrace
        ? "00:00"
        : timerText(pomo.remainingSeconds);
    const collapsedPctDisplay = isFlow ? "心流" : `${progressPct}%`;

    if (edge === "top" || edge === "bottom") {
      const edgeName = edge === "top" ? "顶边" : "底边";
      const outward = edge === "top" ? "向下" : "向上";
      return (
        <div className="dw-pw-root is-dock-tab" {...rootDataProps}>
          <div className="dw-pw-frame">
            <div className={`dw-pw-top-bar${noticeClass}${dragging ? " is-dragging" : ""}`}>
              <button
                type="button"
                className="dw-pw-top-expand"
                aria-label={`${statusText}，进度 ${progressPct}%，展开番茄时钟`}
                title={`悬停或点击${outward}展开番茄时钟`}
                {...expandHoverHandlers}
              >
                <span className="dw-pw-top-time dw-pw-tabular">
                  {(running || isFlow) && <i className="dw-pw-live-dot" aria-hidden="true" />}
                  <span role="timer">{collapsedTimerDisplay}</span>
                </span>
                {renderGauge("dw-pw-top-gauge", `${phaseLabel}进度`)}
                <span className="dw-pw-top-pct dw-pw-tabular">{collapsedPctDisplay}</span>
              </button>
              <button
                type="button"
                className="dw-pw-top-drag"
                data-drag-handle="true"
                aria-label={`按住沿${edgeName}左右拖动调整位置`}
                title={`按住左键沿${edgeName}左右拖动，${outward}拉出取消吸附`}
                onPointerEnter={() => setHovered(false)}
                onPointerDown={(e) => {
                  setHovered(false);
                  handleDragPointerDown(e);
                }}
                onClick={(e) => e.stopPropagation()}
              >
                <DockDragGrip orientation="vertical" />
              </button>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div className="dw-pw-root is-dock-tab" {...rootDataProps}>
        <div className="dw-pw-frame">
          <div className={`dw-pw-edge-tab${noticeClass}${dragging ? " is-dragging" : ""}`}>
            <button
              type="button"
              className="dw-pw-edge-drag"
              data-drag-handle="true"
              aria-label="按住拖动调整番茄浮窗位置"
              title="按住左键沿边拖动调位置，向内拖动取消吸附"
              onPointerEnter={() => setHovered(false)}
              onPointerDown={(e) => {
                setHovered(false);
                handleDragPointerDown(e);
              }}
              onClick={(e) => e.stopPropagation()}
            >
              <DockDragGrip orientation="vertical" />
            </button>
            <button
              type="button"
              className="dw-pw-edge-expand"
              aria-label={`${statusText}，进度 ${progressPct}%，展开番茄时钟`}
              title="悬停或点击展开番茄时钟"
              {...expandHoverHandlers}
            >
              <div className="dw-pw-edge-top">
                <span className="dw-pw-edge-time dw-pw-tabular">
                  {(running || isFlow) && <i className="dw-pw-live-dot" aria-hidden="true" />}
                  <span role="timer">{collapsedTimerDisplay}</span>
                </span>
                <span className="dw-pw-edge-pct dw-pw-tabular">{collapsedPctDisplay}</span>
              </div>
              {renderGauge("dw-pw-edge-gauge", `${phaseLabel}进度`)}
              {dots}
            </button>
          </div>
        </div>
      </div>
    );
  }

  // FORM 2: Redesigned Precision Mini Floating Capsule (Integrated Graduated Progress Bar, No Theme Toggle Icon)
  if (winState.mini) {
    const desktop = isDesktopRuntime();
    const isCustom = Boolean(winState.miniCustomSize || miniLiveCardSize);
    const isResizing = miniResizingEdge !== null;
    const miniStyle: CSSProperties | undefined =
      !desktop && miniLiveCardSize
        ? {
            width: `${miniLiveCardSize.w}px`,
            height: `${miniLiveCardSize.h}px`,
          }
        : undefined;
    const miniAction = isFlow
      ? `结束心流并${phases[nextBreak]}`
      : running
        ? "暂停"
        : paused
          ? "继续"
          : `开始${phaseLabel}`;
    const miniSubtitle = isFlow
      ? `累计 ${flowAccumulatedMins} 分 ${boundLabel}`
      : isGrace
        ? `${graceLeft} 秒后自动进心流`
        : completionAlert
          ? `可开始${phaseLabel}`
          : ending
            ? afterFocus === "flow" && pomo.phase === "focus"
              ? "即将进入心流"
              : afterFocus === "break" && pomo.phase === "focus"
                ? `即将自动${phases[nextBreak]}`
                : `${phaseLabel}即将结束`
            : breakStarted
              ? "专注已完成"
              : boundLabel;
    const miniPctLabel = isPhaseFinished ? "100%" : idle ? "0%" : `${progressPct}%`;

    return (
      <div
        className="dw-pw-root is-mini"
        data-desktop={desktop || undefined}
        data-theme={effectiveTheme}
        data-phase={pomo.phase}
        data-complete={!!(completionAlert || isGrace)}
        data-flow={isFlow}
      >
        <span ref={miniProbeRef} className="dw-pw-mini-probe" aria-hidden="true">
          {miniSubtitle}
        </span>
        <div className="dw-pw-frame" key="clock">
          <div
            ref={miniPillRef}
            className={`dw-pw-mini${noticeClass}${completionAlert || isGrace ? " is-completed-alert" : ""}${isCustom ? " is-custom-size" : ""}${isResizing ? " is-resizing" : ""}`}
            style={miniStyle}
            onPointerDown={handleDragPointerDown}
            onClick={(e) => {
              if (
                !(completionAlert || isGrace) ||
                dragMovedRef.current ||
                (e.target as HTMLElement).closest("button, [data-resize-edge]")
              ) {
                return;
              }
              void handleToggleMini(false);
            }}
            onDoubleClick={(e) => {
              if (dragMovedRef.current || (e.target as HTMLElement).closest("button, [data-resize-edge]")) return;
              void handleToggleMini(false);
            }}
          >
            <div className="dw-pw-mini-top">
              <div ref={miniStackRef} className="dw-pw-mini-stack">
                <div ref={miniTimeRowRef} className="dw-pw-mini-time-row">
                  {(running || isFlow) && <i className="dw-pw-live-dot" aria-hidden="true" />}
                  {completionAlert || isGrace ? (
                    <span className="dw-pw-mini-complete-badge" role="status">
                      {isGrace ? "专注完成" : completedLabel}
                    </span>
                  ) : (
                    <>
                      <span className={`dw-pw-mini-time dw-pw-tabular${ending ? " is-ending" : ""}`} role="timer">
                        {isFlow ? flowTimerText(flowSecs) : timerText(pomo.remainingSeconds)}
                      </span>
                      <span className="dw-pw-mini-phase">
                        {isFlow ? "心流" : paused ? "暂停" : phaseLabel}
                      </span>
                    </>
                  )}
                  <span className="dw-pw-mini-pct dw-pw-tabular">{miniPctLabel}</span>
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
                  onClick={() => (isFlow || isGrace ? handleFinishFlow(true) : handleToggleRun())}
                >
                  <InstrumentIcon name={isFlow ? "stop" : running ? "pause" : "play"} />
                </button>
                <button
                  type="button"
                  className="dw-pw-mini-exp"
                  aria-label="展开专注卡"
                  title="展开专注卡"
                  onClick={() => void handleToggleMini(false)}
                >
                  <InstrumentIcon name="expand" />
                </button>
              </div>
            </div>

            {renderGauge("dw-pw-mini-gauge", `${phaseLabel}进度`)}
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

  // FORM 1: Precision Expanded Chronometer (344px, Zero Nested Cards)
  const pinned = docked ? pomo.settings.keepDockedVisible : pomo.settings.alwaysOnTop;
  const pinLabel = docked ? (pinned ? "恢复自动收起" : "固定展开") : pinned ? "取消置顶" : "置顶浮窗";
  const foldLabel = docked ? "收起到屏幕边缘" : "收起为迷你胶囊";
  const dragHint =
    winState.dockedEdge === "top"
      ? "左右拖动调整位置，向下拖动取消吸附"
      : winState.dockedEdge === "bottom"
        ? "左右拖动调整位置，向上拖动取消吸附"
        : docked
          ? "上下拖动调整位置，向内拖动取消吸附"
          : "拖动至屏幕左、右、顶部或底部边缘即可自动吸附";
  const toggleTasks = () => {
    clearConfirm();
    setView(view === "tasks" ? "timer" : "tasks");
    setKbdIndex(-1);
  };

  const activePreset = RHYTHM_PRESETS.find(
    (p) =>
      p.focusMinutes === pomo.settings.focusMinutes &&
      p.shortBreakMinutes === pomo.settings.shortBreakMinutes &&
      p.longBreakMinutes === pomo.settings.longBreakMinutes &&
      p.roundsPerCycle === pomo.settings.roundsPerCycle,
  );

  const alertTargetEntry =
    (completionAlert?.boundTaskId === pomo.boundTaskId || isGrace || isFlow) ? boundEntry : null;

  const confirmDeck = inlineConfirm && (
    <div className="dw-pw-confirm-deck" role="alertdialog" aria-label="操作确认">
      <span className="dw-pw-confirm-msg" title={inlineConfirm.text}>
        {inlineConfirm.text}
      </span>
      <div className="dw-pw-confirm-actions">
        <button type="button" className="dw-pw-ic-btn" onClick={clearConfirm}>
          取消
        </button>
        <button
          type="button"
          className="dw-pw-ic-btn is-ok"
          onClick={() => {
            clearConfirm();
            void inlineConfirm.action();
          }}
        >
          {inlineConfirm.confirmLabel}
        </button>
      </div>
    </div>
  );

  const miniHeaderReadout = isFlow
    ? `${flowTimerText(flowSecs)} 心流`
    : `${timerText(pomo.remainingSeconds)} ${phaseLabel}`;
  const drawerProgressRail = (
    <div className="dw-pw-drawer-rail" aria-hidden="true">
      <span style={{ transform: `scaleX(${Math.max(0, Math.min(1, progressRatio)).toFixed(4)})` }} />
    </div>
  );

  return (
    <div className="dw-pw-root" {...rootProps}>
      <div className="dw-pw-frame" key="clock">
        <div ref={cardRef} className={`dw-pw-win${noticeClass}`} data-view={view}>
          {view === "settings" ? (
            <>
              <header className="dw-pw-drawer-head dw-pw-settings-head" onPointerDown={handleDragPointerDown}>
                <button type="button" className="dw-pw-back-btn" data-no-drag="true" onClick={() => setView("timer")}>
                  <InstrumentIcon name="back" />
                  <span>节奏设置</span>
                </button>
                <span className="dw-pw-drawer-clock dw-pw-tabular">
                  <span>{miniHeaderReadout}</span>
                  {(!idle || isPhaseFinished) && <span className="dw-pw-drawer-pct">{progressPct}%</span>}
                </span>
              </header>
              {drawerProgressRail}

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
                      <span>{preset.name}</span>
                      <span className="dw-pw-preset-sub dw-pw-tabular">
                        {preset.focusMinutes}/{preset.shortBreakMinutes}
                      </span>
                    </button>
                  ))}
                </div>

                <div className="dw-pw-ledger">
                  {SETTING_STEPPER_ROWS.map(({ key, label, min, max, step, unit }) => {
                    const value = pomo.settings[key];
                    return (
                      <div key={key} className="dw-pw-ledger-row">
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

                  <div className="dw-pw-ledger-row is-section-break">
                    <span className="dw-pw-row-label">专注结束后</span>
                    <div className="dw-pw-end-seg" role="radiogroup" aria-label="专注结束后动作">
                      {AFTER_FOCUS_OPTIONS.map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          role="radio"
                          aria-checked={afterFocus === opt.value}
                          className={`dw-pw-theme-opt${afterFocus === opt.value ? " is-active" : ""}`}
                          onClick={() =>
                            savePomoSettings({
                              afterFocus: opt.value,
                              autoStartBreak: opt.value === "break",
                            })
                          }
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="dw-pw-ledger-row">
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

                  <div className="dw-pw-ledger-row">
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

                  <div className="dw-pw-ledger-row">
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
                  <button type="button" className="dw-pw-hide-link" onClick={() => void handleCloseWindow()}>
                    隐藏浮窗
                  </button>
                </div>
              </div>
            </>
          ) : view === "tasks" ? (
            <>
              <header className="dw-pw-drawer-head" onPointerDown={handleDragPointerDown}>
                <button
                  type="button"
                  className="dw-pw-back-btn"
                  data-no-drag="true"
                  onClick={() => {
                    clearConfirm();
                    setView("timer");
                  }}
                >
                  <InstrumentIcon name="back" />
                  <span>切换专注任务</span>
                </button>
                <span className="dw-pw-drawer-clock dw-pw-tabular">
                  <span>{miniHeaderReadout}</span>
                  {(!idle || isPhaseFinished) && <span className="dw-pw-drawer-pct">{progressPct}%</span>}
                </span>
              </header>
              {drawerProgressRail}

              <div className="dw-pw-sheet">
                <div className="dw-pw-current-bar" aria-label="当前专注目标">
                  <span className="dw-pw-current-label">当前</span>
                  <span
                    className="dw-pw-task-bar"
                    style={{ background: boundEntry ? boundEntry.color : "var(--p-color)" }}
                    aria-hidden="true"
                  />
                  <span className="dw-pw-current-title" title={boundLabel}>
                    {boundLabel}
                  </span>
                  <span className="dw-pw-current-state">
                    {isFlow ? "心流中" : running ? "专注中" : paused ? "已暂停" : "已选"}
                  </span>
                </div>

                <div className="dw-pw-search">
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => {
                      setSearchQuery(e.target.value);
                      setKbdIndex(-1);
                    }}
                    placeholder="搜索今日任务"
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
                      <InstrumentIcon name="close" />
                    </button>
                  )}
                </div>

                {workspaceError ? (
                  <div className="dw-pw-error-box" role="alert">
                    <span className="dw-pw-error-title">无法读取今日任务列表</span>
                    <span className="dw-pw-error-desc">本地工作区读取失败，可立即重试或先开始自由专注。</span>
                    <div>
                      <button type="button" className="dw-pw-ic-btn" onClick={() => void refreshWorkspace()}>
                        重新加载
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="dw-pw-list win-scroll">
                    {filteredQueue.map((item, idx) => {
                      const isSel = item === boundEntry;
                      const isPending = pendingSwitchId === item.id;
                      return (
                        <div
                          key={item.id}
                          className={`dw-pw-list-item${isSel ? " is-selected" : ""}${isPending ? " is-pending" : ""}${idx === kbdIndex ? " is-kbd-focus" : ""}${item.done ? " is-done" : ""}`}
                        >
                          <input
                            type="checkbox"
                            className="dw-checkbox"
                            checked={item.done}
                            aria-label={`完成 ${item.title}`}
                            onChange={() => void handleToggleEntryDone(item)}
                          />
                          <span className="dw-pw-task-bar" style={{ background: item.color }} aria-hidden="true" />
                          <button
                            type="button"
                            className="dw-pw-li-btn"
                            onClick={() =>
                              void requestBindTask(
                                {
                                  taskId: item.taskId,
                                  subtaskId: item.subtaskId,
                                  title: item.title,
                                  meta: item.meta,
                                },
                                true,
                                item.id,
                              )
                            }
                          >
                            <span className="dw-pw-li-main">
                              <span className="dw-pw-li-title" title={item.title}>
                                {item.title}
                              </span>
                              <span className="dw-pw-li-meta">
                                {item.priority && (
                                  <span className={`dw-pw-prio is-${item.priority.toLowerCase()}`}>{item.priority}</span>
                                )}
                                <span className="dw-pw-tabular">{item.meta}</span>
                              </span>
                            </span>
                            {isSel ? (
                              <span className="dw-pw-li-current">
                                <InstrumentIcon name="check" />
                                <span>{isFlow ? "心流中" : running ? "专注中" : "当前"}</span>
                              </span>
                            ) : isPending ? (
                              <span className="dw-pw-li-pending">待切换</span>
                            ) : (
                              <span className="dw-pw-li-cue">切换</span>
                            )}
                          </button>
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
                )}

                {!inlineConfirm && (
                  <div className="dw-pw-sheet-foot">
                    <span className="dw-pw-sheet-hint">点击任务即可切换并累计今日专注</span>
                    <button
                      type="button"
                      className={`dw-pw-free-link${!pomo.boundTaskId ? " is-active" : ""}${pendingSwitchId === "__free__" ? " is-pending" : ""}`}
                      onClick={() => void requestBindTask({ title: "自由专注" }, true, "__free__")}
                    >
                      {!pomo.boundTaskId && <InstrumentIcon name="check" />}
                      <span>自由专注</span>
                    </button>
                  </div>
                )}
              </div>

              {confirmDeck}
            </>
          ) : (
            <>
              <header className="dw-pw-head" onPointerDown={handleDragPointerDown}>
                <div className="dw-pw-phase-seg" role="tablist" aria-label="计时阶段" data-no-drag="true">
                  {(["focus", "short", "long"] as const).map((key) => (
                    <button
                      key={key}
                      type="button"
                      role="tab"
                      aria-selected={pomo.phase === key}
                      disabled={!!completionAlert || isGrace}
                      className={`dw-pw-phase-tab${pomo.phase === key ? " is-active" : ""}`}
                      onClick={() => requestPhaseSwitch(key)}
                    >
                      {phases[key]}
                    </button>
                  ))}
                </div>

                <div className="dw-pw-head-actions" data-no-drag="true">
                  <button
                    type="button"
                    className={`dw-pw-icon-btn${pinned ? " is-active" : ""}`}
                    aria-label={pinLabel}
                    aria-pressed={pinned}
                    {...tip(pinLabel, { side: "bottom" })}
                    onClick={() =>
                      savePomoSettings(docked ? { keepDockedVisible: !pinned } : { alwaysOnTop: !pinned })
                    }
                  >
                    <InstrumentIcon name="pin" />
                  </button>
                  <button
                    type="button"
                    className="dw-pw-icon-btn"
                    aria-label="节奏设置"
                    {...tip("节奏设置", { side: "bottom" })}
                    onClick={() => {
                      setInlineConfirm(null);
                      setView("settings");
                    }}
                  >
                    <InstrumentIcon name="sliders" />
                  </button>
                  <button
                    type="button"
                    className="dw-pw-icon-btn"
                    aria-label={foldLabel}
                    {...tip(foldLabel, { side: "bottom" })}
                    onClick={() => void handleToggleMini(true)}
                  >
                    <InstrumentIcon name="minimize" />
                  </button>
                </div>
              </header>

              <section className="dw-pw-readout-deck" aria-label="计时仪表区">
                <div className="dw-pw-readout-row" onPointerDown={handleDragPointerDown}>
                  <div className="dw-pw-clock-num dw-pw-tabular" role="timer">
                    {isFlow
                      ? flowTimerText(flowSecs)
                      : completionAlert || isGrace
                        ? "00:00"
                        : idle
                          ? timerText(displayMins * 60)
                          : timerText(pomo.remainingSeconds)}
                  </div>
                  <div className="dw-pw-telemetry">
                    <div className="dw-pw-state-line">
                      {(running || isFlow) && <i className="dw-pw-live-dot" aria-hidden="true" />}
                      <span className={completionAlert || isGrace ? "dw-pw-inflow-title" : undefined}>
                        {statusText}
                      </span>
                    </div>
                    <div className="dw-pw-eta dw-pw-tabular">
                      {isFlow
                        ? `本次累计 ${flowAccumulatedMins} 分钟`
                        : isGrace
                          ? hovered
                            ? "悬停暂缓进心流"
                            : `${graceLeft} 秒后自动进心流`
                          : running
                            ? `预计 ${formatEta(pomo.remainingSeconds)} 结束`
                            : idle
                              ? `设定 ${displayMins} 分钟`
                              : "按空格继续"}
                    </div>
                    <div className="dw-pw-rounds-block">
                      {dots}
                      <div className="dw-pw-meta-pair dw-pw-tabular">
                        <span>
                          第 {Math.min(rounds, roundPos + 1)}/{rounds} 轮
                        </span>
                        <span>今日 {pomo.todayFocusMinutes} 分</span>
                      </div>
                    </div>
                  </div>
                </div>

                {idle && !completionAlert ? (
                  <div className="dw-pw-scale-wrap">
                    <div className="dw-pw-vernier-meta dw-pw-tabular">
                      <span>{bounds.min} 分</span>
                      <span className="dw-pw-vernier-current">{`目标 ${displayMins} 分钟`}</span>
                      <span>{bounds.max} 分</span>
                    </div>
                    <div className="dw-pw-vernier-row">
                      <div
                        ref={rulerRef}
                        className="dw-pw-ruler is-interactive"
                        role="slider"
                        tabIndex={0}
                        aria-label={`拖动或滚轮调节${phaseLabel}时长`}
                        aria-valuemin={bounds.min}
                        aria-valuemax={bounds.max}
                        aria-valuenow={displayMins}
                        title="拖动或滚轮微调时长"
                        onPointerDown={handleRulerPointerDown}
                        onKeyDown={(e) => {
                          if (e.key === "ArrowRight" || e.key === "ArrowUp") {
                            e.preventDefault();
                            adjustIdleMinutes(1);
                          }
                          if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
                            e.preventDefault();
                            adjustIdleMinutes(-1);
                          }
                        }}
                      >
                        <div ref={rulerFillRef} className="dw-pw-ruler-fill" />
                        <div ref={rulerNeedleRef} className="dw-pw-ruler-needle" />
                        {RULER_TICKS.map((idx) => (
                          <i key={idx} className={`dw-pw-tick${idx % 6 === 0 ? " is-major" : ""}`} aria-hidden="true" />
                        ))}
                      </div>
                    </div>

                    <div className="dw-pw-preset-pills">
                      <div className="dw-pw-quick-chips" role="group" aria-label="快捷时长">
                        {quickOptions.map((m) => (
                          <button
                            key={m}
                            type="button"
                            data-quick-min={m}
                            className={`dw-pw-chip dw-pw-tabular${displayMins === m ? " is-selected" : ""}`}
                            onClick={() => savePomoSettings({ [curPhaseKey]: m })}
                          >
                            {m} 分
                          </button>
                        ))}
                      </div>
                      <span className="dw-pw-vernier-hint">拖动或滚轮微调</span>
                    </div>
                  </div>
                ) : (
                  <div className="dw-pw-progress-deck">
                    <div className="dw-pw-progress-head">
                      <span className="dw-pw-progress-elapsed dw-pw-tabular">
                        {isFlow
                          ? `基础 ${pomo.settings.focusMinutes}:00 已达标`
                          : isGrace || completionAlert
                            ? `本段 ${timerText(pomo.totalSeconds)} 已完成`
                            : `已进行 ${timerText(elapsedSeconds)} / ${timerText(pomo.totalSeconds)}`}
                      </span>
                      <span className="dw-pw-progress-pct dw-pw-tabular">{progressPct}%</span>
                    </div>

                    <div className="dw-pw-progress-row">
                      {renderGauge("dw-pw-main-gauge", `${phaseLabel}时间进度`)}
                      {!idle && !isPhaseFinished && (
                        <button
                          type="button"
                          className="dw-pw-chip dw-pw-extend-btn dw-pw-tabular"
                          aria-label="延长 5 分钟"
                          onClick={() => void run(pomodoroAddMinutes(5, pomo.generation))}
                        >
                          +5 分
                        </button>
                      )}
                    </div>

                    <div className="dw-pw-progress-scale dw-pw-tabular" aria-hidden="true">
                      <span>00:00</span>
                      <span>
                        {isFlow ? `已进入心流` : timerText(Math.round(pomo.totalSeconds / 2))}
                      </span>
                      <span>
                        {isFlow ? `累计 ${flowAccumulatedMins} 分` : timerText(pomo.totalSeconds)}
                      </span>
                    </div>

                    {isFlow ? (
                      <div className="dw-pw-flow-bar" role="status">
                        <span>
                          {docked && flowPendingCollapse && !hovered
                            ? "已进心流，稍后自动收起"
                            : `基础 ${pomo.settings.focusMinutes} 分钟已完成，持续记录心流`}
                        </span>
                        <span className="dw-pw-flow-total dw-pw-tabular">总计 {flowAccumulatedMins} 分</span>
                      </div>
                    ) : ending ? (
                      <div className="dw-pw-ending-row">
                        <span className="dw-pw-ending-pill" role="status">
                          <span className="dw-pw-ending-steps" aria-hidden="true">
                            {Array.from({ length: ENDING_WARNING_SECONDS }, (_, i) => (
                              <i key={i} className={i < pomo.remainingSeconds ? "is-left" : ""} />
                            ))}
                          </span>
                          <span>{endingHint}</span>
                        </span>
                      </div>
                    ) : breakStarted ? (
                      <div className="dw-pw-break-started" role="status">
                        <span>
                          已专注 {completion.minutes} 分钟，{phaseLabel}已开始
                        </span>
                      </div>
                    ) : isGrace ? (
                      <div className="dw-pw-status-strip" role="status">
                        <span>
                          本轮 {pomo.settings.focusMinutes} 分钟已完成，{hovered ? "移出后 3 秒进心流" : `${graceLeft} 秒后自动进心流`}
                        </span>
                        <span className="dw-pw-tabular">{graceLeft}s</span>
                      </div>
                    ) : completionAlert ? (
                      <div className="dw-pw-status-strip" role="status">
                        <span>
                          {waitingForBreak
                            ? `已专注 ${completionAlert.minutes} 分钟，休息一下吧`
                            : "休息已结束，准备好开始下一轮了吗？"}
                        </span>
                      </div>
                    ) : null}
                  </div>
                )}
              </section>

              <div className="dw-pw-task-band">
                <div className="dw-pw-task-slot">
                  {(completionAlert || isGrace || isFlow) && alertTargetEntry ? (
                    <label className="dw-pw-inflow-task">
                      <input
                        type="checkbox"
                        className="dw-checkbox"
                        checked={alertTargetEntry.done}
                        aria-label="完成当前任务"
                        onChange={() => void handleToggleEntryDone(alertTargetEntry)}
                      />
                      <span
                        className={alertTargetEntry.done ? "is-done" : undefined}
                        title={alertTargetEntry.title}
                      >
                        {isFlow ? `进行中：${alertTargetEntry.title}` : `完成「${alertTargetEntry.title}」`}
                      </span>
                    </label>
                  ) : (
                    <>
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
                      <button
                        type="button"
                        className={`dw-pw-task-trigger${justSwitchedTask ? " is-just-switched" : ""}${boundEntry ? " is-bound" : ""}`}
                        onClick={toggleTasks}
                        aria-expanded={false}
                        title={`${boundLabel}（点击切换今日任务）`}
                      >
                        <span
                          className="dw-pw-task-bar"
                          style={{ background: boundEntry ? boundEntry.color : "var(--p-color)" }}
                          aria-hidden="true"
                        />
                        <span className={`dw-pw-task-name${boundEntry?.done ? " is-done" : ""}`}>
                          {boundLabel}
                        </span>
                        <span className={`dw-pw-task-switch-pill${justSwitchedTask ? " is-confirmed" : ""}`}>
                          <InstrumentIcon name={justSwitchedTask ? "check" : "swap"} />
                          <span>{justSwitchedTask ? "已切换" : boundEntry ? "切换" : queue.length > 0 ? "选任务" : "切换"}</span>
                        </span>
                      </button>
                    </>
                  )}
                </div>
              </div>

              {confirmDeck ??
                (isFlow ? (
                  <div className="dw-pw-footer dw-pw-inflow-card" role="status">
                    <button
                      type="button"
                      className="dw-pw-inflow-btn is-primary"
                      onClick={() => handleFinishFlow(true)}
                    >
                      <InstrumentIcon name="play" />
                      <span>
                        结束并{phases[nextBreak]} {nextBreakMins} 分
                      </span>
                    </button>
                    <button type="button" className="dw-pw-inflow-btn" onClick={() => handleFinishFlow(false)}>
                      <InstrumentIcon name="stop" />
                      <span>完成本轮</span>
                    </button>
                  </div>
                ) : isGrace ? (
                  <div className="dw-pw-footer dw-pw-inflow-card" role="status">
                    <button
                      type="button"
                      className="dw-pw-inflow-btn is-primary"
                      onClick={() => handleFinishFlow(true)}
                    >
                      <InstrumentIcon name="play" />
                      <span>
                        开始{phases[nextBreak]} {nextBreakMins} 分
                      </span>
                    </button>
                    <button type="button" className="dw-pw-inflow-btn" onClick={handleEnterFlowNow}>
                      直接进心流
                    </button>
                  </div>
                ) : completionAlert ? (
                  <div className="dw-pw-footer dw-pw-inflow-card" role="status">
                    <button
                      type="button"
                      className="dw-pw-inflow-btn"
                      onClick={waitingForBreak ? requestSkip : () => setLastCompletion(null)}
                    >
                      {waitingForBreak ? "跳过休息" : "稍后"}
                    </button>
                    <button type="button" className="dw-pw-inflow-btn is-primary" onClick={handleToggleRun}>
                      <InstrumentIcon name="play" />
                      <span>{waitingForBreak ? "开始休息" : "开始专注"}</span>
                    </button>
                  </div>
                ) : (
                  <div className="dw-pw-footer">
                    <button
                      type="button"
                      className={`dw-pw-main-cta${running ? " is-running" : ""}`}
                      title="快捷键：空格"
                      onClick={handleToggleRun}
                    >
                      <InstrumentIcon name={running ? "pause" : "play"} />
                      <span>{running ? "暂停" : idle ? `开始${phaseLabel}` : `继续${phaseLabel}`}</span>
                    </button>
                    <button type="button" className="dw-pw-ghost-btn" onClick={requestSkip}>
                      <InstrumentIcon name="skip" />
                      <span>跳过</span>
                    </button>
                    <button
                      type="button"
                      className="dw-pw-ghost-btn dw-pw-square-btn"
                      aria-label="重置当前阶段"
                      disabled={idle}
                      {...tip("重置当前阶段", { side: "top" })}
                      onClick={requestReset}
                    >
                      <InstrumentIcon name="reset" />
                    </button>
                  </div>
                ))}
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
