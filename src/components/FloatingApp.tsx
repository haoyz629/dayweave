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
  beginFloatingDrag,
  beginFloatingResize,
  createTask,
  endFloatingDrag,
  endFloatingResize,
  expandFloatingDock,
  getFloatingState,
  getWorkspaceSnapshot,
  isDesktopRuntime,
  listRecurringOccurrencesRange,
  onFloatingQuickCapture,
  onFloatingQuickCaptureDismiss,
  onFloatingStateUpdated,
  onFloatingSurfaceRefresh,
  onMainThemeSynced,
  onWorkspaceUpdated,
  openMainWindowFocus,
  rescheduleRecurringOccurrence,
  setFloatingAppearance,
  setFloatingCapsuleQuickOpen,
  setFloatingDockHold,
  setFloatingEdgeSnap,
  setFloatingLayer,
  setFloatingLocked,
  setFloatingTheme,
  setFloatingView,
  setFloatingVisible,
  setRecurringOccurrenceState,
  setSubtaskDone,
  setSubtaskSchedule,
  syncMainWindowTheme,
  undockFloatingWindow,
  updateFloatingDrag,
  updateFloatingResize,
  updateTask,
} from "../tauri";
import { subtaskCompletionLabel } from "../utils/subtaskSchedule";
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
  Priority,
  RecurringOccurrence,
  ResolvedTheme,
  Subtask,
  Tag,
  Task,
  TaskInput,
  ThemeMode,
} from "../types/dayweave";
import {
  buildMonthGrid,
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
  shiftMonth,
  WEEKDAY_SHORT_CN,
  weekdayIndexSun0,
} from "../utils/dateUtils";
import { buildMiniCalDotMap } from "../utils/miniCalDots";
import {
  readThemeBootCache,
  resolveFloatingTheme,
  resolveThemeMode,
  THEME_BOOT_STORAGE_KEY,
  useSystemPrefersDark,
} from "../utils/theme";
import { layoutWeekMultiDayBars } from "../utils/monthSpanLayout";
import { parseQuickCapture } from "../utils/quickCapture";
import { findAvailableSlot } from "../utils/timelineLayout";
import { formatUpcomingSchedule, formatUpcomingWhen, selectUpcomingTasks } from "../utils/floatingUpcoming";
import { buildFloatingOccurrenceRanges, mergeFloatingOccurrences } from "../utils/floatingOccurrenceRanges";
import { SortableSubtasks } from "./SortableSubtasks";
import { ThemeModeIcon } from "./ThemeModeIcon";
import { taskTip, tip, TooltipHost } from "./TooltipHost";

const WEEKDAY_TINY = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
const BOARD_SPAN_HEIGHT = 16;
const BOARD_SPAN_GAP = 2;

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
    subtasks: task.subtasks.map((s) => ({ id: s.id, text: s.text, done: s.done })),
    changedSubtaskDoneIds,
  };
}

