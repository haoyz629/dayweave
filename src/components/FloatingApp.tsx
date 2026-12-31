import {
  CSSProperties,
  FormEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useHolidayCalendarSync } from "../holiday-calendar-sync";
import {
  animateFloatingNotesWing,
  beginFloatingDrag,
  beginFloatingResize,
  createNote,
  createTagWithParent,
  createTask,
  endFloatingDrag,
  endFloatingResize,
  expandFloatingDock,
  getFloatingState,
  getPomodoroWindowState,
  getWorkspaceSnapshot,
  isDesktopRuntime,
  listRecurringOccurrencesRange,
  onFloatingQuickCapture,
  onFloatingQuickCaptureDismiss,
  onFloatingStateUpdated,
  onFloatingSurfaceRefresh,
  onMainThemeSynced,
  onPomodoroWindowState,
  onWorkspaceUpdated,
  openMainWindowFocus,
  openPomodoroWindow,
  restoreNote,
  togglePomodoroWindow,
  rescheduleRecurringOccurrence,
  setFloatingAppearance,
  setFloatingCapsuleQuickOpen,
  setFloatingDockHold,
  setFloatingEdgeSnap,
  setFloatingLayer,
  setFloatingLocked,
  setFloatingTheme,
  setFloatingView,
  setRecurringOccurrenceState,
  setRecurringOccurrenceSubtaskDone,
  setSubtaskDone,
  setSubtaskSchedule,
  softDeleteNote,
  syncMainWindowTheme,
  undockFloatingWindow,
  updateFloatingDrag,
  updateFloatingResize,
  updateNote,
  updateTask,
} from "../tauri";
import { subtaskCompletionLabel } from "../utils/subtaskSchedule";
import { computeFloatingSurfaceAlphas, isMacOS } from "../utils/platform";
import type { FloatingResizeEdge } from "../tauri";
import { DEFAULT_FLOATING_STATE, DEFAULT_SETTINGS, EVENT_COLOR_CSS, parseSettingsMap, resolveTaskColor, resolveTimedDuration } from "../types/dayweave";
import type {
  AppSettings,
  EventBlockColor,
  FloatingDockEdge,
  FloatingLayer,
  FloatingState,
  FloatingTheme,
  FloatingView,
  Note,
  NoteGroup,
  NoteInput,
  Priority,
  RecurringOccurrence,
  ResolvedTheme,
  Subtask,
  Tag,
  TagColor,
  Task,
  TaskInput,
} from "../types/dayweave";
import {
  buildMonthGrid,
  buildWeekDates,
  calcDayProgressLabel,
  calcDaySpan,
  fmtMinutes,
  formatDateShortCn,
  formatYearMonthCn,
  getCellLunarBadge,
  getCellWorkState,
  isDateInRange,
  parseDateParts,
  shanghaiNowParts,
  shiftDate,
  shiftMonth,
  WEEKDAY_SHORT_CN,
  weekdayIndexSun0,
} from "../utils/dateUtils";
import { buildMiniCalDotMap } from "../utils/miniCalDots";
import {
  readThemeBootCache,
  applyDocumentThemeStyle,
  readThemeStyleBootCache,
  resolveFloatingTheme,
  resolveThemeMode,
  THEME_BOOT_STORAGE_KEY,
  useSystemPrefersDark,
} from "../utils/theme";
import { layoutWeekMultiDayBars } from "../utils/monthSpanLayout";
import {
  applyQuickAutocomplete,
  getQuickAutocompleteOptionAt,
  getQuickAutocompleteOptionCount,
  getQuickCaptureAutocomplete,
  parseQuickCapture,
  parseQuickNoteCapture,
  replacePendingQuickTagToken,
  type PendingQuickTagCandidate,
  type QuickAutocompleteItem,
  type QuickCaptureMode,
} from "../utils/quickCapture";
import { findAvailableSlot } from "../utils/timelineLayout";
import { formatUpcomingSchedule, formatUpcomingWhen, selectUpcomingTasks } from "../utils/floatingUpcoming";
import { buildFloatingOccurrenceRanges, mergeFloatingOccurrences } from "../utils/floatingOccurrenceRanges";
import {
  annotateDayEntryOverlaps,
  formatFloatingWeekBoardTitle,
  formatFloatingWeekCompactTitle,
  type FloatingOverlapInfo,
} from "../utils/floatingWeek";
import { SortableSubtasks } from "./SortableSubtasks";
import { FloatingNotesWing } from "./FloatingNotesWing";
import {
  FocusIcon,
  flowTimerText,
  isTimerEnding,
  phases,
  timerText,
  usePomodoro,
  usePomodoroActions,
} from "./FloatingPomodoro";
import {
  QuickCaptureAutocompleteMenu,
  QuickCaptureCompiledPreview,
  QuickCaptureModePill,
  QuickTagCreateConfirm,
  useQuickTagAction,
} from "./QuickCaptureAutocomplete";
import { taskTip, tip, TooltipHost } from "./TooltipHost";

const WEEKDAY_TINY = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
const WEEKDAY_MON0_FULL = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"] as const;
const BOARD_SPAN_HEIGHT = 16;
const BOARD_SPAN_GAP = 2;

type NotesWingAnimState =
  | null
  | "opening"
  | "glide-open"
  | "glide-open-bridged"
  | "closing"
  | "glide-close"
  | "glide-close-bridged"
  | "glide-settle";

function waitDomAndPaint(isDomReady?: () => boolean, frames = 2): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    let painted = 0;
    const finish = () => {
      if (done) return;
      done = true;
      window.clearTimeout(guard);
      resolve();
    };
    const guard = window.setTimeout(finish, Math.max(64, frames * 48));
    const tick = () => {
      if (done) return;
      if (!isDomReady || isDomReady()) {
        painted += 1;
        if (painted >= frames) {
          finish();
          return;
        }
      }
      window.requestAnimationFrame(tick);
    };
    window.requestAnimationFrame(tick);
  });
}

function waitViewportAndPaint(expectWide: boolean, isDomReady?: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    let painted = 0;
    const desktop = isDesktopRuntime();
    const finish = () => {
      if (done) return;
      done = true;
      window.clearTimeout(guard);
      resolve();
    };
    const guard = window.setTimeout(finish, desktop ? 180 : 48);
    const tick = () => {
      if (done) return;
      const w = window.innerWidth;
      const widthReady = !desktop || (expectWide ? w >= 520 : w <= 460);
      const domReady = !isDomReady || isDomReady();
      if (widthReady && domReady) {
        painted += 1;
        if (painted >= 2) {
          finish();
          return;
        }
      }
      window.requestAnimationFrame(tick);
    };
    window.requestAnimationFrame(tick);
  });
}


interface DayEntry {
  kind: "task" | "occurrence" | "subtask";
  id: string;
  title: string;
  mode: "timeline" | "flex";
  startMin: number | null;
  duration: number;
  priority: Priority;
  tagId: string;
  done: boolean;
  task?: Task;
  subtask?: Subtask;
  parentTitle?: string;
  occ?: RecurringOccurrence;
}

function scheduledSubtaskEntries(tasks: Task[], dateStr: string): DayEntry[] {
  const entries: DayEntry[] = [];
  for (const t of tasks) {
    if (t.mode !== "flex" || t.deletedAt) continue;
    for (const sub of t.subtasks) {
      if (sub.schedule?.date !== dateStr) continue;
      entries.push({
        kind: "subtask",
        id: `subtask:${t.id}:${sub.id}`,
        title: sub.text,
        mode: "timeline",
        startMin: sub.schedule.startMin,
        duration: sub.schedule.duration,
        priority: t.priority,
        tagId: t.tagId,
        done: sub.done,
        task: t,
        subtask: sub,
        parentTitle: t.title,
      });
    }
  }
  return entries;
}

function toTaskInput(task: Task, changedSubtaskDoneIds: string[] = []): TaskInput {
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
    changedSubtaskDoneIds,
  };
}

