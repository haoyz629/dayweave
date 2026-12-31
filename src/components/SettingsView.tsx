import {
  type CSSProperties,
  FormEvent,
  type KeyboardEvent,
  type MutableRefObject,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { CopySeparator } from "../copy-separator";
import { HolidayCalendarSettings } from "../holiday-calendar-status";
import { useHolidayCalendar } from "../holiday-calendar-sync";
import { Logo } from "../logo";
import {
  getAutostartEnabled,
  getNotificationStatus,
  onNotificationPermissionChanged,
  openNotificationSettings,
  openProjectHomepage,
  requestNotificationPermission,
  resetFloatingPosition,
  sendTestNotification,
  setAutostartEnabled,
  setFloatingEdgeSnap,
  setFloatingLaunchOnStart,
  setFloatingLayer,
  setFloatingTheme,
  setFloatingView,
  setFloatingVisible,
  type SystemNotificationStatus,
} from "../tauri";
import { getTagColorLabel, TAG_COLOR_CSS } from "../types/dayweave";
import { buildTagGroups, getTopLevelTags } from "../utils/tags";
import type {
  AppSettings,
  FloatingLayer,
  FloatingState,
  FloatingTheme,
  FloatingView,
  McpStatus,
  PomodoroState,
  ResolvedTheme,
  Tag,
  TagColor,
  Task,
  ThemeMode,
} from "../types/dayweave";
import type { useAppUpdate } from "../app-update";
import { AppUpdateSettings } from "./AppUpdateSettings";
import { McpSettingsCard } from "./McpSettingsCard";
import { DataBackupSettings } from "./DataBackupSettings";
import { CloudSettings } from "./CloudSettings";
import { PomodoroSettingsSection } from "./PomodoroSettingsSection";
import type { FocusRun } from "./FloatingPomodoro";
import {
  computeActiveSettingsSection,
  computeSectionTargetScrollTop,
  resolveSettingsSection,
  type SectionLayoutMetric,
} from "../utils/settingsScrollSpy";
import { useSaveAttempt } from "../utils/useSaveAttempt";
import type { SettingsSection, SettingsViewSnapshot } from "../utils/workspaceViewState";
import { FluentSelect } from "./FluentSelect";
import { FloatingShortcutSetting } from "./FloatingShortcutSetting";
import { NewTaskShortcutSetting } from "./NewTaskShortcutSetting";
import { ThemeModeIcon } from "./ThemeModeIcon";
import { THEME_STYLE_DESCRIPTIONS, THEME_STYLE_LABELS, THEME_STYLE_ORDER } from "../utils/theme";
import { formatShortcutDisplay, getOsDisplayName, isMacOS } from "../utils/platform";
import { tip } from "./TooltipHost";

interface SettingsNavItem {
  id: SettingsSection;
  label: string;
  previewTitle: string;
  icon: ReactNode;
}

interface SettingsNavGroup {
  id: string;
  label: string;
  items: readonly SettingsNavItem[];
}

const SECTION_ALIGN_OFFSET = 16;

const SETTINGS_NAV_GROUPS: readonly SettingsNavGroup[] = [
  {
    id: "interface",
    label: "界面与日历",
    items: [
      {
        id: "appearance",
        label: "外观与显示",
        previewTitle: "外观与显示",
        icon: (
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="4" />
            <path d="M12 2.5v2M12 19.5v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2.5 12h2M19.5 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
          </svg>
        ),
      },
      {
        id: "holidays",
        label: "法定节假日",
        previewTitle: "法定节假日数据",
        icon: (
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="3" y="4" width="18" height="17" rx="2.5" />
            <path d="M8 2.5v3M16 2.5v3M3 9.5h18" />
            <path d="M8.5 14h2.5M13.5 14h2M8.5 17.5h4" />
          </svg>
        ),
      },
    ],
  },
  {
    id: "schedule",
    label: "日程与桌面",
    items: [
      {
        id: "tags",
        label: "任务标签",
        previewTitle: "任务标签",
        icon: (
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2.5 12.5V3h9.5l8.59 8.59a2 2 0 0 1 0 2.82z" />
            <circle cx="7.5" cy="7.5" r="1.2" fill="currentColor" stroke="none" />
          </svg>
        ),
      },
      {
        id: "timeline",
        label: "时间轴操作",
        previewTitle: "时间轴操作",
        icon: (
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="9" />
            <path d="M12 7v5l3.5 2" />
          </svg>
        ),
      },
      {
        id: "floating",
        label: "桌面浮窗",
        previewTitle: "桌面浮窗与月历",
        icon: (
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="3" y="4" width="18" height="16" rx="2.5" />
            <rect x="12" y="11" width="6" height="6" rx="1.2" />
          </svg>
        ),
      },
      {
        id: "pomodoro",
        label: "番茄专注",
        previewTitle: "番茄专注",
        icon: (
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="13.5" r="7.5" />
            <path d="M12 10v3.5l2.2 1.4" />
            <path d="M9.5 3.5h5M12 3.5V6" />
          </svg>
        ),
      },
    ],
  },
  {
    id: "system",
    label: "系统与服务",
    items: [
      {
        id: "notifications",
        label: "提醒通知",
        previewTitle: "提醒通知",
        icon: (
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
            <path d="M13.73 21a2 2 0 0 1-3.46 0" />
          </svg>
        ),
      },
      {
        id: "system",
        label: "系统与启动",
        previewTitle: "系统与启动",
        icon: (
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="3" y="4" width="18" height="12" rx="2" />
            <path d="M8 20h8M12 16v4" />
          </svg>
        ),
      },
      {
        id: "mcp",
        label: "本地 MCP",
        previewTitle: "本地 MCP 服务",
        icon: (
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 22v-5" />
            <path d="M9 8V3" />
            <path d="M15 8V3" />
            <path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8z" />
          </svg>
        ),
      },
      {
        id: "data",
        label: "数据管理",
        previewTitle: "云同步与离线备份",
        icon: (
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <ellipse cx="12" cy="5.5" rx="8" ry="3" />
            <path d="M4 5.5v13c0 1.66 3.58 3 8 3s8-1.34 8-3v-13M4 12c0 1.66 3.58 3 8 3s8-1.34 8-3" />
          </svg>
        ),
      },
      {
        id: "about",
        label: "关于与更新",
        previewTitle: "关于与更新",
        icon: (
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="9" />
            <path d="M12 16v-4" />
            <circle cx="12" cy="8.2" r="0.95" fill="currentColor" stroke="none" />
          </svg>
        ),
      },
    ],
  },
];

const SETTINGS_SECTIONS: readonly SettingsNavItem[] = SETTINGS_NAV_GROUPS.flatMap((group) => group.items);

const SECTION_GROUP_ID: Readonly<Record<SettingsSection, string>> = Object.fromEntries(
  SETTINGS_NAV_GROUPS.flatMap((group) => group.items.map((item) => [item.id, group.id])),
) as Record<SettingsSection, string>;

const FLOATING_VIEW_LABELS: Readonly<Record<FloatingView, string>> = {
  today: "今日轻单",
  "week-compact": "紧凑周视图",
  "week-board": "桌面周看板",
  "month-compact": "紧凑月历",
  "month-board": "桌面大月历",
  capsule: "悬浮胶囊",
};

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
}

interface SettingsViewProps {
  settings: AppSettings;
  resolvedTheme: ResolvedTheme;
  floatingState: FloatingState;
  savingSettings: boolean;
  appUpdate: ReturnType<typeof useAppUpdate>;
  timerActive: boolean;
  hasUnsavedWork: boolean;
  tags: Tag[];
  tasks: Task[];
  initialSnapshot?: SettingsViewSnapshot;
  snapshotGetterRef?: MutableRefObject<(() => SettingsViewSnapshot) | null>;
  onUpdateSetting: <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => void;
  onFloatingStateChange: (next: FloatingState) => void;
  onCreateTag: (name: string, color: TagColor, parentId?: string) => Promise<boolean>;
  onUpdateTag: (tagId: string, name: string, color: TagColor, parentId?: string) => Promise<boolean>;
  onDeleteTag: (tagId: string) => Promise<boolean>;
  onNotify: (msg: string, isError?: boolean) => void;
  pomodoroState?: PomodoroState;
  onRunPomodoro?: FocusRun;
}