function fmtRemain(mins: number): string {
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h}h${m}m` : `${h}h`;
}

function LockIcon({ locked }: { locked: boolean }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.45"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3.5" y="7.25" width="9" height="6.25" rx="1.6" />
      {locked ? (
        <path d="M5.5 7.25V5.5a2.5 2.5 0 0 1 5 0v1.75" />
      ) : (
        <path d="M5.5 7.25V5.5a2.5 2.5 0 0 1 4.65-1.25" />
      )}
    </svg>
  );
}

export function FloatingApp() {
  const holidayKey = useHolidayCalendarSync();
  const [clock, setClock] = useState(() => shanghaiNowParts());
  const [flState, setFlState] = useState<FloatingState>(DEFAULT_FLOATING_STATE);
  const [lastMonthStyle, setLastMonthStyle] = useState<"month-compact" | "month-board">("month-compact");

  const [tags, setTags] = useState<Tag[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [liveMainTheme, setLiveMainTheme] = useState<ResolvedTheme | null>(() => readThemeBootCache());
  const [occurrences, setOccurrences] = useState<RecurringOccurrence[]>([]);

  const [monthAnchor, setMonthAnchor] = useState(() => shanghaiNowParts().date);
  const [selectedDate, setSelectedDate] = useState(() => shanghaiNowParts().date);
  const [showDone, setShowDone] = useState(false);
  const [poolOpen, setPoolOpen] = useState(false);
  const [footerTab, setFooterTab] = useState<"pool" | "upcoming">("pool");
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);
  const [capsuleQuickOpen, setCapsuleQuickOpen] = useState(false);
  const [expandedSubs, setExpandedSubs] = useState<Record<string, boolean>>({});
  const [savingSubtasks, setSavingSubtasks] = useState(false);
  const [quickText, setQuickText] = useState("");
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
  const quickInputRef = useRef<HTMLInputElement>(null);
  const capInputRef = useRef<HTMLInputElement>(null);
  const floatingViewRef = useRef(flState.view);
  const capsuleQuickOpenRef = useRef(false);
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

  const resizeCapsuleQuick = useCallback((open: boolean) => {
    // A dismissal can arrive before a manual open finishes resizing the native window.
    capsuleResizeRef.current = capsuleResizeRef.current
      .then(() => setFloatingCapsuleQuickOpen(open))
      .catch(() => {});
    return capsuleResizeRef.current;
  }, []);

  const closeCapsuleQuick = useCallback(() => {
    cancelQuickFocus();
    if (!capsuleQuickOpenRef.current) return capsuleResizeRef.current;
    capsuleQuickOpenRef.current = false;
    capInputRef.current?.blur();
    setCapsuleQuickOpen(false);
    return resizeCapsuleQuick(false);
  }, [cancelQuickFocus, resizeCapsuleQuick]);

  const dismissQuickCaptureUi = useCallback(() => {
    cancelQuickFocus();
    setPopoverOpen(false);
    setCtxMenu(null);
    setInputFocused(false);
    quickInputRef.current?.blur();
    capInputRef.current?.blur();
    if (capsuleQuickOpenRef.current) {
      capsuleQuickOpenRef.current = false;
      setCapsuleQuickOpen(false);
    }
  }, [cancelQuickFocus]);

  // Build 42-day grid covering monthAnchor; keep today / out-of-grid selectedDate as
  // separate single-day queries so browsing far months never exceeds the 93-day backend cap.
  const monthCells = useMemo(() => buildMonthGrid(monthAnchor), [monthAnchor]);
  const gridFrom = monthCells[0]?.date ?? clock.date;
  const gridTo = monthCells[monthCells.length - 1]?.date ?? clock.date;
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
      setTasks(snap.tasks);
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
        void refreshData();
      }, 60);
    }).then((fn) => {
      stopWorkspace = fn;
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
      setFlState(next);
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
      if (timer) window.clearTimeout(timer);
      window.removeEventListener("storage", onStorage);
      stopWorkspace?.();
      stopMainTheme?.();
      stopFlState?.();
      stopQuick?.();
      stopQuickDismiss?.();
      stopSurfaceRefresh?.();
    };
  }, [refreshData, cancelQuickFocus, closeCapsuleQuick, dismissQuickCaptureUi, scheduleQuickFocus, nudgeSurfacePaint]);

  // Close appearance popover on outside pointerdown, Escape key, or when the floating window loses focus
  useEffect(() => {
    if (!popoverOpen) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement;
      if (popoverRef.current?.contains(target) || target.closest("[data-fl-popover-trigger]")) return;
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
  }, [flState.view]);

  useEffect(() => {
    const onWinBlur = () => {
      setInputFocused(false);
      void closeCapsuleQuick();
    };
    const onClick = (e: MouseEvent) => {
      if (!(e.target instanceof Element) || e.target.closest(".dw-fl-cap-quick, [data-fl-cap-quick-trigger]")) return;
      if (capsuleQuickOpenRef.current) void closeCapsuleQuick();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing || !capsuleQuickOpenRef.current) return;
      e.preventDefault();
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

  // Hold side-docked window open while user has popover/context menu/capsule quick-capture open or input focused
  // (drag/resize sessions are tracked directly in Rust, avoiding pointer-release IPC races)
  useEffect(() => {
    const hold = popoverOpen || ctxMenu !== null || capsuleQuickOpen || inputFocused;
    const seq = ++dockHoldSeqRef.current;
    void setFloatingDockHold(hold, seq).catch(() => {});
  }, [popoverOpen, ctxMenu, capsuleQuickOpen, inputFocused]);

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

      const elTarget = e.currentTarget;
      const pointerId = e.pointerId;
      const startX = e.clientX;
      const startY = e.clientY;
      let started = false;
      let rafId: number | null = null;
      let pendingUpdate = false;

      try {
        elTarget.setPointerCapture(pointerId);
      } catch {
        // ignore capture error
      }

      const scheduleUpdate = () => {
        if (pendingUpdate) return;
        pendingUpdate = true;
        rafId = window.requestAnimationFrame(() => {
          pendingUpdate = false;
          void updateFloatingDrag()
            .then((edge) => setSnapPreview(edge))
            .catch(() => {});
        });
      };

      const onMove = (ev: PointerEvent) => {
        if (!started) {
          if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 3) return;
          started = true;
          suppressClickAfterDragRef.current = true;
          setInteracting(true);
          void beginFloatingDrag().catch(() => {});
        }
        scheduleUpdate();
      };

      const cleanup = () => {
        elTarget.removeEventListener("pointermove", onMove);
        elTarget.removeEventListener("pointerup", cleanup);
        elTarget.removeEventListener("pointercancel", cleanup);
        elTarget.removeEventListener("lostpointercapture", cleanup);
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
          window.setTimeout(() => {
            suppressClickAfterDragRef.current = false;
          }, 120);
        }
      };

      elTarget.addEventListener("pointermove", onMove);
      elTarget.addEventListener("pointerup", cleanup);
      elTarget.addEventListener("pointercancel", cleanup);
      elTarget.addEventListener("lostpointercapture", cleanup);
    },
    [flState.locked],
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

      setInteracting(true);
      try {
        elTarget.setPointerCapture(pointerId);
      } catch {
        // ignore
      }
      void beginFloatingResize(edge).catch(() => {});

      const onMove = () => {
        if (pendingUpdate) return;
        pendingUpdate = true;
        rafId = window.requestAnimationFrame(() => {
          pendingUpdate = false;
          void updateFloatingResize().catch(() => {});
        });
      };

      const cleanup = () => {
        if (ended) return;
        ended = true;
        elTarget.removeEventListener("pointermove", onMove);
        elTarget.removeEventListener("pointerup", cleanup);
        elTarget.removeEventListener("pointercancel", cleanup);
        elTarget.removeEventListener("lostpointercapture", cleanup);
        if (rafId !== null) window.cancelAnimationFrame(rafId);
        try {
          if (elTarget.hasPointerCapture(pointerId)) elTarget.releasePointerCapture(pointerId);
        } catch {
          // ignore
        }
        setInteracting(false);
        void endFloatingResize().catch(() => {});
      };

      elTarget.addEventListener("pointermove", onMove);
      elTarget.addEventListener("pointerup", cleanup);
      elTarget.addEventListener("pointercancel", cleanup);
      elTarget.addEventListener("lostpointercapture", cleanup);
    },
    [flState.locked],
  );

  // View & Preference mutations
  const switchView = useCallback(async (nextView: FloatingView) => {
    setPopoverOpen(false);
    setCtxMenu(null);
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

  const activeTargetDate = flState.view === "month-compact" ? selectedDate : clock.date;

  const handleOpenMain = useCallback(async (taskId?: string, dateOverride?: string) => {
    setPopoverOpen(false);
    setCtxMenu(null);
    const viewTarget = flState.view === "month-compact" || flState.view === "month-board" ? "month" : "day";
    try {
      await openMainWindowFocus(dateOverride ?? activeTargetDate, taskId, viewTarget);
    } catch {
      // ignore
    }
  }, [activeTargetDate, flState.view]);

  const handleHideFloating = useCallback(async () => {
    setPopoverOpen(false);
    setCtxMenu(null);
    await closeCapsuleQuick();
    try {
      const updated = await setFloatingVisible(false);
      setFlState(updated);
    } catch (err) {
      showToast(`隐藏浮窗失败：${String(err)}`, true);
    }
  }, [closeCapsuleQuick, showToast]);

  const handleOpenCtxMenu = useCallback((e: ReactMouseEvent<HTMLElement>) => {
    e.preventDefault();
    setPopoverOpen(false);
    const rect = surfaceRef.current?.getBoundingClientRect();
    const menuW = 186;
    const menuH = 264;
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
    if (!clean) return null;
    const defaultDate = flState.view === "month-compact" ? selectedDate : clock.date;
    const parsed = parseQuickCapture(clean, tags, settings.defaultDuration, settings.snapStep, {
      todayDate: clock.date,
      defaultDate,
    });
    const resolvedDate = parsed.targetDate ?? defaultDate;
    const forceDateFlex =
      !parsed.datePrefix &&
      flState.view === "month-compact" &&
      selectedDate !== clock.date &&
      parsed.mode === "pool";
    return {
      ...parsed,
      targetDate: resolvedDate,
      mode: forceDateFlex ? ("flex" as const) : parsed.mode,
    };
  }, [quickText, tags, settings.defaultDuration, settings.snapStep, flState.view, selectedDate, clock.date]);

  const formatPreviewDateChip = useCallback(
    (dateStr: string, prefix: string | null) => {
      if (dateStr === clock.date) return "今日";
      const parts = parseDateParts(dateStr);
      return prefix ? `${prefix} ${parts.month}/${parts.day}` : `${parts.month}/${parts.day}`;
    },
    [clock.date],
  );

  const handleSubmitQuick = useCallback(
    async (e: FormEvent, fromCapsule: boolean) => {
      e.preventDefault();
      const raw = quickText.trim();
      if (!raw || submitting) return;
      setSubmitting(true);
      try {
        const today = shanghaiNowParts().date;
        const fallbackDate = fromCapsule ? today : activeTargetDate;
        const parsed = parseQuickCapture(raw, tags, settings.defaultDuration, settings.snapStep, {
          todayDate: today,
          defaultDate: fallbackDate,
        });
        const targetDate = parsed.targetDate ?? fallbackDate;
        const effectiveMode =
          !fromCapsule &&
          !parsed.datePrefix &&
          flState.view === "month-compact" &&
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
        if (effectiveMode === "pool" && (flState.view === "today" || flState.view === "month-compact")) {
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
      } catch (err) {
        showToast(`录入失败：${String(err)}`, true);
      } finally {
        setSubmitting(false);
      }
    },
    [
      quickText,
      submitting,
      tags,
      settings.defaultDuration,
      settings.snapStep,
      activeTargetDate,
      flState.view,
      closeCapsuleQuick,
      showToast,
    ],
  );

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
    if (!settingsLoaded || flState.theme !== "follow_main") return;
    void syncMainWindowTheme(mainResolvedTheme).catch(() => {});
  }, [settingsLoaded, flState.theme, mainResolvedTheme]);

  // On desktop, native Windows SWCA Acrylic directly controls real frosted blur;
  // layer a delicate veil that scales with opacity so both light and dark modes stay crisp over any wallpaper.
  const rootStyle = useMemo(() => {
    const desktop = isDesktopRuntime();
    const isDark = effectiveTheme === "dark";
    const base = isDark
      ? desktop
        ? 0.34 + (flState.opacity / 75) * 0.34
        : Math.min(0.96, 0.78 + (flState.opacity / 75) * 0.16)
      : desktop
        ? 0.10 + (flState.opacity / 100) * 0.26
        : Math.max(0.32, flState.opacity / 100 + 0.16);
    const hover = isDark
      ? desktop
        ? Math.min(0.78, base + 0.12)
        : Math.min(0.98, base + 0.06)
      : desktop
        ? Math.min(0.40, base + 0.14)
        : Math.min(0.78, base + 0.16);
    return {
      "--fl-base-alpha": base.toFixed(2),
      "--fl-hover-alpha": hover.toFixed(2),
    } as CSSProperties;
  }, [flState.opacity, effectiveTheme]);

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

  const isMonthView = flState.view === "month-compact" || flState.view === "month-board";
  const todayHeaderTitle = `${formatDateShortCn(clock.date)} ${WEEKDAY_TINY[weekdayIndexSun0(clock.date)]}`;
  const activeAccentHex = activeNowEntry ? EVENT_COLOR_CSS[colorOf(activeNowEntry.tagId)] : undefined;

  const renderDockOverlays = (isCapsule: boolean, pillAccent?: string) => (
    <>
      {snapPreview !== "none" && (
        <div
          className={`dw-fl-snap-guide ${
            snapPreview === "left" ? "is-left" : snapPreview === "right" ? "is-right" : "is-top"
          }`}
          aria-hidden="true"
        />
      )}
      {flState.dockCollapsed && flState.dockedEdge !== "none" && (
        <button
          type="button"
          className={`dw-fl-dock-handle ${
            flState.dockedEdge === "left"
              ? "is-side-right"
              : flState.dockedEdge === "right"
                ? "is-side-left"
                : "is-side-bottom"
          }${isCapsule ? " is-capsule" : ""}`}
          aria-label="展开桌面浮窗"
          onPointerDown={(e) => {
            e.stopPropagation();
            void handleExpandDock();
          }}
          onClick={(e) => {
            e.stopPropagation();
            void handleExpandDock();
          }}
        >
          <span
            className="dw-fl-dock-pill"
            style={pillAccent ? { background: pillAccent } : undefined}
          />
        </button>
      )}
    </>
  );

  const renderEntryRow = (entry: DayEntry, allowNowStyle: boolean, contextDate: string) => {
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
    const subs = entry.kind === "task" ? (entry.task?.subtasks ?? []) : [];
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
    const entryTagName = tags.find((tg) => tg.id === entry.tagId)?.name;
    const entryNote = entry.kind === "task" ? entry.task?.note : entry.kind === "occurrence" ? entry.occ?.note : undefined;
    const entrySubSummary = subs.length > 0 ? `${subs.filter((s) => s.done).length}/${subs.length}` : undefined;
    const entryTipAttrs = taskTip(
      {
        title: entry.title,
        parent: entry.parentTitle,
        schedule: entry.mode === "timeline" ? (entry.subtask?.schedule ? `${entry.subtask.schedule.date} ${baseTipSub}` : baseTipSub) : undefined,
        period: entry.mode === "flex" ? baseTipSub : undefined,
        priority: entry.priority,
        tagName: entryTagName,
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
        className={`dw-fl-row dw-fl-c-${color}${isNow ? " is-now" : ""}${entry.done ? " is-done" : ""}`}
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
                  "day",
                )
              }
            >
              {entry.title}
            </span>
            <span
              className={`dw-fl-row-time${!entry.done && entry.mode === "timeline" ? " hide-on-hover" : ""}${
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
            {!entry.done && entry.mode === "timeline" && (
              <div className="dw-fl-row-hover">
                <button
                  type="button"
                  className="dw-fl-micro-btn font-mono"
                  {...tip("顺延 15 分钟", { side: "top" })}
                  disabled={savingSubtasks}
                  onClick={() => void handleDeferEntry(entry)}
                >
                  +15m
                </button>
              </div>
            )}
          </div>

          {(isNow || entry.priority || entry.kind === "occurrence" || entry.parentTitle || subs.length > 0) && (
            <div className="dw-fl-row-meta">
              {isNow && entry.startMin !== null && (
                <>
                  <span className="dw-fl-now-range font-mono">
                    {fmtMinutes(entry.startMin)}–{endTimeLabel}
                  </span>
                  <span className="dw-fl-now-remain font-mono">剩 {fmtRemain(remain)}</span>
                </>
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
                  <svg className="dw-fl-mini-chev" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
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
        </div>
      </div>
    );
  };

  // =========================================================================
  // CAPSULE MODE
  // =========================================================================
  if (flState.view === "capsule") {
    const restoreTarget = flState.lastExpandedView;
    const restoreLabel =
      restoreTarget === "month-board"
        ? "展开桌面大月历"
        : restoreTarget === "month-compact"
          ? "展开紧凑月历"
          : "展开今日轻单";
    const capColor = capsuleFocus.entry ? EVENT_COLOR_CSS[colorOf(capsuleFocus.entry.tagId)] : "var(--w-emerald, #10B981)";
    const capEndLabel =
      capsuleFocus.isNow && capsuleFocus.entry?.startMin != null
        ? fmtMinutes(capsuleFocus.entry.startMin + capsuleFocus.entry.duration)
        : "";
    const capMultiDay =
      capsuleFocus.entry?.mode === "flex" && capsuleFocus.entry.task
        ? calcDayProgressLabel(capsuleFocus.entry.task.dateStart, capsuleFocus.entry.task.dateEnd, clock.date)
        : null;
    const capTimeLabel = !capsuleFocus.entry
      ? `✓ ${todayEntries.length}`
      : capsuleFocus.isNow
        ? `至 ${capEndLabel}`
        : capsuleFocus.entry.mode === "timeline" && capsuleFocus.entry.startMin !== null
          ? fmtMinutes(capsuleFocus.entry.startMin)
          : capMultiDay ?? "全天";

    return (
      <div
        className={`dw-fl-root${capsuleQuickOpen ? " is-popover-open" : ""}${interacting ? " is-interacting" : ""}`}
        style={rootStyle}
        data-theme={effectiveTheme}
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
            <button
              type="button"
              className={`dw-fl-lock-badge${flState.locked ? " is-active" : ""}`}
              aria-pressed={flState.locked}
              aria-label={flState.locked ? "位置已锁定，点击解锁" : "锁定浮窗位置"}
              {...tip(flState.locked ? "位置已锁定，点击解锁" : "锁定位置", { side: "bottom" })}
              onClick={() => void handleToggleLocked()}
            >
              <LockIcon locked={flState.locked} />
            </button>
            <button
              type="button"
              className="dw-fl-cap-title-btn"
              data-fl-drag-passthrough="1"
              aria-label={capsuleFocus.entry ? `在主窗口查看 ${capsuleFocus.entry.title}` : "打开今序主窗口"}
              onClick={() => {
                if (suppressClickAfterDragRef.current) {
                  suppressClickAfterDragRef.current = false;
                  return;
                }
                const entry = capsuleFocus.entry;
                const taskId = entry?.kind === "task" ? entry.id : undefined;
                const targetDate =
                  entry?.task?.mode === "flex"
                    ? clock.date
                    : entry?.task?.date || entry?.occ?.occurrenceDate || clock.date;
                void handleOpenMain(taskId, targetDate);
              }}
            >
              {capsuleFocus.entry ? capsuleFocus.entry.title : "今日安排已全部完成"}
            </button>
            <span className="dw-fl-cap-time">{capTimeLabel}</span>
            <div className="dw-fl-cap-acts">
              {capsuleFocus.entry && (
                <button
                  type="button"
                  className="dw-fl-ico"
                  aria-label="完成当前事项"
                  onClick={() => void handleToggleEntryDone(capsuleFocus.entry!)}
                >
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" aria-hidden="true">
                    <path d="M3.25 8.5 6.5 11.75 12.75 4.75" />
                  </svg>
                </button>
              )}
              <button
                type="button"
                className={`dw-fl-ico${capsuleQuickOpen ? " is-active" : ""}`}
                aria-label="快速记录"
                data-fl-cap-quick-trigger
                onClick={toggleCapsuleQuick}
              >
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" aria-hidden="true">
                  <path d="M8 3.25v9.5M3.25 8h9.5" />
                </svg>
              </button>
              <button
                type="button"
                className="dw-fl-ico"
                aria-label={restoreLabel}
                onClick={() => void switchView(restoreTarget)}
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
                  <path d="M4.25 6.25 8 10l3.75-3.75" />
                </svg>
              </button>
              <button
                type="button"
                className="dw-fl-ico is-close"
                aria-label="隐藏桌面浮窗"
                onClick={() => void handleHideFloating()}
              >
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
                  <path d="M4.5 4.5 11.5 11.5M11.5 4.5 4.5 11.5" />
                </svg>
              </button>
            </div>
          </div>

          {capsuleQuickOpen && (
            <div className="dw-fl-cap-quick">
              <div className="dw-fl-cap-quick-hint">
                <span>全局快录 · 回车入库后退回精简条</span>
                <span className="dw-fl-quick-kbd">Esc</span>
              </div>
              <form className="dw-fl-quick-line is-solid" onSubmit={(e) => void handleSubmitQuick(e, true)}>
                <svg className="dw-fl-quick-plus-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                  <path d="M8 3.25v9.5M3.25 8h9.5" />
                </svg>
                <input
                  ref={capInputRef}
                  type="text"
                  className="dw-fl-quick-input"
                  value={quickText}
                  onChange={(e) => setQuickText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && (e.nativeEvent.isComposing || e.keyCode === 229)) {
                      e.preventDefault();
                    }
                  }}
                  placeholder="明天 16:30 复盘 30m #P1"
                />
                {quickText.trim() && (
                  <button type="submit" className="dw-fl-quick-go" disabled={submitting}>
                    入库
                  </button>
                )}
              </form>
              {parsedPreview && (
                <div className="dw-fl-parse-bar">
                  <span className="dw-fl-chip is-accent font-mono">
                    {parsedPreview.mode === "timeline"
                      ? `${formatPreviewDateChip(parsedPreview.targetDate, parsedPreview.datePrefix)} ${fmtMinutes(parsedPreview.startMin)} · ${parsedPreview.duration}m`
                      : parsedPreview.mode === "flex"
                        ? `${formatPreviewDateChip(parsedPreview.targetDate, parsedPreview.datePrefix)}全天`
                        : "待安排池"}
                  </span>
                  {parsedPreview.priority === "P1" && <span className="dw-fl-chip is-p1">P1</span>}
                  {parsedPreview.tagId && tagMap.get(parsedPreview.tagId) && (
                    <span className="dw-fl-chip">#{tagMap.get(parsedPreview.tagId)!.name}</span>
                  )}
                </div>
              )}
            </div>
          )}

          {renderDockOverlays(true, capColor)}
        </div>
      </div>
    );
  }

  // =========================================================================
  // MAIN GLASS SURFACE (Today / Month Compact / Month Board)
  // =========================================================================
  const openTimelineToday = todayEntries.filter((e) => !e.done && e.mode === "timeline");
  const openFlexToday = todayEntries.filter((e) => !e.done && e.mode === "flex");
  const doneToday = todayEntries.filter((e) => e.done);

  const selectedDayEntries = flState.view === "month-compact" ? getDayEntries(selectedDate) : [];
  const selectedTimelineEntries = selectedDayEntries.filter((e) => e.mode === "timeline");
  const selectedFlexEntries = selectedDayEntries.filter((e) => e.mode === "flex");
  const selectedParts = parseDateParts(selectedDate);
  const selectedLunar = settings.showLunar ? getCellLunarBadge(selectedDate)?.text : null;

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
            <svg className="dw-fl-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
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
                      tagName: tags.find((tg) => tg.id === t.tagId)?.name,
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

  return (
    <div
      className={`dw-fl-root${popoverOpen ? " is-popover-open" : ""}${ctxMenu ? " is-ctx-open" : ""}${interacting ? " is-interacting" : ""}`}
      style={rootStyle}
      data-theme={effectiveTheme}
      data-layer={flState.layer}
      data-locked={String(flState.locked)}
      data-hover-clarify={String(flState.hoverClarify)}
      data-docked={flState.dockedEdge}
      data-dock-collapsed={String(flState.dockCollapsed)}
      data-snap-preview={snapPreview}
    >
      <div ref={surfaceRef} className="dw-fl-surface">
        {/* Crisp 3-Column Header: [今日 | 月历] stays strictly centered across all widths */}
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
              <span className="dw-fl-title">{isMonthView ? formatYearMonthCn(monthAnchor) : todayHeaderTitle}</span>
            </button>
          </div>

          <div className="dw-fl-view-switch" role="tablist" aria-label="浮窗视图">
            <span className={`dw-fl-view-thumb${isMonthView ? " is-month" : ""}`} aria-hidden="true" />
            <button
              type="button"
              role="tab"
              aria-selected={flState.view === "today"}
              className={`dw-fl-view-btn${flState.view === "today" ? " is-active" : ""}`}
              onClick={() => void switchView("today")}
            >
              今日
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={isMonthView}
              className={`dw-fl-view-btn${isMonthView ? " is-active" : ""}`}
              onClick={() => void switchView(lastMonthStyle)}
            >
              月历
            </button>
          </div>

          <div className="dw-fl-tools">
            <button
              type="button"
              className={`dw-fl-ico is-lock${flState.locked ? " is-active" : ""}`}
              aria-pressed={flState.locked}
              aria-label={flState.locked ? "位置已锁定，点击解锁" : "锁定浮窗位置"}
              {...tip(flState.locked ? "位置已锁定，点击解锁" : "锁定位置", { side: "bottom" })}
              onClick={() => void handleToggleLocked()}
            >
              <LockIcon locked={flState.locked} />
            </button>
            <button
              type="button"
              className={`dw-fl-ico${popoverOpen ? " is-active" : ""}`}
              data-fl-popover-trigger="1"
              aria-label="通透度与浮窗偏好"
              {...tip("通透度与浮窗偏好", { side: "bottom" })}
              onClick={() => {
                setCtxMenu(null);
                setPopoverOpen((v) => !v);
              }}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <circle cx="12" cy="12" r="3" />
                <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3h.1a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8v.1a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
              </svg>
            </button>
            <button
              type="button"
              className="dw-fl-ico is-open-main"
              aria-label="打开主应用"
              {...tip("打开主应用", { side: "bottom" })}
              onClick={() => void handleOpenMain()}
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
                <path d="M9.5 2.75h3.75V6.5" />
                <path d="M7.5 8.5 13.25 2.75" />
                <path d="M12.25 9.25v2.5a1.5 1.5 0 0 1-1.5 1.5h-6.5a1.5 1.5 0 0 1-1.5-1.5v-6.5a1.5 1.5 0 0 1 1.5-1.5h2.5" />
              </svg>
            </button>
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
            <button
              type="button"
              className="dw-fl-ico is-close"
              aria-label="隐藏桌面浮窗"
              {...tip("隐藏桌面浮窗", { side: "bottom" })}
              onClick={() => void handleHideFloating()}
            >
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
                <path d="M4.5 4.5 11.5 11.5M11.5 4.5 4.5 11.5" />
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

            <div className="dw-fl-ctx-sep" role="separator" />

            <button
              type="button"
              role="menuitem"
              className="dw-fl-ctx-item"
              onClick={() => void handleOpenMain()}
            >
              <span className="dw-fl-ctx-check" aria-hidden="true" />
              <span className="dw-fl-ctx-label">打开今序主窗口</span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="dw-fl-ctx-item is-danger"
              onClick={() => void handleHideFloating()}
            >
              <span className="dw-fl-ctx-check" aria-hidden="true" />
              <span className="dw-fl-ctx-label">隐藏桌面浮窗</span>
            </button>
          </div>
        )}

        {/* Appearance Popover */}
        {popoverOpen && (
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

            <div className="dw-fl-pop-section">
              <div>
                <div className="dw-fl-pop-head">
                  <span>外观模式</span>
                  <span className="dw-fl-pop-status">
                    {flState.theme === "follow_main"
                      ? `随主应用 · ${effectiveTheme === "dark" ? "暗色" : "浅色"}`
                      : effectiveTheme === "dark"
                        ? "固定暗色"
                        : "固定浅色"}
                  </span>
                </div>
                <div className="dw-fl-seg cols-3">
                  {(
                    [
                      { value: "follow_main", iconMode: "system", label: "跟随" },
                      { value: "light", iconMode: "light", label: "浅色" },
                      { value: "dark", iconMode: "dark", label: "暗色" },
                    ] as const satisfies readonly {
                      value: FloatingTheme;
                      iconMode: ThemeMode;
                      label: string;
                    }[]
                  ).map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      className={`dw-fl-seg-btn${flState.theme === opt.value ? " is-active" : ""}`}
                      onClick={() => void handleUpdateTheme(opt.value)}
                    >
                      <ThemeModeIcon mode={opt.iconMode} size={11} />
                      <span>{opt.label}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="dw-fl-pop-head">
                  <span>显示层级</span>
                </div>
                <div className="dw-fl-seg">
                  <button
                    type="button"
                    className={`dw-fl-seg-btn${flState.layer === "top" ? " is-active" : ""}`}
                    onClick={() => void handleToggleLayer("top")}
                  >
                    置顶悬浮
                  </button>
                  <button
                    type="button"
                    className={`dw-fl-seg-btn${flState.layer === "desktop" ? " is-active" : ""}`}
                    onClick={() => void handleToggleLayer("desktop")}
                  >
                    贴靠桌面
                  </button>
                </div>
              </div>

              <div>
                <div className="dw-fl-pop-head">
                  <span>毛玻璃浓度</span>
                  <span className="dw-fl-pop-val font-mono">{flState.opacity}%</span>
                </div>
                <div className="dw-fl-seg cols-3">
                  {[
                    { label: "极透", value: 6 },
                    { label: "通透", value: 16 },
                    { label: "柔和", value: 42 },
                  ].map((preset) => (
                    <button
                      key={preset.value}
                      type="button"
                      className={`dw-fl-seg-btn${flState.opacity === preset.value ? " is-active" : ""}`}
                      onClick={() => void handleUpdateAppearance(preset.value, flState.hoverClarify)}
                    >
                      {preset.label}
                    </button>
                  ))}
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
            </div>

            <div className="dw-fl-pop-section">
              <div className="dw-fl-switch-row">
                <div>
                  <div className="dw-fl-switch-title">悬停温和清晰</div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-label="悬停温和清晰"
                  aria-checked={flState.hoverClarify}
                  className={`dw-fl-switch${flState.hoverClarify ? " is-on" : ""}`}
                  onClick={() => void handleUpdateAppearance(flState.opacity, !flState.hoverClarify)}
                />
              </div>

              <div className="dw-fl-switch-row">
                <div>
                  <div className="dw-fl-switch-title">
                    <span>边缘吸附与收起</span>
                    {flState.edgeSnap && flState.dockedEdge !== "none" && (
                      <>
                        <span className="dw-fl-pop-status">
                          {flState.dockedEdge === "left"
                            ? "已贴左"
                            : flState.dockedEdge === "right"
                              ? "已贴右"
                              : "已贴顶"}
                        </span>
                        <button
                          type="button"
                          className="dw-fl-inline-action"
                          onClick={() => void handleUndock()}
                        >
                          脱离边缘
                        </button>
                      </>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-label="边缘吸附与收起"
                  aria-checked={flState.edgeSnap}
                  className={`dw-fl-switch${flState.edgeSnap ? " is-on" : ""}`}
                  onClick={() => void handleToggleEdgeSnap()}
                />
              </div>

              <div className="dw-fl-switch-row">
                <div>
                  <div className="dw-fl-switch-title">锁定位置</div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-label="锁定位置"
                  aria-checked={flState.locked}
                  className={`dw-fl-switch${flState.locked ? " is-on" : ""}`}
                  onClick={() => void handleToggleLocked()}
                />
              </div>
            </div>

            <div className="dw-fl-pop-footer">
              <button
                type="button"
                className="dw-fl-link-btn"
                onClick={() => void handleOpenMain()}
              >
                <span>打开今序主工作台</span>
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M3.5 8h9M9 4.5 12.5 8 9 11.5" />
                </svg>
              </button>
            </div>
          </div>
        )}

        {/* VIEW 1: TODAY LIGHT LIST */}
        {flState.view === "today" && (
          <>
            <div className="dw-fl-body win-scroll">
              {openTimelineToday.map((e) => renderEntryRow(e, true, clock.date))}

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
                      <svg className="dw-fl-mini-chev" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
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
              <form className="dw-fl-quick-line" onSubmit={(e) => void handleSubmitQuick(e, false)}>
                <svg className="dw-fl-quick-plus-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                  <path d="M8 3.25v9.5M3.25 8h9.5" />
                </svg>
                <input
                  ref={quickInputRef}
                  type="text"
                  className="dw-fl-quick-input"
                  value={quickText}
                  onChange={(e) => setQuickText(e.target.value)}
                  onFocus={() => setInputFocused(true)}
                  onBlur={() => setInputFocused(false)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && (e.nativeEvent.isComposing || e.keyCode === 229)) {
                      e.preventDefault();
                      return;
                    }
                    if (e.key === "Escape") {
                      setQuickText("");
                      quickInputRef.current?.blur();
                    }
                  }}
                  placeholder="记一条，如 明天 15:30 评审 45m"
                />
                {quickText.trim() ? (
                  <button type="submit" className="dw-fl-quick-go" disabled={submitting}>
                    添加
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
              {parsedPreview && (
                <div className="dw-fl-parse-bar">
                  <span className="dw-fl-chip is-accent font-mono">
                    {parsedPreview.mode === "timeline"
                      ? `${formatPreviewDateChip(parsedPreview.targetDate, parsedPreview.datePrefix)} ${fmtMinutes(parsedPreview.startMin)} · ${parsedPreview.duration}m`
                      : parsedPreview.mode === "flex"
                        ? `${formatPreviewDateChip(parsedPreview.targetDate, parsedPreview.datePrefix)}全天`
                        : "待安排池"}
                  </span>
                  {parsedPreview.priority === "P1" && <span className="dw-fl-chip is-p1">P1</span>}
                  {parsedPreview.tagId && tagMap.get(parsedPreview.tagId) && (
                    <span className="dw-fl-chip">#{tagMap.get(parsedPreview.tagId)!.name}</span>
                  )}
                </div>
              )}
            </div>

            {renderPoolFooter(clock.date, false)}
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
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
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
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M6.25 4 10.25 8l-4 4" />
                  </svg>
                </button>
              </div>
              <button
                type="button"
                className="dw-fl-nav-pill"
                onClick={() => void switchView("month-board")}
              >
                <span>展开大月历</span>
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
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
                  {selectedTimelineEntries.map((e) => renderEntryRow(e, selectedDate === clock.date, selectedDate))}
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
              <form className="dw-fl-quick-line" onSubmit={(e) => void handleSubmitQuick(e, false)}>
                <svg className="dw-fl-quick-plus-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                  <path d="M8 3.25v9.5M3.25 8h9.5" />
                </svg>
                <input
                  ref={quickInputRef}
                  type="text"
                  className="dw-fl-quick-input"
                  value={quickText}
                  onChange={(e) => setQuickText(e.target.value)}
                  onFocus={() => setInputFocused(true)}
                  onBlur={() => setInputFocused(false)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && (e.nativeEvent.isComposing || e.keyCode === 229)) {
                      e.preventDefault();
                      return;
                    }
                    if (e.key === "Escape") {
                      setQuickText("");
                      quickInputRef.current?.blur();
                    }
                  }}
                  placeholder={`给 ${selectedParts.month}/${selectedParts.day} 记一条（如 明天 14:00 会议）`}
                />
                {quickText.trim() && (
                  <button type="submit" className="dw-fl-quick-go" disabled={submitting}>
                    添加
                  </button>
                )}
              </form>
              {parsedPreview && (
                <div className="dw-fl-parse-bar">
                  <span className="dw-fl-chip is-accent font-mono">
                    {parsedPreview.mode === "timeline"
                      ? `${formatPreviewDateChip(parsedPreview.targetDate, parsedPreview.datePrefix)} ${fmtMinutes(parsedPreview.startMin)}`
                      : parsedPreview.mode === "pool"
                        ? "待安排池"
                        : `${formatPreviewDateChip(parsedPreview.targetDate, parsedPreview.datePrefix)}全天`}
                  </span>
                  {parsedPreview.priority === "P1" && <span className="dw-fl-chip is-p1">P1</span>}
                  {parsedPreview.tagId && tagMap.get(parsedPreview.tagId) && (
                    <span className="dw-fl-chip">#{tagMap.get(parsedPreview.tagId)!.name}</span>
                  )}
                </div>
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
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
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
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M6.25 4 10.25 8l-4 4" />
                  </svg>
                </button>
              </div>
              <button
                type="button"
                className="dw-fl-nav-pill"
                onClick={() => void switchView("month-compact")}
              >
                <span>收为紧凑月历</span>
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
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
                                    tagName: tags.find((tg) => tg.id === ev.tagId)?.name,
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
                                  tagName: tags.find((tg) => tg.id === seg.task.tagId)?.name,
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

        {/* Full 8-way Edge & Corner Resize Zones for Desktop Month Board */}
        {flState.view === "month-board" && (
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

        {/* In-flow Toast for Desktop Month Board */}
        {flState.view === "month-board" && renderToastBar()}

        {/* Bottom Vertical Resize Grip */}
        <div
          className="dw-fl-resize-handle"
          role="separator"
          aria-orientation="horizontal"
          aria-label="拖动调整浮窗高度"
          {...tip(
            flState.view === "month-board" ? "拖动四边或四角可自由调整大月历大小" : "按住下拉可加长列表高度",
            { side: "top" },
          )}
          onPointerDown={handleResizePointerDown("bottom")}
        />

        {renderDockOverlays(false, activeAccentHex)}
      </div>
      <TooltipHost />
    </div>
  );
}