function fmtRemain(mins: number): string {
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h}h${m}m` : `${h}h`;
}

interface DockFinGeometry {
  w: number;
  h: number;
  organicFill: string;
  organicEdge: string;
  organicRim: string;
  chamferFill: string;
  chamferEdge: string;
}

function buildDockFinGeometry(edge: FloatingDockEdge, isCapsule: boolean): DockFinGeometry {
  if (edge === "top") {
    return {
      w: 132,
      h: 10,
      organicFill: "M 0,0 C 6,0 8.5,8 16,8 L 116,8 C 123.5,8 126,0 132,0 Z",
      organicEdge: "M 0.5,0 C 6.2,0 8.8,8 16,8 L 116,8 C 123.2,8 125.8,0 131.5,0",
      organicRim: "M 16.5,7 L 115.5,7",
      chamferFill: "M 0,0 L 8,8 L 124,8 L 132,0 Z",
      chamferEdge: "M 0.6,0 L 8,8 L 124,8 L 131.4,0",
    };
  }
  if (edge === "bottom") {
    return {
      w: 132,
      h: 10,
      organicFill: "M 0,10 C 6,10 8.5,2 16,2 L 116,2 C 123.5,2 126,10 132,10 Z",
      organicEdge: "M 0.5,10 C 6.2,10 8.8,2 16,2 L 116,2 C 123.2,2 125.8,10 131.5,10",
      organicRim: "M 16.5,3 L 115.5,3",
      chamferFill: "M 0,10 L 8,2 L 124,2 L 132,10 Z",
      chamferEdge: "M 0.6,10 L 8,2 L 124,2 L 131.4,10",
    };
  }
  const h = isCapsule ? 46 : 108;
  const s = isCapsule ? 11.5 : 16;
  const c1 = isCapsule ? 4.5 : 6;
  const c2 = isCapsule ? 6 : 8.5;
  const ch = isCapsule ? 6 : 8;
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

export function FloatingApp() {
  const holidayKey = useHolidayCalendarSync();
  const [clock, setClock] = useState(() => shanghaiNowParts());
  const [flState, setFlState] = useState<FloatingState>(DEFAULT_FLOATING_STATE);
  const [lastWeekStyle, setLastWeekStyle] = useState<"week-compact" | "week-board">("week-compact");
  const [lastMonthStyle, setLastMonthStyle] = useState<"month-compact" | "month-board">("month-compact");

  const [tags, setTags] = useState<Tag[]>([]);
  const [noteGroups, setNoteGroups] = useState<NoteGroup[]>([]);
  const [notes, setNotes] = useState<Note[]>([]);
  const [notesAnim, setNotesAnim] = useState<NotesWingAnimState>(null);
  const [notesFocusLocked, setNotesFocusLocked] = useState(false);
  const notesAnimRef = useRef<NotesWingAnimState>(null);
  const notesAnimSeqRef = useRef(0);
  const notesWingElRef = useRef<HTMLElement | null>(null);
  const notesWingFlushRef = useRef<(() => Promise<void>) | null>(null);
  const setNotesAnimState = useCallback((next: NotesWingAnimState) => {
    notesAnimRef.current = next;
    const rootEl = surfaceRef.current?.closest<HTMLElement>(".dw-fl-root");
    if (rootEl) {
      if (next) rootEl.dataset.notesAnim = next;
      else delete rootEl.dataset.notesAnim;
    }
    setNotesAnim(next);
  }, []);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [liveMainTheme, setLiveMainTheme] = useState<ResolvedTheme | null>(() => readThemeBootCache());
  const [occurrences, setOccurrences] = useState<RecurringOccurrence[]>([]);

  const [monthAnchor, setMonthAnchor] = useState(() => shanghaiNowParts().date);
  const [weekAnchor, setWeekAnchor] = useState(() => shanghaiNowParts().date);
  const [selectedDate, setSelectedDate] = useState(() => shanghaiNowParts().date);
  const [showDone, setShowDone] = useState(false);
  const [showDoneBoard, setShowDoneBoard] = useState(true);
  const [weekSpanExpanded, setWeekSpanExpanded] = useState(false);
  const [weekBoardAddDate, setWeekBoardAddDate] = useState<string | null>(null);
  const [weekBoardAddText, setWeekBoardAddText] = useState("");
  const [poolOpen, setPoolOpen] = useState(false);
  const [footerTab, setFooterTab] = useState<"pool" | "upcoming">("pool");
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);
  const [capsuleQuickOpen, setCapsuleQuickOpen] = useState(false);
  const [expandedSubs, setExpandedSubs] = useState<Record<string, boolean>>({});
  const [savingSubtasks, setSavingSubtasks] = useState(false);
  const [quickMode, setQuickMode] = useState<QuickCaptureMode>("task");
  const [quickText, setQuickText] = useState("");
  const [quickCaret, setQuickCaret] = useState(0);
  const [quickAcIndex, setQuickAcIndex] = useState(0);
  const [quickAcDismissed, setQuickAcDismissed] = useState(false);
  const [quickTagConfirm, setQuickTagConfirm] = useState<{
    source: "quick" | "capsule" | "week-board";
    colDate?: string;
    candidate: PendingQuickTagCandidate;
    intent: "submit" | "insert";
    submitAfterCreate: boolean;
    color: TagColor;
  } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [interacting, setInteracting] = useState(false);
  const [snapPreview, setSnapPreview] = useState<FloatingDockEdge>("none");
  const [inputFocused, setInputFocused] = useState(false);
  const [boardCellHeight, setBoardCellHeight] = useState(82);
  const [hoveredSpanTaskId, setHoveredSpanTaskId] = useState<string | null>(null);

  const [toast, setToast] = useState<{ text: string; isError?: boolean; undo?: () => void | Promise<void> } | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const refreshSeqRef = useRef(0);
  const dockHoldSeqRef = useRef(0);
  const suppressClickAfterDragRef = useRef(false);
  const suppressClickTimerRef = useRef<number | null>(null);
  const quickInputRef = useRef<HTMLInputElement>(null);
  const capInputRef = useRef<HTMLInputElement>(null);
  const weekBoardAddInputRef = useRef<HTMLInputElement>(null);
  const floatingViewRef = useRef(flState.view);
  const capsuleQuickOpenRef = useRef(false);
  const quickTagConfirmRef = useRef(quickTagConfirm);
  quickTagConfirmRef.current = quickTagConfirm;
  const quickFocusTimerRef = useRef<number | null>(null);
  const capsuleResizeRef = useRef(Promise.resolve());
  const surfaceRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const ctxMenuRef = useRef<HTMLDivElement>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  const repaintRafRef = useRef<number | null>(null);
  const prevDockCollapsedRef = useRef(flState.dockCollapsed);

  const nudgeSurfacePaint = useCallback(() => {
    if (repaintRafRef.current !== null) {
      window.cancelAnimationFrame(repaintRafRef.current);
      repaintRafRef.current = null;
    }
    repaintRafRef.current = window.requestAnimationFrame(() => {
      repaintRafRef.current = null;
      const el = surfaceRef.current;
      if (!el) return;
      el.style.opacity = "0.999";
      void el.offsetHeight;
      repaintRafRef.current = window.requestAnimationFrame(() => {
        repaintRafRef.current = null;
        const latest = surfaceRef.current;
        if (latest) latest.style.opacity = "";
      });
    });
  }, []);

  const showToast = useCallback((text: string, isError = false, undo?: () => void | Promise<void>) => {
    setToast({ text, isError, undo });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), undo ? 6500 : 2000);
  }, []);
  const { state: pomo, run: runPomo } = usePomodoro(showToast);
  const pomoActions = usePomodoroActions(pomo, runPomo);
  const [pomoWinVisible, setPomoWinVisible] = useState(false);
  const settingsBtnRef = useRef<HTMLButtonElement>(null);
  const [keyboardFocus, setKeyboardFocus] = useState(false);

  useEffect(() => {
    if (!isDesktopRuntime()) return;
    let active = true;
    void getPomodoroWindowState()
      .then((ws) => {
        if (active && ws) setPomoWinVisible(Boolean(ws.visible));
      })
      .catch(() => {});
    const stop = onPomodoroWindowState((ws) => {
      if (active) setPomoWinVisible(Boolean(ws.visible));
    });
    return () => {
      active = false;
      void stop.then((unlisten) => unlisten()).catch(() => {});
    };
  }, []);

  const cancelQuickFocus = useCallback(() => {
    if (quickFocusTimerRef.current !== null) window.clearTimeout(quickFocusTimerRef.current);
    quickFocusTimerRef.current = null;
  }, []);

  const scheduleQuickFocus = useCallback((capsule: boolean) => {
    cancelQuickFocus();
    quickFocusTimerRef.current = window.setTimeout(() => {
      quickFocusTimerRef.current = null;
      if (document.hasFocus()) (capsule ? capInputRef : quickInputRef).current?.focus();
    }, 40);
  }, [cancelQuickFocus]);

  const resizeCapsuleQuick = useCallback((open: boolean, menu = false) => {
    // A dismissal can arrive before a manual open finishes resizing the native window.
    capsuleResizeRef.current = capsuleResizeRef.current
      .then(() => setFloatingCapsuleQuickOpen(open, menu))
      .catch(() => {});
    return capsuleResizeRef.current;
  }, []);

  const quickAcMatch = useMemo(() => {
    if (quickAcDismissed || quickTagConfirm) return null;
    return getQuickCaptureAutocomplete(quickText, quickCaret, quickMode, tags, noteGroups);
  }, [quickText, quickCaret, quickMode, tags, noteGroups, quickAcDismissed, quickTagConfirm]);
  const quickAcOptionCount = getQuickAutocompleteOptionCount(quickAcMatch);
  const activeQuickAcIndex = quickAcOptionCount > 0 ? Math.min(quickAcIndex, quickAcOptionCount - 1) : 0;

  // The settings popover, capsule # autocomplete, or new-tag confirmation needs temporary native height in capsule mode.
  const capsuleTall =
    flState.view === "capsule" &&
    (popoverOpen || (capsuleQuickOpen && (Boolean(quickAcMatch) || quickTagConfirm?.source === "capsule")));
  useEffect(() => {
    if (!capsuleTall) return;
    void resizeCapsuleQuick(true, true);
    return () => {
      if (capsuleQuickOpenRef.current) void resizeCapsuleQuick(true, false);
      else void resizeCapsuleQuick(false);
    };
  }, [capsuleTall, resizeCapsuleQuick]);

  const closeCapsuleQuick = useCallback(() => {
    cancelQuickFocus();
    setQuickTagConfirm((prev) => (prev?.source === "capsule" ? null : prev));
    if (!capsuleQuickOpenRef.current) return capsuleResizeRef.current;
    capsuleQuickOpenRef.current = false;
    capInputRef.current?.blur();
    setCapsuleQuickOpen(false);
    return resizeCapsuleQuick(false);
  }, [cancelQuickFocus, resizeCapsuleQuick]);

  const dismissQuickCaptureUi = useCallback(() => {
    setKeyboardFocus(false);
    cancelQuickFocus();
    setPopoverOpen(false);
    setCtxMenu(null);
    setInputFocused(false);
    setQuickTagConfirm(null);
    setWeekBoardAddDate(null);
    setWeekBoardAddText("");
    quickInputRef.current?.blur();
    capInputRef.current?.blur();
    weekBoardAddInputRef.current?.blur();
    if (capsuleQuickOpenRef.current) {
      capsuleQuickOpenRef.current = false;
      setCapsuleQuickOpen(false);
    }
  }, [cancelQuickFocus]);

  const isWeekView = flState.view === "week-compact" || flState.view === "week-board";
  const isMonthView = flState.view === "month-compact" || flState.view === "month-board";
  const isWideBoardView = flState.view === "week-board" || flState.view === "month-board";

  // Build visible month/week grid ranges; keep today / out-of-grid selectedDate as
  // separate single-day queries so browsing far periods never exceeds the 93-day backend cap.
  const monthCells = useMemo(() => buildMonthGrid(monthAnchor), [monthAnchor]);
  const weekDates = useMemo(() => buildWeekDates(weekAnchor), [weekAnchor]);
  const gridFrom = isWeekView ? (weekDates[0] ?? clock.date) : (monthCells[0]?.date ?? clock.date);
  const gridTo = isWeekView ? (weekDates[6] ?? clock.date) : (monthCells[monthCells.length - 1]?.date ?? clock.date);
  const extraTodayDate = clock.date < gridFrom || clock.date > gridTo ? clock.date : "";
  const extraSelectedDate =
    selectedDate !== clock.date && (selectedDate < gridFrom || selectedDate > gridTo) ? selectedDate : "";
  const occRanges = useMemo(
    () => buildFloatingOccurrenceRanges(gridFrom, gridTo, [extraTodayDate, extraSelectedDate]),
    [gridFrom, gridTo, extraTodayDate, extraSelectedDate],
  );

  const refreshData = useCallback(async () => {
    const seq = ++refreshSeqRef.current;
    try {
      const [snap, occBatches] = await Promise.all([
        getWorkspaceSnapshot(),
        Promise.all(occRanges.map((r) => listRecurringOccurrencesRange(r.from, r.to))),
      ]);
      if (seq !== refreshSeqRef.current) return;
      setTags(snap.tags);
      setNoteGroups(snap.noteGroups ?? []);
      setNotes(snap.notes ?? []);
      setTasks(snap.tasks.filter((t) => !t.cancelledAt));
      setSettings(parseSettingsMap(snap.settings));
      setSettingsLoaded(true);
      setLiveMainTheme(null);
      setOccurrences(mergeFloatingOccurrences(occBatches));
    } catch (err) {
      if (seq !== refreshSeqRef.current) return;
      showToast(`同步失败：${String(err)}`, true);
    }
  }, [occRanges, showToast]);

  // Initial load & clock tick
  useEffect(() => {
    void getFloatingState()
      .then((s) => {
        floatingViewRef.current = s.view;
        setFlState(s);
        if (s.view === "week-compact" || s.view === "week-board") {
          setLastWeekStyle(s.view);
        } else if (s.lastExpandedView === "week-compact" || s.lastExpandedView === "week-board") {
          setLastWeekStyle(s.lastExpandedView);
        }
        if (s.view === "month-compact" || s.view === "month-board") {
          setLastMonthStyle(s.view);
        } else if (s.lastExpandedView === "month-compact" || s.lastExpandedView === "month-board") {
          setLastMonthStyle(s.lastExpandedView);
        }
      })
      .catch(() => {});
    const timer = window.setInterval(() => setClock(shanghaiNowParts()), 20_000);
    return () => window.clearInterval(timer);
  }, []);

  const refreshDataRef = useRef(refreshData);
  refreshDataRef.current = refreshData;

  useEffect(() => {
    void refreshData();
  }, [refreshData, holidayKey]);

  // Cross-window realtime listeners
  useEffect(() => {
    let timer: number | null = null;
    let stopWorkspace: (() => void) | undefined;
    let stopFlState: (() => void) | undefined;
    let stopMainTheme: (() => void) | undefined;
    let stopQuick: (() => void) | undefined;
    let stopQuickDismiss: (() => void) | undefined;
    let stopSurfaceRefresh: (() => void) | undefined;
    let disposed = false;

    void onWorkspaceUpdated((restored) => {
      if (restored) setToast((current) => current?.undo ? null : current);
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        void refreshDataRef.current();
      }, 60);
    }).then((fn) => {
      if (disposed) fn();
      else stopWorkspace = fn;
    });

    void onMainThemeSynced((isDark) => {
      setLiveMainTheme(isDark ? "dark" : "light");
    }).then((fn) => {
      stopMainTheme = fn;
    });

    const onStorage = (ev: StorageEvent) => {
      if (ev.key !== THEME_BOOT_STORAGE_KEY) return;
      const next = readThemeBootCache();
      if (next) setLiveMainTheme(next);
    };
    window.addEventListener("storage", onStorage);

    void onFloatingStateUpdated((next) => {
      if (floatingViewRef.current !== next.view || next.visible === false) void closeCapsuleQuick();
      floatingViewRef.current = next.view;
      const inFlight = notesAnimRef.current !== null;
      if (
        inFlight &&
        (!next.visible ||
          next.dockCollapsed ||
          next.view === "capsule" ||
          next.view === "week-board" ||
          next.view === "month-board")
      ) {
        notesAnimSeqRef.current += 1;
        setNotesAnimState(null);
        setFlState(next);
      } else if (inFlight) {
        setFlState((prev) => ({
          ...next,
          notesOpen: prev.notesOpen,
          notesSide: prev.notesSide,
        }));
      } else {
        setFlState(next);
      }
      if (next.view === "week-compact" || next.view === "week-board") {
        setLastWeekStyle(next.view);
      }
      if (next.view === "month-compact" || next.view === "month-board") {
        setLastMonthStyle(next.view);
      }
    }).then((fn) => {
      stopFlState = fn;
    });

    void onFloatingQuickCapture(() => {
      if (disposed) return;
      setPopoverOpen(false);
      setCtxMenu(null);
      const capsule = floatingViewRef.current === "capsule";
      if (capsule) {
        capsuleQuickOpenRef.current = true;
        setCapsuleQuickOpen(true);
      }
      scheduleQuickFocus(capsule);
    }).then((fn) => {
      if (disposed) fn();
      else stopQuick = fn;
    });

    void onFloatingQuickCaptureDismiss(() => {
      if (disposed) return;
      dismissQuickCaptureUi();
    }).then((fn) => {
      if (disposed) fn();
      else stopQuickDismiss = fn;
    });

    void onFloatingSurfaceRefresh(() => {
      if (disposed) return;
      nudgeSurfacePaint();
    }).then((fn) => {
      if (disposed) fn();
      else stopSurfaceRefresh = fn;
    });

    return () => {
      disposed = true;
      cancelQuickFocus();
      if (repaintRafRef.current !== null) {
        window.cancelAnimationFrame(repaintRafRef.current);
        repaintRafRef.current = null;
      }
      if (suppressClickTimerRef.current !== null) {
        window.clearTimeout(suppressClickTimerRef.current);
        suppressClickTimerRef.current = null;
      }
      if (timer) window.clearTimeout(timer);
      window.removeEventListener("storage", onStorage);
      stopWorkspace?.();
      stopMainTheme?.();
      stopFlState?.();
      stopQuick?.();
      stopQuickDismiss?.();
      stopSurfaceRefresh?.();
    };
  }, [cancelQuickFocus, closeCapsuleQuick, dismissQuickCaptureUi, scheduleQuickFocus, nudgeSurfacePaint, setNotesAnimState]);

  // Close appearance popover on outside pointerdown, Escape key, or when the floating window loses focus
  useEffect(() => {
    if (!popoverOpen) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement;
      if (popoverRef.current?.contains(target) || settingsBtnRef.current?.contains(target)) return;
      setPopoverOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setPopoverOpen(false);
      }
    };
    const onWinBlur = () => setPopoverOpen(false);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", onWinBlur);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", onWinBlur);
    };
  }, [popoverOpen]);

  // Close header context menu on outside pointerdown, Escape key, or window blur
  useEffect(() => {
    if (!ctxMenu) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement;
      if (ctxMenuRef.current?.contains(target)) return;
      setCtxMenu(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setCtxMenu(null);
      }
    };
    const onWinBlur = () => setCtxMenu(null);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", onWinBlur);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", onWinBlur);
    };
  }, [ctxMenu]);

  // Clear stale input focus & overlays when switching views or losing window focus
  useEffect(() => {
    setInputFocused(false);
    setPopoverOpen(false);
    setCtxMenu(null);
    setQuickTagConfirm(null);
    setWeekBoardAddDate(null);
    setWeekBoardAddText("");
  }, [flState.view]);

  useEffect(() => {
    if (!weekBoardAddDate) return;
    const raf = window.requestAnimationFrame(() => weekBoardAddInputRef.current?.focus());
    return () => window.cancelAnimationFrame(raf);
  }, [weekBoardAddDate]);

  useEffect(() => {
    const onWinBlur = () => {
      setInputFocused(false);
      setKeyboardFocus(false);
      void closeCapsuleQuick();
    };
    const onClick = (e: MouseEvent) => {
      // A tag confirmation can unmount before this click reaches the document.
      if (e.composedPath().some((node) =>
        node instanceof Element && node.matches(".dw-fl-cap-quick, [data-fl-cap-quick-trigger]"),
      )) return;
      if (capsuleQuickOpenRef.current) void closeCapsuleQuick();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing || !capsuleQuickOpenRef.current) return;
      e.preventDefault();
      if (quickTagConfirmRef.current?.source === "capsule") {
        const caret = quickTagConfirmRef.current.candidate.end;
        setQuickTagConfirm(null);
        window.requestAnimationFrame(() => {
          const el = capInputRef.current;
          if (!el) return;
          el.focus();
          el.setSelectionRange(caret, caret);
        });
        return;
      }
      setQuickText("");
      void closeCapsuleQuick();
    };
    window.addEventListener("blur", onWinBlur);
    document.addEventListener("click", onClick);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("blur", onWinBlur);
      document.removeEventListener("click", onClick);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [closeCapsuleQuick]);

  useEffect(() => {
    const focused = () => {
      const el = document.activeElement;
      setKeyboardFocus(!!el?.closest(".dw-fl-root") &&
        (el.matches("input,textarea,select,[contenteditable],:focus-visible")));
    };
    const blur = () => queueMicrotask(focused);
    document.addEventListener("focusin", focused);
    document.addEventListener("focusout", blur);
    return () => {
      document.removeEventListener("focusin", focused);
      document.removeEventListener("focusout", blur);
    };
  }, []);

  // Hold side-docked window open while user has popover/context menu/capsule quick-capture open or input focused
  // (drag/resize sessions are tracked directly in Rust, avoiding pointer-release IPC races)
  useEffect(() => {
    const hold =
      popoverOpen ||
      ctxMenu !== null ||
      capsuleQuickOpen ||
      inputFocused ||
      notesFocusLocked ||
      notesAnim !== null ||
      keyboardFocus ||
      weekBoardAddDate !== null ||
      Boolean(quickTagConfirm) ||
      Boolean(pomoActions.dialog);
    const seq = ++dockHoldSeqRef.current;
    void setFloatingDockHold(hold, seq).catch(() => {});
  }, [popoverOpen, ctxMenu, capsuleQuickOpen, inputFocused, notesFocusLocked, notesAnim, keyboardFocus, weekBoardAddDate, Boolean(quickTagConfirm), Boolean(pomoActions.dialog)]);

  useEffect(() => {
    return () => {
      notesAnimSeqRef.current += 1;
      notesAnimRef.current = null;
    };
  }, []);

  useEffect(() => {
    const wasCollapsed = prevDockCollapsedRef.current;
    prevDockCollapsedRef.current = flState.dockCollapsed;
    if (flState.dockCollapsed) {
      if (!wasCollapsed || popoverOpen || ctxMenu || inputFocused || capsuleQuickOpen) {
        dismissQuickCaptureUi();
      }
    } else if (wasCollapsed) {
      nudgeSurfacePaint();
    }
  }, [flState.dockCollapsed, popoverOpen, ctxMenu, inputFocused, capsuleQuickOpen, dismissQuickCaptureUi, nudgeSurfacePaint]);

  const tagMap = useMemo(() => {
    const m = new Map<string, Tag>();
    for (const t of tags) m.set(t.id, t);
    return m;
  }, [tags]);

  const colorOf = useCallback(
    (tagId: string): EventBlockColor => resolveTaskColor(tagMap.get(tagId)),
    [tagMap],
  );

  // Build unified day entries (tasks + recurring occurrences) for any YYYY-MM-DD
  const getDayEntries = useCallback(
    (dateStr: string): DayEntry[] => {
      const list: DayEntry[] = [];
      for (const t of tasks) {
        if (t.mode === "timeline" && t.date === dateStr) {
          list.push({
            kind: "task",
            id: t.id,
            title: t.title,
            mode: "timeline",
            startMin: t.startMin,
            duration: t.duration,
            priority: t.priority,
            tagId: t.tagId,
            done: t.done,
            task: t,
          });
        } else if (t.mode === "flex" && t.dateStart <= dateStr && t.dateEnd >= dateStr) {
          list.push({
            kind: "task",
            id: t.id,
            title: t.title,
            mode: "flex",
            startMin: null,
            duration: t.duration,
            priority: t.priority,
            tagId: t.tagId,
            done: t.done,
            task: t,
          });
        }
      }
      for (const occ of occurrences) {
        if (occ.occurrenceDate !== dateStr || occ.skipped) continue;
        list.push({
          kind: "occurrence",
          id: occ.id,
          title: occ.title,
          mode: occ.mode,
          startMin: occ.startMin,
          duration: occ.duration,
          priority: occ.priority,
          tagId: occ.tagId,
          done: occ.done,
          occ,
        });
      }
      list.push(...scheduledSubtaskEntries(tasks, dateStr));
      list.sort((a, b) => {
        if (a.done !== b.done) return a.done ? 1 : -1;
        if (a.mode !== b.mode) return a.mode === "timeline" ? -1 : 1;
        return (a.startMin ?? 0) - (b.startMin ?? 0);
      });
      return list;
    },
    [tasks, occurrences],
  );

  const todayEntries = useMemo(() => getDayEntries(clock.date), [getDayEntries, clock.date]);
  const poolTasks = useMemo(() => tasks.filter((t) => t.mode === "pool" && !t.done), [tasks]);
  const p1PoolCount = useMemo(() => poolTasks.filter((t) => t.priority === "P1").length, [poolTasks]);
  const upcomingTasks = useMemo(() => selectUpcomingTasks(tasks, clock.date), [tasks, clock.date]);

  const activeNowEntry = useMemo(
    () =>
      todayEntries.find(
        (e) =>
          !e.done &&
          e.mode === "timeline" &&
          e.startMin !== null &&
          clock.minutes >= e.startMin &&
          clock.minutes < e.startMin + e.duration,
      ) ?? null,
    [todayEntries, clock.minutes],
  );

  const capsuleFocus = useMemo(() => {
    if (activeNowEntry) return { entry: activeNowEntry, isNow: true };
    const open = todayEntries.filter((e) => !e.done);
    const upcoming = open.find((e) => e.mode === "timeline" && e.startMin !== null && e.startMin > clock.minutes);
    const first = upcoming ?? open[0] ?? null;
    return { entry: first, isNow: false };
  }, [activeNowEntry, todayEntries, clock.minutes]);

  // Smooth pointer-capture drag via Win32 GetCursorPos + SetWindowPos (always visible while dragging!)
  const handleDragPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => {
      if (flState.locked || e.button !== 0) return;
      const targetEl = e.target as HTMLElement;
      if (targetEl.closest("button:not([data-fl-drag-passthrough]), input, form, [role='tablist']")) return;
      if (!isDesktopRuntime()) return;

      if (suppressClickTimerRef.current !== null) {
        window.clearTimeout(suppressClickTimerRef.current);
        suppressClickTimerRef.current = null;
      }
      suppressClickAfterDragRef.current = false;

      const elTarget = e.currentTarget;
      const pointerId = e.pointerId;
      const startX = e.clientX;
      const startY = e.clientY;
      const mac = isMacOS();
      let started = false;
      let cleanedUp = false;
      let rafId: number | null = null;
      let pendingUpdate = false;

      const scheduleUpdate = () => {
        if (pendingUpdate || cleanedUp) return;
        pendingUpdate = true;
        rafId = window.requestAnimationFrame(() => {
          pendingUpdate = false;
          if (cleanedUp) return;
          void updateFloatingDrag()
            .then((edge) => {
              if (!cleanedUp) setSnapPreview(edge);
            })
            .catch(() => {});
        });
      };

      const cleanup = () => {
        if (cleanedUp) return;
        cleanedUp = true;
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onPointerEnd);
        window.removeEventListener("pointercancel", onPointerEnd);
        window.removeEventListener("blur", cleanup);
        if (!mac) elTarget.removeEventListener("lostpointercapture", cleanup);
        if (rafId !== null) window.cancelAnimationFrame(rafId);
        try {
          if (elTarget.hasPointerCapture(pointerId)) elTarget.releasePointerCapture(pointerId);
        } catch {
          // ignore
        }
        setSnapPreview("none");
        if (started) {
          started = false;
          setInteracting(false);
          void endFloatingDrag().catch(() => {});
          suppressClickTimerRef.current = window.setTimeout(() => {
            suppressClickTimerRef.current = null;
            suppressClickAfterDragRef.current = false;
          }, 120);
        }
      };

      const onMove = (ev: PointerEvent) => {
        if (cleanedUp || ev.pointerId !== pointerId) return;
        if (ev.pointerType === "mouse" && (ev.buttons & 1) === 0) {
          cleanup();
          return;
        }
        if (!started) {
          if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 4) return;
          started = true;
          suppressClickAfterDragRef.current = true;
          if (notesAnimRef.current !== null) {
            notesAnimSeqRef.current += 1;
            setNotesAnimState(null);
          }
          setInteracting(true);
          try {
            // Capture only after crossing drag threshold so normal clicks on passthrough
            // header/capsule buttons are never retargeted to the parent container.
            elTarget.setPointerCapture(pointerId);
            if (!mac) elTarget.addEventListener("lostpointercapture", cleanup);
          } catch {
            // ignore capture error
          }
          void beginFloatingDrag()
            .then(() => {
              if (!cleanedUp) scheduleUpdate();
            })
            .catch(() => {});
          return;
        }
        scheduleUpdate();
      };

      const onPointerEnd = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        cleanup();
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onPointerEnd);
      window.addEventListener("pointercancel", onPointerEnd);
      window.addEventListener("blur", cleanup);
    },
    [flState.locked, setNotesAnimState],
  );

  // Edge/corner resize (vertical for lists; full 8-way width+height for Desktop Month Board)
  const handleResizePointerDown = useCallback(
    (edge: FloatingResizeEdge) => (e: ReactPointerEvent<HTMLDivElement>) => {
      if (flState.locked || e.button !== 0) return;
      if (!isDesktopRuntime()) return;
      e.preventDefault();
      e.stopPropagation();

      const elTarget = e.currentTarget;
      const pointerId = e.pointerId;
      let rafId: number | null = null;
      let pendingUpdate = false;
      let ended = false;

      if (notesAnimRef.current !== null) {
        notesAnimSeqRef.current += 1;
        setNotesAnimState(null);
      }
      setInteracting(true);
      try {
        elTarget.setPointerCapture(pointerId);
      } catch {
        // ignore
      }
      void beginFloatingResize(edge).catch(() => {});

      const onMove = () => {
        if (ended || pendingUpdate) return;
        pendingUpdate = true;
        rafId = window.requestAnimationFrame(() => {
          pendingUpdate = false;
          if (ended) return;
          void updateFloatingResize().catch(() => {});
        });
      };

      const mac = isMacOS();
      const cleanup = () => {
        if (ended) return;
        ended = true;
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", cleanup);
        window.removeEventListener("pointercancel", cleanup);
        if (!mac) elTarget.removeEventListener("lostpointercapture", cleanup);
        window.removeEventListener("blur", cleanup);
        if (rafId !== null) window.cancelAnimationFrame(rafId);
        try {
          if (elTarget.hasPointerCapture(pointerId)) elTarget.releasePointerCapture(pointerId);
        } catch {
          // ignore
        }
        setInteracting(false);
        void endFloatingResize().catch(() => {});
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", cleanup);
      window.addEventListener("pointercancel", cleanup);
      if (!mac) elTarget.addEventListener("lostpointercapture", cleanup);
      window.addEventListener("blur", cleanup);
    },
    [flState.locked, setNotesAnimState],
  );

  const handleOpenNotesWing = useCallback(async () => {
    if (flState.notesOpen || notesAnimRef.current !== null) return;
    const seq = ++notesAnimSeqRef.current;
    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    try {
      if (reducedMotion) {
        setNotesAnimState("opening");
        const snapped = await animateFloatingNotesWing("snap", true);
        if (seq !== notesAnimSeqRef.current) return;
        if (!snapped.notesOpen) {
          await animateFloatingNotesWing("finish", false).catch(() => {});
          setFlState(snapped);
          setNotesAnimState(null);
          return;
        }
        setFlState(snapped);
        await waitViewportAndPaint(true, () => Boolean(notesWingElRef.current));
        if (seq !== notesAnimSeqRef.current) return;
        const finalState = await animateFloatingNotesWing("finish", true);
        if (seq !== notesAnimSeqRef.current) return;
        setFlState(finalState);
        setNotesAnimState(null);
        return;
      }

      // Phase 1: Keep main pane 100% visible while native captures the freeze bridge (if x shifts)
      // and keeps Acrylic/vibrancy continuously active.
      setNotesAnimState("opening");
      const prepped = await animateFloatingNotesWing("prep", true);
      if (seq !== notesAnimSeqRef.current) return;
      if (!prepped.notesOpen) {
        await animateFloatingNotesWing("finish", false).catch(() => {});
        setFlState(prepped);
        setNotesAnimState(null);
        return;
      }

      // Phase 2: Mount the fixed-340px notes wing. When Windows has an active opaque freeze bridge
      // covering the stationary right pane, hide the underlying main pane and pre-paint the full
      // 340px left wing behind the bridge so the 60fps SetWindowPos glide has zero repaint lag.
      setFlState(prepped);
      if (prepped.notesBridged) {
        setNotesAnimState("glide-open-bridged");
        await waitDomAndPaint(() => Boolean(notesWingElRef.current), 2);
      } else {
        setNotesAnimState("glide-open");
        if (isMacOS()) {
          await waitViewportAndPaint(true, () => Boolean(notesWingElRef.current));
        } else {
          await waitDomAndPaint(() => Boolean(notesWingElRef.current), 2);
        }
      }
      if (seq !== notesAnimSeqRef.current) return;

      // Phase 3: Run 60fps native glide (SetWindowPos width glide on Windows, NSVisualEffectView
      // + rounded CALayer.mask glide on macOS).
      await animateFloatingNotesWing("slide", true);
      if (seq !== notesAnimSeqRef.current) return;

      // Phase 4: If Windows bridged the stationary right pane, restore main pane behind the still-
      // active opaque bridge and wait 2 painted frames before tearing down the bridge.
      if (prepped.notesBridged) {
        setNotesAnimState("glide-settle");
        await waitViewportAndPaint(true, () => Boolean(notesWingElRef.current));
        if (seq !== notesAnimSeqRef.current) return;
      }

      const finalState = await animateFloatingNotesWing("finish", true);
      if (seq !== notesAnimSeqRef.current) return;
      setFlState(finalState);
      setNotesAnimState(null);
    } catch (err) {
      if (seq !== notesAnimSeqRef.current) return;
      const fallback = await animateFloatingNotesWing("finish", false).catch(() => null);
      if (fallback) setFlState(fallback);
      setNotesAnimState(null);
      showToast(`展开便签侧栏失败：${String(err)}`, true);
    }
  }, [flState.notesOpen, setNotesAnimState, showToast]);

  const handleCloseNotesWing = useCallback(async () => {
    if (!flState.notesOpen || notesAnimRef.current !== null) return;
    const seq = ++notesAnimSeqRef.current;
    if (notesWingFlushRef.current) {
      await notesWingFlushRef.current();
    }
    if (seq !== notesAnimSeqRef.current) return;

    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    try {
      if (reducedMotion) {
        setNotesAnimState("closing");
        const snapped = await animateFloatingNotesWing("snap", false);
        if (seq !== notesAnimSeqRef.current) return;
        setFlState(snapped);
        await waitViewportAndPaint(false, () => !notesWingElRef.current);
        if (seq !== notesAnimSeqRef.current) return;
        const finalState = await animateFloatingNotesWing("finish", false);
        if (seq !== notesAnimSeqRef.current) return;
        setFlState(finalState);
        setNotesAnimState(null);
        return;
      }

      // Phase 1: Snapshot stationary right pane into non-cloaked bridge (Windows right-anchor)
      // while keeping native Acrylic/vibrancy and the left notes wing live.
      setNotesAnimState("closing");
      const prepped = await animateFloatingNotesWing("prep", false);
      if (seq !== notesAnimSeqRef.current) return;

      // Phase 2: Hide underlying main pane behind active Windows bridge before x moves right.
      if (prepped.notesBridged) {
        setNotesAnimState("glide-close-bridged");
        await waitDomAndPaint(undefined, 1);
      } else {
        setNotesAnimState("glide-close");
      }
      if (seq !== notesAnimSeqRef.current) return;

      // Phase 3: Run 60fps native retract glide 704 -> 364.
      const shrunk = await animateFloatingNotesWing("slide", false);
      if (seq !== notesAnimSeqRef.current) return;
      setFlState(shrunk);

      // Phase 4: Restore main pane behind bridge (Windows right-anchor / macOS bridged resize)
      // and wait 2 painted 364px frames before removing the bridge.
      if (prepped.notesBridged || isMacOS()) {
        setNotesAnimState("glide-settle");
        await waitViewportAndPaint(false, () => !notesWingElRef.current);
        if (seq !== notesAnimSeqRef.current) return;
      }

      const finalState = await animateFloatingNotesWing("finish", false);
      if (seq !== notesAnimSeqRef.current) return;
      setFlState(finalState);
      setNotesAnimState(null);
    } catch (err) {
      if (seq !== notesAnimSeqRef.current) return;
      const fallback = await animateFloatingNotesWing("finish", false).catch(() => null);
      if (fallback) setFlState(fallback);
      setNotesAnimState(null);
      showToast(`收起便签侧栏失败：${String(err)}`, true);
    }
  }, [flState.notesOpen, setNotesAnimState, showToast]);

  const handleToggleNotesWing = useCallback(async () => {
    setPopoverOpen(false);
    setCtxMenu(null);
    if (notesAnimRef.current !== null) {
      return;
    }
    if (flState.notesOpen) {
      await handleCloseNotesWing();
      return;
    }
    await handleOpenNotesWing();
  }, [flState.notesOpen, handleCloseNotesWing, handleOpenNotesWing]);

  const handleWingCreateNote = useCallback(async (input: NoteInput): Promise<Note> => {
    const saved = await createNote(input);
    setNotes((prev) => [saved, ...prev.filter((n) => n.id !== saved.id)]);
    return saved;
  }, []);

  const handleWingUpdateNote = useCallback(
    async (noteId: string, input: NoteInput, expectedUpdatedAt: string): Promise<Note> => {
      const saved = await updateNote(noteId, input, expectedUpdatedAt);
      setNotes((prev) => prev.map((n) => (n.id === saved.id ? saved : n)));
      return saved;
    },
    [],
  );

  const handleWingDeleteNote = useCallback(async (noteId: string): Promise<Note> => {
    const deleted = await softDeleteNote(noteId);
    setNotes((prev) => prev.filter((n) => n.id !== noteId));
    return deleted;
  }, []);

  const handleWingRestoreNote = useCallback(async (noteId: string): Promise<Note> => {
    const restored = await restoreNote(noteId);
    setNotes((prev) =>
      [restored, ...prev.filter((n) => n.id !== restored.id)].sort(
        (a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt),
      ),
    );
    return restored;
  }, []);

  // View & Preference mutations
  const switchView = useCallback(async (nextView: FloatingView) => {
    setPopoverOpen(false);
    setCtxMenu(null);
    if (nextView === "capsule" || nextView === "week-board" || nextView === "month-board") {
      notesAnimSeqRef.current += 1;
      if (notesWingFlushRef.current) {
        await notesWingFlushRef.current();
      }
      setNotesAnimState(null);
    }
    if (nextView === "week-compact" || nextView === "week-board") {
      setLastWeekStyle(nextView);
    }
    if (nextView === "month-compact" || nextView === "month-board") {
      setLastMonthStyle(nextView);
    }
    await closeCapsuleQuick();
    try {
      const updated = await setFloatingView(nextView);
      setFlState(updated);
    } catch (err) {
      showToast(`切换视图失败：${String(err)}`, true);
    }
  }, [closeCapsuleQuick, showToast]);

  const toggleCapsuleQuick = useCallback(() => {
    if (capsuleQuickOpenRef.current) {
      void closeCapsuleQuick();
      return;
    }
    capsuleQuickOpenRef.current = true;
    setCapsuleQuickOpen(true);
    const resize = resizeCapsuleQuick(true);
    scheduleQuickFocus(true);
    return resize;
  }, [closeCapsuleQuick, resizeCapsuleQuick, scheduleQuickFocus]);

  const handleToggleLayer = useCallback(
    async (nextLayer?: FloatingLayer) => {
      const target = nextLayer ?? (flState.layer === "desktop" ? "top" : "desktop");
      try {
        const updated = await setFloatingLayer(target);
        setFlState(updated);
      } catch (err) {
        showToast(`切换层级失败：${String(err)}`, true);
      }
    },
    [flState.layer, showToast],
  );

  const handleUpdateAppearance = useCallback(
    async (opacity: number, hoverClarify: boolean) => {
      setFlState((prev) => ({ ...prev, opacity, hoverClarify }));
      try {
        const updated = await setFloatingAppearance(opacity, hoverClarify);
        setFlState(updated);
      } catch (err) {
        showToast(`保存外观失败：${String(err)}`, true);
      }
    },
    [showToast],
  );

  const handleUpdateTheme = useCallback(
    async (theme: FloatingTheme) => {
      if (theme === flState.theme) return;
      setFlState((prev) => ({ ...prev, theme }));
      try {
        const updated = await setFloatingTheme(theme);
        setFlState(updated);
      } catch (err) {
        showToast(`切换外观模式失败：${String(err)}`, true);
      }
    },
    [flState.theme, showToast],
  );

  const handleToggleLocked = useCallback(async () => {
    try {
      const updated = await setFloatingLocked(!flState.locked);
      setFlState(updated);
    } catch (err) {
      showToast(`更新锁定状态失败：${String(err)}`, true);
    }
  }, [flState.locked, showToast]);

  const handleToggleEdgeSnap = useCallback(async () => {
    try {
      const updated = await setFloatingEdgeSnap(!flState.edgeSnap);
      setFlState(updated);
    } catch (err) {
      showToast(`更新边缘吸附失败：${String(err)}`, true);
    }
  }, [flState.edgeSnap, showToast]);

  const handleExpandDock = useCallback(async () => {
    try {
      const updated = await expandFloatingDock();
      setFlState(updated);
    } catch {
      // ignore expand error
    }
  }, []);

  const handleUndock = useCallback(async () => {
    setCtxMenu(null);
    try {
      const updated = await undockFloatingWindow();
      setFlState(updated);
    } catch (err) {
      showToast(`脱离屏幕边缘失败：${String(err)}`, true);
    }
  }, [showToast]);

  const isSelectedDateCaptureView = flState.view === "month-compact" || flState.view === "week-compact";
  const activeTargetDate = isSelectedDateCaptureView ? selectedDate : clock.date;
  const headerTargetDate = isMonthView
    ? (selectedDate.slice(0, 7) === monthAnchor.slice(0, 7) ? selectedDate : monthAnchor)
    : isWeekView
      ? (weekDates.includes(selectedDate) ? selectedDate : weekAnchor)
      : clock.date;

  const handleOpenMain = useCallback(async (taskId?: string, dateOverride?: string) => {
    setPopoverOpen(false);
    setCtxMenu(null);
    const viewTarget = isMonthView ? "month" : isWeekView ? "week" : "day";
    try {
      await openMainWindowFocus(dateOverride ?? headerTargetDate, taskId, viewTarget);
    } catch {
      // ignore
    }
  }, [headerTargetDate, isMonthView, isWeekView]);

  const handleOpenCtxMenu = useCallback((e: ReactMouseEvent<HTMLElement>) => {
    e.preventDefault();
    setPopoverOpen(false);
    const paneEl = e.currentTarget.closest(".dw-fl-main-pane") as HTMLElement | null;
    const rect = paneEl?.getBoundingClientRect() ?? surfaceRef.current?.getBoundingClientRect();
    const menuW = 186;
    const menuH = 320;
    const rawX = rect ? e.clientX - rect.left : e.clientX;
    const rawY = rect ? e.clientY - rect.top : e.clientY;
    const maxX = rect ? Math.max(8, rect.width - menuW - 8) : 140;
    const maxY = rect ? Math.max(44, rect.height - menuH - 8) : 180;
    setCtxMenu({
      x: Math.max(8, Math.min(rawX, maxX)),
      y: Math.max(36, Math.min(rawY, maxY)),
    });
  }, []);

  // Task / Occurrence mutations
  const handleToggleEntryDone = useCallback(
    async (entry: DayEntry) => {
      if (entry.kind === "task" && entry.task) {
        const task = entry.task;
        const nextDone = !task.done;
        try {
          const saved = await updateTask(task.id, { ...toTaskInput(task), done: nextDone });
          setTasks((prev) => prev.map((t) => (t.id === saved.id ? saved : t)));
          showToast(
            nextDone ? `已完成「${task.title}」` : `已恢复「${task.title}」`,
            false,
            async () => {
              const reverted = await updateTask(task.id, { ...toTaskInput(saved), done: task.done });
              setTasks((prev) => prev.map((t) => (t.id === reverted.id ? reverted : t)));
            },
          );
        } catch (err) {
          showToast(`更新失败：${String(err)}`, true);
        }
      } else if (entry.kind === "subtask" && entry.task && entry.subtask) {
        const { task, subtask } = entry;
        const nextDone = !subtask.done;
        try {
          const saved = await setSubtaskDone(task.id, subtask.id, nextDone);
          setTasks((prev) => prev.map((t) => (t.id === saved.id ? saved : t)));
          showToast(
            nextDone ? `已完成「${subtask.text}」` : `已恢复「${subtask.text}」`,
            false,
            async () => {
              const reverted = await setSubtaskDone(task.id, subtask.id, subtask.done);
              setTasks((prev) => prev.map((t) => (t.id === reverted.id ? reverted : t)));
            },
          );
        } catch (err) {
          showToast(`更新子任务失败：${String(err)}`, true);
        }
      } else if (entry.kind === "occurrence" && entry.occ) {
        const occ = entry.occ;
        const nextDone = !occ.done;
        try {
          const updated = await setRecurringOccurrenceState({
            ruleId: occ.ruleId,
            occurrenceDate: occ.occurrenceDate,
            done: nextDone,
          });
          setOccurrences((prev) => prev.map((o) => (o.id === updated.id ? updated : o)));
          showToast(
            nextDone ? `已完成「${occ.title}」` : `已恢复「${occ.title}」`,
            false,
            async () => {
              const reverted = await setRecurringOccurrenceState({
                ruleId: occ.ruleId,
                occurrenceDate: occ.occurrenceDate,
                done: occ.done,
              });
              setOccurrences((prev) => prev.map((o) => (o.id === reverted.id ? reverted : o)));
            },
          );
        } catch (err) {
          showToast(`更新重复事项失败：${String(err)}`, true);
        }
      }
    },
    [showToast],
  );

  const saveSubtasks = useCallback(
    async (task: Task, nextSubtasks: Task["subtasks"]) => {
      setSavingSubtasks(true);
      try {
        const saved = await updateTask(task.id, { ...toTaskInput(task), subtasks: nextSubtasks });
        setTasks((prev) => prev.map((t) => (t.id === saved.id ? saved : t)));
      } catch (err) {
        showToast(`更新子任务失败：${String(err)}`, true);
      } finally {
        setSavingSubtasks(false);
      }
    },
    [showToast],
  );
  const handleToggleSubtaskDone = useCallback(async (task: Task, subtaskId: string) => {
    const currentTask = tasks.find((item) => item.id === task.id) ?? task;
    const subtask = currentTask.subtasks.find((item) => item.id === subtaskId);
    if (!subtask || savingSubtasks) return;
    setSavingSubtasks(true);
    try {
      const saved = await setSubtaskDone(task.id, subtaskId, !subtask.done);
      setTasks((prev) => prev.map((item) => (item.id === saved.id ? saved : item)));
    } catch (error) {
      showToast(`更新子任务失败：${String(error)}`, true);
      void refreshData();
    } finally {
      setSavingSubtasks(false);
    }
  }, [tasks, savingSubtasks, showToast, refreshData]);

  const handleToggleOccurrenceSubtaskDone = useCallback(async (occ: RecurringOccurrence, subtaskId: string) => {
    const currentOcc = occurrences.find((item) => item.id === occ.id) ?? occ;
    const subtask = (currentOcc.subtasks ?? []).find((item) => item.id === subtaskId);
    if (!subtask || savingSubtasks) return;
    setSavingSubtasks(true);
    try {
      const saved = await setRecurringOccurrenceSubtaskDone(
        currentOcc.ruleId,
        currentOcc.occurrenceDate,
        subtaskId,
        !subtask.done,
      );
      setOccurrences((prev) => prev.map((item) => (item.id === saved.id ? saved : item)));
    } catch (error) {
      showToast(`更新重复子任务失败：${String(error)}`, true);
      void refreshData();
    } finally {
      setSavingSubtasks(false);
    }
  }, [occurrences, savingSubtasks, showToast, refreshData]);

  const handleDeferEntry = useCallback(
    async (entry: DayEntry) => {
      if (entry.mode !== "timeline" || entry.startMin === null) return;
      const origStart = entry.startMin;
      const nextStart = Math.min(24 * 60 - Math.max(15, entry.duration), origStart + 15);
      if (nextStart === origStart) return;

      if (entry.kind === "task" && entry.task) {
        const task = entry.task;
        try {
          const saved = await updateTask(task.id, { ...toTaskInput(task), startMin: nextStart });
          setTasks((prev) => prev.map((t) => (t.id === saved.id ? saved : t)));
          showToast(`已顺延至 ${fmtMinutes(nextStart)}`, false, async () => {
            const reverted = await updateTask(task.id, { ...toTaskInput(saved), startMin: origStart });
            setTasks((prev) => prev.map((t) => (t.id === reverted.id ? reverted : t)));
          });
        } catch (err) {
          showToast(`顺延失败：${String(err)}`, true);
        }
      } else if (entry.kind === "subtask" && entry.task && entry.subtask?.schedule) {
        const task = entry.task;
        const subtask = entry.subtask;
        const prevSchedule = entry.subtask.schedule;
        try {
          const saved = await setSubtaskSchedule(task.id, subtask.id, { ...prevSchedule, startMin: nextStart });
          setTasks((prev) => prev.map((t) => (t.id === saved.id ? saved : t)));
          showToast(`已顺延至 ${fmtMinutes(nextStart)}`, false, async () => {
            const reverted = await setSubtaskSchedule(task.id, subtask.id, prevSchedule);
            setTasks((prev) => prev.map((t) => (t.id === reverted.id ? reverted : t)));
          });
        } catch (err) {
          showToast(`顺延失败：${String(err)}`, true);
        }
      } else if (entry.kind === "occurrence" && entry.occ) {
        const occ = entry.occ;
        try {
          const res = await rescheduleRecurringOccurrence({
            ruleId: occ.ruleId,
            occurrenceDate: occ.occurrenceDate,
            startMin: nextStart,
            duration: occ.duration,
            scope: "single",
          });
          setOccurrences((prev) => prev.map((o) => (o.id === res.occurrence.id ? res.occurrence : o)));
          showToast(`本次已顺延至 ${fmtMinutes(nextStart)}`, false, async () => {
            const reverted = await setRecurringOccurrenceState({
              ruleId: occ.ruleId,
              occurrenceDate: occ.occurrenceDate,
              overrideStartMin: origStart,
              overrideDuration: occ.duration,
            });
            setOccurrences((prev) => prev.map((o) => (o.id === reverted.id ? reverted : o)));
          });
        } catch (err) {
          showToast(`顺延重复事项失败：${String(err)}`, true);
        }
      }
    },
    [showToast],
  );

  const handleSchedulePoolTask = useCallback(
    async (task: Task, targetDate: string) => {
      const targetEntries = getDayEntries(targetDate);
      const existingBlocks = targetEntries
        .filter((e) => !e.done && e.mode === "timeline" && e.startMin !== null)
        .map((e) => ({ startMin: e.startMin as number, duration: e.duration }));
      const preferredStartMin = targetDate === clock.date ? Math.max(clock.minutes, 9 * 60) : 9 * 60;
      const slot = findAvailableSlot(
        existingBlocks,
        task.duration || resolveTimedDuration(settings.defaultDuration),
        {
          preferredStartMin,
          snapStep: settings.snapStep,
        },
      );
      try {
        const saved = await updateTask(task.id, {
          ...toTaskInput(task),
          mode: "timeline",
          date: targetDate,
          startMin: slot,
          dateStart: targetDate,
          dateEnd: targetDate,
        });
        setTasks((prev) => prev.map((t) => (t.id === saved.id ? saved : t)));
        const dateLabel =
          targetDate === clock.date
            ? "今日"
            : `${parseDateParts(targetDate).month}/${parseDateParts(targetDate).day}`;
        showToast(`已排入${dateLabel} ${fmtMinutes(slot)}`, false, async () => {
          const reverted = await updateTask(task.id, toTaskInput(task));
          setTasks((prev) => prev.map((t) => (t.id === reverted.id ? reverted : t)));
        });
      } catch (err) {
        showToast(`排入失败：${String(err)}`, true);
      }
    },
    [getDayEntries, settings.defaultDuration, settings.snapStep, clock.minutes, clock.date, showToast],
  );

  const handleTogglePoolDone = useCallback(
    async (task: Task) => {
      try {
        const saved = await updateTask(task.id, { ...toTaskInput(task), done: true });
        setTasks((prev) => prev.map((t) => (t.id === saved.id ? saved : t)));
        showToast(`已完成「${task.title}」`, false, async () => {
          const reverted = await updateTask(task.id, { ...toTaskInput(saved), done: false });
          setTasks((prev) => prev.map((t) => (t.id === reverted.id ? reverted : t)));
        });
      } catch (err) {
        showToast(`更新失败：${String(err)}`, true);
      }
    },
    [showToast],
  );

  const parsedPreview = useMemo(() => {
    const clean = quickText.trim();
    if (!clean || quickMode !== "task") return null;
    const defaultDate = isSelectedDateCaptureView ? selectedDate : clock.date;
    const parsed = parseQuickCapture(clean, tags, settings.defaultDuration, settings.snapStep, {
      todayDate: clock.date,
      defaultDate,
    });
    const resolvedDate = parsed.targetDate ?? defaultDate;
    const forceDateFlex =
      !parsed.datePrefix &&
      isSelectedDateCaptureView &&
      selectedDate !== clock.date &&
      parsed.mode === "pool";
    return {
      ...parsed,
      targetDate: resolvedDate,
      mode: forceDateFlex ? ("flex" as const) : parsed.mode,
    };
  }, [quickText, quickMode, tags, settings.defaultDuration, settings.snapStep, isSelectedDateCaptureView, selectedDate, clock.date]);

  const parsedNotePreview = useMemo(() => {
    const clean = quickText.trim();
    if (!clean || quickMode !== "note") return null;
    return parseQuickNoteCapture(clean, noteGroups, { todayDate: clock.date });
  }, [quickText, quickMode, noteGroups, clock.date]);

  const toggleQuickMode = useCallback((fromCapsule: boolean) => {
    setQuickMode((prev) => (prev === "task" ? "note" : "task"));
    setQuickTagConfirm(null);
    setQuickAcDismissed(false);
    setQuickAcIndex(0);
    window.requestAnimationFrame(() => (fromCapsule ? capInputRef : quickInputRef).current?.focus());
  }, []);

  const openQuickTagConfirm = useCallback(
    (
      source: "quick" | "capsule" | "week-board",
      candidate: PendingQuickTagCandidate,
      intent: "submit" | "insert",
      colDate?: string,
      submitAfterCreate = false,
    ) => {
      setQuickAcDismissed(true);
      setQuickTagConfirm({
        source,
        colDate,
        candidate,
        intent,
        submitAfterCreate,
        color: candidate.inheritedColor ?? "blue",
      });
    },
    [],
  );

  const handleCancelQuickTagCreate = useCallback(() => {
    const current = quickTagConfirmRef.current;
    setQuickTagConfirm(null);
    if (!current) return;
    window.requestAnimationFrame(() => {
      const el =
        current.source === "capsule"
          ? capInputRef.current
          : current.source === "week-board"
            ? weekBoardAddInputRef.current
            : quickInputRef.current;
      if (!el) return;
      el.focus();
      const pos = Math.min(current.candidate.end, el.value.length);
      el.setSelectionRange(pos, pos);
    });
  }, []);

  const handleSelectQuickAutocomplete = useCallback(
    (item: QuickAutocompleteItem, fromCapsule: boolean) => {
      if (!quickAcMatch) return;
      const applied = applyQuickAutocomplete(quickText, quickAcMatch.triggerStart, quickAcMatch.triggerEnd, item);
      setQuickTagConfirm(null);
      setQuickText(applied.value);
      setQuickCaret(applied.nextCaret);
      setQuickAcIndex(0);
      setQuickAcDismissed(false);
      window.requestAnimationFrame(() => {
        const el = (fromCapsule ? capInputRef : quickInputRef).current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(applied.nextCaret, applied.nextCaret);
      });
    },
    [quickAcMatch, quickText],
  );

  const formatPreviewDateChip = useCallback(
    (dateStr: string, prefix: string | null) => {
      if (dateStr === clock.date) return "今日";
      const parts = parseDateParts(dateStr);
      const md = dateStr.slice(0, 4) !== clock.date.slice(0, 4)
        ? `${parts.year}/${parts.month}/${parts.day}`
        : `${parts.month}/${parts.day}`;
      if (prefix && !/\d/.test(prefix)) return `${prefix} ${md}`;
      return md;
    },
    [clock.date],
  );

  const executeQuickTaskSubmit = useCallback(
    async (raw: string, fromCapsule: boolean, extraTags?: Tag[]) => {
      const effectiveTags = extraTags?.length
        ? [...tags, ...extraTags.filter((tag) => !tags.some((t) => t.id === tag.id))]
        : tags;
      const today = shanghaiNowParts().date;
      const fallbackDate = fromCapsule ? today : activeTargetDate;
      const parsed = parseQuickCapture(raw, effectiveTags, settings.defaultDuration, settings.snapStep, {
        todayDate: today,
        defaultDate: fallbackDate,
      });
      const targetDate = parsed.targetDate ?? fallbackDate;
      const effectiveMode =
        !fromCapsule &&
        !parsed.datePrefix &&
        isSelectedDateCaptureView &&
        targetDate !== today &&
        parsed.mode === "pool"
          ? "flex"
          : parsed.mode;
      const created = await createTask({
        title: parsed.title,
        note: "",
        mode: effectiveMode,
        tagId: parsed.tagId,
        priority: parsed.priority,
        done: false,
        date: targetDate,
        startMin: parsed.startMin,
        duration: parsed.duration,
        dateStart: targetDate,
        dateEnd: targetDate,
        subtasks: [],
      });
      setTasks((prev) => [created, ...prev]);
      setQuickText("");
      setQuickCaret(0);
      setQuickAcDismissed(false);
      setQuickTagConfirm(null);
      if (effectiveMode === "pool" && (flState.view === "today" || isSelectedDateCaptureView)) {
        setFooterTab("pool");
        setPoolOpen(true);
      }
      if (fromCapsule) {
        await closeCapsuleQuick();
      } else {
        const dateHint =
          effectiveMode === "pool"
            ? " · 待安排"
            : targetDate !== today
              ? ` · ${formatDateShortCn(targetDate)}`
              : "";
        showToast(`已录入「${created.title}」${dateHint}`);
      }
    },
    [
      tags,
      activeTargetDate,
      settings.defaultDuration,
      settings.snapStep,
      isSelectedDateCaptureView,
      flState.view,
      closeCapsuleQuick,
      showToast,
    ],
  );

  const handleSubmitQuick = useCallback(
    async (e: FormEvent, fromCapsule: boolean) => {
      e.preventDefault();
      const raw = quickText.trim();
      if (!raw || submitting) return;
      if (quickMode === "task") {
        const today = shanghaiNowParts().date;
        const fallbackDate = fromCapsule ? today : activeTargetDate;
        const parsed = parseQuickCapture(quickText, tags, settings.defaultDuration, settings.snapStep, {
          todayDate: today,
          defaultDate: fallbackDate,
        });
        if (parsed.pendingNewTag) {
          openQuickTagConfirm(
            fromCapsule ? "capsule" : "quick",
            parsed.pendingNewTag,
            "submit",
            undefined,
            parsed.hasTitleWithoutPendingTag,
          );
          return;
        }
      }
      setSubmitting(true);
      try {
        const today = shanghaiNowParts().date;
        if (quickMode === "note") {
          const parsedNote = parseQuickNoteCapture(raw, noteGroups, { todayDate: today });
          if (!parsedNote.hasContent) {
            showToast("请输入笔记内容", true);
            return;
          }
          const createdNote = await createNote({
            title: "",
            content: parsedNote.content,
            tagId: "",
            groupId: parsedNote.groupId,
            pinned: false,
            linkedDate: parsedNote.linkedDate ?? today,
          });
          setNotes((prev) => [createdNote, ...prev.filter((n) => n.id !== createdNote.id)]);
          setQuickText("");
          setQuickCaret(0);
          setQuickAcDismissed(false);
          if (fromCapsule) {
            await closeCapsuleQuick();
          } else {
            const groupSuffix = parsedNote.groupName ? ` · ${parsedNote.groupName}` : "";
            showToast(`已记笔记「${parsedNote.displayTitle}」${groupSuffix}`);
          }
          return;
        }
        await executeQuickTaskSubmit(raw, fromCapsule);
      } catch (err) {
        showToast(`录入失败：${String(err)}`, true);
      } finally {
        setSubmitting(false);
      }
    },
    [
      quickText,
      quickMode,
      noteGroups,
      submitting,
      tags,
      settings.defaultDuration,
      settings.snapStep,
      activeTargetDate,
      openQuickTagConfirm,
      executeQuickTaskSubmit,
      closeCapsuleQuick,
      showToast,
    ],
  );

  const executeWeekBoardInlineSubmit = useCallback(
    async (raw: string, colDate: string, extraTags?: Tag[]) => {
      const effectiveTags = extraTags?.length
        ? [...tags, ...extraTags.filter((tag) => !tags.some((t) => t.id === tag.id))]
        : tags;
      const today = shanghaiNowParts().date;
      const parsed = parseQuickCapture(raw, effectiveTags, settings.defaultDuration, settings.snapStep, {
        todayDate: today,
        defaultDate: colDate,
      });
      const targetDate = parsed.targetDate ?? colDate;
      const effectiveMode = !parsed.datePrefix && parsed.mode === "pool" ? "flex" : parsed.mode;
      const created = await createTask({
        title: parsed.title,
        note: "",
        mode: effectiveMode,
        tagId: parsed.tagId,
        priority: parsed.priority,
        done: false,
        date: targetDate,
        startMin: parsed.startMin,
        duration: parsed.duration,
        dateStart: targetDate,
        dateEnd: targetDate,
        subtasks: [],
      });
      setTasks((prev) => [created, ...prev]);
      setQuickTagConfirm(null);
      setWeekBoardAddDate(null);
      setWeekBoardAddText("");
      showToast(`已录入「${created.title}」· ${formatDateShortCn(targetDate)}`);
    },
    [tags, settings.defaultDuration, settings.snapStep, showToast],
  );

  const handleSubmitWeekBoardInline = useCallback(
    async (e: FormEvent, colDate: string) => {
      e.preventDefault();
      const raw = weekBoardAddText.trim();
      if (!raw || submitting) return;
      const today = shanghaiNowParts().date;
      const parsed = parseQuickCapture(weekBoardAddText, tags, settings.defaultDuration, settings.snapStep, {
        todayDate: today,
        defaultDate: colDate,
      });
      if (parsed.pendingNewTag) {
        openQuickTagConfirm(
          "week-board",
          parsed.pendingNewTag,
          "submit",
          colDate,
          parsed.hasTitleWithoutPendingTag,
        );
        return;
      }
      setSubmitting(true);
      try {
        await executeWeekBoardInlineSubmit(raw, colDate);
      } catch (err) {
        showToast(`录入失败：${String(err)}`, true);
      } finally {
        setSubmitting(false);
      }
    },
    [
      weekBoardAddText,
      submitting,
      tags,
      settings.defaultDuration,
      settings.snapStep,
      openQuickTagConfirm,
      executeWeekBoardInlineSubmit,
      showToast,
    ],
  );

  const handleConfirmQuickTagCreate = useCallback(async (current = quickTagConfirmRef.current) => {
    if (!current || submitting) return;
    const { source, candidate, color, colDate, submitAfterCreate } = current;
    setSubmitting(true);
    try {
      let created: Tag;
      let added: Tag[];
      try {
        const res = await createTagWithParent(
          candidate.name,
          color,
          candidate.parentId || undefined,
          candidate.parentName,
        );
        created = res.created;
        added = res.added;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        showToast(`新增标签失败：${message}`, true);
        return;
      }

      setTags((prev) => [...prev, ...added.filter((tag) => !prev.some((t) => t.id === tag.id))]);

      const input = source === "week-board" ? weekBoardAddInputRef : source === "capsule" ? capInputRef : quickInputRef;
      const text = source === "week-board" ? weekBoardAddText : quickText;
      const replaced = replacePendingQuickTagToken(
        text,
        candidate,
        created,
        input.current?.selectionStart ?? undefined,
      );

      if (submitAfterCreate && replaced.value.trim()) {
        if (source !== "week-board" || colDate) {
          try {
            if (source === "week-board") {
              await executeWeekBoardInlineSubmit(replaced.value.trim(), colDate as string, added);
            } else {
              await executeQuickTaskSubmit(replaced.value.trim(), source === "capsule", added);
            }
            return;
          } catch (err) {
            if (source === "week-board") {
              setWeekBoardAddText(replaced.value);
            } else {
              setQuickText(replaced.value);
              setQuickCaret(replaced.nextCaret);
            }
            setQuickTagConfirm(null);
            showToast(`录入失败：${String(err)}`, true);
            window.requestAnimationFrame(() => {
              const el = input.current;
              if (!el) return;
              el.focus();
              el.setSelectionRange(replaced.nextCaret, replaced.nextCaret);
            });
            return;
          }
        }
      }

      if (source === "week-board") {
        setWeekBoardAddText(replaced.value);
      } else {
        setQuickAcDismissed(true);
        setQuickText(replaced.value);
        setQuickCaret(replaced.nextCaret);
      }
      setQuickTagConfirm(null);
      if (source !== "capsule") {
        showToast(added.length === 2
          ? `已新增标签 #${added[0].name} / ${created.name}`
          : created.parentId ? `已新增二级标签 #${created.name}` : `已新增标签 #${created.name}`);
      }
      window.requestAnimationFrame(() => {
        const el = input.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(replaced.nextCaret, replaced.nextCaret);
      });
    } finally {
      setSubmitting(false);
    }
  }, [
    submitting,
    weekBoardAddText,
    quickText,
    executeWeekBoardInlineSubmit,
    executeQuickTaskSubmit,
    showToast,
  ]);

  const tagAction = useQuickTagAction(quickAcMatch, activeQuickAcIndex, setQuickAcIndex, submitting, (candidate, color) =>
    void handleConfirmQuickTagCreate({
      source: flState.view === "capsule" ? "capsule" : "quick",
      candidate, color, intent: "insert", submitAfterCreate: false,
    }),
  );

  const handleKeepPlainTextQuickTag = useCallback(async () => {
    const current = quickTagConfirmRef.current;
    if (!current || submitting) return;
    setQuickTagConfirm(null);
    setSubmitting(true);
    try {
      if (current.source === "week-board") {
        if (current.colDate && weekBoardAddText.trim()) {
          await executeWeekBoardInlineSubmit(weekBoardAddText.trim(), current.colDate);
        }
      } else if (quickText.trim()) {
        await executeQuickTaskSubmit(quickText.trim(), current.source === "capsule");
      }
    } catch (err) {
      showToast(`录入失败：${String(err)}`, true);
    } finally {
      setSubmitting(false);
    }
  }, [submitting, weekBoardAddText, quickText, executeWeekBoardInlineSubmit, executeQuickTaskSubmit, showToast]);

  const systemPrefersDark = useSystemPrefersDark();
  const mainResolvedTheme = useMemo(
    () => liveMainTheme ?? resolveThemeMode(settings.themeMode, systemPrefersDark),
    [liveMainTheme, settings.themeMode, systemPrefersDark],
  );
  const effectiveTheme = useMemo(
    () => resolveFloatingTheme(flState.theme, mainResolvedTheme),
    [flState.theme, mainResolvedTheme],
  );

  useEffect(() => {
    document.documentElement.dataset.theme = effectiveTheme;
    document.documentElement.style.colorScheme = effectiveTheme;
  }, [effectiveTheme]);

  useEffect(() => {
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

  useEffect(() => {
    if (!settingsLoaded || flState.theme !== "follow_main") return;
    void syncMainWindowTheme(mainResolvedTheme).catch(() => {});
  }, [settingsLoaded, flState.theme, mainResolvedTheme]);

  const macPlatform = useMemo(() => isMacOS(), []);

  // On desktop, Windows uses SWCA Acrylic while macOS uses full-alpha NSVisualEffectView (HUDWindow);
  // layer a calibrated CSS veil that scales with opacity so both platforms keep crisp frosted glass.
  const rootStyle = useMemo(() => {
    const { base, hover } = computeFloatingSurfaceAlphas(
      flState.opacity,
      effectiveTheme === "dark",
      isDesktopRuntime(),
      macPlatform,
    );
    return {
      "--fl-base-alpha": base.toFixed(2),
      "--fl-hover-alpha": hover.toFixed(2),
    } as CSSProperties;
  }, [flState.opacity, effectiveTheme, macPlatform]);

  // Compact month grid uses 5 rows if last row is entirely next month, else 6 rows
  const displayMonthCells = useMemo(() => {
    if (monthCells.length === 42 && monthCells.slice(35).every((c) => !c.inMonth)) {
      return monthCells.slice(0, 35);
    }
    return monthCells;
  }, [monthCells]);
  const boardRowCount = displayMonthCells.length / 7;

  // Compact month single-dot map (unified with main app mini-calendar)
  const compactDotMap = useMemo(
    () =>
      buildMiniCalDotMap(
        displayMonthCells.map((c) => c.date),
        tasks,
        occurrences,
      ),
    [displayMonthCells, tasks, occurrences],
  );

  // Multi-day flex tasks rendered as continuous horizontal span bars on Desktop Month Board
  const multiDayFlexTasks = useMemo(
    () => tasks.filter((t) => t.mode === "flex" && calcDaySpan(t.dateStart, t.dateEnd) > 1),
    [tasks],
  );

  const singleDayFlexTasks = useMemo(
    () => tasks.filter((t) => t.mode === "flex" && calcDaySpan(t.dateStart, t.dateEnd) <= 1),
    [tasks],
  );

  const boardMaxSpanLanes = boardCellHeight < 71 ? 1 : 2;

  const boardWeeks = useMemo(() => {
    const rows = [];
    for (let i = 0; i < displayMonthCells.length; i += 7) {
      const weekCells = displayMonthCells.slice(i, i + 7);
      const weekStart = weekCells[0].date;
      const weekEnd = weekCells[6].date;
      const spanLayout = layoutWeekMultiDayBars(multiDayFlexTasks, weekStart, weekEnd, boardMaxSpanLanes);
      rows.push({
        key: weekStart,
        cells: weekCells,
        spanLayout,
      });
    }
    return rows;
  }, [displayMonthCells, multiDayFlexTasks, boardMaxSpanLanes]);

  const visibleWeekMultiDayFlex = useMemo(
    () => (showDoneBoard ? multiDayFlexTasks : multiDayFlexTasks.filter((t) => !t.done)),
    [multiDayFlexTasks, showDoneBoard],
  );
  const weekBoardSpanLayout = useMemo(() => {
    if (flState.view !== "week-board" || weekDates.length < 7) return null;
    return layoutWeekMultiDayBars(
      visibleWeekMultiDayFlex,
      weekDates[0],
      weekDates[6],
      weekSpanExpanded ? 10 : 3,
    );
  }, [flState.view, visibleWeekMultiDayFlex, weekDates, weekSpanExpanded]);

  const shiftFloatingWeek = useCallback(
    (deltaWeeks: number) => {
      const nextAnchor = shiftDate(weekAnchor, deltaWeeks * 7);
      const nextWeek = buildWeekDates(nextAnchor);
      setWeekAnchor(nextAnchor);
      setWeekBoardAddDate(null);
      setWeekBoardAddText("");
      setSelectedDate((prev) => {
        if (nextWeek.includes(prev)) return prev;
        if (nextWeek.includes(clock.date)) return clock.date;
        return nextWeek[0] ?? nextAnchor;
      });
    },
    [weekAnchor, clock.date],
  );

  const resetFloatingWeekToToday = useCallback(() => {
    setWeekAnchor(clock.date);
    setSelectedDate(clock.date);
    setWeekBoardAddDate(null);
    setWeekBoardAddText("");
  }, [clock.date]);

  const getBoardDailyEntries = useCallback(
    (dateStr: string): DayEntry[] => {
      const list: DayEntry[] = [];
      for (const t of tasks) {
        if (t.mode === "timeline" && t.date === dateStr) {
          list.push({
            kind: "task",
            id: t.id,
            title: t.title,
            mode: "timeline",
            startMin: t.startMin,
            duration: t.duration,
            priority: t.priority,
            tagId: t.tagId,
            done: t.done,
            task: t,
          });
        }
      }
      for (const t of singleDayFlexTasks) {
        if (isDateInRange(dateStr, t.dateStart, t.dateEnd)) {
          list.push({
            kind: "task",
            id: t.id,
            title: t.title,
            mode: "flex",
            startMin: null,
            duration: t.duration,
            priority: t.priority,
            tagId: t.tagId,
            done: t.done,
            task: t,
          });
        }
      }
      for (const occ of occurrences) {
        if (occ.occurrenceDate !== dateStr || occ.skipped) continue;
        list.push({
          kind: "occurrence",
          id: occ.id,
          title: occ.title,
          mode: occ.mode,
          startMin: occ.startMin,
          duration: occ.duration,
          priority: occ.priority,
          tagId: occ.tagId,
          done: occ.done,
          occ,
        });
      }
      list.push(...scheduledSubtaskEntries(tasks, dateStr));
      list.sort((a, b) => {
        if (a.done !== b.done) return a.done ? 1 : -1;
        if ((a.kind === "subtask") !== (b.kind === "subtask")) return a.kind === "subtask" ? 1 : -1;
        if (a.mode !== b.mode) return a.mode === "timeline" ? -1 : 1;
        return (a.startMin ?? 0) - (b.startMin ?? 0);
      });
      return list;
    },
    [tasks, singleDayFlexTasks, occurrences],
  );

  // Track exact week-row cell height as user stretches Desktop Month Board
  useEffect(() => {
    if (flState.view !== "month-board") return;
    const node = boardRef.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const updateHeight = () => {
      const rows = Math.max(5, boardRowCount);
      const totalGap = (rows - 1) * 4;
      const cellH = (node.clientHeight - 8 - totalGap) / rows;
      setBoardCellHeight(cellH);
    };
    updateHeight();
    const obs = new ResizeObserver(updateHeight);
    obs.observe(node);
    return () => obs.disconnect();
  }, [flState.view, boardRowCount]);

  const { month, day } = parseDateParts(clock.date);
  const todayHeaderTitle = `${month}/${day} ${WEEKDAY_TINY[weekdayIndexSun0(clock.date)]}`;
  const activeAccentHex = activeNowEntry ? EVENT_COLOR_CSS[colorOf(activeNowEntry.tagId)] : undefined;
  const openTodayCount = useMemo(() => todayEntries.filter((e) => !e.done).length, [todayEntries]);
  const allDoneToday = openTodayCount === 0 && todayEntries.length > 0;
  const activeProgressRatio = useMemo(() => {
    if (!activeNowEntry || activeNowEntry.startMin === null || activeNowEntry.duration <= 0) return 0;
    const elapsed = clock.minutes - activeNowEntry.startMin;
    return Math.min(1, Math.max(0.1, elapsed / activeNowEntry.duration));
  }, [activeNowEntry, clock.minutes]);

  const renderDockOverlays = (
    isCapsule: boolean,
    pillAccent?: string,
    capsuleDock?: {
      state: "active" | "upcoming" | "done" | "empty";
      timeLabel: string;
      focusTitle?: string;
    },
  ) => {
    const isHorizontalDock = flState.dockedEdge === "top" || flState.dockedEdge === "bottom";
    const edgeClass =
      flState.dockedEdge === "left"
        ? "is-edge-left"
        : flState.dockedEdge === "right"
          ? "is-edge-right"
          : flState.dockedEdge === "bottom"
            ? "is-edge-bottom"
            : "is-edge-top";

    const dockState: "active" | "upcoming" | "done" | "empty" =
      capsuleDock?.state ??
      (activeNowEntry ? "active" : allDoneToday ? "done" : openTodayCount > 0 ? "upcoming" : "empty");
    const dockAriaLabel = isCapsule && capsuleDock
      ? dockState === "active"
        ? `展开精简胶囊，正在进行：${capsuleDock.focusTitle ?? ""}（${capsuleDock.timeLabel}），今日待完成 ${openTodayCount} 项`
        : dockState === "upcoming"
          ? `展开精简胶囊，下一项：${capsuleDock.focusTitle ?? ""}（${capsuleDock.timeLabel}），今日待完成 ${openTodayCount} 项`
          : dockState === "done"
            ? `展开精简胶囊，今日安排已全部完成（共 ${todayEntries.length} 项）`
            : "展开精简胶囊，今日暂无安排"
      : allDoneToday
        ? "展开桌面浮窗，今日安排已全部完成"
        : `展开桌面浮窗，今日待完成 ${openTodayCount} 项`;
    const dockTitle = isCapsule && capsuleDock
      ? dockState === "active"
        ? `${capsuleDock.focusTitle ?? "进行中"}（${capsuleDock.timeLabel}），今日待办 ${openTodayCount} 项，悬停或点击展开`
        : dockState === "upcoming"
          ? `下一项：${capsuleDock.focusTitle ?? ""}（${capsuleDock.timeLabel}），今日待办 ${openTodayCount} 项，悬停或点击展开`
          : dockState === "done"
            ? "今日安排已全部完成，悬停或点击展开"
            : "今日暂无安排，悬停或点击展开"
      : activeNowEntry
        ? `${activeNowEntry.title}，今日待办 ${openTodayCount} 项，悬停或点击展开`
        : allDoneToday
          ? "今日安排已全部完成，悬停或点击展开"
          : openTodayCount > 0
            ? `今日待办 ${openTodayCount} 项，悬停或点击展开`
            : "悬停或点击展开待办";
    const fin = buildDockFinGeometry(flState.dockedEdge, isCapsule);
    const accentStyle =
      dockState === "active" && pillAccent
        ? ({ "--fl-dock-accent": pillAccent } as CSSProperties)
        : undefined;

    return (
      <>
        {snapPreview !== "none" && (
          <div
            className={`dw-fl-snap-guide ${
              snapPreview === "left"
                ? "is-left"
                : snapPreview === "right"
                  ? "is-right"
                  : snapPreview === "bottom"
                    ? "is-bottom"
                    : "is-top"
            }`}
            aria-hidden="true"
          />
        )}
        {flState.dockCollapsed && flState.dockedEdge !== "none" && (
          <button
            type="button"
            className={`dw-fl-dock-handle ${edgeClass} ${isHorizontalDock ? "is-horizontal" : "is-vertical"}${isCapsule ? " is-capsule" : ""}`}
            data-dock-state={dockState}
            style={accentStyle}
            aria-label={dockAriaLabel}
            title={dockTitle}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.stopPropagation();
              void handleExpandDock();
            }}
            onClick={(e) => {
              e.stopPropagation();
              void handleExpandDock();
            }}
          >
            <span className="dw-fl-dock-fin" aria-hidden="true">
              <svg
                className="dw-fl-dock-svg"
                viewBox={`0 0 ${fin.w} ${fin.h}`}
                width={fin.w}
                height={fin.h}
                fill="none"
              >
                <path className="dw-fl-dock-fill dw-fl-dock-organic" d={fin.organicFill} />
                <path className="dw-fl-dock-rim dw-fl-dock-organic" d={fin.organicRim} />
                <path className="dw-fl-dock-edge dw-fl-dock-organic" d={fin.organicEdge} />
                <path className="dw-fl-dock-fill dw-fl-dock-chamfer" d={fin.chamferFill} />
                <path className="dw-fl-dock-edge dw-fl-dock-chamfer" d={fin.chamferEdge} />
              </svg>
              <span className="dw-fl-dock-spine">
                {dockState === "active" && (
                  <i
                    className="dw-fl-dock-progress"
                    style={{
                      transform: isHorizontalDock
                        ? `scaleX(${activeProgressRatio})`
                        : `scaleY(${activeProgressRatio})`,
                    }}
                  />
                )}
              </span>
            </span>
          </button>
        )}
      </>
    );
  };

  const renderEntryRow = (
    entry: DayEntry,
    allowNowStyle: boolean,
    contextDate: string,
    overlap?: FloatingOverlapInfo,
  ) => {
    const color = colorOf(entry.tagId);
    const isNow =
      allowNowStyle &&
      !entry.done &&
      entry.mode === "timeline" &&
      entry.startMin !== null &&
      clock.minutes >= entry.startMin &&
      clock.minutes < entry.startMin + entry.duration;
    const pct =
      isNow && entry.startMin !== null
        ? Math.min(100, Math.max(4, Math.round(((clock.minutes - entry.startMin) / entry.duration) * 100)))
        : 0;
    const remain = isNow && entry.startMin !== null ? Math.max(1, entry.startMin + entry.duration - clock.minutes) : 0;
    const endTimeLabel =
      isNow && entry.startMin !== null ? fmtMinutes(entry.startMin + entry.duration) : "";
    const multiDayProgress =
      entry.mode === "flex" && entry.task
        ? calcDayProgressLabel(entry.task.dateStart, entry.task.dateEnd, contextDate)
        : null;
    const subs =
      entry.kind === "task"
        ? (entry.task?.subtasks ?? [])
        : entry.kind === "occurrence"
          ? (entry.occ?.subtasks ?? [])
          : [];
    const subOpen = Boolean(expandedSubs[entry.id]);
    const subRangeText =
      entry.mode === "timeline" && entry.startMin !== null
        ? `${fmtMinutes(entry.startMin)}–${fmtMinutes(entry.startMin + entry.duration)}`
        : "";
    const subDoneStamp = entry.kind === "subtask" && entry.subtask?.done ? subtaskCompletionLabel(entry.subtask, contextDate) : null;
    const baseTipSub =
      isNow && entry.startMin !== null
        ? `${subRangeText} · 剩 ${fmtRemain(remain)}`
        : subRangeText
          ? `${subRangeText}（${fmtRemain(entry.duration)}）`
          : multiDayProgress && entry.task
            ? `${formatDateShortCn(entry.task.dateStart)}–${formatDateShortCn(entry.task.dateEnd)} · ${multiDayProgress}`
            : "全天";
    const entryNote = entry.kind === "task" ? entry.task?.note : entry.kind === "occurrence" ? entry.occ?.note : undefined;
    const entrySubSummary = subs.length > 0 ? `${subs.filter((s) => s.done).length}/${subs.length}` : undefined;
    const entryTipAttrs = taskTip(
      {
        title: entry.title,
        parent: entry.parentTitle,
        schedule: entry.mode === "timeline" ? (entry.subtask?.schedule ? `${entry.subtask.schedule.date} ${baseTipSub}` : baseTipSub) : undefined,
        period: entry.mode === "flex" ? baseTipSub : undefined,
        priority: entry.priority,
        tag: tagMap.get(entry.tagId),
        subtasks: entrySubSummary,
        note: entryNote,
        done: entry.done,
        completedText: subDoneStamp,
      },
      "top",
    );

    return (
      <div
        key={entry.id}
        className={`dw-fl-row dw-fl-c-${color}${isNow ? " is-now" : ""}${entry.done ? " is-done" : ""}${
          overlap ? ` is-overlap is-overlap-${overlap.position}` : ""
        }`}
      >
        <input
          type="checkbox"
          className="dw-fl-check"
          checked={entry.done}
          disabled={savingSubtasks}
          aria-label={`完成 ${entry.title}`}
          onChange={() => void handleToggleEntryDone(entry)}
        />
        <span className="dw-fl-dot" aria-hidden="true" />
        <div className="dw-fl-row-main">
          <div className="dw-fl-row-top">
            <span
              className="dw-fl-row-title"
              {...entryTipAttrs}
              onClick={() =>
                void openMainWindowFocus(
                  entry.kind === "subtask" || entry.task?.mode === "flex"
                    ? contextDate
                    : entry.task?.date || entry.occ?.occurrenceDate || contextDate,
                  entry.kind === "task" || entry.kind === "subtask" ? entry.task?.id : undefined,
                  isWeekView ? "week" : "day",
                )
              }
            >
              {entry.title}
            </span>
            <span
              className={`dw-fl-row-time${!entry.done ? " hide-on-hover" : ""}${
                multiDayProgress ? " is-multiday" : ""
              }`}
              {...tip(isNow ? `进行中 · 剩余 ${fmtRemain(remain)}，${endTimeLabel} 结束` : null, { side: "top" })}
            >
              {isNow
                ? `至 ${endTimeLabel}`
                : entry.mode === "timeline" && entry.startMin !== null
                  ? fmtMinutes(entry.startMin)
                  : multiDayProgress ?? "全天"}
            </span>
            {!entry.done && (
              <div className="dw-fl-row-hover">
                <button
                  type="button"
                  className="dw-pomo-entry"
                  aria-label={`开始专注 ${entry.title}`}
                  {...tip("开始专注", { side: "top" })}
                  onClick={() =>
                    void pomoActions.startFocus({
                      taskId: entry.task?.id ?? entry.id,
                      subtaskId: entry.subtask?.id,
                      title: entry.title,
                      meta:
                        entry.startMin == null
                          ? "全天"
                          : `${fmtMinutes(entry.startMin)}–${fmtMinutes(entry.startMin + entry.duration)}`,
                      openFloating: true,
                    })
                  }
                >
                  <FocusIcon name="tomato" />
                </button>
                {entry.mode === "timeline" && (
                  <button
                    type="button"
                    className="dw-fl-micro-btn font-mono"
                    {...tip("顺延 15 分钟", { side: "top" })}
                    disabled={savingSubtasks}
                    onClick={() => void handleDeferEntry(entry)}
                  >
                    +15m
                  </button>
                )}
              </div>
            )}
          </div>

          {(isNow || overlap || entry.priority || entry.kind === "occurrence" || entry.parentTitle || subs.length > 0) && (
            <div className="dw-fl-row-meta">
              {isNow && entry.startMin !== null && (
                <>
                  <span className="dw-fl-now-range font-mono">
                    {fmtMinutes(entry.startMin)}–{endTimeLabel}
                  </span>
                  <span className="dw-fl-now-remain font-mono">剩 {fmtRemain(remain)}</span>
                </>
              )}
              {overlap && (
                <span className="dw-fl-overlap-cue" {...tip(overlap.tooltip, { side: "top" })}>
                  <svg viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
                    <rect x="1.5" y="2.4" width="6.2" height="2.4" rx="1" />
                    <rect x="4.3" y="7.2" width="6.2" height="2.4" rx="1" opacity="0.72" />
                  </svg>
                  <span>并发</span>
                </span>
              )}
              {entry.priority === "P1" && <span className="dw-fl-p1">P1</span>}
              {entry.priority === "P2" && <span className="dw-fl-p2">P2</span>}
              {entry.kind === "occurrence" && <span className="dw-fl-rec">重复</span>}
              {entry.parentTitle && (
                <span className="dw-fl-rec dw-fl-parent-chip" {...tip(entry.parentTitle, { side: "top" })}>
                  {entry.parentTitle}
                </span>
              )}
              {entry.kind === "subtask" && !isNow && subRangeText && (
                <span className="dw-fl-rec font-mono">{subRangeText} · {fmtRemain(entry.duration)}</span>
              )}
              {subDoneStamp && <span className="dw-fl-sub-completion">{subDoneStamp}</span>}
              {subs.length > 0 && (
                <button
                  type="button"
                  className={`dw-fl-sub-trigger${subOpen ? " is-open" : ""}`}
                  aria-expanded={subOpen}
                  onClick={() => setExpandedSubs((prev) => ({ ...prev, [entry.id]: !prev[entry.id] }))}
                >
                  <span>子任务 {subs.filter((s) => s.done).length}/{subs.length}</span>
                  <svg className="dw-fl-mini-chev" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="m4.5 6.25 3.5 3.5 3.5-3.5" />
                  </svg>
                </button>
              )}
            </div>
          )}

          {isNow && (
            <div className="dw-fl-now-bar">
              <span style={{ transform: `scaleX(${pct / 100})` }} />
            </div>
          )}

          {subs.length > 0 && subOpen && entry.task && (
            <SortableSubtasks className="dw-fl-sub-list" subtasks={subs} disabled={savingSubtasks}
              rowClassName={(s) => `dw-fl-sub-item${s.done ? " is-done" : ""}`}
              onReorder={(next) => void saveSubtasks(entry.task!, next)}>
              {(s) => {
                const planned = s.schedule
                  ? `${s.schedule.date} ${fmtMinutes(s.schedule.startMin)}–${fmtMinutes(s.schedule.startMin + s.schedule.duration)}`
                  : null;
                const doneStamp = s.done ? subtaskCompletionLabel(s, contextDate) : null;
                const doneStampTip = s.done ? subtaskCompletionLabel(s) : null;
                return (
                  <>
                    <label className="dw-fl-sub-label">
                      <input type="checkbox" className="dw-fl-check is-sm" checked={s.done} disabled={savingSubtasks}
                        onChange={() => void handleToggleSubtaskDone(entry.task!, s.id)} />
                      <span className="dw-fl-sub-body">
                        <span className="dw-fl-sub-text" {...tip(s.text, { side: "top" })}>{s.text}</span>
                        {doneStamp && (
                          <span
                            className="dw-fl-sub-completion"
                            {...tip(doneStampTip && doneStampTip !== doneStamp ? doneStampTip : null, { side: "top" })}
                          >
                            {doneStamp}
                          </span>
                        )}
                      </span>
                    </label>
                    {planned && (
                      <span
                        className="dw-subtask-scheduled-icon dw-fl-sub-sched"
                        aria-label={`已安排：${planned}`}
                        {...tip(`已安排：${planned}`, { side: "top" })}
                      >
                        <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <circle cx="8" cy="8" r="5.75" /><path d="M8 4.8v3.2l2.2 1.3" />
                        </svg>
                      </span>
                    )}
                  </>
                );
              }}
            </SortableSubtasks>
          )}
          {subs.length > 0 && subOpen && entry.occ && (
            <div className="dw-fl-sub-list">
              {subs.map((s) => {
                const doneStamp = s.done ? subtaskCompletionLabel(s, contextDate) : null;
                const doneStampTip = s.done ? subtaskCompletionLabel(s) : null;
                return (
                  <div key={s.id} className={`dw-fl-sub-item${s.done ? " is-done" : ""}`}>
                    <label className="dw-fl-sub-label">
                      <input
                        type="checkbox"
                        className="dw-fl-check is-sm"
                        checked={s.done}
                        disabled={savingSubtasks}
                        onChange={() => void handleToggleOccurrenceSubtaskDone(entry.occ!, s.id)}
                      />
                      <span className="dw-fl-sub-body">
                        <span className="dw-fl-sub-text" {...tip(s.text, { side: "top" })}>{s.text}</span>
                        {doneStamp && (
                          <span
                            className="dw-fl-sub-completion"
                            {...tip(doneStampTip && doneStampTip !== doneStamp ? doneStampTip : null, { side: "top" })}
                          >
                            {doneStamp}
                          </span>
                        )}
                      </span>
                    </label>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    );
  };

  const renderToastBar = () => {
    if (!toast) return null;
    return (
      <div className={`dw-fl-toast${toast.isError ? " is-error" : ""}`} role="status">
        <span className="dw-fl-toast-msg">{toast.text}</span>
        <div className="dw-fl-toast-acts">
          {toast.undo && (
            <button
              type="button"
              className="dw-fl-toast-undo"
              onClick={() => {
                const fn = toast.undo;
                setToast(null);
                void fn?.();
              }}
            >
              撤销
            </button>
          )}
          <button
            type="button"
            className="dw-fl-toast-close"
            aria-label="关闭提示"
            onClick={() => setToast(null)}
          >
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
              <path d="M4.5 4.5 11.5 11.5M11.5 4.5 4.5 11.5" />
            </svg>
          </button>
        </div>
      </div>
    );
  };

  const appearancePopover = popoverOpen && (
    <div ref={popoverRef} className="dw-fl-popover win-scroll" role="dialog" aria-label="浮窗设置">
      <div className="dw-fl-pop-topbar">
        <span className="dw-fl-pop-title">浮窗设置</span>
        <button
          type="button"
          className="dw-fl-pop-close"
          aria-label="关闭设置面板"
          onClick={() => setPopoverOpen(false)}
        >
          <svg
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.65"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="M4.25 4.25 11.75 11.75M11.75 4.25 4.25 11.75" />
          </svg>
        </button>
      </div>

      <div className="dw-fl-ledger">
        <div className="dw-fl-ledger-row">
          <span className="dw-fl-row-label">浮窗外观</span>
          <div className="dw-fl-seg cols-3" role="radiogroup" aria-label="浮窗外观模式">
            {(
              [
                { value: "follow_main", label: "跟随" },
                { value: "light", label: "浅色" },
                { value: "dark", label: "暗色" },
              ] as const satisfies readonly { value: FloatingTheme; label: string }[]
            ).map((opt) => (
              <button
                key={opt.value}
                type="button"
                role="radio"
                aria-checked={flState.theme === opt.value}
                className={`dw-fl-seg-btn${flState.theme === opt.value ? " is-active" : ""}`}
                onClick={() => void handleUpdateTheme(opt.value)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="dw-fl-ledger-row">
          <span className="dw-fl-row-label">显示层级</span>
          <div className="dw-fl-seg" role="radiogroup" aria-label="显示层级">
            <button
              type="button"
              role="radio"
              aria-checked={flState.layer === "top"}
              className={`dw-fl-seg-btn${flState.layer === "top" ? " is-active" : ""}`}
              onClick={() => void handleToggleLayer("top")}
            >
              置顶悬浮
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={flState.layer === "desktop"}
              className={`dw-fl-seg-btn${flState.layer === "desktop" ? " is-active" : ""}`}
              onClick={() => void handleToggleLayer("desktop")}
            >
              贴靠桌面
            </button>
          </div>
        </div>

        <div className="dw-fl-ledger-row is-slider">
          <div className="dw-fl-pop-head">
            <span className="dw-fl-row-label">毛玻璃浓度</span>
            <span className="dw-fl-pop-val font-mono">{flState.opacity}%</span>
          </div>
          <input
            type="range"
            aria-label="毛玻璃浓度"
            className="dw-fl-range"
            style={{ "--slider-pct": `${(flState.opacity / 75) * 100}%` } as CSSProperties}
            min={0}
            max={75}
            value={flState.opacity}
            onChange={(e) => void handleUpdateAppearance(Number(e.target.value), flState.hoverClarify)}
          />
        </div>

        <div className="dw-fl-ledger-row is-section-break">
          <span className="dw-fl-row-label">
            <span>边缘吸附与收起</span>
            {flState.edgeSnap && flState.dockedEdge !== "none" && (
              <button
                type="button"
                className="dw-fl-inline-link"
                onClick={() => void handleUndock()}
              >
                脱离边缘
              </button>
            )}
          </span>
          <button
            type="button"
            role="switch"
            aria-label="边缘吸附与收起"
            aria-checked={flState.edgeSnap}
            className={`sw-track${flState.edgeSnap ? " on" : ""}`}
            onClick={() => void handleToggleEdgeSnap()}
          >
            <span className="sw-thumb" />
          </button>
        </div>

        <div className="dw-fl-ledger-row">
          <span className="dw-fl-row-label">锁定位置</span>
          <button
            type="button"
            role="switch"
            aria-label="锁定位置"
            aria-checked={flState.locked}
            className={`sw-track${flState.locked ? " on" : ""}`}
            onClick={() => void handleToggleLocked()}
          >
            <span className="sw-thumb" />
          </button>
        </div>
      </div>
    </div>
  );

  const settingsTrigger = (
    <button
      type="button"
      ref={settingsBtnRef}
      className={`dw-fl-ico${popoverOpen ? " is-active" : ""}`}
      aria-label="浮窗设置"
      aria-expanded={popoverOpen}
      {...tip("浮窗设置", { side: "bottom" })}
      onClick={() => {
        setCtxMenu(null);
        void closeCapsuleQuick();
        setPopoverOpen((v) => !v);
      }}
    >
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M4 7h5m4 0h7M4 17h9m4 0h3M9 5h4v4H9zM13 15h4v4h-4z" />
      </svg>
    </button>
  );

  // =========================================================================
  // CAPSULE MODE
  // =========================================================================
  if (flState.view === "capsule") {
    const restoreTarget = flState.lastExpandedView;
    const restoreLabel =
      restoreTarget === "week-board"
        ? "展开桌面周看板"
        : restoreTarget === "week-compact"
          ? "展开紧凑周视图"
          : restoreTarget === "month-board"
            ? "展开桌面大月历"
            : restoreTarget === "month-compact"
              ? "展开紧凑月历"
              : "展开今日轻单";
    const capColor = "var(--w-accent)";
    const capEntry = capsuleFocus.entry;
    const capTitle = capEntry?.title ?? "今日安排已全部完成";
    const remaining = activeNowEntry ? Math.max(1, (activeNowEntry.startMin ?? 0) + activeNowEntry.duration - clock.minutes) : 0;
    const capRatio = activeNowEntry ? Math.min(1, Math.max(0.06, 1 - remaining / activeNowEntry.duration)) : 0;
    const capTimeLabel = remaining
      ? `余 ${remaining}m`
      : !capEntry
        ? `✓ ${todayEntries.length}`
        : capEntry.startMin != null
          ? fmtMinutes(capEntry.startMin)
          : "全天";
    const capsuleDockAccent = activeNowEntry
      ? (activeAccentHex ?? capColor)
      : capEntry
        ? EVENT_COLOR_CSS[colorOf(capEntry.tagId)]
        : capColor;
    const capsuleDockState: "active" | "upcoming" | "done" | "empty" = activeNowEntry
      ? "active"
      : capEntry
        ? "upcoming"
        : allDoneToday
          ? "done"
          : "empty";
    const capsuleDockTimeLabel = activeNowEntry
      ? `余 ${fmtRemain(remaining)}`
      : capEntry
        ? capEntry.startMin != null
          ? fmtMinutes(capEntry.startMin)
          : "全天"
        : allDoneToday
          ? "已完成"
          : "无安排";

    return (
      <div
        className={`dw-fl-root${capsuleQuickOpen ? " is-popover-open" : ""}${interacting ? " is-interacting" : ""}`}
        style={rootStyle}
        data-platform={macPlatform ? "macos" : undefined}
        data-theme={effectiveTheme}
        data-view="capsule"
        data-layer={flState.layer}
        data-locked={String(flState.locked)}
        data-hover-clarify={String(flState.hoverClarify)}
        data-docked={flState.dockedEdge}
        data-dock-collapsed={String(flState.dockCollapsed)}
        data-snap-preview={snapPreview}
      >
        <div ref={surfaceRef} className="dw-fl-surface">
          <div
            className="dw-fl-capsule"
            onPointerDown={handleDragPointerDown}
            onDoubleClick={(e) => {
              if ((e.target as HTMLElement).closest("button")) return;
              void switchView(restoreTarget);
            }}
          >
            <span className="dw-fl-cap-dot" style={{ background: capColor }} />
            <span className="dw-fl-cap-time">{capTimeLabel}</span>
            {activeNowEntry && <span className="dw-pomo-rail"><i style={{ width: `${capRatio * 100}%`, background: capColor }} /></span>}
            <button
              type="button"
              className="dw-fl-cap-title-btn"
              title={capTitle}
              data-fl-drag-passthrough="1"
              aria-label={capEntry ? `在主窗口查看 ${capTitle}` : "打开今序主窗口"}
              onClick={() => {
                if (suppressClickAfterDragRef.current) {
                  suppressClickAfterDragRef.current = false;
                  return;
                }
                const entry = capEntry;
                const taskId = entry?.kind === "task" || entry?.kind === "subtask" ? entry.task?.id : undefined;
                const targetDate =
                  entry?.kind === "subtask" || entry?.task?.mode === "flex"
                    ? clock.date
                    : entry?.task?.date || entry?.occ?.occurrenceDate || clock.date;
                void handleOpenMain(taskId, targetDate);
              }}
            >
              {capTitle}
            </button>
            <div className="dw-fl-cap-acts">
              <button
                type="button"
                className="dw-fl-ico"
                aria-label="快速记录"
                title="快速记录"
                data-fl-cap-quick-trigger="true"
                onClick={() => void toggleCapsuleQuick()}
              >
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
                  <path d="M8 3.25v9.5M3.25 8h9.5" />
                </svg>
              </button>
              {settingsTrigger}
              <button type="button" className="dw-fl-ico" aria-label={restoreLabel} title={restoreLabel}
                onClick={() => void switchView(restoreTarget)}>
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M3 7V3h4m2 0h4v4m0 2v4H9m-2 0H3V9" />
                </svg>
              </button>
            </div>
          </div>
          {appearancePopover}
          {toast?.isError && renderToastBar()}

          {capsuleQuickOpen && (
            <div className="dw-fl-cap-quick">
              <div className="dw-fl-cap-quick-hint">
                <span>
                  {quickMode === "note"
                    ? "全局快录 · 记笔记（Tab 切任务 · # 选分组）"
                    : "全局快录 · 记任务（Tab 切笔记 · # 提示）"}
                </span>
                <span className="dw-fl-quick-kbd">Esc</span>
              </div>
              <form className="dw-fl-quick-line is-solid" onSubmit={(e) => void handleSubmitQuick(e, true)}>
                <QuickCaptureModePill mode={quickMode} compact onToggle={() => toggleQuickMode(true)} />
                <input
                  ref={capInputRef}
                  type="text"
                  className="dw-fl-quick-input"
                  readOnly={submitting}
                  value={quickText}
                  onFocus={(e) => setQuickCaret(e.currentTarget.selectionStart ?? quickText.length)}
                  onClick={(e) => setQuickCaret(e.currentTarget.selectionStart ?? quickText.length)}
                  onKeyUp={(e) => {
                    if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Home" || e.key === "End") {
                      setQuickCaret(e.currentTarget.selectionStart ?? quickText.length);
                    }
                  }}
                  onChange={(e) => {
                    const next = e.target.value;
                    setQuickTagConfirm((prev) => (prev?.source === "capsule" ? null : prev));
                    setQuickText(next);
                    setQuickCaret(e.target.selectionStart ?? next.length);
                    setQuickAcIndex(0);
                    setQuickAcDismissed(false);
                  }}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) {
                      if (e.key === "Enter") e.preventDefault();
                      return;
                    }
                    if (e.key === "Enter" && e.repeat) {
                      e.preventDefault();
                      return;
                    }
                    if (tagAction?.handleKeyDown(e)) return;
                    if (quickAcMatch && quickAcOptionCount > 0) {
                      if (e.key === "ArrowDown") {
                        e.preventDefault();
                        setQuickAcIndex((prev) => (prev + 1) % quickAcOptionCount);
                        return;
                      }
                      if (e.key === "ArrowUp") {
                        e.preventDefault();
                        setQuickAcIndex((prev) => (prev - 1 + quickAcOptionCount) % quickAcOptionCount);
                        return;
                      }
                      if (e.key === "Enter") {
                        e.preventDefault();
                        const chosen = getQuickAutocompleteOptionAt(quickAcMatch, activeQuickAcIndex);
                        if (chosen) handleSelectQuickAutocomplete(chosen, true);
                        return;
                      }
                      if (e.key === "Escape") {
                        e.preventDefault();
                        e.stopPropagation();
                        setQuickAcDismissed(true);
                        return;
                      }
                    }
                    if (e.key === "Tab" && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
                      e.preventDefault();
                      toggleQuickMode(true);
                    }
                  }}
                  placeholder={
                    quickMode === "note"
                      ? "记一条笔记，可附 #分组"
                      : "明天 下午3点 复盘 半小时 高优"
                  }
                />
                {quickText.trim() && (
                  <button type="submit" className="dw-fl-quick-go" disabled={submitting}>
                    {quickMode === "note" ? "保存" : "入库"}
                  </button>
                )}
              </form>
              {quickTagConfirm?.source === "capsule" && (
                <QuickTagCreateConfirm
                  candidate={quickTagConfirm.candidate}
                  allowKeepPlainText={quickTagConfirm.intent === "submit"}
                  submitAfterCreate={quickTagConfirm.submitAfterCreate}
                  color={quickTagConfirm.color}
                  busy={submitting}
                  compact
                  placement="inline"
                  onColorChange={(nextColor) =>
                    setQuickTagConfirm((prev) => (prev ? { ...prev, color: nextColor } : prev))
                  }
                  onConfirm={() => void handleConfirmQuickTagCreate()}
                  onKeepPlainText={() => void handleKeepPlainTextQuickTag()}
                  onCancel={handleCancelQuickTagCreate}
                />
              )}
              {quickAcMatch && (
                <QuickCaptureAutocompleteMenu
                  items={quickAcMatch.items}
                  activeIndex={activeQuickAcIndex}
                  mode={quickMode}
                  placement="bottom"
                  compact
                  tagAction={tagAction}
                  onHover={setQuickAcIndex}
                  onSelect={(item) => handleSelectQuickAutocomplete(item, true)}
                />
              )}
              {!quickAcMatch && quickTagConfirm?.source !== "capsule" && (parsedPreview || parsedNotePreview) && (
                <QuickCaptureCompiledPreview
                  compact
                  mode={quickMode}
                  taskPreview={parsedPreview}
                  notePreview={parsedNotePreview}
                  noteDateLabel={
                    parsedNotePreview?.linkedDate
                      ? formatPreviewDateChip(parsedNotePreview.linkedDate, parsedNotePreview.datePrefix)
                      : ""
                  }
                  scheduleLabel={
                    parsedPreview
                      ? parsedPreview.mode === "timeline"
                        ? `${formatPreviewDateChip(parsedPreview.targetDate, parsedPreview.datePrefix)} ${fmtMinutes(parsedPreview.startMin)} · ${parsedPreview.duration}m`
                        : parsedPreview.mode === "flex"
                          ? `${formatPreviewDateChip(parsedPreview.targetDate, parsedPreview.datePrefix)}全天`
                          : "待安排池"
                      : ""
                  }
                  tag={parsedPreview?.tagId ? (tagMap.get(parsedPreview.tagId) ?? null) : null}
                  onRequestCreateTag={(cand) => openQuickTagConfirm("capsule", cand, "insert")}
                />
              )}
            </div>
          )}

          {renderDockOverlays(true, capsuleDockAccent, {
            state: capsuleDockState,
            timeLabel: capsuleDockTimeLabel,
            focusTitle: capEntry?.title,
          })}
        </div>
      </div>
    );
  }

  // =========================================================================
  // MAIN GLASS SURFACE (Today / Week Compact / Week Board / Month Compact / Month Board)
  // =========================================================================
  const openTimelineToday = todayEntries.filter((e) => !e.done && e.mode === "timeline");
  const openFlexToday = todayEntries.filter((e) => !e.done && e.mode === "flex");
  const doneToday = todayEntries.filter((e) => e.done);
  const todayOverlapMap = annotateDayEntryOverlaps(openTimelineToday);

  const selectedDayEntries = isSelectedDateCaptureView ? getDayEntries(selectedDate) : [];
  const selectedTimelineEntries = selectedDayEntries.filter((e) => e.mode === "timeline");
  const selectedFlexEntries = selectedDayEntries.filter((e) => e.mode === "flex");
  const selectedOpenTimeline = selectedDayEntries.filter((e) => !e.done && e.mode === "timeline");
  const selectedOpenFlex = selectedDayEntries.filter((e) => !e.done && e.mode === "flex");
  const selectedDoneEntries = selectedDayEntries.filter((e) => e.done);
  const selectedOverlapMap = annotateDayEntryOverlaps(selectedOpenTimeline);
  const selectedParts = parseDateParts(selectedDate);
  const selectedLunar = settings.showLunar ? getCellLunarBadge(selectedDate)?.text : null;

  const headerTitleText = isMonthView
    ? formatYearMonthCn(monthAnchor)
    : flState.view === "week-board"
      ? formatFloatingWeekBoardTitle(weekDates)
      : flState.view === "week-compact"
        ? formatFloatingWeekCompactTitle(weekDates)
        : todayHeaderTitle;

  const renderPoolFooter = (targetDate: string, compact: boolean) => {
    const targetParts = parseDateParts(targetDate);
    const scheduleHint =
      targetDate === clock.date ? "排入今日时间线" : `排入 ${targetParts.month}/${targetParts.day} 时间线`;

    const handleSelectFooterTab = (nextTab: "pool" | "upcoming") => {
      if (poolOpen && footerTab === nextTab) {
        setPoolOpen(false);
        return;
      }
      setFooterTab(nextTab);
      setPoolOpen(true);
    };

    return (
      <div className={`dw-fl-pool${poolOpen ? " is-open" : ""}${compact ? " is-compact" : ""}`}>
        <div className="dw-fl-pool-bar">
          <div className="dw-fl-pool-tabs" role="tablist" aria-label="待安排与未来安排">
            <button
              type="button"
              role="tab"
              aria-selected={poolOpen && footerTab === "pool"}
              className={`dw-fl-pool-tab${poolOpen && footerTab === "pool" ? " is-active" : ""}`}
              {...tip(p1PoolCount > 0 ? `待安排（含 ${p1PoolCount} 项 P1）` : "待安排池", { side: "top" })}
              onClick={() => handleSelectFooterTab("pool")}
            >
              <span>待安排</span>
              <span className="dw-fl-pool-tab-count font-mono">{poolTasks.length}</span>
              {p1PoolCount > 0 && <span className="dw-fl-pool-p1-dot" aria-hidden="true" />}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={poolOpen && footerTab === "upcoming"}
              className={`dw-fl-pool-tab${poolOpen && footerTab === "upcoming" ? " is-active" : ""}`}
              {...tip("今天之后已安排的事项", { side: "top" })}
              onClick={() => handleSelectFooterTab("upcoming")}
            >
              <span>未来安排</span>
              <span className="dw-fl-pool-tab-count font-mono">{upcomingTasks.length}</span>
            </button>
          </div>
          <button
            type="button"
            className="dw-fl-pool-chev-btn"
            aria-expanded={poolOpen}
            aria-label={poolOpen ? "收起底部列表" : "展开底部列表"}
            {...tip(poolOpen ? "收起" : "展开", { side: "top" })}
            onClick={() => setPoolOpen((v) => !v)}
          >
            <svg className="dw-fl-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m18 15-6-6-6 6" />
            </svg>
          </button>
        </div>

        {poolOpen && footerTab === "pool" && (
          <div className="dw-fl-pool-list win-scroll" role="tabpanel" aria-label="待安排列表">
            {poolTasks.length === 0 ? (
              <div className="dw-fl-empty dw-fl-pool-empty">待安排池已清空</div>
            ) : (
              poolTasks.map((t) => (
                <div key={t.id} className="dw-fl-pool-row">
                  <input
                    type="checkbox"
                    className="dw-fl-check is-sm"
                    checked={false}
                    aria-label={`完成 ${t.title}`}
                    onChange={() => void handleTogglePoolDone(t)}
                  />
                  {t.priority === "P1" && <span className="dw-fl-p1">P1</span>}
                  <span
                    className="dw-fl-pool-title"
                    {...tip(t.title, { side: "top" })}
                    onClick={() => void openMainWindowFocus(targetDate, t.id, "day")}
                  >
                    {t.title}
                  </span>
                  <button
                    type="button"
                    className="dw-fl-micro-btn is-accent"
                    {...tip(scheduleHint, { side: "top" })}
                    onClick={() => void handleSchedulePoolTask(t, targetDate)}
                  >
                    排入
                  </button>
                </div>
              ))
            )}
          </div>
        )}

        {poolOpen && footerTab === "upcoming" && (
          <div className="dw-fl-pool-list win-scroll" role="tabpanel" aria-label="未来安排列表">
            {upcomingTasks.length === 0 ? (
              <div className="dw-fl-empty dw-fl-pool-empty">今天之后暂无已安排事项</div>
            ) : (
              upcomingTasks.map(({ task: t, targetDate: upcomingDate }) => (
                <button
                  key={t.id}
                  type="button"
                  className={`dw-fl-upcoming-row dw-fl-c-${colorOf(t.tagId)}`}
                  {...taskTip(
                    {
                      title: t.title,
                      schedule: formatUpcomingSchedule(t, clock.date),
                      priority: t.priority,
                      tag: tagMap.get(t.tagId),
                      note: t.note,
                    },
                    "top",
                  )}
                  onClick={() => void openMainWindowFocus(upcomingDate, t.id, "day")}
                >
                  <span className="dw-fl-upcoming-dot" aria-hidden="true" />
                  {t.priority === "P1" && <span className="dw-fl-p1">P1</span>}
                  {t.priority === "P2" && <span className="dw-fl-p2">P2</span>}
                  <span className="dw-fl-upcoming-title">{t.title}</span>
                  <span className="dw-fl-upcoming-when font-mono">{formatUpcomingWhen(t, clock.date)}</span>
                </button>
              ))
            )}
          </div>
        )}
      </div>
    );
  };

  const canHostNotesWing = !isWideBoardView;
  const showNotesWing = canHostNotesWing && flState.notesOpen && !flState.dockCollapsed;
  const notesTriggerActive =
    notesAnim === "opening" ||
    notesAnim === "glide-open" ||
    notesAnim === "glide-open-bridged" ||
    (notesAnim === "glide-settle" && flState.notesOpen) ||
    (notesAnim === null && flState.notesOpen);
  const notesWingElement = showNotesWing ? (
    <div className={`dw-fl-notes-slot is-side-${flState.notesSide}`}>
      <FloatingNotesWing
        side={flState.notesSide}
        notes={notes}
        noteGroups={noteGroups}
        todayDate={clock.date}
        wingRef={notesWingElRef}
        flushRef={notesWingFlushRef}
        onClose={() => void handleCloseNotesWing()}
        onHeaderPointerDown={handleDragPointerDown}
        onResizeBottomPointerDown={handleResizePointerDown("bottom")}
        onFocusLockChange={setNotesFocusLocked}
        onCreateNote={handleWingCreateNote}
        onUpdateNote={handleWingUpdateNote}
        onDeleteNote={handleWingDeleteNote}
        onRestoreNote={handleWingRestoreNote}
        onOpenInMain={(noteId) => void openMainWindowFocus(undefined, undefined, undefined, "notes", noteId)}
      />
    </div>
  ) : null;

  return (
    <div
      className={`dw-fl-root${popoverOpen ? " is-popover-open" : ""}${ctxMenu ? " is-ctx-open" : ""}${interacting ? " is-interacting" : ""}`}
      style={rootStyle}
      data-platform={macPlatform ? "macos" : undefined}
      data-theme={effectiveTheme}
      data-view={flState.view}
      data-layer={flState.layer}
      data-locked={String(flState.locked)}
      data-hover-clarify={String(flState.hoverClarify)}
      data-docked={flState.dockedEdge}
      data-dock-collapsed={String(flState.dockCollapsed)}
      data-notes-open={String(showNotesWing)}
      data-notes-side={flState.notesSide}
      data-notes-anim={notesAnim ?? undefined}
      data-snap-preview={snapPreview}
    >
      <div
        ref={surfaceRef}
        className={`dw-fl-surface${showNotesWing ? ` has-notes-wing is-notes-${flState.notesSide}` : ""}`}
      >
        <div className="dw-fl-surface-body">
          <div className="dw-fl-main-pane">
            <header
              className="dw-fl-head"
              onPointerDown={handleDragPointerDown}
              onContextMenu={handleOpenCtxMenu}
            >
              <div className="dw-fl-head-meta">
                <button
                  type="button"
                  className="dw-fl-title-btn"
                  data-fl-drag-passthrough="1"
                  {...tip("打开今序主窗口", { side: "bottom" })}
                  onClick={() => {
                    if (suppressClickAfterDragRef.current) {
                      suppressClickAfterDragRef.current = false;
                      return;
                    }
                    void handleOpenMain();
                  }}
                >
                  <span className="dw-fl-title">{headerTitleText}</span>
                </button>
              </div>

              <div className="dw-fl-view-switch" role="tablist" aria-label="浮窗视图">
                <button
                  type="button"
                  role="tab"
                  aria-selected={flState.view === "today"}
                  className={`dw-fl-view-btn${flState.view === "today" ? " is-active" : ""}`}
                  onClick={() => void switchView("today")}
                >
                  日
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={isWeekView}
                  className={`dw-fl-view-btn${isWeekView ? " is-active" : ""}`}
                  onClick={() => void switchView(lastWeekStyle)}
                >
                  周
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={isMonthView}
                  className={`dw-fl-view-btn${isMonthView ? " is-active" : ""}`}
                  onClick={() => void switchView(lastMonthStyle)}
                >
                  月
                </button>
              </div>

              <div className="dw-fl-tools">
                {canHostNotesWing && (
                  <button
                    type="button"
                    className={`dw-fl-ico dw-fl-notes-trigger${notesTriggerActive ? " is-active" : ""}`}
                    aria-label={notesTriggerActive ? "收起便签侧栏" : "展开便签侧栏"}
                    aria-expanded={notesTriggerActive}
                    {...tip(notesTriggerActive ? "收起便签侧栏" : "展开便签侧栏", { side: "bottom" })}
                    onClick={() => void handleToggleNotesWing()}
                  >
                    <svg
                      width="15"
                      height="15"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.75"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M6 3h8l5 5v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" />
                      <path d="M14 3v5h5M8.5 13h7M8.5 16.5h4.5" />
                    </svg>
                  </button>
                )}
                {(() => {
              const pomoActive = Boolean(pomo && pomo.status !== "idle");
              const pomoPaused = pomo?.status === "paused";
              const pomoFlowing = pomo?.status === "flow";
              const pomoGrace = pomo?.status === "grace";
              const pomoEnding = isTimerEnding(pomo);
              const pomoPhase = pomo?.phase ?? "focus";
              const pomoTime = pomo
                ? pomoFlowing
                  ? flowTimerText(pomo.flowSeconds ?? 0)
                  : timerText(pomo.remainingSeconds)
                : "";
              const pomoBound = pomo?.boundTitle ?? "自由专注";
              const pomoSub = pomoActive
                ? pomoFlowing
                  ? `心流延续 ${pomoTime} · ${pomoBound}`
                  : pomoGrace
                    ? `专注完成 · ${pomoBound}`
                    : `${phases[pomoPhase]}${pomoPaused ? "已暂停" : "中"} ${pomoTime} · ${pomoBound}`
                : undefined;
              return (
                <button
                  type="button"
                  className={`dw-fl-ico dw-fl-pomo-btn${pomoWinVisible ? " is-open" : ""}`}
                  aria-label={pomoWinVisible ? "隐藏番茄浮窗" : "打开番茄浮窗"}
                  aria-pressed={pomoWinVisible}
                  data-phase={pomoPhase}
                  data-status={pomo?.status ?? "idle"}
                  data-ending={pomoEnding || undefined}
                  data-open={pomoWinVisible || undefined}
                  {...tip(pomoWinVisible ? "隐藏番茄浮窗" : "打开番茄浮窗", { side: "bottom", sub: pomoSub })}
                  onClick={() =>
                    void togglePomodoroWindow()
                      .then((next) => setPomoWinVisible(Boolean(next.visible)))
                      .catch((err) => showToast(`切换番茄浮窗失败：${String(err)}`, true))
                  }
                >
                  <FocusIcon name="tomato" />
                  {pomoActive && <i className="dw-fl-pomo-badge" aria-hidden="true" />}
                </button>
              );
            })()}
            {settingsTrigger}
            <button
              type="button"
              className="dw-fl-ico"
              aria-label="收起为精简悬浮条"
              {...tip("收起为精简悬浮条", { side: "bottom" })}
              onClick={() => void switchView("capsule")}
            >
              <svg
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.45"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M3 3.75h10" strokeWidth="1.6" />
                <path d="M8 12.75V6.75" />
                <path d="M5 9.75 8 6.75l3 3" />
              </svg>
            </button>
          </div>
        </header>

        {/* Header Right-Click Quick Menu */}
        {ctxMenu && (
          <div
            ref={ctxMenuRef}
            className="dw-fl-ctx-menu"
            role="menu"
            aria-label="浮窗快捷菜单"
            style={{ left: `${ctxMenu.x}px`, top: `${ctxMenu.y}px` }}
          >
            <button
              type="button"
              role="menuitemradio"
              aria-checked={flState.view === "today"}
              className={`dw-fl-ctx-item${flState.view === "today" ? " is-checked" : ""}`}
              onClick={() => void switchView("today")}
            >
              <span className="dw-fl-ctx-check" aria-hidden="true">{flState.view === "today" ? "✓" : ""}</span>
              <span className="dw-fl-ctx-label">今日轻单</span>
            </button>
            <button
              type="button"
              role="menuitemradio"
              aria-checked={flState.view === "week-compact"}
              className={`dw-fl-ctx-item${flState.view === "week-compact" ? " is-checked" : ""}`}
              onClick={() => void switchView("week-compact")}
            >
              <span className="dw-fl-ctx-check" aria-hidden="true">{flState.view === "week-compact" ? "✓" : ""}</span>
              <span className="dw-fl-ctx-label">紧凑周视图</span>
            </button>
            <button
              type="button"
              role="menuitemradio"
              aria-checked={flState.view === "week-board"}
              className={`dw-fl-ctx-item${flState.view === "week-board" ? " is-checked" : ""}`}
              onClick={() => void switchView("week-board")}
            >
              <span className="dw-fl-ctx-check" aria-hidden="true">{flState.view === "week-board" ? "✓" : ""}</span>
              <span className="dw-fl-ctx-label">桌面周看板</span>
            </button>
            <button
              type="button"
              role="menuitemradio"
              aria-checked={flState.view === "month-compact"}
              className={`dw-fl-ctx-item${flState.view === "month-compact" ? " is-checked" : ""}`}
              onClick={() => void switchView("month-compact")}
            >
              <span className="dw-fl-ctx-check" aria-hidden="true">{flState.view === "month-compact" ? "✓" : ""}</span>
              <span className="dw-fl-ctx-label">紧凑月历</span>
            </button>
            <button
              type="button"
              role="menuitemradio"
              aria-checked={flState.view === "month-board"}
              className={`dw-fl-ctx-item${flState.view === "month-board" ? " is-checked" : ""}`}
              onClick={() => void switchView("month-board")}
            >
              <span className="dw-fl-ctx-check" aria-hidden="true">{flState.view === "month-board" ? "✓" : ""}</span>
              <span className="dw-fl-ctx-label">桌面大月历</span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="dw-fl-ctx-item"
              onClick={() => void switchView("capsule")}
            >
              <span className="dw-fl-ctx-check" aria-hidden="true" />
              <span className="dw-fl-ctx-label">收起为精简悬浮条</span>
            </button>

            <div className="dw-fl-ctx-sep" role="separator" />

            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={flState.layer === "top"}
              className={`dw-fl-ctx-item${flState.layer === "top" ? " is-checked" : ""}`}
              onClick={() => {
                setCtxMenu(null);
                void handleToggleLayer(flState.layer === "top" ? "desktop" : "top");
              }}
            >
              <span className="dw-fl-ctx-check" aria-hidden="true">{flState.layer === "top" ? "✓" : ""}</span>
              <span className="dw-fl-ctx-label">置顶悬浮</span>
              <span className="dw-fl-ctx-hint">{flState.layer === "top" ? "当前" : "切至置顶"}</span>
            </button>
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={flState.locked}
              className={`dw-fl-ctx-item${flState.locked ? " is-checked" : ""}`}
              onClick={() => {
                setCtxMenu(null);
                void handleToggleLocked();
              }}
            >
              <span className="dw-fl-ctx-check" aria-hidden="true">{flState.locked ? "✓" : ""}</span>
              <span className="dw-fl-ctx-label">锁定位置</span>
            </button>
            {flState.edgeSnap && flState.dockedEdge !== "none" && (
              <button
                type="button"
                role="menuitem"
                className="dw-fl-ctx-item"
                onClick={() => void handleUndock()}
              >
                <span className="dw-fl-ctx-check" aria-hidden="true" />
                <span className="dw-fl-ctx-label">脱离屏幕边缘</span>
              </button>
            )}
          </div>
        )}

        {appearancePopover}

        {/* VIEW 1: TODAY LIGHT LIST */}
        {flState.view === "today" && (
          <>
            <div className="dw-fl-body win-scroll">
              {openTimelineToday.map((e) => renderEntryRow(e, true, clock.date, todayOverlapMap.get(e.id)))}

              {openTimelineToday.length > 0 && openFlexToday.length > 0 && <div className="dw-fl-hairline" />}

              {openFlexToday.length > 0 && (
                <>
                  <div className="dw-fl-group-label">
                    <span>全天/多日</span>
                    <span className="font-mono">{openFlexToday.length}</span>
                  </div>
                  {openFlexToday.map((e) => renderEntryRow(e, false, clock.date))}
                </>
              )}

              {openTimelineToday.length === 0 && openFlexToday.length === 0 && (
                <div className="dw-fl-empty">
                  {doneToday.length > 0 ? `今日 ${doneToday.length} 项安排已全部完成` : "今日暂无安排，可在下方快速录入"}
                </div>
              )}

              {doneToday.length > 0 && (
                <>
                  <div className="dw-fl-hairline" />
                  <button
                    type="button"
                    className={`dw-fl-group-label is-btn${showDone ? " is-open" : ""}`}
                    aria-expanded={showDone}
                    onClick={() => setShowDone((v) => !v)}
                  >
                    <span>已完成 ({doneToday.length})</span>
                    <span className="dw-fl-group-toggle-hint">
                      <span>{showDone ? "收起" : "展开"}</span>
                      <svg className="dw-fl-mini-chev" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="m4.5 6.25 3.5 3.5 3.5-3.5" />
                      </svg>
                    </span>
                  </button>
                  {showDone && doneToday.map((e) => renderEntryRow(e, false, clock.date))}
                </>
              )}
            </div>

            {renderToastBar()}

            <div className="dw-fl-quick-wrap">
              {quickTagConfirm?.source === "quick" && (
                <QuickTagCreateConfirm
                  candidate={quickTagConfirm.candidate}
                  allowKeepPlainText={quickTagConfirm.intent === "submit"}
                  submitAfterCreate={quickTagConfirm.submitAfterCreate}
                  color={quickTagConfirm.color}
                  busy={submitting}
                  compact
                  placement="top"
                  onColorChange={(nextColor) =>
                    setQuickTagConfirm((prev) => (prev ? { ...prev, color: nextColor } : prev))
                  }
                  onConfirm={() => void handleConfirmQuickTagCreate()}
                  onKeepPlainText={() => void handleKeepPlainTextQuickTag()}
                  onCancel={handleCancelQuickTagCreate}
                />
              )}
              {quickAcMatch && (
                <QuickCaptureAutocompleteMenu
                  items={quickAcMatch.items}
                  activeIndex={activeQuickAcIndex}
                  mode={quickMode}
                  placement="top"
                  compact
                  tagAction={tagAction}
                  onHover={setQuickAcIndex}
                  onSelect={(item) => handleSelectQuickAutocomplete(item, false)}
                />
              )}
              <form className="dw-fl-quick-line" onSubmit={(e) => void handleSubmitQuick(e, false)}>
                <QuickCaptureModePill mode={quickMode} compact onToggle={() => toggleQuickMode(false)} />
                <input
                  ref={quickInputRef}
                  type="text"
                  className="dw-fl-quick-input"
                  readOnly={submitting}
                  value={quickText}
                  onFocus={(e) => {
                    setInputFocused(true);
                    setQuickCaret(e.currentTarget.selectionStart ?? quickText.length);
                  }}
                  onBlur={() => setInputFocused(false)}
                  onClick={(e) => setQuickCaret(e.currentTarget.selectionStart ?? quickText.length)}
                  onKeyUp={(e) => {
                    if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Home" || e.key === "End") {
                      setQuickCaret(e.currentTarget.selectionStart ?? quickText.length);
                    }
                  }}
                  onChange={(e) => {
                    const next = e.target.value;
                    setQuickTagConfirm((prev) => (prev?.source === "quick" ? null : prev));
                    setQuickText(next);
                    setQuickCaret(e.target.selectionStart ?? next.length);
                    setQuickAcIndex(0);
                    setQuickAcDismissed(false);
                  }}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) {
                      if (e.key === "Enter") e.preventDefault();
                      return;
                    }
                    if (e.key === "Enter" && e.repeat) {
                      e.preventDefault();
                      return;
                    }
                    if (tagAction?.handleKeyDown(e)) return;
                    if (quickAcMatch && quickAcOptionCount > 0) {
                      if (e.key === "ArrowDown") {
                        e.preventDefault();
                        setQuickAcIndex((prev) => (prev + 1) % quickAcOptionCount);
                        return;
                      }
                      if (e.key === "ArrowUp") {
                        e.preventDefault();
                        setQuickAcIndex((prev) => (prev - 1 + quickAcOptionCount) % quickAcOptionCount);
                        return;
                      }
                      if (e.key === "Enter") {
                        e.preventDefault();
                        const chosen = getQuickAutocompleteOptionAt(quickAcMatch, activeQuickAcIndex);
                        if (chosen) handleSelectQuickAutocomplete(chosen, false);
                        return;
                      }
                      if (e.key === "Escape") {
                        e.preventDefault();
                        e.stopPropagation();
                        setQuickAcDismissed(true);
                        return;
                      }
                    }
                    if (e.key === "Tab" && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
                      e.preventDefault();
                      toggleQuickMode(false);
                      return;
                    }
                    if (e.key === "Escape") {
                      if (quickTagConfirm?.source === "quick") {
                        e.preventDefault();
                        e.stopPropagation();
                        handleCancelQuickTagCreate();
                        return;
                      }
                      setQuickText("");
                      setQuickCaret(0);
                      quickInputRef.current?.blur();
                    }
                  }}
                  placeholder={
                    quickMode === "note"
                      ? "记笔记，可附 #分组（Tab 切任务）"
                      : "明天 下午3点 评审 半小时 高优（Tab 切笔记）"
                  }
                />
                {quickText.trim() ? (
                  <button type="submit" className="dw-fl-quick-go" disabled={submitting}>
                    {quickMode === "note" ? "保存" : "添加"}
                  </button>
                ) : (
                  flState.shortcut && (
                    <span
                      className="dw-fl-quick-kbd"
                      {...tip(
                        flState.edgeSnap && flState.dockedEdge !== "none"
                          ? `全局快捷键：${flState.shortcut}（再按收回边缘）`
                          : `全局快捷键：${flState.shortcut}（再按隐藏浮窗）`,
                        { side: "top" },
                      )}
                    >
                      {flState.shortcut}
                    </span>
                  )
                )}
              </form>
              {!tagAction && (parsedPreview || parsedNotePreview) && (
                <QuickCaptureCompiledPreview
                  compact
                  mode={quickMode}
                  taskPreview={parsedPreview}
                  notePreview={parsedNotePreview}
                  noteDateLabel={
                    parsedNotePreview?.linkedDate
                      ? formatPreviewDateChip(parsedNotePreview.linkedDate, parsedNotePreview.datePrefix)
                      : ""
                  }
                  scheduleLabel={
                    parsedPreview
                      ? parsedPreview.mode === "timeline"
                        ? `${formatPreviewDateChip(parsedPreview.targetDate, parsedPreview.datePrefix)} ${fmtMinutes(parsedPreview.startMin)} · ${parsedPreview.duration}m`
                        : parsedPreview.mode === "flex"
                          ? `${formatPreviewDateChip(parsedPreview.targetDate, parsedPreview.datePrefix)}全天`
                          : "待安排池"
                      : ""
                  }
                  tag={parsedPreview?.tagId ? (tagMap.get(parsedPreview.tagId) ?? null) : null}
                  onRequestCreateTag={(cand) => openQuickTagConfirm("quick", cand, "insert")}
                />
              )}
            </div>

            {renderPoolFooter(clock.date, false)}
          </>
        )}

        {/* VIEW 2A: COMPACT DESKTOP WEEK STRIP */}
        {flState.view === "week-compact" && (
          <>
            <div className="dw-fl-month-nav">
              <div className="dw-fl-nav-group" role="group" aria-label="周导航">
                <button
                  type="button"
                  className="dw-fl-nav-seg is-icon"
                  aria-label="上一周"
                  {...tip("上一周", { side: "bottom" })}
                  onClick={() => shiftFloatingWeek(-1)}
                >
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M9.75 4 5.75 8l4 4" />
                  </svg>
                </button>
                <button
                  type="button"
                  className="dw-fl-nav-seg"
                  {...tip("回到本周", { side: "bottom" })}
                  onClick={resetFloatingWeekToToday}
                >
                  本周
                </button>
                <button
                  type="button"
                  className="dw-fl-nav-seg is-icon"
                  aria-label="下一周"
                  {...tip("下一周", { side: "bottom" })}
                  onClick={() => shiftFloatingWeek(1)}
                >
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M6.25 4 10.25 8l-4 4" />
                  </svg>
                </button>
              </div>
              <button
                type="button"
                className="dw-fl-nav-pill is-icon"
                aria-label="展开周看板"
                {...tip("展开周看板", { side: "bottom" })}
                onClick={() => void switchView("week-board")}
              >
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M9.5 3h3.5v3.5M6.5 13H3V9.5M13 3 8.75 7.25M3 13l4.25-4.25" />
                </svg>
              </button>
            </div>

            <div className="dw-fl-week-strip-wrap">
              <div className="dw-fl-week-strip" role="grid" aria-label="本周日期">
                {weekDates.map((dateStr, idx) => {
                  const parts = parseDateParts(dateStr);
                  const items = getDayEntries(dateStr);
                  const openTimelineCnt = items.filter((it) => !it.done && it.mode === "timeline").length;
                  const openFlexCnt = items.filter((it) => !it.done && it.mode === "flex").length;
                  const allDone = items.length > 0 && openTimelineCnt === 0 && openFlexCnt === 0;
                  const workState = getCellWorkState(dateStr);
                  const lunar = settings.showLunar ? getCellLunarBadge(dateStr) : null;
                  return (
                    <button
                      key={dateStr}
                      type="button"
                      aria-pressed={dateStr === selectedDate}
                      className={`dw-fl-week-cell${idx >= 5 ? " is-weekend" : ""}${dateStr === clock.date ? " is-today" : ""}${dateStr === selectedDate ? " is-selected" : ""}`}
                      onClick={() => setSelectedDate(dateStr)}
                    >
                      {workState && (
                        <span className={`dw-fl-hol ${workState === "rest" ? "is-rest" : "is-work"}`}>
                          {workState === "rest" ? "休" : "班"}
                        </span>
                      )}
                      <span className="dw-fl-week-dow">{WEEKDAY_SHORT_CN[idx]}</span>
                      <span className="dw-fl-week-num">{parts.day}</span>
                      {settings.showLunar && (
                        <span className="dw-fl-week-meta-line">
                          {lunar && (
                            <span className={`dw-fl-week-lunar${lunar.highlight ? " is-accent" : ""}`}>{lunar.text}</span>
                          )}
                        </span>
                      )}
                      <span className="dw-fl-week-load" aria-hidden="true">
                        {openTimelineCnt >= 1 && <span className="dw-fl-week-dot" />}
                        {openTimelineCnt >= 2 && <span className="dw-fl-week-dot" />}
                        {openFlexCnt > 0 && <span className="dw-fl-week-dot is-flex" />}
                        {allDone && <span className="dw-fl-week-dot is-done" />}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="dw-fl-day-agenda win-scroll">
              <div className="dw-fl-day-agenda-head">
                <span className="dw-fl-day-agenda-title">
                  {selectedParts.month}月{selectedParts.day}日 {WEEKDAY_TINY[weekdayIndexSun0(selectedDate)]}
                  {selectedLunar ? <span className="dw-fl-day-agenda-lunar">· {selectedLunar}</span> : null}
                </span>
                <span className="dw-fl-day-agenda-count font-mono">
                  {selectedOpenTimeline.length + selectedOpenFlex.length} 待办 · 共 {selectedDayEntries.length} 项
                </span>
              </div>

              {selectedOpenTimeline.map((e) =>
                renderEntryRow(e, selectedDate === clock.date, selectedDate, selectedOverlapMap.get(e.id)),
              )}

              {selectedOpenTimeline.length > 0 && selectedOpenFlex.length > 0 && <div className="dw-fl-hairline" />}

              {selectedOpenFlex.length > 0 && (
                <>
                  <div className="dw-fl-group-label">
                    <span>全天/多日</span>
                    <span className="font-mono">{selectedOpenFlex.length}</span>
                  </div>
                  {selectedOpenFlex.map((e) => renderEntryRow(e, false, selectedDate))}
                </>
              )}

              {selectedOpenTimeline.length === 0 && selectedOpenFlex.length === 0 && (
                <div className="dw-fl-empty">
                  {selectedDoneEntries.length > 0
                    ? `当天 ${selectedDoneEntries.length} 项安排已全部完成`
                    : "这一天暂无安排，可在下方快速录入"}
                </div>
              )}

              {selectedDoneEntries.length > 0 && (
                <>
                  <div className="dw-fl-hairline" />
                  <button
                    type="button"
                    className={`dw-fl-group-label is-btn${showDone ? " is-open" : ""}`}
                    aria-expanded={showDone}
                    onClick={() => setShowDone((v) => !v)}
                  >
                    <span>已完成 ({selectedDoneEntries.length})</span>
                    <span className="dw-fl-group-toggle-hint">
                      <span>{showDone ? "收起" : "展开"}</span>
                      <svg className="dw-fl-mini-chev" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="m4.5 6.25 3.5 3.5 3.5-3.5" />
                      </svg>
                    </span>
                  </button>
                  {showDone && selectedDoneEntries.map((e) => renderEntryRow(e, false, selectedDate))}
                </>
              )}
            </div>

            {renderToastBar()}

            <div className="dw-fl-quick-wrap">
              {quickTagConfirm?.source === "quick" && (
                <QuickTagCreateConfirm
                  candidate={quickTagConfirm.candidate}
                  allowKeepPlainText={quickTagConfirm.intent === "submit"}
                  submitAfterCreate={quickTagConfirm.submitAfterCreate}
                  color={quickTagConfirm.color}
                  busy={submitting}
                  compact
                  placement="top"
                  onColorChange={(nextColor) =>
                    setQuickTagConfirm((prev) => (prev ? { ...prev, color: nextColor } : prev))
                  }
                  onConfirm={() => void handleConfirmQuickTagCreate()}
                  onKeepPlainText={() => void handleKeepPlainTextQuickTag()}
                  onCancel={handleCancelQuickTagCreate}
                />
              )}
              {quickAcMatch && (
                <QuickCaptureAutocompleteMenu
                  items={quickAcMatch.items}
                  activeIndex={activeQuickAcIndex}
                  mode={quickMode}
                  placement="top"
                  compact
                  tagAction={tagAction}
                  onHover={setQuickAcIndex}
                  onSelect={(item) => handleSelectQuickAutocomplete(item, false)}
                />
              )}
              <form className="dw-fl-quick-line" onSubmit={(e) => void handleSubmitQuick(e, false)}>
                <QuickCaptureModePill mode={quickMode} compact onToggle={() => toggleQuickMode(false)} />
                <input
                  ref={quickInputRef}
                  type="text"
                  className="dw-fl-quick-input"
                  readOnly={submitting}
                  value={quickText}
                  onFocus={(e) => {
                    setInputFocused(true);
                    setQuickCaret(e.currentTarget.selectionStart ?? quickText.length);
                  }}
                  onBlur={() => setInputFocused(false)}
                  onClick={(e) => setQuickCaret(e.currentTarget.selectionStart ?? quickText.length)}
                  onKeyUp={(e) => {
                    if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Home" || e.key === "End") {
                      setQuickCaret(e.currentTarget.selectionStart ?? quickText.length);
                    }
                  }}
                  onChange={(e) => {
                    const next = e.target.value;
                    setQuickTagConfirm((prev) => (prev?.source === "quick" ? null : prev));
                    setQuickText(next);
                    setQuickCaret(e.currentTarget.selectionStart ?? next.length);
                    setQuickAcIndex(0);
                    setQuickAcDismissed(false);
                  }}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) {
                      if (e.key === "Enter") e.preventDefault();
                      return;
                    }
                    if (e.key === "Enter" && e.repeat) {
                      e.preventDefault();
                      return;
                    }
                    if (tagAction?.handleKeyDown(e)) return;
                    if (quickAcMatch && quickAcOptionCount > 0) {
                      if (e.key === "ArrowDown") {
                        e.preventDefault();
                        setQuickAcIndex((prev) => (prev + 1) % quickAcOptionCount);
                        return;
                      }
                      if (e.key === "ArrowUp") {
                        e.preventDefault();
                        setQuickAcIndex((prev) => (prev - 1 + quickAcOptionCount) % quickAcOptionCount);
                        return;
                      }
                      if (e.key === "Enter") {
                        e.preventDefault();
                        const chosen = getQuickAutocompleteOptionAt(quickAcMatch, activeQuickAcIndex);
                        if (chosen) handleSelectQuickAutocomplete(chosen, false);
                        return;
                      }
                      if (e.key === "Escape") {
                        e.preventDefault();
                        e.stopPropagation();
                        setQuickAcDismissed(true);
                        return;
                      }
                    }
                    if (e.key === "Tab" && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
                      e.preventDefault();
                      toggleQuickMode(false);
                      return;
                    }
                    if (e.key === "Escape") {
                      if (quickTagConfirm?.source === "quick") {
                        e.preventDefault();
                        e.stopPropagation();
                        handleCancelQuickTagCreate();
                        return;
                      }
                      setQuickText("");
                      setQuickCaret(0);
                      quickInputRef.current?.blur();
                    }
                  }}
                  placeholder={
                    quickMode === "note"
                      ? "记笔记，可附 #分组（Tab 切任务）"
                      : `给 ${selectedParts.month}/${selectedParts.day} 记任务（Tab 切笔记）`
                  }
                />
                {quickText.trim() && (
                  <button type="submit" className="dw-fl-quick-go" disabled={submitting}>
                    {quickMode === "note" ? "保存" : "添加"}
                  </button>
                )}
              </form>
              {!tagAction && (parsedPreview || parsedNotePreview) && (
                <QuickCaptureCompiledPreview
                  compact
                  mode={quickMode}
                  taskPreview={parsedPreview}
                  notePreview={parsedNotePreview}
                  noteDateLabel={
                    parsedNotePreview?.linkedDate
                      ? formatPreviewDateChip(parsedNotePreview.linkedDate, parsedNotePreview.datePrefix)
                      : ""
                  }
                  scheduleLabel={
                    parsedPreview
                      ? parsedPreview.mode === "timeline"
                        ? `${formatPreviewDateChip(parsedPreview.targetDate, parsedPreview.datePrefix)} ${fmtMinutes(parsedPreview.startMin)}`
                        : parsedPreview.mode === "pool"
                          ? "待安排池"
                          : `${formatPreviewDateChip(parsedPreview.targetDate, parsedPreview.datePrefix)}全天`
                      : ""
                  }
                  tag={parsedPreview?.tagId ? (tagMap.get(parsedPreview.tagId) ?? null) : null}
                  onRequestCreateTag={(cand) => openQuickTagConfirm("quick", cand, "insert")}
                />
              )}
            </div>

            {renderPoolFooter(selectedDate, true)}
          </>
        )}

        {/* VIEW 2B: DESKTOP WEEK BOARD (7-Column Resizable Board) */}
        {flState.view === "week-board" && (
          <>
            <div className="dw-fl-month-nav">
              <div className="dw-fl-nav-group" role="group" aria-label="周导航">
                <button
                  type="button"
                  className="dw-fl-nav-seg"
                  onClick={() => shiftFloatingWeek(-1)}
                >
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M9.75 4 5.75 8l4 4" />
                  </svg>
                  <span>上周</span>
                </button>
                <button
                  type="button"
                  className="dw-fl-nav-seg"
                  onClick={resetFloatingWeekToToday}
                >
                  回到本周
                </button>
                <button
                  type="button"
                  className="dw-fl-nav-seg"
                  onClick={() => shiftFloatingWeek(1)}
                >
                  <span>下周</span>
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M6.25 4 10.25 8l-4 4" />
                  </svg>
                </button>
              </div>
              <div className="dw-fl-wb-nav-right">
                <button
                  type="button"
                  className={`dw-fl-nav-pill${showDoneBoard ? " is-toggle-on" : ""}`}
                  aria-pressed={showDoneBoard}
                  onClick={() => setShowDoneBoard((v) => !v)}
                >
                  <span>{showDoneBoard ? "已显示完成" : "仅看待办"}</span>
                </button>
                <button
                  type="button"
                  className="dw-fl-nav-pill is-icon"
                  aria-label="收为紧凑周"
                  {...tip("收为紧凑周", { side: "bottom" })}
                  onClick={() => void switchView("week-compact")}
                >
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M13 3 9 7m0-3v3h3M3 13l4-4m0 3V9H4" />
                  </svg>
                </button>
              </div>
            </div>

            <div className="dw-fl-wb-wrap">
              {weekBoardSpanLayout && weekBoardSpanLayout.visibleSegments.length > 0 && (
                <div className="dw-fl-wb-spans-box">
                  <div className="dw-fl-wb-spans" aria-label="跨多日任务条">
                    {weekBoardSpanLayout.visibleSegments.map((seg) => {
                      const color = colorOf(seg.task.tagId);
                      const isHov = hoveredSpanTaskId === seg.task.id;
                      const spanEntry: DayEntry = {
                        kind: "task",
                        id: seg.task.id,
                        title: seg.task.title,
                        mode: "flex",
                        startMin: null,
                        duration: seg.task.duration,
                        priority: seg.task.priority,
                        tagId: seg.task.tagId,
                        done: seg.task.done,
                        task: seg.task,
                      };
                      return (
                        <div
                          key={`${seg.task.id}-${weekDates[0]}`}
                          onMouseEnter={() => setHoveredSpanTaskId(seg.task.id)}
                          onMouseLeave={() => setHoveredSpanTaskId((prev) => (prev === seg.task.id ? null : prev))}
                          className={`dw-fl-wb-span-bar dw-fl-c-${color}${seg.task.done ? " is-done" : ""}${
                            seg.continuesLeft ? " is-cont-left" : ""
                          }${seg.continuesRight ? " is-cont-right" : ""}${isHov ? " is-hovered" : ""}`}
                          style={{
                            gridColumn: `${seg.startCol} / span ${seg.spanCols}`,
                            gridRow: seg.lane + 1,
                          }}
                          {...taskTip(
                            {
                              title: seg.task.title,
                              period: `${formatDateShortCn(seg.task.dateStart)}–${formatDateShortCn(seg.task.dateEnd)}（共 ${seg.totalDays} 天）`,
                              priority: seg.task.priority,
                              tag: tagMap.get(seg.task.tagId),
                              subtasks:
                                seg.task.subtasks.length > 0
                                  ? `${seg.task.subtasks.filter((s) => s.done).length}/${seg.task.subtasks.length}`
                                  : undefined,
                              note: seg.task.note,
                              done: seg.task.done,
                            },
                            "top",
                          )}
                        >
                          <div className="dw-fl-wb-span-left">
                            <input
                              type="checkbox"
                              className="dw-fl-check is-sm"
                              checked={seg.task.done}
                              disabled={savingSubtasks}
                              aria-label={`完成 ${seg.task.title}`}
                              onChange={() => void handleToggleEntryDone(spanEntry)}
                            />
                            <span
                              className="dw-fl-wb-span-title"
                              onClick={() => {
                                setSelectedDate(seg.task.dateStart);
                                void openMainWindowFocus(seg.task.dateStart, seg.task.id, "week");
                              }}
                            >
                              {seg.continuesLeft ? "续 · " : ""}
                              {seg.task.priority === "P1" && <span className="dw-fl-board-span-p1">P1</span>}
                              {seg.task.title}
                            </span>
                          </div>
                          <span className="dw-fl-wb-span-days font-mono tabular-nums">
                            {seg.continuesRight ? "续下周 →" : `${seg.totalDays}天`}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                  {(weekBoardSpanLayout.hiddenCountByCol.some((n) => n > 0) || weekSpanExpanded) && (
                    <button
                      type="button"
                      className="dw-fl-wb-span-more"
                      onClick={() => setWeekSpanExpanded((v) => !v)}
                    >
                      {weekSpanExpanded ? "收起跨多日任务条" : `展开更多跨多日任务`}
                    </button>
                  )}
                </div>
              )}

              <div className="dw-fl-wb-cols" role="grid" aria-label="本周七列看板">
                {weekDates.map((dateStr, colIdx) => {
                  const parts = parseDateParts(dateStr);
                  const allDaily = getBoardDailyEntries(dateStr);
                  const visibleItems = showDoneBoard ? allDaily : allDaily.filter((it) => !it.done);
                  const openCnt = allDaily.filter((it) => !it.done).length;
                  const colOverlapMap = annotateDayEntryOverlaps(visibleItems);
                  const workState = getCellWorkState(dateStr);
                  const lunar = settings.showLunar ? getCellLunarBadge(dateStr) : null;
                  const isToday = dateStr === clock.date;
                  const isSelected = dateStr === selectedDate;
                  const isAdding = weekBoardAddDate === dateStr;

                  return (
                    <div
                      key={dateStr}
                      className={`dw-fl-wb-col${colIdx >= 5 ? " is-weekend" : ""}${isToday ? " is-today" : ""}${isSelected ? " is-selected" : ""}`}
                      data-col-date={dateStr}
                    >
                      <div
                        className="dw-fl-wb-col-head"
                        onClick={() => setSelectedDate(dateStr)}
                      >
                        <div className="dw-fl-wb-col-head-top">
                          <span className="dw-fl-wb-day-id">
                            <span className="dw-fl-wb-dow">{WEEKDAY_MON0_FULL[colIdx]}</span>
                            <span className="dw-fl-wb-date-num">{parts.day}</span>
                          </span>
                          <button
                            type="button"
                            className={`dw-fl-wb-add-btn${isAdding ? " is-active" : ""}`}
                            aria-label={`在 ${parts.month}月${parts.day}日 新增任务`}
                            {...tip(`给 ${parts.month}/${parts.day} 快速记任务`, { side: "top" })}
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedDate(dateStr);
                              setQuickTagConfirm((prev) => (prev?.source === "week-board" ? null : prev));
                              if (isAdding) {
                                setWeekBoardAddDate(null);
                                setWeekBoardAddText("");
                              } else {
                                setWeekBoardAddDate(dateStr);
                                setWeekBoardAddText("");
                              }
                            }}
                          >
                            <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                              <path d="M8 3v10M3 8h10" />
                            </svg>
                          </button>
                        </div>
                        <div className="dw-fl-wb-col-sub">
                          <span className="dw-fl-wb-sub-left">
                            {workState && (
                              <span
                                className={`dw-fl-hol ${workState === "rest" ? "is-rest" : "is-work"}`}
                                style={{ position: "static" }}
                              >
                                {workState === "rest" ? "休" : "班"}
                              </span>
                            )}
                            {lunar && (
                              <span className={`dw-fl-board-lunar${lunar.highlight ? " is-accent" : ""}`}>{lunar.text}</span>
                            )}
                          </span>
                          <span className="dw-fl-wb-count">
                            {openCnt > 0 ? `${openCnt}待` : allDaily.length > 0 ? "全完" : "0"}
                          </span>
                        </div>
                      </div>

                      {isAdding && (
                        <form
                          className="dw-fl-wb-inline-form"
                          onSubmit={(e) => void handleSubmitWeekBoardInline(e, dateStr)}
                        >
                          <input
                            ref={weekBoardAddInputRef}
                            type="text"
                            className="dw-fl-wb-inline-input"
                            readOnly={submitting}
                            value={weekBoardAddText}
                            placeholder="15:00 评审 / 回车"
                            onFocus={() => setInputFocused(true)}
                            onBlur={() => {
                              setInputFocused(false);
                              if (!weekBoardAddText.trim()) setWeekBoardAddDate(null);
                            }}
                            onChange={(e) => {
                              setWeekBoardAddText(e.target.value);
                              setQuickTagConfirm((prev) => (prev?.source === "week-board" ? null : prev));
                            }}
                            onKeyDown={(e) => {
                              if (e.nativeEvent.isComposing || e.keyCode === 229 || (e.key === "Enter" && e.repeat)) {
                                if (e.key === "Enter") e.preventDefault();
                                return;
                              }
                              if (e.key === "Escape") {
                                e.preventDefault();
                                e.stopPropagation();
                                if (quickTagConfirm?.source === "week-board") {
                                  handleCancelQuickTagCreate();
                                  return;
                                }
                                setWeekBoardAddDate(null);
                                setWeekBoardAddText("");
                              }
                            }}
                          />
                        </form>
                      )}

                      <div className="dw-fl-wb-list win-scroll">
                        {visibleItems.length === 0 ? (
                          <div className="dw-fl-wb-empty">
                            {allDaily.length > 0 ? "已完成已隐藏" : "空闲"}
                          </div>
                        ) : (
                          visibleItems.map((ev) => {
                            const overlap = colOverlapMap.get(ev.id);
                            const isNow =
                              isToday &&
                              !ev.done &&
                              ev.mode === "timeline" &&
                              ev.startMin !== null &&
                              clock.minutes >= ev.startMin &&
                              clock.minutes < ev.startMin + ev.duration;
                            const timeText =
                              ev.mode === "timeline" && ev.startMin !== null ? fmtMinutes(ev.startMin) : "全天";
                            return (
                              <div
                                key={ev.id}
                                className={`dw-fl-wb-card dw-fl-c-${colorOf(ev.tagId)}${isNow ? " is-now" : ""}${
                                  ev.done ? " is-done" : ""
                                }${overlap ? ` is-overlap is-overlap-${overlap.position}` : ""}`}
                              >
                                <div className="dw-fl-wb-card-meta">
                                  <span className="dw-fl-wb-meta-left">
                                    <input
                                      type="checkbox"
                                      className="dw-fl-check is-sm"
                                      checked={ev.done}
                                      disabled={savingSubtasks}
                                      aria-label={`完成 ${ev.title}`}
                                      onChange={() => void handleToggleEntryDone(ev)}
                                    />
                                    <span className="dw-fl-wb-time">{timeText}</span>
                                  </span>
                                  <span className="dw-fl-wb-badges">
                                    {overlap && (
                                      <span
                                        className="dw-fl-wb-mini-tag is-overlap"
                                        aria-label={overlap.tooltip}
                                        {...tip(overlap.tooltip, { side: "top" })}
                                      />
                                    )}
                                    {ev.priority === "P1" && (
                                      <span className="dw-fl-wb-mini-tag is-p1" {...tip("P1 高优先级", { side: "top" })}>
                                        P1
                                      </span>
                                    )}
                                    {ev.kind === "occurrence" && (
                                      <span className="dw-fl-wb-mini-tag is-rec" {...tip("重复事项", { side: "top" })}>
                                        <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                          <path d="M17 2l4 4-4 4M3 11V9a4 4 0 0 1 4-4h14M7 22l-4-4 4-4M21 13v2a4 4 0 0 1-4 4H3" />
                                        </svg>
                                      </span>
                                    )}
                                    {!ev.done && (
                                      <button
                                        type="button"
                                        className="dw-fl-board-pomo"
                                        aria-label={`开始专注 ${ev.title}`}
                                        {...tip("开始专注", { side: "top" })}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          void pomoActions.startFocus({
                                            taskId: ev.task?.id ?? ev.id,
                                            subtaskId: ev.subtask?.id,
                                            title: ev.title,
                                            meta:
                                              ev.startMin == null
                                                ? "全天"
                                                : `${fmtMinutes(ev.startMin)}–${fmtMinutes(ev.startMin + ev.duration)}`,
                                            openFloating: true,
                                          });
                                        }}
                                      >
                                        <FocusIcon name="tomato" />
                                      </button>
                                    )}
                                  </span>
                                </div>
                                <div
                                  className="dw-fl-wb-title"
                                  {...taskTip(
                                    {
                                      title: ev.title,
                                      parent: ev.parentTitle,
                                      schedule:
                                        ev.mode === "timeline" && ev.startMin !== null
                                          ? `${fmtMinutes(ev.startMin)}–${fmtMinutes(ev.startMin + ev.duration)}（${fmtRemain(ev.duration)}）`
                                          : "全天",
                                      priority: ev.priority,
                                      tag: tagMap.get(ev.tagId),
                                      note: ev.kind === "task" ? ev.task?.note : ev.kind === "occurrence" ? ev.occ?.note : undefined,
                                      done: ev.done,
                                      completedText: ev.kind === "subtask" && ev.subtask?.done ? subtaskCompletionLabel(ev.subtask, dateStr) : null,
                                    },
                                    "top",
                                  )}
                                  onClick={() => {
                                    setSelectedDate(dateStr);
                                    void openMainWindowFocus(
                                      dateStr,
                                      ev.kind === "task" || ev.kind === "subtask" ? ev.task?.id : undefined,
                                      "week",
                                    );
                                  }}
                                >
                                  {ev.title}
                                </div>
                              </div>
                            );
                          })
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
            {quickTagConfirm?.source === "week-board" && (
              <div className="dw-fl-wb-tag-confirm">
                <QuickTagCreateConfirm
                  candidate={quickTagConfirm.candidate}
                  allowKeepPlainText={quickTagConfirm.intent === "submit"}
                  submitAfterCreate={quickTagConfirm.submitAfterCreate}
                  color={quickTagConfirm.color}
                  busy={submitting}
                  compact
                  placement="inline"
                  onColorChange={(nextColor) =>
                    setQuickTagConfirm((prev) => (prev ? { ...prev, color: nextColor } : prev))
                  }
                  onConfirm={() => void handleConfirmQuickTagCreate()}
                  onKeepPlainText={() => void handleKeepPlainTextQuickTag()}
                  onCancel={handleCancelQuickTagCreate}
                />
              </div>
            )}
          </>
        )}

        {/* VIEW 2: COMPACT DESKTOP MONTH CALENDAR */}
        {flState.view === "month-compact" && (
          <>
            <div className="dw-fl-month-nav">
              <div className="dw-fl-nav-group" role="group" aria-label="月份导航">
                <button
                  type="button"
                  className="dw-fl-nav-seg is-icon"
                  aria-label="上个月"
                  {...tip("上个月", { side: "bottom" })}
                  onClick={() => setMonthAnchor((d) => shiftMonth(d, -1))}
                >
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M9.75 4 5.75 8l4 4" />
                  </svg>
                </button>
                <button
                  type="button"
                  className="dw-fl-nav-seg"
                  {...tip("回到今天", { side: "bottom" })}
                  onClick={() => {
                    setMonthAnchor(clock.date);
                    setSelectedDate(clock.date);
                  }}
                >
                  今
                </button>
                <button
                  type="button"
                  className="dw-fl-nav-seg is-icon"
                  aria-label="下个月"
                  {...tip("下个月", { side: "bottom" })}
                  onClick={() => setMonthAnchor((d) => shiftMonth(d, 1))}
                >
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M6.25 4 10.25 8l-4 4" />
                  </svg>
                </button>
              </div>
              <button
                type="button"
                className="dw-fl-nav-pill is-icon"
                aria-label="展开大月历"
                {...tip("展开大月历", { side: "bottom" })}
                onClick={() => void switchView("month-board")}
              >
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M9.5 3h3.5v3.5M6.5 13H3V9.5M13 3 8.75 7.25M3 13l4.25-4.25" />
                </svg>
              </button>
            </div>

            <div className="dw-fl-weekdays">
              {WEEKDAY_SHORT_CN.map((w, idx) => (
                <span key={w} className={idx >= 5 ? "is-weekend" : undefined}>
                  {w}
                </span>
              ))}
            </div>

            <div className="dw-fl-cal-compact">
              {displayMonthCells.map((cell) => {
                const dotKind = compactDotMap.get(cell.date);
                const workState = getCellWorkState(cell.date);
                const lunar = settings.showLunar ? getCellLunarBadge(cell.date) : null;
                return (
                  <button
                    key={cell.date}
                    type="button"
                    className={`dw-fl-cal-cell${!cell.inMonth ? " is-other" : ""}${cell.date === clock.date ? " is-today" : ""}${cell.date === selectedDate ? " is-selected" : ""}`}
                    onClick={() => setSelectedDate(cell.date)}
                  >
                    {workState && (
                      <span className={`dw-fl-hol ${workState === "rest" ? "is-rest" : "is-work"}`}>
                        {workState === "rest" ? "休" : "班"}
                      </span>
                    )}
                    <span className="dw-fl-cal-num">{cell.day}</span>
                    {lunar && (
                      <span className={`dw-fl-cal-lunar${lunar.highlight ? " is-accent" : ""}`}>{lunar.text}</span>
                    )}
                    <span className="dw-fl-cal-dots" aria-hidden="true">
                      {dotKind && (
                        <span className={`dw-fl-cal-dot${dotKind === "flex" ? " is-flex" : ""}`} />
                      )}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="dw-fl-day-agenda win-scroll">
              <div className="dw-fl-day-agenda-head">
                <span className="dw-fl-day-agenda-title">
                  {selectedParts.month}月{selectedParts.day}日
                  {selectedLunar ? <span className="dw-fl-day-agenda-lunar">· {selectedLunar}</span> : null}
                </span>
                <span className="dw-fl-day-agenda-count font-mono">
                  {selectedDayEntries.length} 项
                </span>
              </div>
              {selectedDayEntries.length > 0 ? (
                <>
                  {selectedTimelineEntries.map((e) =>
                    renderEntryRow(e, selectedDate === clock.date, selectedDate, selectedOverlapMap.get(e.id)),
                  )}
                  {selectedTimelineEntries.length > 0 && selectedFlexEntries.length > 0 && (
                    <div className="dw-fl-hairline" />
                  )}
                  {selectedFlexEntries.length > 0 && (
                    <>
                      <div className="dw-fl-group-label">
                        <span>全天/多日</span>
                        <span className="font-mono">{selectedFlexEntries.length}</span>
                      </div>
                      {selectedFlexEntries.map((e) => renderEntryRow(e, false, selectedDate))}
                    </>
                  )}
                </>
              ) : (
                <div className="dw-fl-empty">这一天暂无安排</div>
              )}
            </div>

            {renderToastBar()}

            <div className="dw-fl-quick-wrap">
              {quickTagConfirm?.source === "quick" && (
                <QuickTagCreateConfirm
                  candidate={quickTagConfirm.candidate}
                  allowKeepPlainText={quickTagConfirm.intent === "submit"}
                  submitAfterCreate={quickTagConfirm.submitAfterCreate}
                  color={quickTagConfirm.color}
                  busy={submitting}
                  compact
                  placement="top"
                  onColorChange={(nextColor) =>
                    setQuickTagConfirm((prev) => (prev ? { ...prev, color: nextColor } : prev))
                  }
                  onConfirm={() => void handleConfirmQuickTagCreate()}
                  onKeepPlainText={() => void handleKeepPlainTextQuickTag()}
                  onCancel={handleCancelQuickTagCreate}
                />
              )}
              {quickAcMatch && (
                <QuickCaptureAutocompleteMenu
                  items={quickAcMatch.items}
                  activeIndex={activeQuickAcIndex}
                  mode={quickMode}
                  placement="top"
                  compact
                  tagAction={tagAction}
                  onHover={setQuickAcIndex}
                  onSelect={(item) => handleSelectQuickAutocomplete(item, false)}
                />
              )}
              <form className="dw-fl-quick-line" onSubmit={(e) => void handleSubmitQuick(e, false)}>
                <QuickCaptureModePill mode={quickMode} compact onToggle={() => toggleQuickMode(false)} />
                <input
                  ref={quickInputRef}
                  type="text"
                  className="dw-fl-quick-input"
                  readOnly={submitting}
                  value={quickText}
                  onFocus={(e) => {
                    setInputFocused(true);
                    setQuickCaret(e.currentTarget.selectionStart ?? quickText.length);
                  }}
                  onBlur={() => setInputFocused(false)}
                  onClick={(e) => setQuickCaret(e.currentTarget.selectionStart ?? quickText.length)}
                  onKeyUp={(e) => {
                    if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Home" || e.key === "End") {
                      setQuickCaret(e.currentTarget.selectionStart ?? quickText.length);
                    }
                  }}
                  onChange={(e) => {
                    const next = e.target.value;
                    setQuickTagConfirm((prev) => (prev?.source === "quick" ? null : prev));
                    setQuickText(next);
                    setQuickCaret(e.target.selectionStart ?? next.length);
                    setQuickAcIndex(0);
                    setQuickAcDismissed(false);
                  }}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) {
                      if (e.key === "Enter") e.preventDefault();
                      return;
                    }
                    if (e.key === "Enter" && e.repeat) {
                      e.preventDefault();
                      return;
                    }
                    if (tagAction?.handleKeyDown(e)) return;
                    if (quickAcMatch && quickAcOptionCount > 0) {
                      if (e.key === "ArrowDown") {
                        e.preventDefault();
                        setQuickAcIndex((prev) => (prev + 1) % quickAcOptionCount);
                        return;
                      }
                      if (e.key === "ArrowUp") {
                        e.preventDefault();
                        setQuickAcIndex((prev) => (prev - 1 + quickAcOptionCount) % quickAcOptionCount);
                        return;
                      }
                      if (e.key === "Enter") {
                        e.preventDefault();
                        const chosen = getQuickAutocompleteOptionAt(quickAcMatch, activeQuickAcIndex);
                        if (chosen) handleSelectQuickAutocomplete(chosen, false);
                        return;
                      }
                      if (e.key === "Escape") {
                        e.preventDefault();
                        e.stopPropagation();
                        setQuickAcDismissed(true);
                        return;
                      }
                    }
                    if (e.key === "Tab" && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
                      e.preventDefault();
                      toggleQuickMode(false);
                      return;
                    }
                    if (e.key === "Escape") {
                      if (quickTagConfirm?.source === "quick") {
                        e.preventDefault();
                        e.stopPropagation();
                        handleCancelQuickTagCreate();
                        return;
                      }
                      setQuickText("");
                      setQuickCaret(0);
                      quickInputRef.current?.blur();
                    }
                  }}
                  placeholder={
                    quickMode === "note"
                      ? "记笔记，可附 #分组（Tab 切任务）"
                      : `给 ${selectedParts.month}/${selectedParts.day} 记任务（Tab 切笔记）`
                  }
                />
                {quickText.trim() && (
                  <button type="submit" className="dw-fl-quick-go" disabled={submitting}>
                    {quickMode === "note" ? "保存" : "添加"}
                  </button>
                )}
              </form>
              {!tagAction && (parsedPreview || parsedNotePreview) && (
                <QuickCaptureCompiledPreview
                  compact
                  mode={quickMode}
                  taskPreview={parsedPreview}
                  notePreview={parsedNotePreview}
                  noteDateLabel={
                    parsedNotePreview?.linkedDate
                      ? formatPreviewDateChip(parsedNotePreview.linkedDate, parsedNotePreview.datePrefix)
                      : ""
                  }
                  scheduleLabel={
                    parsedPreview
                      ? parsedPreview.mode === "timeline"
                        ? `${formatPreviewDateChip(parsedPreview.targetDate, parsedPreview.datePrefix)} ${fmtMinutes(parsedPreview.startMin)}`
                        : parsedPreview.mode === "pool"
                          ? "待安排池"
                          : `${formatPreviewDateChip(parsedPreview.targetDate, parsedPreview.datePrefix)}全天`
                      : ""
                  }
                  tag={parsedPreview?.tagId ? (tagMap.get(parsedPreview.tagId) ?? null) : null}
                  onRequestCreateTag={(cand) => openQuickTagConfirm("quick", cand, "insert")}
                />
              )}
            </div>

            {renderPoolFooter(selectedDate, true)}
          </>
        )}

        {/* VIEW 3: FULL DESKTOP MONTH BOARD */}
        {flState.view === "month-board" && (
          <>
            <div className="dw-fl-month-nav">
              <div className="dw-fl-nav-group" role="group" aria-label="月份导航">
                <button
                  type="button"
                  className="dw-fl-nav-seg"
                  onClick={() => setMonthAnchor((d) => shiftMonth(d, -1))}
                >
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M9.75 4 5.75 8l4 4" />
                  </svg>
                  <span>上月</span>
                </button>
                <button
                  type="button"
                  className="dw-fl-nav-seg"
                  onClick={() => {
                    setMonthAnchor(clock.date);
                    setSelectedDate(clock.date);
                  }}
                >
                  回到今天
                </button>
                <button
                  type="button"
                  className="dw-fl-nav-seg"
                  onClick={() => setMonthAnchor((d) => shiftMonth(d, 1))}
                >
                  <span>下月</span>
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M6.25 4 10.25 8l-4 4" />
                  </svg>
                </button>
              </div>
              <button
                type="button"
                className="dw-fl-nav-pill is-icon"
                aria-label="收为紧凑月历"
                {...tip("收为紧凑月历", { side: "bottom" })}
                onClick={() => void switchView("month-compact")}
              >
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M13 3 9 7m0-3v3h3M3 13l4-4m0 3V9H4" />
                </svg>
              </button>
            </div>

            <div className="dw-fl-weekdays">
              {WEEKDAY_SHORT_CN.map((w, idx) => (
                <span key={w} className={idx >= 5 ? "is-weekend" : undefined}>
                  周{w}
                </span>
              ))}
            </div>

            <div ref={boardRef} className="dw-fl-board">
              {boardWeeks.map((week) => {
                const { visibleSegments, hiddenCountByCol } = week.spanLayout;
                return (
                  <div key={week.key} className="dw-fl-board-week">
                    {/* Layer 1: 7 Day Cells with Per-Column Multi-Day Span Reservation */}
                    <div className="dw-fl-board-week-cells">
                      {week.cells.map((cell, colIdx) => {
                        const dailyItems = getBoardDailyEntries(cell.date);
                        let colLanes = 0;
                        for (const seg of visibleSegments) {
                          const col1 = colIdx + 1;
                          if (col1 >= seg.startCol && col1 < seg.startCol + seg.spanCols) {
                            colLanes = Math.max(colLanes, seg.lane + 1);
                          }
                        }
                        const spanReservePx =
                          colLanes > 0
                            ? colLanes * BOARD_SPAN_HEIGHT + (colLanes - 1) * BOARD_SPAN_GAP
                            : 0;
                        const hiddenMulti = hiddenCountByCol[colIdx];
                        const maxExact = Math.max(0, Math.min(6, Math.floor((boardCellHeight - 25 - spanReservePx) / 21)));
                        const maxWithMore = Math.max(0, Math.min(6, Math.floor((boardCellHeight - 39 - spanReservePx) / 21)));
                        const maxShow =
                          hiddenMulti > 0
                            ? maxWithMore
                            : dailyItems.length <= maxExact
                              ? maxExact
                              : maxWithMore;
                        const shown = dailyItems.slice(0, maxShow);
                        const extra = Math.max(0, dailyItems.length - shown.length) + hiddenMulti;
                        const workState = getCellWorkState(cell.date);
                        const lunar = settings.showLunar ? getCellLunarBadge(cell.date) : null;

                        return (
                          <div
                            key={cell.date}
                            className={`dw-fl-board-cell${!cell.inMonth ? " is-other" : ""}${cell.date === clock.date ? " is-today" : ""}${cell.date === selectedDate ? " is-selected" : ""}`}
                            onClick={() => {
                              setSelectedDate(cell.date);
                              void openMainWindowFocus(cell.date, undefined, "month");
                            }}
                          >
                            <div className="dw-fl-board-head">
                              <div className="dw-fl-board-num-wrap">
                                <span className="dw-fl-board-num">{cell.day}</span>
                                {workState && (
                                  <span
                                    className={`dw-fl-hol ${workState === "rest" ? "is-rest" : "is-work"}`}
                                    style={{ position: "static" }}
                                  >
                                    {workState === "rest" ? "休" : "班"}
                                  </span>
                                )}
                              </div>
                              {lunar && (
                                <span className={`dw-fl-board-lunar${lunar.highlight ? " is-accent" : ""}`}>{lunar.text}</span>
                              )}
                            </div>

                            {spanReservePx > 0 && (
                              <div style={{ height: `${spanReservePx}px`, flexShrink: 0 }} aria-hidden="true" />
                            )}

                            {shown.map((ev) => (
                              <div
                                key={ev.id}
                                className={`dw-fl-board-ev dw-fl-c-${colorOf(ev.tagId)}${ev.done ? " is-done" : ""}`}
                                {...taskTip(
                                  {
                                    title: ev.title,
                                    parent: ev.parentTitle,
                                    schedule:
                                      ev.mode === "timeline" && ev.startMin !== null
                                        ? `${fmtMinutes(ev.startMin)}–${fmtMinutes(ev.startMin + ev.duration)}（${fmtRemain(ev.duration)}）`
                                        : "全天",
                                    priority: ev.priority,
                                    tag: tagMap.get(ev.tagId),
                                    note: ev.kind === "task" ? ev.task?.note : ev.kind === "occurrence" ? ev.occ?.note : undefined,
                                    done: ev.done,
                                    completedText: ev.kind === "subtask" && ev.subtask?.done ? subtaskCompletionLabel(ev.subtask) : null,
                                  },
                                  "top",
                                )}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSelectedDate(cell.date);
                                  void openMainWindowFocus(
                                    cell.date,
                                    ev.kind === "task" || ev.kind === "subtask" ? ev.task?.id : undefined,
                                    "month",
                                  );
                                }}
                              >
                                <span className="dw-fl-board-ev-text">
                                  {ev.mode === "timeline" && ev.startMin !== null ? `${fmtMinutes(ev.startMin)} ` : ""}
                                  {ev.title}
                                </span>
                              </div>
                            ))}
                            {extra > 0 && <div className="dw-fl-board-more">+{extra} 项</div>}
                          </div>
                        );
                      })}
                    </div>

                    {/* Layer 2: Continuous Multi-Day Spanning Task Bars (unified with main MonthView) */}
                    {visibleSegments.length > 0 && (
                      <div className="dw-fl-board-span-layer" aria-label="跨多日任务条">
                        {visibleSegments.map((seg) => {
                          const color = colorOf(seg.task.tagId);
                          const isHov = hoveredSpanTaskId === seg.task.id;
                          return (
                            <button
                              key={`${seg.task.id}-${week.key}`}
                              type="button"
                              onMouseEnter={() => setHoveredSpanTaskId(seg.task.id)}
                              onMouseLeave={() => setHoveredSpanTaskId((prev) => (prev === seg.task.id ? null : prev))}
                              onFocus={() => setHoveredSpanTaskId(seg.task.id)}
                              onBlur={() => setHoveredSpanTaskId((prev) => (prev === seg.task.id ? null : prev))}
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedDate(seg.task.dateStart);
                                void openMainWindowFocus(seg.task.dateStart, seg.task.id, "month");
                              }}
                              {...taskTip(
                                {
                                  title: seg.task.title,
                                  period: `${formatDateShortCn(seg.task.dateStart)}–${formatDateShortCn(seg.task.dateEnd)}（共 ${seg.totalDays} 天）`,
                                  priority: seg.task.priority,
                                  tag: tagMap.get(seg.task.tagId),
                                  subtasks:
                                    seg.task.subtasks.length > 0
                                      ? `${seg.task.subtasks.filter((s) => s.done).length}/${seg.task.subtasks.length}`
                                      : undefined,
                                  note: seg.task.note,
                                  done: seg.task.done,
                                },
                                "top",
                              )}
                              className={`dw-fl-board-span-bar dw-fl-c-${color}${seg.task.done ? " is-done" : ""}${
                                seg.continuesLeft ? " is-cont-left" : ""
                              }${seg.continuesRight ? " is-cont-right" : ""}${isHov ? " is-hovered" : ""}`}
                              style={{
                                gridColumn: `${seg.startCol} / span ${seg.spanCols}`,
                                gridRow: seg.lane + 1,
                              }}
                            >
                              <span className="dw-fl-board-span-title">
                                {seg.continuesLeft ? "续 · " : ""}
                                {seg.task.priority === "P1" && <span className="dw-fl-board-span-p1">P1</span>}
                                {seg.task.title}
                              </span>
                              <span className="dw-fl-board-span-days font-mono tabular-nums">
                                {seg.continuesRight ? "续下周 →" : `${seg.totalDays}天`}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        )}

        {/* In-flow Toast for Wide Desktop Boards */}
        {isWideBoardView && renderToastBar()}

        {/* Bottom Vertical Resize Grip (pinned to main pane so wing slide never leaves an overhanging bar) */}
        <div
          className="dw-fl-resize-handle"
          role="separator"
          aria-orientation="horizontal"
          aria-label="拖动调整浮窗高度"
          {...tip(
            flState.view === "week-board"
              ? "拖动四边或四角可自由调整周看板大小"
              : flState.view === "month-board"
                ? "拖动四边或四角可自由调整大月历大小"
                : "按住下拉可加长列表高度",
            { side: "top" },
          )}
          onPointerDown={handleResizePointerDown("bottom")}
        />
          </div>
          {notesWingElement}
        </div>

        {/* Allow upward height resize from top edge when docked flush against screen bottom */}
        {!isWideBoardView && flState.dockedEdge === "bottom" && (
          <div className="dw-fl-edge dw-fl-edge-t" onPointerDown={handleResizePointerDown("top")} />
        )}

        {/* Full 8-way Edge & Corner Resize Zones for Wide Desktop Boards (Week Board & Month Board) */}
        {isWideBoardView && (
          <>
            <div className="dw-fl-edge dw-fl-edge-l" onPointerDown={handleResizePointerDown("left")} />
            <div className="dw-fl-edge dw-fl-edge-r" onPointerDown={handleResizePointerDown("right")} />
            <div className="dw-fl-edge dw-fl-edge-t" onPointerDown={handleResizePointerDown("top")} />
            <div className="dw-fl-edge dw-fl-edge-tl" onPointerDown={handleResizePointerDown("top-left")} />
            <div className="dw-fl-edge dw-fl-edge-tr" onPointerDown={handleResizePointerDown("top-right")} />
            <div className="dw-fl-edge dw-fl-edge-bl" onPointerDown={handleResizePointerDown("bottom-left")} />
            <div className="dw-fl-edge dw-fl-edge-br" onPointerDown={handleResizePointerDown("bottom-right")} />
          </>
        )}

        {pomoActions.dialog}
        {renderDockOverlays(false, activeAccentHex)}
      </div>
      <TooltipHost />
    </div>
  );
}