export function SettingsView({
  settings,
  resolvedTheme,
  floatingState,
  savingSettings,
  appUpdate,
  timerActive,
  hasUnsavedWork,
  tags,
  tasks,
  initialSnapshot,
  snapshotGetterRef,
  onUpdateSetting,
  onFloatingStateChange,
  onCreateTag,
  onUpdateTag,
  onDeleteTag,
  onNotify,
  pomodoroState,
  onRunPomodoro,
}: SettingsViewProps) {
  const mac = isMacOS();
  const osName = getOsDisplayName(mac);
  const holidaySnapshot = useHolidayCalendar();
  const scrollBodyRef = useRef<HTMLDivElement>(null);
  const navListRef = useRef<HTMLDivElement>(null);
  const navButtonRefs = useRef<Partial<Record<SettingsSection, HTMLButtonElement | null>>>({});
  const sectionRefs = useRef<Partial<Record<SettingsSection, HTMLElement | null>>>({});
  const minimapRef = useRef<HTMLDivElement>(null);
  const dotButtonRefs = useRef<Partial<Record<SettingsSection, HTMLButtonElement | null>>>({});

  const [activeSection, setActiveSection] = useState<SettingsSection>(() =>
    resolveSettingsSection(initialSnapshot?.section),
  );
  const activeSectionRef = useRef<SettingsSection>(activeSection);
  activeSectionRef.current = activeSection;

  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const collapsedGroupsRef = useRef<Record<string, boolean>>(collapsedGroups);
  collapsedGroupsRef.current = collapsedGroups;

  const [mcpStatus, setMcpStatus] = useState<McpStatus | null>(null);
  const [notificationStatus, setNotificationStatus] = useState<SystemNotificationStatus | null>(null);
  const [requestingNotificationAuth, setRequestingNotificationAuth] = useState(false);
  const [sendingTestNotification, setSendingTestNotification] = useState(false);

  const refreshNotificationStatus = useCallback(async () => {
    if (!mac) return;
    try {
      const next = await getNotificationStatus();
      setNotificationStatus(next);
    } catch {
      // ignore transient query errors
    }
  }, [mac]);

  useEffect(() => {
    if (!mac) return;
    let active = true;
    let unlisten: (() => void) | null = null;
    void refreshNotificationStatus();
    void onNotificationPermissionChanged(() => {
      if (active) void refreshNotificationStatus();
    }).then((fn) => {
      if (!active) fn();
      else unlisten = fn;
    });
    const onWindowFocus = () => {
      void refreshNotificationStatus();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void refreshNotificationStatus();
      }
    };
    window.addEventListener("focus", onWindowFocus);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      active = false;
      unlisten?.();
      window.removeEventListener("focus", onWindowFocus);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [mac, refreshNotificationStatus]);

  const [indicator, setIndicator] = useState<{
    top: number;
    left: number;
    width: number;
    height: number;
    visible: boolean;
    animated: boolean;
  }>({
    top: 0,
    left: 0,
    width: 0,
    height: 34,
    visible: false,
    animated: false,
  });
  const indicatorMountedRef = useRef(false);
  const indicatorRafRef = useRef<number>(0);

  const [hoveredDot, setHoveredDot] = useState<SettingsSection | null>(null);
  const [previewCenterY, setPreviewCenterY] = useState<number>(0);
  const hoverLeaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [pulsedSection, setPulsedSection] = useState<SettingsSection | null>(null);
  const pulseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const scrollLockRef = useRef<{
    targetId: SettingsSection;
    targetTop: number;
    timer: ReturnType<typeof setTimeout>;
  } | null>(null);
  const clampedPinnedRef = useRef<{ id: SettingsSection; scrollTop: number } | null>(null);
  const scrollRafRef = useRef<number>(0);

  const [newTagName, setNewTagName] = useState("");
  const [newTagColor, setNewTagColor] = useState<TagColor>("blue");
  const [newTagParentId, setNewTagParentId] = useState<string>("");
  const [addingChildParentId, setAddingChildParentId] = useState<string | null>(null);
  const [newChildName, setNewChildName] = useState("");
  const [editingTag, setEditingTag] = useState<{
    id: string;
    name: string;
    color: TagColor;
    parentId: string;
  } | null>(null);
  const [autostart, setAutostart] = useState(false);
  const deleteDialogRef = useRef<HTMLDialogElement>(null);
  const [deleteTagTarget, setDeleteTagTarget] = useState<{
    tag: Tag;
    count: number;
    childCount: number;
    parentTag: Tag | null;
  } | null>(null);
  const [deleteTagFailed, setDeleteTagFailed] = useState(false);
  const createTagAttempt = useSaveAttempt();
  const updateTagAttempt = useSaveAttempt();
  const deleteTagAttempt = useSaveAttempt();

  const tagGroups = useMemo(() => buildTagGroups(tags), [tags]);
  const topLevelTags = useMemo(() => getTopLevelTags(tags), [tags]);
  const effectiveNewTagParent = useMemo(
    () => topLevelTags.find((t) => t.id === newTagParentId) ?? null,
    [topLevelTags, newTagParentId],
  );

  const clearScrollLock = useCallback(() => {
    if (scrollLockRef.current) {
      clearTimeout(scrollLockRef.current.timer);
      scrollLockRef.current = null;
    }
  }, []);

  const syncIndicator = useCallback((section: SettingsSection, allowAnimate: boolean) => {
    const listEl = navListRef.current;
    const btn = navButtonRefs.current[section];
    const groupId = SECTION_GROUP_ID[section];
    const isHidden = Boolean(collapsedGroupsRef.current[groupId]);

    if (!listEl || !btn || isHidden) {
      setIndicator((prev) => (prev.visible ? { ...prev, visible: false } : prev));
      return;
    }

    const listRect = listEl.getBoundingClientRect();
    const btnRect = btn.getBoundingClientRect();
    const top = Math.round(btnRect.top - listRect.top);
    const left = Math.round(btnRect.left - listRect.left);
    const width = Math.round(btnRect.width);
    const height = Math.round(btnRect.height);

    setIndicator((prev) => {
      if (
        prev.visible &&
        prev.top === top &&
        prev.left === left &&
        prev.width === width &&
        prev.height === height &&
        prev.animated === allowAnimate
      ) {
        return prev;
      }
      return { top, left, width, height, visible: true, animated: allowAnimate };
    });
  }, []);

  useLayoutEffect(() => {
    const shouldAnimate = indicatorMountedRef.current && !prefersReducedMotion();
    syncIndicator(activeSection, shouldAnimate);
    if (!indicatorMountedRef.current) {
      if (indicatorRafRef.current) cancelAnimationFrame(indicatorRafRef.current);
      indicatorRafRef.current = requestAnimationFrame(() => {
        indicatorMountedRef.current = true;
        setIndicator((prev) => (prev.visible ? { ...prev, animated: !prefersReducedMotion() } : prev));
      });
    }
  }, [activeSection, collapsedGroups, syncIndicator]);

  useEffect(() => {
    const listEl = navListRef.current;
    if (!listEl || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      syncIndicator(activeSectionRef.current, false);
    });
    observer.observe(listEl);
    return () => observer.disconnect();
  }, [syncIndicator]);

  useEffect(() => {
    if (!snapshotGetterRef) return;
    snapshotGetterRef.current = () => ({
      section: activeSectionRef.current,
      scrollTop: scrollBodyRef.current?.scrollTop ?? 0,
    });
    return () => {
      snapshotGetterRef.current = null;
    };
  }, [snapshotGetterRef]);

  const pulseSection = useCallback((section: SettingsSection) => {
    if (prefersReducedMotion()) return;
    if (pulseTimerRef.current) clearTimeout(pulseTimerRef.current);
    setPulsedSection(section);
    pulseTimerRef.current = setTimeout(() => {
      pulseTimerRef.current = null;
      setPulsedSection(null);
    }, 720);
  }, []);

  const jumpToSection = useCallback(
    (section: SettingsSection, options?: { instant?: boolean; pulse?: boolean }) => {
      const container = scrollBodyRef.current;
      const targetEl = sectionRefs.current[section];
      const instant = options?.instant ?? false;
      const shouldPulse = options?.pulse ?? !instant;

      activeSectionRef.current = section;
      setActiveSection(section);
      if (shouldPulse) pulseSection(section);

      const groupId = SECTION_GROUP_ID[section];
      if (!collapsedGroupsRef.current[groupId]) {
        navButtonRefs.current[section]?.scrollIntoView({
          block: "nearest",
          behavior: instant || prefersReducedMotion() ? "auto" : "smooth",
        });
      }

      if (!container || !targetEl) return;

      const containerRect = container.getBoundingClientRect();
      const sectionRect = targetEl.getBoundingClientRect();
      const { targetTop, clamped } = computeSectionTargetScrollTop({
        containerScrollTop: container.scrollTop,
        containerTop: containerRect.top,
        sectionTop: sectionRect.top,
        alignOffset: SECTION_ALIGN_OFFSET,
        scrollHeight: container.scrollHeight,
        clientHeight: container.clientHeight,
      });

      clearScrollLock();
      clampedPinnedRef.current = clamped ? { id: section, scrollTop: targetTop } : null;

      if (Math.abs(container.scrollTop - targetTop) <= 1) return;

      if (instant || prefersReducedMotion()) {
        container.scrollTop = targetTop;
        return;
      }

      const timer = setTimeout(() => {
        scrollLockRef.current = null;
      }, 750);
      scrollLockRef.current = { targetId: section, targetTop, timer };
      container.scrollTo({ top: targetTop, behavior: "smooth" });
    },
    [clearScrollLock, pulseSection],
  );

  // Restore scroll & active section snapshot immediately before paint
  useLayoutEffect(() => {
    const container = scrollBodyRef.current;
    if (!container || !initialSnapshot) return;
    const restoredSection = resolveSettingsSection(initialSnapshot.section);
    if (initialSnapshot.scrollTop > 0) {
      container.scrollTop = initialSnapshot.scrollTop;
      clampedPinnedRef.current = { id: restoredSection, scrollTop: initialSnapshot.scrollTop };
      activeSectionRef.current = restoredSection;
      setActiveSection(restoredSection);
    } else if (restoredSection !== "appearance") {
      jumpToSection(restoredSection, { instant: true, pulse: false });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Scroll-spy & manual scroll interrupt listeners
  useEffect(() => {
    const container = scrollBodyRef.current;
    if (!container) return;

    const updateActiveFromScroll = () => {
      const scrollTop = container.scrollTop;

      if (clampedPinnedRef.current) {
        if (Math.abs(scrollTop - clampedPinnedRef.current.scrollTop) <= 8) {
          return;
        }
        clampedPinnedRef.current = null;
      }

      const containerRect = container.getBoundingClientRect();
      const metrics: SectionLayoutMetric[] = [];
      for (const item of SETTINGS_SECTIONS) {
        const el = sectionRefs.current[item.id];
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        metrics.push({
          id: item.id,
          top: scrollTop + (rect.top - containerRect.top),
          bottom: scrollTop + (rect.bottom - containerRect.top),
        });
      }

      const next = computeActiveSettingsSection({
        sections: metrics,
        scrollTop,
        clientHeight: container.clientHeight,
        scrollHeight: container.scrollHeight,
        alignOffset: SECTION_ALIGN_OFFSET,
      });

      if (next !== activeSectionRef.current) {
        activeSectionRef.current = next;
        setActiveSection(next);
        const nextGroup = SECTION_GROUP_ID[next];
        if (!collapsedGroupsRef.current[nextGroup]) {
          navButtonRefs.current[next]?.scrollIntoView({
            block: "nearest",
            behavior: prefersReducedMotion() ? "auto" : "smooth",
          });
        }
      }
    };

    const handleScroll = () => {
      if (scrollLockRef.current) {
        if (Math.abs(container.scrollTop - scrollLockRef.current.targetTop) <= 2) {
          clearScrollLock();
        }
        return;
      }
      if (scrollRafRef.current) return;
      scrollRafRef.current = requestAnimationFrame(() => {
        scrollRafRef.current = 0;
        updateActiveFromScroll();
      });
    };

    const handleManualInterrupt = () => {
      if (scrollLockRef.current) clearScrollLock();
    };

    const handleScrollEnd = () => {
      if (scrollLockRef.current) clearScrollLock();
    };

    container.addEventListener("scroll", handleScroll, { passive: true });
    container.addEventListener("wheel", handleManualInterrupt, { passive: true });
    container.addEventListener("pointerdown", handleManualInterrupt, { passive: true });
    container.addEventListener("touchstart", handleManualInterrupt, { passive: true });
    container.addEventListener("scrollend", handleScrollEnd);

    return () => {
      container.removeEventListener("scroll", handleScroll);
      container.removeEventListener("wheel", handleManualInterrupt);
      container.removeEventListener("pointerdown", handleManualInterrupt);
      container.removeEventListener("touchstart", handleManualInterrupt);
      container.removeEventListener("scrollend", handleScrollEnd);
    };
  }, [clearScrollLock]);

  useEffect(() => {
    return () => {
      clearScrollLock();
      if (pulseTimerRef.current) clearTimeout(pulseTimerRef.current);
      if (hoverLeaveTimerRef.current) clearTimeout(hoverLeaveTimerRef.current);
      if (scrollRafRef.current) cancelAnimationFrame(scrollRafRef.current);
      if (indicatorRafRef.current) cancelAnimationFrame(indicatorRafRef.current);
    };
  }, [clearScrollLock]);

  function toggleGroup(groupId: string) {
    setCollapsedGroups((prev) => ({ ...prev, [groupId]: !prev[groupId] }));
  }

  function handleNavKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const visibleItems = SETTINGS_SECTIONS.filter(
      (item) => !collapsedGroups[SECTION_GROUP_ID[item.id]],
    );
    if (visibleItems.length === 0) return;
    const focusedSection = (document.activeElement as HTMLElement | null)?.dataset.settingsSection as
      | SettingsSection
      | undefined;
    const currentId = focusedSection && visibleItems.some((i) => i.id === focusedSection)
      ? focusedSection
      : activeSection;
    const idx = visibleItems.findIndex((item) => item.id === currentId);
    if (idx < 0) return;

    let nextIdx: number | null = null;
    if (e.key === "ArrowDown") {
      nextIdx = (idx + 1) % visibleItems.length;
    } else if (e.key === "ArrowUp") {
      nextIdx = (idx - 1 + visibleItems.length) % visibleItems.length;
    } else if (e.key === "Home") {
      nextIdx = 0;
    } else if (e.key === "End") {
      nextIdx = visibleItems.length - 1;
    }
    if (nextIdx === null) return;
    e.preventDefault();
    const nextSection = visibleItems[nextIdx].id;
    jumpToSection(nextSection);
    navButtonRefs.current[nextSection]?.focus();
  }

  const showDotPreview = useCallback((section: SettingsSection) => {
    if (hoverLeaveTimerRef.current) {
      clearTimeout(hoverLeaveTimerRef.current);
      hoverLeaveTimerRef.current = null;
    }
    setHoveredDot(section);
    const minimapEl = minimapRef.current;
    const dotEl = dotButtonRefs.current[section];
    if (minimapEl && dotEl) {
      const mRect = minimapEl.getBoundingClientRect();
      const dRect = dotEl.getBoundingClientRect();
      setPreviewCenterY(Math.round(dRect.top - mRect.top + dRect.height / 2));
    }
  }, []);

  const scheduleHideDotPreview = useCallback(() => {
    if (hoverLeaveTimerRef.current) clearTimeout(hoverLeaveTimerRef.current);
    hoverLeaveTimerRef.current = setTimeout(() => {
      hoverLeaveTimerRef.current = null;
      setHoveredDot(null);
    }, 90);
  }, []);

  const hasUpdateAttention =
    appUpdate.value?.phase === "available" || appUpdate.value?.phase === "ready";

  const sectionPreviewRows = useMemo<
    Record<
      SettingsSection,
      readonly { label: string; value: string; mono?: boolean; tone?: "success" | "error" | "accent" | "muted" }[]
    >
  >(() => {
    const themeLabel =
      settings.themeMode === "system"
        ? `跟随系统 · ${resolvedTheme === "dark" ? "暗色" : "浅色"}`
        : settings.themeMode === "dark"
          ? "暗色"
          : "浅色";
    const holidayYears = holidaySnapshot.years.map((y) => y.year).join("、");
    const subTagCount = Math.max(0, tags.length - topLevelTags.length);
    const tagCountText =
      subTagCount > 0 ? `${topLevelTags.length} 个一级 · ${subTagCount} 个二级` : `${tags.length} 个`;
    const tagListText =
      topLevelTags.length > 0
        ? topLevelTags
            .slice(0, 3)
            .map((t) => `#${t.name}`)
            .join(" ")
        : "暂无标签";
    const durationLabel = settings.defaultDuration === 0 ? "全天" : `${settings.defaultDuration} 分钟`;
    const versionText = appUpdate.info?.version
      ? appUpdate.info.version.startsWith("v")
        ? appUpdate.info.version
        : `v${appUpdate.info.version}`
      : "—";

    return {
      appearance: [
        { label: "界面主题", value: THEME_STYLE_LABELS[settings.themeStyle] },
        { label: "明暗模式", value: themeLabel },
        { label: "农历节气", value: settings.showLunar ? "已开启" : "已关闭", tone: settings.showLunar ? undefined : "muted" },
      ],
      holidays: [
        { label: "覆盖年份", value: holidayYears || "暂未加载", tone: holidayYears ? undefined : "muted" },
        { label: "数据状态", value: "离线可用", tone: "success" },
      ],
      tags: [
        { label: "标签数量", value: tagCountText },
        { label: "已建标签", value: tagListText, tone: topLevelTags.length > 0 ? undefined : "muted" },
      ],
      timeline: [
        { label: "拖动步进", value: `${settings.snapStep} 分钟` },
        { label: "默认耗时", value: durationLabel },
        {
          label: "新建快捷键",
          value: settings.newTaskShortcut
            ? formatShortcutDisplay(settings.newTaskShortcut, mac, { localPrimary: true })
            : "未启用",
          mono: Boolean(settings.newTaskShortcut),
          tone: settings.newTaskShortcut ? undefined : "muted",
        },
      ],
      floating: [
        {
          label: "浮窗状态",
          value: floatingState.visible ? `已开启 · ${FLOATING_VIEW_LABELS[floatingState.view]}` : "已隐藏",
          tone: floatingState.visible ? undefined : "muted",
        },
        {
          label: "快捷呼出",
          value:
            floatingState.visible && floatingState.shortcut
              ? formatShortcutDisplay(floatingState.shortcut, mac)
              : "未启用",
          mono: Boolean(floatingState.visible && floatingState.shortcut),
          tone: floatingState.visible && floatingState.shortcut ? undefined : "muted",
        },
      ],
      pomodoro: [
        {
          label: "专注节奏",
          value: pomodoroState
            ? `${pomodoroState.settings.focusMinutes}/${pomodoroState.settings.shortBreakMinutes}/${pomodoroState.settings.longBreakMinutes} 分 · ${pomodoroState.settings.roundsPerCycle} 轮`
            : "读取中…",
          mono: Boolean(pomodoroState),
          tone: pomodoroState ? undefined : "muted",
        },
        {
          label: "浮窗外观",
          value: !pomodoroState
            ? "—"
            : pomodoroState.settings.theme === "dark"
              ? "暗色模式"
              : pomodoroState.settings.theme === "light"
                ? "浅色模式"
                : "跟随主应用",
          tone: pomodoroState ? undefined : "muted",
        },
      ],
      notifications: [
        { label: "桌面通知", value: settings.reminderEnabled ? "已开启" : "已关闭", tone: settings.reminderEnabled ? undefined : "muted" },
        ...(mac && notificationStatus && notificationStatus.authorization !== "unbundled"
          ? [
              {
                label: "系统权限",
                value:
                  notificationStatus.authorization === "denied"
                    ? "未开启"
                    : notificationStatus.authorization === "notDetermined"
                      ? "待授权"
                      : notificationStatus.authorization === "provisional"
                        ? "仅静默通知"
                        : !notificationStatus.canDisplayAlert
                          ? "未开启横幅"
                          : notificationStatus.alertStyle === "alert"
                            ? "已允许 · 提醒"
                            : "已允许 · 横幅",
                tone: (
                  notificationStatus.authorization === "denied"
                    ? "error"
                    : notificationStatus.canDisplayAlert
                      ? "success"
                      : "muted"
                ) as "success" | "error" | "muted",
              },
            ]
          : []),
        {
          label: "提前提醒",
          value: settings.reminderEnabled ? `提前 ${settings.taskLeadMinutes} 分钟` : "已暂停",
          tone: settings.reminderEnabled ? undefined : "muted",
        },
      ],
      system: [
        { label: "开机启动", value: autostart ? "已开启" : "未开启", tone: autostart ? undefined : "muted" },
        { label: "关闭窗口", value: settings.closeToTray ? (mac ? "隐藏到后台" : "最小化到托盘") : "直接退出" },
      ],
      mcp: [
        {
          label: "服务状态",
          value: !mcpStatus
            ? "读取中…"
            : !mcpStatus.enabled
              ? "未开启"
              : mcpStatus.running
                ? "运行中"
                : "启动失败",
          tone: !mcpStatus || !mcpStatus.enabled ? "muted" : mcpStatus.running ? "success" : "error",
        },
        {
          label: "监听地址",
          value: mcpStatus?.enabled ? `127.0.0.1:${mcpStatus.port}` : "按需启用",
          mono: Boolean(mcpStatus?.enabled),
          tone: mcpStatus?.enabled ? undefined : "muted",
        },
      ],
      data: [
        { label: "备份方式", value: "本地文件 · 无需联网" },
        { label: "恢复方式", value: "先备份，再替换" },
      ],
      about: [
        { label: "当前版本", value: versionText, mono: true },
        {
          label: "更新状态",
          value: hasUpdateAttention ? "有新版本" : settings.autoCheckAppUpdates ? "自动检查" : "手动检查",
          tone: hasUpdateAttention ? "accent" : undefined,
        },
      ],
    };
  }, [
    appUpdate.info?.version,
    autostart,
    floatingState.shortcut,
    floatingState.view,
    floatingState.visible,
    hasUpdateAttention,
    holidaySnapshot.years,
    mac,
    mcpStatus,
    notificationStatus,
    pomodoroState,
    resolvedTheme,
    settings.autoCheckAppUpdates,
    settings.closeToTray,
    settings.defaultDuration,
    settings.reminderEnabled,
    settings.showLunar,
    settings.snapStep,
    settings.taskLeadMinutes,
    settings.themeMode,
    settings.themeStyle,
    tags,
  ]);

  const hoveredItem = hoveredDot ? SETTINGS_SECTIONS.find((s) => s.id === hoveredDot) ?? null : null;
  const hoveredIndex = hoveredDot ? SETTINGS_SECTIONS.findIndex((s) => s.id === hoveredDot) : -1;

  useEffect(() => {
    void getAutostartEnabled()
      .then(setAutostart)
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!deleteTagTarget) return;
    const dlg = deleteDialogRef.current;
    if (dlg && !dlg.open) {
      dlg.showModal();
    }
  }, [deleteTagTarget]);

  async function handleAddTag(e: FormEvent) {
    e.preventDefault();
    if (createTagAttempt.pending.current) return;
    const clean = newTagName.trim().replace(/^#/, "").trim();
    if (!clean) return;
    const parent = effectiveNewTagParent;
    const created = await createTagAttempt.save(() =>
      onCreateTag(clean, parent ? parent.color : newTagColor, parent?.id ?? ""),
    );
    if (created) {
      setNewTagName("");
    }
  }

  async function handleAddChildTag(e: FormEvent, parent: Tag) {
    e.preventDefault();
    if (createTagAttempt.pending.current) return;
    const clean = newChildName.trim().replace(/^#/, "").trim();
    if (!clean) return;
    const created = await createTagAttempt.save(() => onCreateTag(clean, parent.color, parent.id));
    if (created) {
      setNewChildName("");
      setAddingChildParentId(null);
    }
  }

  async function handleSaveEditTag(e: FormEvent) {
    e.preventDefault();
    if (!editingTag || updateTagAttempt.pending.current) return;
    const orig = tags.find((t) => t.id === editingTag.id);
    if (!orig) {
      setEditingTag(null);
      return;
    }
    const clean = editingTag.name.trim().replace(/^#/, "").trim();
    if (!clean) return;
    const origParentId = orig.parentId?.trim() ?? "";
    const nextParentId = editingTag.parentId.trim();
    const targetParent = nextParentId ? topLevelTags.find((t) => t.id === nextParentId) ?? null : null;
    const resolvedColor = targetParent ? targetParent.color : editingTag.color;
    if (clean === orig.name && resolvedColor === orig.color && nextParentId === origParentId) {
      setEditingTag(null);
      return;
    }
    const ok = await updateTagAttempt.save(() =>
      onUpdateTag(editingTag.id, clean, resolvedColor, nextParentId),
    );
    if (ok) {
      setEditingTag(null);
    }
  }

  async function handleToggleAutostart() {
    const next = !autostart;
    try {
      const actual = await setAutostartEnabled(next);
      setAutostart(actual);
      onNotify(actual ? "已开启开机自启" : "已关闭开机自启");
    } catch (error) {
      onNotify(`开机启动设置失败：${String(error)}`, true);
    }
  }

  async function handleRequestNotificationPermission() {
    if (requestingNotificationAuth) return;
    setRequestingNotificationAuth(true);
    try {
      const next = await requestNotificationPermission();
      setNotificationStatus(next);
      if (next.authorization === "authorized" && next.canDisplayAlert) {
        onNotify("macOS 系统通知权限已开启");
      } else if (next.authorization === "denied") {
        onNotify(`macOS 系统已关闭「${next.appName}」的通知权限，请点击「打开系统通知设置」开启`, true);
      } else if (next.authorization === "notDetermined") {
        onNotify("已向 macOS 发起授权，请在屏幕右上角提示中点击「选项 → 允许」");
      } else if (next.authorization === "authorized" && !next.canDisplayAlert) {
        onNotify(`系统已允许通知，但「${next.appName}」的提醒样式为「无」，请在系统通知设置中改为横幅或提醒`, true);
      }
    } catch (error) {
      onNotify(`请求系统通知权限失败：${String(error)}`, true);
    } finally {
      setRequestingNotificationAuth(false);
    }
  }

  async function handleOpenNotificationSettings() {
    try {
      await openNotificationSettings();
    } catch (error) {
      onNotify(`无法打开系统通知设置：${String(error)}`, true);
    }
  }

  async function handleTestNotification() {
    if (sendingTestNotification) return;
    setSendingTestNotification(true);
    try {
      await sendTestNotification();
      onNotify("测试通知已发送");
    } catch (error) {
      const message = String(error).replace(/^Error:\s*/i, "");
      onNotify(message.includes("通知") ? message : `发送测试通知失败：${message}`, true);
    } finally {
      setSendingTestNotification(false);
      if (mac) {
        void refreshNotificationStatus();
      }
    }
  }

  const notificationNeedsAttention =
    mac &&
    settings.reminderEnabled &&
    notificationStatus !== null &&
    notificationStatus.authorization !== "unbundled" &&
    !notificationStatus.canDisplayAlert;

  const mcpDotTone: "running" | "error" | null = !mcpStatus || !mcpStatus.enabled
    ? null
    : mcpStatus.running
      ? "running"
      : "error";

  return (
    <main className="dw-module dw-settings-module" aria-label="偏好设置">
      <div className="dw-module-header">
        <div>
          <h2 className="dw-module-title">偏好设置</h2>
          <p className="dw-module-desc">设置与标签修改后自动保存</p>
        </div>
      </div>

      <div className="dw-settings-layout">
        <nav className="dw-settings-nav win-scroll" aria-label="设置目录">
          <div
            ref={navListRef}
            className="dw-settings-nav-list"
            onKeyDown={handleNavKeyDown}
          >
            <div
              className={`dw-settings-nav-indicator${indicator.visible ? " is-ready" : ""}${indicator.animated ? " is-animated" : ""}`}
              style={{
                transform: `translate3d(${indicator.left}px, ${indicator.top}px, 0)`,
                width: `${indicator.width}px`,
                height: `${indicator.height}px`,
              }}
              aria-hidden="true"
            />

            {SETTINGS_NAV_GROUPS.map((group) => {
              const isCollapsed = Boolean(collapsedGroups[group.id]);
              const containsActive = group.items.some((item) => item.id === activeSection);
              return (
                <div
                  key={group.id}
                  className={`dw-settings-nav-group${isCollapsed ? " is-collapsed" : ""}`}
                >
                  <button
                    type="button"
                    className={`dw-settings-nav-group-btn${isCollapsed && containsActive ? " has-active" : ""}`}
                    aria-expanded={!isCollapsed}
                    data-settings-group={group.id}
                    onClick={() => toggleGroup(group.id)}
                  >
                    <span className="dw-settings-nav-group-title">{group.label}</span>
                    {isCollapsed && containsActive && (
                      <span className="dw-settings-nav-group-active-dot" aria-hidden="true" />
                    )}
                    <svg
                      className="dw-settings-nav-group-chevron"
                      width="12"
                      height="12"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M6 9l6 6 6-6" />
                    </svg>
                  </button>

                  <div
                    className="dw-settings-nav-group-body"
                    onTransitionEnd={() => syncIndicator(activeSectionRef.current, false)}
                  >
                    <div className="dw-settings-nav-group-inner">
                      <div className="dw-settings-nav-group-items">
                        {group.items.map((item) => {
                          const isActive = activeSection === item.id;
                          return (
                            <button
                              key={item.id}
                              ref={(el) => {
                                navButtonRefs.current[item.id] = el;
                              }}
                              id={`dw-settings-nav-${item.id}`}
                              type="button"
                              tabIndex={isCollapsed ? -1 : undefined}
                              aria-current={isActive ? "location" : undefined}
                              aria-controls={`dw-settings-section-${item.id}`}
                              data-settings-section={item.id}
                              onClick={() => jumpToSection(item.id)}
                              className={`dw-settings-nav-item${isActive ? " is-active" : ""}`}
                            >
                              <span className="dw-settings-nav-icon">{item.icon}</span>
                              <span className="dw-settings-nav-label">{item.label}</span>
                              {item.id === "tags" && (
                                <span className="dw-settings-nav-meta-count tabular-nums" aria-hidden="true">
                                  {tags.length}
                                </span>
                              )}
                              {item.id === "notifications" && notificationNeedsAttention && (
                                <span
                                  className="dw-settings-nav-meta-dot is-error"
                                  aria-label="macOS 通知权限未就绪"
                                />
                              )}
                              {item.id === "mcp" && mcpDotTone && (
                                <span
                                  className={`dw-settings-nav-meta-dot is-${mcpDotTone}`}
                                  aria-label={mcpDotTone === "running" ? "本地 MCP 运行中" : "本地 MCP 启动失败"}
                                />
                              )}
                              {item.id === "about" && hasUpdateAttention && (
                                <span className="dw-settings-nav-dot" aria-label="有可用更新" />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </nav>

        <div className="dw-settings-body-wrap">
          <div
            ref={scrollBodyRef}
            className="dw-module-body dw-settings-content win-scroll"
            aria-label="设置内容"
          >
            <div className="dw-settings-stack">
              {/* 1. Appearance & Display */}
              <section
                ref={(el) => {
                  sectionRefs.current.appearance = el;
                }}
                id="dw-settings-section-appearance"
                data-settings-section="appearance"
                aria-labelledby="dw-settings-heading-appearance"
                className={`dw-settings-section${pulsedSection === "appearance" ? " is-target-pulse" : ""}`}
              >
                <div className="dw-settings-card">
                  <div id="dw-settings-heading-appearance" className="dw-settings-card-title">外观与显示</div>

                  <div className="dw-theme-style-block">
                    <div className="dw-theme-style-head">
                      <div className="dw-settings-row-title">界面主题</div>
                      <div className="dw-settings-row-sub">
                        主工作台、独立番茄窗与桌面悬浮面板实时同步，三套主题均完整支持浅色与暗色
                      </div>
                    </div>
                    <div className="dw-theme-style-grid" role="group" aria-label="界面主题">
                      {THEME_STYLE_ORDER.map((styleKey) => {
                        const active = settings.themeStyle === styleKey;
                        return (
                          <button
                            key={styleKey}
                            type="button"
                            aria-pressed={active}
                            disabled={savingSettings}
                            data-theme-style-card={styleKey}
                            className={`dw-theme-style-card is-${styleKey}${active ? " is-active" : ""}`}
                            onClick={() => {
                              if (!active) onUpdateSetting("themeStyle", styleKey);
                            }}
                          >
                            <span className="dw-theme-style-preview" aria-hidden="true">
                              <span className="dw-tsp-rail" />
                              <span className="dw-tsp-main">
                                <span className="dw-tsp-bar" />
                                <span className="dw-tsp-pomo">
                                  <span className="dw-tsp-track" />
                                  <span className="dw-tsp-cta" />
                                </span>
                              </span>
                            </span>
                            <span className="dw-theme-style-meta">
                              <span className="dw-theme-style-title-row">
                                <span className="dw-theme-style-name">{THEME_STYLE_LABELS[styleKey]}</span>
                                {active && <span className="dw-theme-style-active">当前</span>}
                              </span>
                              <span className="dw-theme-style-desc">{THEME_STYLE_DESCRIPTIONS[styleKey]}</span>
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="dw-settings-row">
                    <div>
                      <div className="dw-settings-row-title">主应用外观</div>
                      <div className="dw-settings-row-sub">
                        {settings.themeMode === "system"
                          ? `跟随 ${osName} 系统浅色与暗色外观（当前：${resolvedTheme === "dark" ? "暗色" : "浅色"}）`
                          : settings.themeMode === "dark"
                            ? `固定使用「${THEME_STYLE_LABELS[settings.themeStyle]}」暗色外观，夜间排程舒适护眼`
                            : `固定使用「${THEME_STYLE_LABELS[settings.themeStyle]}」浅色外观`}
                      </div>
                    </div>
                    <div className="dw-theme-seg" role="group" aria-label="主应用外观">
                      <span
                        className="dw-theme-seg-thumb"
                        aria-hidden="true"
                        style={{
                          transform: `translateX(${
                            settings.themeMode === "system" ? "0%" : settings.themeMode === "light" ? "100%" : "200%"
                          })`,
                        }}
                      />
                      {(
                        [
                          { value: "system", label: "跟随系统" },
                          { value: "light", label: "浅色" },
                          { value: "dark", label: "暗色" },
                        ] as const satisfies readonly { value: ThemeMode; label: string }[]
                      ).map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          aria-pressed={settings.themeMode === opt.value}
                          disabled={savingSettings}
                          onClick={() => {
                            if (settings.themeMode !== opt.value) {
                              onUpdateSetting("themeMode", opt.value);
                            }
                          }}
                          className={`dw-theme-seg-btn${settings.themeMode === opt.value ? " is-active" : ""}`}
                        >
                          <ThemeModeIcon mode={opt.value} size={13} />
                          <span>{opt.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="dw-settings-row">
                    <div>
                      <div className="dw-settings-row-title">显示农历与二十四节气</div>
                      <div className="dw-settings-row-sub">在日视图标题、月视图左栏与日期格中展示农历和节气</div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={settings.showLunar}
                      disabled={savingSettings}
                      onClick={() => onUpdateSetting("showLunar", !settings.showLunar)}
                      className={`sw-track${settings.showLunar ? " on" : ""}`}
                    >
                      <div className="sw-thumb" />
                    </button>
                  </div>
                </div>
              </section>

              {/* 2. Official Holiday Calendar */}
              <section
                ref={(el) => {
                  sectionRefs.current.holidays = el;
                }}
                id="dw-settings-section-holidays"
                data-settings-section="holidays"
                aria-labelledby="dw-settings-heading-holidays"
                className={`dw-settings-section${pulsedSection === "holidays" ? " is-target-pulse" : ""}`}
              >
                <div className="dw-settings-card">
                  <div id="dw-settings-heading-holidays" className="dw-settings-card-title">法定节假日数据</div>
                  <HolidayCalendarSettings compact onResult={(msg, err) => onNotify(msg, err)} />
                </div>
              </section>

              {/* 3. Task Tag Management */}
              <section
                ref={(el) => {
                  sectionRefs.current.tags = el;
                }}
                id="dw-settings-section-tags"
                data-settings-section="tags"
                aria-labelledby="dw-settings-heading-tags"
                className={`dw-settings-section${pulsedSection === "tags" ? " is-target-pulse" : ""}`}
              >
                <div className="dw-settings-card">
                  <div>
                    <div id="dw-settings-heading-tags" className="dw-settings-card-title">任务标签</div>
                    <div className="dw-settings-row-sub">
                      支持一级与二级标签；二级标签自动采用父标签颜色，筛选父标签时自动包含其下二级标签
                    </div>
                  </div>

                  <div className="dw-tag-tree">
                    {tagGroups.map(({ parent, children }) => {
                      const childIdSet = new Set(children.map((c) => c.id));
                      const directCount = tasks.filter((t) => t.tagId === parent.id).length;
                      const totalCount =
                        children.length > 0
                          ? tasks.filter((t) => t.tagId === parent.id || childIdSet.has(t.tagId)).length
                          : directCount;
                      const isEditingParent = editingTag?.id === parent.id;
                      const isAddingChild = addingChildParentId === parent.id;
                      const parentColorCss = TAG_COLOR_CSS[parent.color] ?? TAG_COLOR_CSS.blue;

                      return (
                        <div key={parent.id} className="dw-tag-tree-group">
                          {isEditingParent && editingTag ? (
                            (() => {
                              const cleanDraftName = editingTag.name.trim().replace(/^#/, "").trim();
                              const hasTagDiff =
                                cleanDraftName !== parent.name || editingTag.color !== parent.color;
                              const canSaveTag =
                                cleanDraftName.length > 0 &&
                                cleanDraftName.length <= 24 &&
                                hasTagDiff &&
                                !updateTagAttempt.saving;
                              return (
                                <form
                                  className="dw-tag-mgmt-row is-editing"
                                  onSubmit={handleSaveEditTag}
                                  onKeyDown={(e) => {
                                    if (e.key === "Escape" && !e.nativeEvent.isComposing) {
                                      e.preventDefault();
                                      e.stopPropagation();
                                      setEditingTag(null);
                                    }
                                  }}
                                >
                                  <div className="dw-tag-edit-main">
                                    <input
                                      type="text"
                                      className="dw-input dw-tag-edit-input"
                                      aria-label="标签名称"
                                      maxLength={24}
                                      autoFocus
                                      disabled={updateTagAttempt.saving}
                                      value={editingTag.name}
                                      onChange={(e) =>
                                        setEditingTag((prev) =>
                                          prev ? { ...prev, name: e.target.value } : null,
                                        )
                                      }
                                      placeholder="输入标签名"
                                    />
                                    <div
                                      className="dw-tag-swatch-group"
                                      role="radiogroup"
                                      aria-label="选择标签颜色"
                                    >
                                      {(["blue", "indigo", "emerald", "amber", "rose"] as const).map(
                                        (color) => {
                                          const selected = editingTag.color === color;
                                          const colorLabel = getTagColorLabel(
                                            color,
                                            resolvedTheme,
                                            true,
                                          );
                                          return (
                                            <button
                                              key={color}
                                              type="button"
                                              role="radio"
                                              aria-checked={selected}
                                              aria-label={`颜色：${colorLabel}`}
                                              disabled={updateTagAttempt.saving}
                                              className={`dw-tag-swatch-btn${selected ? " is-selected" : ""}`}
                                              style={
                                                { "--swatch-color": TAG_COLOR_CSS[color] } as CSSProperties
                                              }
                                              onClick={() =>
                                                setEditingTag((prev) =>
                                                  prev ? { ...prev, color } : null,
                                                )
                                              }
                                              {...tip(colorLabel, { side: "top" })}
                                            >
                                              {selected && (
                                                <svg
                                                  width="10"
                                                  height="10"
                                                  viewBox="0 0 12 12"
                                                  fill="none"
                                                  aria-hidden="true"
                                                >
                                                  <path
                                                    d="M2.4 6.2L4.9 8.7L9.6 3.5"
                                                    stroke="#FFFFFF"
                                                    strokeWidth="2"
                                                    strokeLinecap="round"
                                                    strokeLinejoin="round"
                                                  />
                                                </svg>
                                              )}
                                            </button>
                                          );
                                        },
                                      )}
                                    </div>
                                  </div>
                                  <div className="dw-tag-edit-actions">
                                    <button
                                      type="button"
                                      className="dw-btn-ghost dw-btn-sm"
                                      disabled={updateTagAttempt.saving}
                                      onClick={() => setEditingTag(null)}
                                    >
                                      取消
                                    </button>
                                    <button
                                      type="submit"
                                      className="dw-btn-primary dw-btn-sm"
                                      disabled={!canSaveTag}
                                    >
                                      保存
                                    </button>
                                  </div>
                                  {children.length > 0 && (
                                    <div className="dw-tag-edit-hint">
                                      修改颜色将同步至其下 {children.length} 个二级标签
                                    </div>
                                  )}
                                </form>
                              );
                            })()
                          ) : (
                            <div className="dw-tag-mgmt-row">
                              <div className="dw-tag-row-info">
                                <span
                                  className="dw-tag-dot"
                                  style={{ background: parentColorCss }}
                                  aria-hidden="true"
                                />
                                <span className="dw-tag-row-name">#{parent.name}</span>
                                <span className="dw-tag-row-meta tabular-nums">
                                  {getTagColorLabel(parent.color, resolvedTheme)} ·{" "}
                                  {children.length > 0
                                    ? `共 ${totalCount} 项任务 · ${children.length} 个二级`
                                    : `${directCount} 项任务`}
                                </span>
                              </div>
                              <div className="dw-tag-row-actions">
                                <button
                                  type="button"
                                  className="dw-tag-edit-trigger"
                                  disabled={
                                    createTagAttempt.saving ||
                                    updateTagAttempt.saving ||
                                    deleteTagAttempt.saving
                                  }
                                  onClick={() => {
                                    setEditingTag(null);
                                    setNewChildName("");
                                    setAddingChildParentId((prev) =>
                                      prev === parent.id ? null : parent.id,
                                    );
                                  }}
                                >
                                  + 二级
                                </button>
                                <button
                                  type="button"
                                  className="dw-tag-edit-trigger"
                                  disabled={updateTagAttempt.saving || deleteTagAttempt.saving}
                                  onClick={() => {
                                    setAddingChildParentId(null);
                                    setEditingTag({
                                      id: parent.id,
                                      name: parent.name,
                                      color: parent.color,
                                      parentId: "",
                                    });
                                  }}
                                >
                                  编辑
                                </button>
                                <button
                                  type="button"
                                  className="dw-btn-text-danger"
                                  disabled={deleteTagAttempt.saving}
                                  onClick={() => {
                                    if (deleteTagAttempt.pending.current) return;
                                    if (
                                      editingTag &&
                                      (editingTag.id === parent.id || childIdSet.has(editingTag.id))
                                    ) {
                                      setEditingTag(null);
                                    }
                                    if (addingChildParentId === parent.id) {
                                      setAddingChildParentId(null);
                                    }
                                    setDeleteTagFailed(false);
                                    setDeleteTagTarget({
                                      tag: parent,
                                      count: totalCount,
                                      childCount: children.length,
                                      parentTag: null,
                                    });
                                  }}
                                >
                                  删除
                                </button>
                              </div>
                            </div>
                          )}

                          {(children.length > 0 || isAddingChild) && (
                            <div className="dw-tag-sub-list">
                              {children.map((child) => {
                                const childCount = tasks.filter((t) => t.tagId === child.id).length;
                                const isEditingChild = editingTag?.id === child.id;
                                if (isEditingChild && editingTag) {
                                  const cleanDraftName = editingTag.name
                                    .trim()
                                    .replace(/^#/, "")
                                    .trim();
                                  const nextParent = editingTag.parentId
                                    ? topLevelTags.find((t) => t.id === editingTag.parentId) ?? null
                                    : null;
                                  const effectiveColor = nextParent
                                    ? nextParent.color
                                    : editingTag.color;
                                  const hasTagDiff =
                                    cleanDraftName !== child.name ||
                                    effectiveColor !== child.color ||
                                    editingTag.parentId !== (child.parentId ?? "");
                                  const canSaveTag =
                                    cleanDraftName.length > 0 &&
                                    cleanDraftName.length <= 24 &&
                                    hasTagDiff &&
                                    !updateTagAttempt.saving;
                                  return (
                                    <form
                                      key={child.id}
                                      className="dw-tag-mgmt-row is-child is-editing"
                                      onSubmit={handleSaveEditTag}
                                      onKeyDown={(e) => {
                                        if (e.key === "Escape" && !e.nativeEvent.isComposing) {
                                          e.preventDefault();
                                          e.stopPropagation();
                                          setEditingTag(null);
                                        }
                                      }}
                                    >
                                      <div className="dw-tag-edit-main">
                                        <input
                                          type="text"
                                          className="dw-input dw-tag-edit-input"
                                          aria-label="二级标签名称"
                                          maxLength={24}
                                          autoFocus
                                          disabled={updateTagAttempt.saving}
                                          value={editingTag.name}
                                          onChange={(e) =>
                                            setEditingTag((prev) =>
                                              prev ? { ...prev, name: e.target.value } : null,
                                            )
                                          }
                                          placeholder="输入二级标签名"
                                        />
                                        <FluentSelect<string>
                                          compact
                                          ariaLabel="所属一级标签"
                                          style={{ width: 136 }}
                                          value={editingTag.parentId}
                                          disabled={updateTagAttempt.saving}
                                          onChange={(nextPid) => {
                                            const p = topLevelTags.find((t) => t.id === nextPid);
                                            setEditingTag((prev) =>
                                              prev
                                                ? {
                                                    ...prev,
                                                    parentId: nextPid,
                                                    color: p ? p.color : prev.color,
                                                  }
                                                : null,
                                            );
                                          }}
                                          options={[
                                            { value: "", label: "升为一级标签" },
                                            ...topLevelTags.map((pt) => ({
                                              value: pt.id,
                                              label: pt.name,
                                              dotColor: TAG_COLOR_CSS[pt.color] ?? TAG_COLOR_CSS.blue,
                                            })),
                                          ]}
                                        />
                                        {!nextParent && (
                                          <div
                                            className="dw-tag-swatch-group"
                                            role="radiogroup"
                                            aria-label="选择一级标签颜色"
                                          >
                                            {(["blue", "indigo", "emerald", "amber", "rose"] as const).map(
                                              (color) => {
                                                const selected = editingTag.color === color;
                                                const colorLabel = getTagColorLabel(
                                                  color,
                                                  resolvedTheme,
                                                  true,
                                                );
                                                return (
                                                  <button
                                                    key={color}
                                                    type="button"
                                                    role="radio"
                                                    aria-checked={selected}
                                                    aria-label={`颜色：${colorLabel}`}
                                                    disabled={updateTagAttempt.saving}
                                                    className={`dw-tag-swatch-btn${selected ? " is-selected" : ""}`}
                                                    style={
                                                      {
                                                        "--swatch-color": TAG_COLOR_CSS[color],
                                                      } as CSSProperties
                                                    }
                                                    onClick={() =>
                                                      setEditingTag((prev) =>
                                                        prev ? { ...prev, color } : null,
                                                      )
                                                    }
                                                    {...tip(colorLabel, { side: "top" })}
                                                  >
                                                    {selected && (
                                                      <svg
                                                        width="10"
                                                        height="10"
                                                        viewBox="0 0 12 12"
                                                        fill="none"
                                                        aria-hidden="true"
                                                      >
                                                        <path
                                                          d="M2.4 6.2L4.9 8.7L9.6 3.5"
                                                          stroke="#FFFFFF"
                                                          strokeWidth="2"
                                                          strokeLinecap="round"
                                                          strokeLinejoin="round"
                                                        />
                                                      </svg>
                                                    )}
                                                  </button>
                                                );
                                              },
                                            )}
                                          </div>
                                        )}
                                      </div>
                                      <div className="dw-tag-edit-actions">
                                        <button
                                          type="button"
                                          className="dw-btn-ghost dw-btn-sm"
                                          disabled={updateTagAttempt.saving}
                                          onClick={() => setEditingTag(null)}
                                        >
                                          取消
                                        </button>
                                        <button
                                          type="submit"
                                          className="dw-btn-primary dw-btn-sm"
                                          disabled={!canSaveTag}
                                        >
                                          保存
                                        </button>
                                      </div>
                                    </form>
                                  );
                                }
                                return (
                                  <div key={child.id} className="dw-tag-mgmt-row is-child">
                                    <div className="dw-tag-row-info">
                                      <span
                                        className="dw-tag-dot is-child"
                                        style={{ background: parentColorCss }}
                                        aria-hidden="true"
                                      />
                                      <span className="dw-tag-row-name">#{child.name}</span>
                                      <span className="dw-tag-row-meta tabular-nums">
                                        {childCount} 项任务
                                      </span>
                                    </div>
                                    <div className="dw-tag-row-actions">
                                      <button
                                        type="button"
                                        className="dw-tag-edit-trigger"
                                        disabled={updateTagAttempt.saving || deleteTagAttempt.saving}
                                        onClick={() => {
                                          setAddingChildParentId(null);
                                          setEditingTag({
                                            id: child.id,
                                            name: child.name,
                                            color: parent.color,
                                            parentId: parent.id,
                                          });
                                        }}
                                      >
                                        编辑
                                      </button>
                                      <button
                                        type="button"
                                        className="dw-btn-text-danger"
                                        disabled={deleteTagAttempt.saving}
                                        onClick={() => {
                                          if (deleteTagAttempt.pending.current) return;
                                          if (editingTag?.id === child.id) setEditingTag(null);
                                          setDeleteTagFailed(false);
                                          setDeleteTagTarget({
                                            tag: child,
                                            count: childCount,
                                            childCount: 0,
                                            parentTag: parent,
                                          });
                                        }}
                                      >
                                        删除
                                      </button>
                                    </div>
                                  </div>
                                );
                              })}

                              {isAddingChild && (
                                <form
                                  className="dw-tag-mgmt-row is-child is-editing"
                                  onSubmit={(e) => void handleAddChildTag(e, parent)}
                                  onKeyDown={(e) => {
                                    if (e.key === "Escape" && !e.nativeEvent.isComposing) {
                                      e.preventDefault();
                                      e.stopPropagation();
                                      setAddingChildParentId(null);
                                      setNewChildName("");
                                    }
                                  }}
                                >
                                  <div className="dw-tag-edit-main">
                                    <span
                                      className="dw-tag-dot is-child"
                                      style={{ background: parentColorCss }}
                                      aria-hidden="true"
                                    />
                                    <input
                                      type="text"
                                      className="dw-input dw-tag-edit-input"
                                      aria-label={`在 ${parent.name} 下新增二级标签`}
                                      maxLength={24}
                                      autoFocus
                                      disabled={createTagAttempt.saving}
                                      value={newChildName}
                                      onChange={(e) => setNewChildName(e.target.value)}
                                      placeholder={`在「${parent.name}」下新建二级标签（如：项目A）`}
                                    />
                                  </div>
                                  <div className="dw-tag-edit-actions">
                                    <button
                                      type="button"
                                      className="dw-btn-ghost dw-btn-sm"
                                      disabled={createTagAttempt.saving}
                                      onClick={() => {
                                        setAddingChildParentId(null);
                                        setNewChildName("");
                                      }}
                                    >
                                      取消
                                    </button>
                                    <button
                                      type="submit"
                                      className="dw-btn-primary dw-btn-sm"
                                      disabled={
                                        createTagAttempt.saving ||
                                        !newChildName.trim().replace(/^#/, "").trim()
                                      }
                                    >
                                      添加
                                    </button>
                                  </div>
                                </form>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  <form onSubmit={handleAddTag} className="dw-tag-add-form">
                    <input
                      type="text"
                      className="dw-input dw-tag-add-input"
                      maxLength={24}
                      value={newTagName}
                      disabled={createTagAttempt.saving}
                      onChange={(e) => setNewTagName(e.target.value)}
                      placeholder={
                        effectiveNewTagParent
                          ? `在「${effectiveNewTagParent.name}」下新建二级标签`
                          : "新标签名（如：副业、项目A）"
                      }
                    />
                    <FluentSelect<string>
                      ariaLabel="选择标签层级"
                      style={{ width: 138 }}
                      value={effectiveNewTagParent?.id ?? ""}
                      disabled={createTagAttempt.saving}
                      onChange={setNewTagParentId}
                      options={[
                        { value: "", label: "一级标签" },
                        ...topLevelTags.map((pt) => ({
                          value: pt.id,
                          label: `${pt.name} / 二级`,
                          title: `作为「${pt.name}」的二级标签`,
                          dotColor: TAG_COLOR_CSS[pt.color] ?? TAG_COLOR_CSS.blue,
                        })),
                      ]}
                    />
                    {effectiveNewTagParent ? (
                      <span
                        className="dw-tag-inherited-color"
                        title={`二级标签自动采用父标签「${effectiveNewTagParent.name}」的颜色`}
                      >
                        <span
                          className="dw-tag-dot is-child"
                          style={{
                            background:
                              TAG_COLOR_CSS[effectiveNewTagParent.color] ?? TAG_COLOR_CSS.blue,
                          }}
                          aria-hidden="true"
                        />
                        <span>跟随父色</span>
                      </span>
                    ) : (
                      <FluentSelect<TagColor>
                        ariaLabel="选择标签颜色"
                        style={{ width: 112 }}
                        value={newTagColor}
                        disabled={createTagAttempt.saving}
                        onChange={setNewTagColor}
                        options={(["blue", "indigo", "emerald", "amber", "rose"] as const).map(
                          (color) => ({
                            value: color,
                            label: getTagColorLabel(color, resolvedTheme, true),
                            dotColor: TAG_COLOR_CSS[color],
                          }),
                        )}
                      />
                    )}
                    <button type="submit" className="dw-btn-primary" disabled={createTagAttempt.saving}>
                      + 新增标签
                    </button>
                  </form>
                </div>
              </section>

              {/* 4. Timeline Interaction */}
              <section
                ref={(el) => {
                  sectionRefs.current.timeline = el;
                }}
                id="dw-settings-section-timeline"
                data-settings-section="timeline"
                aria-labelledby="dw-settings-heading-timeline"
                className={`dw-settings-section${pulsedSection === "timeline" ? " is-target-pulse" : ""}`}
              >
                <div className="dw-settings-card">
                  <div id="dw-settings-heading-timeline" className="dw-settings-card-title">时间轴操作</div>

                  <div className="dw-settings-row">
                    <div>
                      <div className="dw-settings-row-title">拖动时间间隔</div>
                      <div className="dw-settings-row-sub">拖动或调整时长时的步进（按住 Alt 可 5 分钟微调）</div>
                    </div>
                    <FluentSelect<15 | 30>
                      ariaLabel="拖动时间间隔"
                      style={{ width: 148 }}
                      value={settings.snapStep}
                      disabled={savingSettings}
                      onChange={(v) => onUpdateSetting("snapStep", v)}
                      options={[
                        { value: 15, label: "15 分钟（推荐）" },
                        { value: 30, label: "30 分钟" },
                      ]}
                    />
                  </div>

                  <div className="dw-settings-row">
                    <div>
                      <div className="dw-settings-row-title">新建任务默认预计耗时</div>
                      <div className="dw-settings-row-sub">选择「全天」时，快速创建与弹窗新建默认归入全天安排；双击时间轴空白处默认按 1 小时创建</div>
                    </div>
                    <FluentSelect<number>
                      ariaLabel="新建任务默认预计耗时"
                      style={{ width: 148 }}
                      value={settings.defaultDuration}
                      disabled={savingSettings}
                      onChange={(v) => onUpdateSetting("defaultDuration", v)}
                      options={[
                        { value: 0, label: "全天（推荐）" },
                        { value: 30, label: "30 分钟" },
                        { value: 45, label: "45 分钟" },
                        { value: 60, label: "1 小时" },
                        { value: 90, label: "1.5 小时" },
                        { value: 120, label: "2 小时" },
                      ]}
                    />
                  </div>

                  <div className="dw-settings-row">
                    <div>
                      <div className="dw-settings-row-title">空白处拖动新建</div>
                      <div className="dw-settings-row-sub">在时间轴空白处上下拖动即可新建；关闭后仍可双击空白处新建</div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={settings.enableDragCreate}
                      disabled={savingSettings}
                      onClick={() => onUpdateSetting("enableDragCreate", !settings.enableDragCreate)}
                      className={`sw-track${settings.enableDragCreate ? " on" : ""}`}
                    >
                      <div className="sw-thumb" />
                    </button>
                  </div>

                  <div className="dw-settings-row">
                    <div>
                      <div className="dw-settings-row-title">弹窗关闭自动暂存草稿</div>
                      <div className="dw-settings-row-sub">新建弹窗未提交关闭时，自动存入草稿箱</div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={settings.autoDraft}
                      disabled={savingSettings}
                      onClick={() => onUpdateSetting("autoDraft", !settings.autoDraft)}
                      className={`sw-track${settings.autoDraft ? " on" : ""}`}
                    >
                      <div className="sw-thumb" />
                    </button>
                  </div>

                  <NewTaskShortcutSetting
                    shortcut={settings.newTaskShortcut}
                    floatingShortcut={floatingState.shortcut}
                    onNotify={onNotify}
                    disabled={savingSettings}
                    onSave={(next) => onUpdateSetting("newTaskShortcut", next)}
                  />
                </div>
              </section>

              {/* 5. Desktop Floating Widget & Month Calendar */}
              <section
                ref={(el) => {
                  sectionRefs.current.floating = el;
                }}
                id="dw-settings-section-floating"
                data-settings-section="floating"
                aria-labelledby="dw-settings-heading-floating"
                className={`dw-settings-section${pulsedSection === "floating" ? " is-target-pulse" : ""}`}
              >
                <div className="dw-settings-card">
                  <div id="dw-settings-heading-floating" className="dw-settings-card-title">桌面浮窗与月历</div>

                  <div className="dw-settings-row">
                    <div>
                      <div className="dw-settings-row-title">显示桌面浮窗</div>
                      <div className="dw-settings-row-sub">
                        在桌面以轻透玻璃形态常驻今日轻单、桌面月历或悬浮胶囊
                      </div>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      {floatingState.visible && (
                        <button
                          type="button"
                          className="dw-btn-ghost"
                          onClick={async () => {
                            try {
                              const next = await resetFloatingPosition();
                              onFloatingStateChange(next);
                              onNotify("已将桌面浮窗回正到主屏右上安全区");
                            } catch (err) {
                              onNotify(`重置位置失败：${String(err)}`, true);
                            }
                          }}
                        >
                          重置位置
                        </button>
                      )}
                      <button
                        type="button"
                        role="switch"
                        aria-checked={floatingState.visible}
                        onClick={async () => {
                          try {
                            const next = await setFloatingVisible(!floatingState.visible);
                            onFloatingStateChange(next);
                            onNotify(next.visible ? "已开启桌面浮窗" : "已隐藏桌面浮窗");
                          } catch (err) {
                            onNotify(`切换桌面浮窗失败：${String(err)}`, true);
                          }
                        }}
                        className={`sw-track${floatingState.visible ? " on" : ""}`}
                      >
                        <div className="sw-thumb" />
                      </button>
                    </div>
                  </div>

                  {floatingState.visible && (
                    <>
                      <div className="dw-settings-row">
                        <div>
                          <div className="dw-settings-row-title">启动今序时自动显示桌面浮窗</div>
                          <div className="dw-settings-row-sub">配合开机启动，登录后直接呈现桌面轻单或月历</div>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={floatingState.launchOnStart}
                          onClick={async () => {
                            try {
                              const next = await setFloatingLaunchOnStart(!floatingState.launchOnStart);
                              onFloatingStateChange(next);
                              onNotify(next.launchOnStart ? "已开启启动时自动显示桌面浮窗" : "已关闭启动时自动显示桌面浮窗");
                            } catch (err) {
                              onNotify(`保存设置失败：${String(err)}`, true);
                            }
                          }}
                          className={`sw-track${floatingState.launchOnStart ? " on" : ""}`}
                        >
                          <div className="sw-thumb" />
                        </button>
                      </div>

                      <div className="dw-settings-row">
                        <div>
                          <div className="dw-settings-row-title">浮窗视图形态</div>
                          <div className="dw-settings-row-sub">
                            {mac ? "也可在浮窗顶部或菜单栏图标随时切换" : "也可在浮窗顶部或系统托盘菜单随时切换"}
                          </div>
                        </div>
                        <FluentSelect<FloatingView>
                          ariaLabel="浮窗视图形态"
                          style={{ width: 176 }}
                          value={floatingState.view}
                          onChange={async (v) => {
                            try {
                              const next = await setFloatingView(v);
                              onFloatingStateChange(next);
                            } catch (err) {
                              onNotify(`切换形态失败：${String(err)}`, true);
                            }
                          }}
                          options={[
                            { value: "today", label: "今日轻单" },
                            { value: "week-compact", label: "紧凑周视图" },
                            { value: "week-board", label: "桌面周看板" },
                            { value: "month-compact", label: "紧凑月历" },
                            { value: "month-board", label: "桌面大月历" },
                            { value: "capsule", label: "悬浮胶囊" },
                          ]}
                        />
                      </div>

                      <div className="dw-settings-row">
                        <div>
                          <div className="dw-settings-row-title">浮窗外观模式</div>
                          <div className="dw-settings-row-sub">独立设置桌面浮窗玻璃外观，或自动跟随主应用深浅模式</div>
                        </div>
                        <div className="dw-theme-seg" role="group" aria-label="浮窗外观模式">
                          <span
                            className="dw-theme-seg-thumb"
                            aria-hidden="true"
                            style={{
                              transform: `translateX(${
                                floatingState.theme === "light" ? 100 : floatingState.theme === "dark" ? 200 : 0
                              }%)`,
                            }}
                          />
                          {(
                            [
                              { value: "follow_main", label: "跟随主应用", icon: "system" },
                              { value: "light", label: "浅色", icon: "light" },
                              { value: "dark", label: "暗色", icon: "dark" },
                            ] as const satisfies readonly { value: FloatingTheme; label: string; icon: ThemeMode }[]
                          ).map((opt) => {
                            const selected = floatingState.theme === opt.value;
                            return (
                              <button
                                key={opt.value}
                                type="button"
                                aria-pressed={selected}
                                className={`dw-theme-seg-btn${selected ? " is-active" : ""}`}
                                onClick={async () => {
                                  if (selected) return;
                                  try {
                                    const next = await setFloatingTheme(opt.value);
                                    onFloatingStateChange(next);
                                    onNotify(
                                      opt.value === "follow_main"
                                        ? "桌面浮窗已设为跟随主应用外观"
                                        : opt.value === "dark"
                                          ? "桌面浮窗已切换为暗色模式"
                                          : "桌面浮窗已切换为浅色模式",
                                    );
                                  } catch (err) {
                                    onNotify(`切换浮窗外观模式失败：${String(err)}`, true);
                                  }
                                }}
                              >
                                <ThemeModeIcon mode={opt.icon} size={13} />
                                <span>{opt.label}</span>
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div className="dw-settings-row">
                        <div>
                          <div className="dw-settings-row-title">显示层级</div>
                          <div className="dw-settings-row-sub">
                            {mac
                              ? "置顶悬浮跨桌面置顶显示；贴靠桌面常驻壁纸层且不随窗口切换上浮"
                              : "置顶悬浮压在窗口上方；贴靠桌面留在壁纸层且 Win+D 保留"}
                          </div>
                        </div>
                        <div className="dw-theme-seg is-cols-2" role="group" aria-label="显示层级">
                          <span
                            className="dw-theme-seg-thumb"
                            aria-hidden="true"
                            style={{ transform: `translateX(${floatingState.layer === "desktop" ? 100 : 0}%)` }}
                          />
                          {(
                            [
                              { value: "top", label: "置顶悬浮" },
                              { value: "desktop", label: "贴靠桌面" },
                            ] as const satisfies readonly { value: FloatingLayer; label: string }[]
                          ).map((opt) => {
                            const selected = floatingState.layer === opt.value;
                            return (
                              <button
                                key={opt.value}
                                type="button"
                                aria-pressed={selected}
                                className={`dw-theme-seg-btn${selected ? " is-active" : ""}`}
                                onClick={async () => {
                                  if (selected) return;
                                  try {
                                    const next = await setFloatingLayer(opt.value);
                                    onFloatingStateChange(next);
                                    onNotify(opt.value === "desktop" ? "浮窗已切换为贴靠桌面层" : "浮窗已切换为置顶悬浮");
                                  } catch (err) {
                                    onNotify(`切换层级失败：${String(err)}`, true);
                                  }
                                }}
                              >
                                <span>{opt.label}</span>
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div className="dw-settings-row">
                        <div>
                          <div className="dw-settings-row-title">边缘吸附与自动收起</div>
                          <div className="dw-settings-row-sub">
                            {mac
                              ? "拖至工作区外边缘（左 / 右 / 顶 / 底）四边自动吸附，自动避让顶部菜单栏与程序坞（自动隐藏程序坞边缘除外）；置顶悬浮与贴靠桌面均支持自动收起为紧凑边缘标签，收起动画严格裁剪在工作区内，仅悬停或点击标签时平滑展开"
                              : "拖至工作区外边缘（左 / 右 / 顶 / 底）四边自动吸附，自动避让系统任务栏及第三方顶栏/Dock（自动隐藏任务栏边缘除外）；置顶悬浮与贴靠桌面均支持自动收起为紧凑边缘标签，收起动画严格裁剪在工作区内，仅悬停或点击标签时平滑展开"}
                          </div>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={floatingState.edgeSnap}
                          onClick={async () => {
                            try {
                              const next = await setFloatingEdgeSnap(!floatingState.edgeSnap);
                              onFloatingStateChange(next);
                              onNotify(next.edgeSnap ? "已开启悬浮框边缘吸附与自动收起" : "已关闭悬浮框边缘吸附与自动收起");
                            } catch (err) {
                              onNotify(`保存边缘吸附设置失败：${String(err)}`, true);
                            }
                          }}
                          className={`sw-track${floatingState.edgeSnap ? " on" : ""}`}
                        >
                          <div className="sw-thumb" />
                        </button>
                      </div>

                      <FloatingShortcutSetting
                        shortcut={floatingState.shortcut}
                        newTaskShortcut={settings.newTaskShortcut}
                        onChange={onFloatingStateChange}
                        onNotify={onNotify}
                      />
                    </>
                  )}
                </div>
              </section>

              {/* 6. Pomodoro Focus */}
              <section
                ref={(el) => {
                  sectionRefs.current.pomodoro = el;
                }}
                id="dw-settings-section-pomodoro"
                data-settings-section="pomodoro"
                aria-labelledby="dw-settings-heading-pomodoro"
                className={`dw-settings-section${pulsedSection === "pomodoro" ? " is-target-pulse" : ""}`}
              >
                <div className="dw-settings-card">
                  {pomodoroState && onRunPomodoro ? (
                    <PomodoroSettingsSection
                      headingId="dw-settings-heading-pomodoro"
                      state={pomodoroState}
                      run={onRunPomodoro}
                      onNotify={onNotify}
                    />
                  ) : (
                    <div className="dw-settings-pomo-block" aria-label="番茄专注设置">
                      <div id="dw-settings-heading-pomodoro" className="dw-settings-card-title">番茄专注</div>
                      <div className="dw-pomo-loading-skeleton" aria-busy="true">
                        <span className="dw-pomo-skel-bar is-wide" />
                        <span className="dw-pomo-skel-bar" />
                      </div>
                    </div>
                  )}
                </div>
              </section>

              {/* 6. Reminders & Notifications */}
              <section
                ref={(el) => {
                  sectionRefs.current.notifications = el;
                }}
                id="dw-settings-section-notifications"
                data-settings-section="notifications"
                aria-labelledby="dw-settings-heading-notifications"
                className={`dw-settings-section${pulsedSection === "notifications" ? " is-target-pulse" : ""}`}
              >
                <div className="dw-settings-card">
                  <div id="dw-settings-heading-notifications" className="dw-settings-card-title">提醒通知</div>

                  <div className="dw-settings-row">
                    <div>
                      <div className="dw-settings-row-title">任务桌面通知</div>
                      <div className="dw-settings-row-sub">
                        {mac
                          ? "关闭后不再弹出任务开始前、结束前及稍后提醒的 macOS 通知"
                          : "关闭后不再弹出任务开始前、结束前及稍后提醒的 Windows 通知"}
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={settings.reminderEnabled}
                      disabled={savingSettings}
                      onClick={() => onUpdateSetting("reminderEnabled", !settings.reminderEnabled)}
                      className={`sw-track${settings.reminderEnabled ? " on" : ""}`}
                    >
                      <div className="sw-thumb" />
                    </button>
                  </div>

                  {settings.reminderEnabled && (
                    <div className="dw-settings-row">
                      <div>
                        <div className="dw-settings-row-title">仅在今序位于前台时提醒</div>
                        <div className="dw-settings-row-sub">仅影响这台设备。开启后，主窗口或浮窗获得焦点时才会发送任务通知。</div>
                      </div>
                      <button type="button" role="switch" aria-label="仅在今序位于前台时提醒"
                        aria-checked={settings.reminderForegroundOnly} disabled={savingSettings}
                        onClick={() => onUpdateSetting("reminderForegroundOnly", !settings.reminderForegroundOnly)}
                        className={`sw-track${settings.reminderForegroundOnly ? " on" : ""}`}>
                        <div className="sw-thumb" />
                      </button>
                    </div>
                  )}
                  {mac && notificationStatus && (
                    <div className="dw-settings-row dw-notif-permission-row">
                      <div className="dw-notif-permission-meta">
                        <div className="dw-notif-permission-head">
                          <div className="dw-settings-row-title">macOS 系统通知权限</div>
                          <span
                            className={`dw-notif-status-pill is-${
                              notificationStatus.authorization === "unbundled"
                                ? "muted"
                                : notificationStatus.authorization === "denied"
                                  ? "error"
                                  : notificationStatus.canDisplayAlert
                                    ? "ok"
                                    : "warn"
                            }`}
                          >
                            <span className="dw-mcp-status-dot" aria-hidden="true" />
                            {notificationStatus.authorization === "unbundled"
                              ? "开发模式"
                              : notificationStatus.authorization === "denied"
                                ? "未开启"
                                : notificationStatus.authorization === "notDetermined"
                                  ? "待授权"
                                  : notificationStatus.authorization === "provisional"
                                    ? "仅静默通知"
                                    : !notificationStatus.canDisplayAlert
                                      ? "未开启横幅"
                                      : notificationStatus.alertStyle === "alert"
                                        ? "已允许 · 提醒"
                                        : "已允许 · 横幅"}
                          </span>
                        </div>
                        <div className="dw-settings-row-sub">
                          {notificationStatus.authorization === "unbundled"
                            ? "当前以未打包二进制运行，无法注册原生 macOS 通知中心权限；请使用打包后的 Dayweave.app 验证通知。"
                            : notificationStatus.authorization === "denied"
                              ? `macOS 系统已关闭「${notificationStatus.appName}」的通知权限，任务提醒与测试通知都会被拦截。请打开系统设置并开启「允许通知」（回到应用后自动更新状态）。`
                              : notificationStatus.authorization === "notDetermined"
                                ? `尚未完成授权。点击「请求授权」后请在屏幕右上角提示中点「选项 → 允许」；若直接点击弹窗正文打开了系统设置，请手动开启「${notificationStatus.appName}」的「允许通知」。`
                                : notificationStatus.authorization === "provisional"
                                  ? `「${notificationStatus.appName}」当前仅静默送达通知中心，不会在桌面弹出横幅。请前往系统设置开启「允许通知」并选择横幅或提醒。`
                                  : !notificationStatus.canDisplayAlert
                                    ? `系统已允许通知，但「${notificationStatus.appName}」的提醒样式设为「无」，桌面不会弹出横幅。请在系统通知设置中改为「横幅」或「提醒」。`
                                    : !notificationStatus.soundEnabled
                                      ? `系统横幅已就绪，但「${notificationStatus.appName}」的通知提示音当前已关闭，可在系统通知设置中开启声音。`
                                      : "系统通知已就绪；如希望提醒持续停留在桌面直到处理，可在系统通知设置中将样式改为「提醒」。"}
                        </div>
                      </div>
                      <div className="dw-notif-permission-actions">
                        {(notificationStatus.authorization === "notDetermined" ||
                          notificationStatus.authorization === "provisional") && (
                          <button
                            type="button"
                            className="dw-btn-primary"
                            disabled={requestingNotificationAuth}
                            onClick={() => void handleRequestNotificationPermission()}
                          >
                            {requestingNotificationAuth ? "请求中…" : "请求授权"}
                          </button>
                        )}
                        {notificationStatus.canOpenSettings && notificationStatus.authorization !== "unbundled" && (
                          <button
                            type="button"
                            className={
                              notificationStatus.authorization === "denied" ||
                              (notificationStatus.authorization === "authorized" && !notificationStatus.canDisplayAlert)
                                ? "dw-btn-primary"
                                : "dw-btn-ghost"
                            }
                            onClick={() => void handleOpenNotificationSettings()}
                          >
                            {notificationStatus.canDisplayAlert ? "系统通知设置" : "打开系统通知设置"}
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  <div className="dw-settings-row" style={settings.reminderEnabled ? undefined : { opacity: 0.56 }}>
                    <div>
                      <div className="dw-settings-row-title">日程提前提醒</div>
                      <div className="dw-settings-row-sub">
                        {settings.reminderEnabled
                          ? `已安排时间的普通任务、子任务和重复事项，都会在开始前和结束前触发 ${osName} 通知`
                          : "已关闭任务桌面通知，重新开启后将恢复此提前时长"}
                      </div>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <FluentSelect<number>
                        ariaLabel="日程提前提醒"
                        style={{ width: 156 }}
                        value={settings.taskLeadMinutes}
                        disabled={savingSettings || !settings.reminderEnabled}
                        onChange={(v) => onUpdateSetting("taskLeadMinutes", v)}
                        options={[
                          { value: 5, label: "提前 5 分钟（推荐）" },
                          { value: 10, label: "提前 10 分钟" },
                          { value: 15, label: "提前 15 分钟" },
                          { value: 30, label: "提前 30 分钟" },
                          { value: 60, label: "提前 60 分钟" },
                          ...([5, 10, 15, 30, 60].includes(settings.taskLeadMinutes)
                            ? []
                            : [{ value: settings.taskLeadMinutes, label: `提前 ${settings.taskLeadMinutes} 分钟` }]),
                        ]}
                      />
                      <button
                        type="button"
                        className="dw-btn-ghost"
                        disabled={!settings.reminderEnabled || sendingTestNotification}
                        onClick={() => void handleTestNotification()}
                      >
                        {sendingTestNotification ? "发送中…" : "测试通知"}
                      </button>
                    </div>
                  </div>
                </div>
              </section>

              {/* 7. System & Startup */}
              <section
                ref={(el) => {
                  sectionRefs.current.system = el;
                }}
                id="dw-settings-section-system"
                data-settings-section="system"
                aria-labelledby="dw-settings-heading-system"
                className={`dw-settings-section${pulsedSection === "system" ? " is-target-pulse" : ""}`}
              >
                <div className="dw-settings-card">
                  <div id="dw-settings-heading-system" className="dw-settings-card-title">系统与启动</div>

                  <div className="dw-settings-row">
                    <div>
                      <div className="dw-settings-row-title">开机启动</div>
                      <div className="dw-settings-row-sub">登录 {osName} 后自动在后台运行</div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={autostart}
                      onClick={() => void handleToggleAutostart()}
                      className={`sw-track${autostart ? " on" : ""}`}
                    >
                      <div className="sw-thumb" />
                    </button>
                  </div>

                  <div className="dw-settings-row">
                    <div>
                      <div className="dw-settings-row-title">
                        {mac ? "关闭窗口时隐藏到后台" : "关闭窗口时最小化到托盘"}
                      </div>
                      <div className="dw-settings-row-sub">
                        {mac
                          ? "点击左上角关闭后驻留菜单栏与程序坞以保持定时提醒"
                          : "点击右上角关闭后驻留系统托盘以保持定时提醒"}
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={settings.closeToTray}
                      disabled={savingSettings}
                      onClick={() => onUpdateSetting("closeToTray", !settings.closeToTray)}
                      className={`sw-track${settings.closeToTray ? " on" : ""}`}
                    >
                      <div className="sw-thumb" />
                    </button>
                  </div>
                </div>
              </section>

              {/* 8. Local MCP Server */}
              <section
                ref={(el) => {
                  sectionRefs.current.mcp = el;
                }}
                id="dw-settings-section-mcp"
                data-settings-section="mcp"
                aria-labelledby="dw-settings-heading-mcp"
                className={`dw-settings-section${pulsedSection === "mcp" ? " is-target-pulse" : ""}`}
              >
                <McpSettingsCard
                  headingId="dw-settings-heading-mcp"
                  onStatusChange={setMcpStatus}
                  onNotify={onNotify}
                />
              </section>

              <section
                ref={(el) => { sectionRefs.current.data = el; }}
                id="dw-settings-section-data"
                data-settings-section="data"
                aria-labelledby="dw-settings-heading-data"
                className={`dw-settings-section${pulsedSection === "data" ? " is-target-pulse" : ""}`}
              >
                <CloudSettings blocked={timerActive || savingSettings || hasUnsavedWork} />
                <DataBackupSettings timerActive={timerActive} restoreBlocked={savingSettings || hasUnsavedWork} />
              </section>

              {/* About & App Updates */}
              <section
                ref={(el) => {
                  sectionRefs.current.about = el;
                }}
                id="dw-settings-section-about"
                data-settings-section="about"
                aria-labelledby="dw-settings-heading-about"
                className={`dw-settings-section${pulsedSection === "about" ? " is-target-pulse" : ""}`}
              >
                <div className="dw-settings-card dw-about-card">
                  <div className="dw-about-hero">
                    <div className="dw-about-brand">
                      <div className="dw-about-logo">
                        <Logo />
                      </div>
                      <div className="dw-about-identity">
                        <div className="dw-about-name-row">
                          <h3 id="dw-settings-heading-about" className="dw-about-name">
                            今序<CopySeparator /><span lang="en">Dayweave</span>
                          </h3>
                          <span className="dw-about-version font-mono tabular-nums">
                            {appUpdate.info?.version
                              ? appUpdate.info.version.startsWith("v")
                                ? appUpdate.info.version
                                : `v${appUpdate.info.version}`
                              : "—"}
                          </span>
                        </div>
                        <div className="dw-about-meta">
                          <span>让今天，井然有序</span>
                          <CopySeparator />
                          <span>
                            本机数据 <code className="dw-about-db font-mono">dayweave.sqlite3</code>
                          </span>
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      className="dw-btn-ghost dw-about-github-btn"
                      onClick={() => {
                        void openProjectHomepage().catch(() => onNotify("无法打开 GitHub 项目主页，请稍后重试", true));
                      }}
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                        <path d="M12 2C6.48 2 2 6.58 2 12.26c0 4.53 2.87 8.37 6.84 9.73.5.09.68-.22.68-.49 0-.24-.01-.88-.01-1.72-2.78.62-3.37-1.37-3.37-1.37-.45-1.18-1.11-1.5-1.11-1.5-.91-.64.07-.63.07-.63 1 .07 1.53 1.05 1.53 1.05.9 1.57 2.36 1.12 2.94.86.09-.67.35-1.12.64-1.38-2.22-.26-4.56-1.14-4.56-5.08 0-1.12.39-2.03 1.03-2.75-.1-.26-.45-1.3.1-2.71 0 0 .84-.28 2.75 1.05a9.3 9.3 0 0 1 5 0c1.91-1.33 2.75-1.05 2.75-1.05.55 1.41.2 2.45.1 2.71.64.72 1.03 1.63 1.03 2.75 0 3.95-2.34 4.82-4.57 5.07.36.32.68.94.68 1.9 0 1.37-.01 2.48-.01 2.82 0 .27.18.59.69.49A10.27 10.27 0 0 0 22 12.26C22 6.58 17.52 2 12 2z" />
                      </svg>
                      <span>在 GitHub 查看</span>
                      <svg className="dw-about-ext" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M7 17L17 7" />
                        <path d="M9 7h8v8" />
                      </svg>
                    </button>
                  </div>

                  <AppUpdateSettings
                    update={appUpdate}
                    autoCheck={settings.autoCheckAppUpdates}
                    disabled={savingSettings}
                    hasUnsavedWork={hasUnsavedWork}
                    onUpdateSetting={onUpdateSetting}
                  />
                </div>
              </section>
            </div>
          </div>

          {/* Right-edge floating section dots + hover preview card */}
          <aside
            ref={minimapRef}
            className="dw-settings-minimap"
            aria-label="设置快捷定位节点"
            onMouseLeave={scheduleHideDotPreview}
          >
            <div className="dw-settings-minimap-dots">
              {SETTINGS_SECTIONS.map((item) => {
                const isActive = activeSection === item.id;
                const isHovered = hoveredDot === item.id;
                return (
                  <button
                    key={item.id}
                    ref={(el) => {
                      dotButtonRefs.current[item.id] = el;
                    }}
                    type="button"
                    data-settings-dot={item.id}
                    aria-label={`跳转到${item.label}`}
                    aria-current={isActive ? "location" : undefined}
                    onMouseEnter={() => showDotPreview(item.id)}
                    onFocus={() => showDotPreview(item.id)}
                    onBlur={scheduleHideDotPreview}
                    onClick={() => jumpToSection(item.id)}
                    className={`dw-settings-dot-btn${isActive ? " is-active" : ""}${isHovered ? " is-hovered" : ""}`}
                  >
                    <span className="dw-settings-dot" aria-hidden="true" />
                  </button>
                );
              })}
            </div>

            {hoveredItem && (
              <div
                className="dw-settings-minimap-preview"
                role="tooltip"
                style={{ top: `${previewCenterY}px` }}
              >
                <div className="dw-settings-minimap-preview-head">
                  <span className="dw-settings-minimap-preview-title">{hoveredItem.previewTitle}</span>
                  <span className="dw-settings-minimap-preview-index tabular-nums">
                    {hoveredIndex + 1} / {SETTINGS_SECTIONS.length}
                  </span>
                </div>
                <div className="dw-settings-minimap-preview-rows">
                  {sectionPreviewRows[hoveredItem.id].map((row) => (
                    <div key={row.label} className="dw-settings-minimap-preview-row">
                      <span className="dw-settings-minimap-preview-label">{row.label}</span>
                      <span
                        className={`dw-settings-minimap-preview-val${row.mono ? " font-mono" : ""} tabular-nums${row.tone ? ` is-${row.tone}` : ""}`}
                      >
                        {row.value}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </aside>
        </div>
      </div>

      {deleteTagTarget && (
        <dialog
          ref={deleteDialogRef}
          className="dw-modal"
          aria-labelledby="dw-delete-tag-title"
          aria-describedby="dw-delete-tag-desc"
          onKeyDown={(e) => {
            if (e.key === "Escape") e.stopPropagation();
          }}
          onCancel={(e) => {
            if (deleteTagAttempt.pending.current) e.preventDefault();
          }}
          onClose={() => {
            if (deleteTagAttempt.pending.current) return;
            setDeleteTagTarget(null);
            setDeleteTagFailed(false);
          }}
        >
          <div className="dw-modal-header">
            <span className="dw-modal-title" id="dw-delete-tag-title">
              {deleteTagTarget.parentTag
                ? "删除二级标签？"
                : deleteTagTarget.childCount > 0
                  ? "删除标签及二级标签？"
                  : "删除标签？"}
            </span>
          </div>
          <div className="dw-modal-form">
            <p id="dw-delete-tag-desc" style={{ margin: 0, overflowWrap: "anywhere" }}>
              {deleteTagTarget.parentTag
                ? deleteTagTarget.count > 0
                  ? `将删除二级标签「#${deleteTagTarget.tag.name}」，关联的 ${deleteTagTarget.count} 项任务及对应草稿、重复规则将退回至父标签「#${deleteTagTarget.parentTag.name}」。此操作无法撤销。`
                  : `将删除二级标签「#${deleteTagTarget.tag.name}」，对应草稿和重复规则中的该标签将退回至父标签「#${deleteTagTarget.parentTag.name}」。此操作无法撤销。`
                : deleteTagTarget.childCount > 0
                  ? deleteTagTarget.count > 0
                    ? `将删除标签「#${deleteTagTarget.tag.name}」及其下 ${deleteTagTarget.childCount} 个二级标签，关联的共 ${deleteTagTarget.count} 项任务及对应草稿、重复规则将变为无标签。此操作无法撤销。`
                    : `将删除标签「#${deleteTagTarget.tag.name}」及其下 ${deleteTagTarget.childCount} 个二级标签，对应草稿和重复规则中的相关标签也会一并清除。此操作无法撤销。`
                  : deleteTagTarget.count > 0
                    ? `将删除标签「#${deleteTagTarget.tag.name}」，关联的 ${deleteTagTarget.count} 项任务及对应草稿、重复规则将变为无标签。此操作无法撤销。`
                    : `将删除标签「#${deleteTagTarget.tag.name}」，对应草稿和重复规则中的该标签也会一并清除。此操作无法撤销。`}
            </p>
            {deleteTagFailed && (
              <p role="alert" style={{ margin: 0, color: "var(--w-rose-text)" }}>
                删除未完成，请重试或取消。
              </p>
            )}
            <div className="dw-modal-footer">
              <button
                type="button"
                className="dw-btn-ghost"
                autoFocus
                disabled={deleteTagAttempt.saving}
                onClick={() => {
                  deleteDialogRef.current?.close();
                  setDeleteTagTarget(null);
                  setDeleteTagFailed(false);
                }}
              >
                取消
              </button>
              <button
                type="button"
                className="dw-btn-danger-outline"
                disabled={deleteTagAttempt.saving}
                onClick={async () => {
                  if (!deleteTagTarget || deleteTagAttempt.pending.current) return;
                  setDeleteTagFailed(false);
                  if (await deleteTagAttempt.save(() => onDeleteTag(deleteTagTarget.tag.id))) {
                    deleteDialogRef.current?.close();
                    setDeleteTagTarget(null);
                    setDeleteTagFailed(false);
                  } else {
                    setDeleteTagFailed(true);
                  }
                }}
              >
                确认删除
              </button>
            </div>
          </div>
        </dialog>
      )}
    </main>
  );
}
