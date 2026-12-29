import { checkFloatingShortcut } from "../tauri";
import {
  DEFAULT_NEW_TASK_SHORTCUT,
  isReservedShortcutChord,
  localShortcutForPlatform,
  LOCAL_SHORTCUT_MODIFIER_ORDER,
  shortcutsEqual,
  validateNewTaskShortcut,
} from "../utils/newTaskShortcut";
import { formatShortcutDisplay, isMacOS } from "../utils/platform";
import { ShortcutSettingRow } from "./ShortcutSettingRow";

const SHORTCUT_LABEL = "新建任务快捷键";

export function NewTaskShortcutSetting({
  shortcut,
  floatingShortcut,
  disabled,
  onNotify,
  onSave,
}: {
  shortcut: string;
  floatingShortcut: string;
  disabled: boolean;
  onNotify: (message: string, error: boolean) => void;
  onSave: (next: string) => void | Promise<void>;
}) {
  const mac = isMacOS();
  const displayDefault = formatShortcutDisplay(DEFAULT_NEW_TASK_SHORTCUT, mac, { localPrimary: true });

  return (
    <ShortcutSettingRow
      title={SHORTCUT_LABEL}
      subtitle="打开详细新建弹窗 · 仅在主窗口内生效"
      shortcut={shortcut}
      defaultShortcut={DEFAULT_NEW_TASK_SHORTCUT}
      allowedModifiers={LOCAL_SHORTCUT_MODIFIER_ORDER}
      requireCtrlOrAlt
      localPrimary
      disallowedModifierMessage={
        mac
          ? "该组合键暂不支持，请使用 ⌘ / ⌃ 或 ⌥（可加 ⇧）搭配主键。"
          : "主窗口快捷键不支持 Win 键，请使用 Ctrl 或 Alt 组合。"
      }
      invalidMessage={
        mac
          ? "请至少使用 ⌘ / ⌃ 或 ⌥（可加 ⇧）搭配受支持的主键。"
          : "请至少使用 Ctrl 或 Alt（可加 Shift）搭配受支持的主键。"
      }
      availableMessage="可用于主窗口新建任务"
      pickNeedKeyText="请选择一个主键即可免触发检测占用状态。"
      pickNeedModText={mac ? "请至少点选 ⌘/⌃ 或 ⌥（可搭配 ⇧）。" : "请至少点选 Ctrl 或 Alt（可搭配 Shift）。"}
      recorderAriaLabel="录入新建任务快捷键"
      triggerAriaLabelEnabled={(cur) => `${SHORTCUT_LABEL}：${formatShortcutDisplay(cur, mac, { localPrimary: true })}，点击修改`}
      triggerAriaLabelDisabled={`${SHORTCUT_LABEL}：已关闭，点击录入`}
      triggerTipEditing="收起快捷键录入"
      triggerTipEnabled="点击修改主窗口新建任务快捷键"
      triggerTipDisabled="点击直接录入主窗口新建任务快捷键"
      switchAriaLabel="启用新建任务快捷键"
      switchTipEnabled="关闭新建任务快捷键"
      switchTipDisabled={(fallback) =>
        `启用新建任务快捷键（${formatShortcutDisplay(fallback, mac, { localPrimary: true })}）`
      }
      resetTip={`恢复为默认快捷键 ${displayDefault}`}
      disabled={disabled}
      onPrecheck={(candidate) => {
        const physical = localShortcutForPlatform(candidate, mac);
        if (isReservedShortcutChord(candidate) || isReservedShortcutChord(physical, mac)) {
          return { status: "reserved", message: "该组合键已用于编辑、保存或窗口操作，请换一组。" };
        }
        if (shortcutsEqual(physical, floatingShortcut)) {
          return { status: "occupied", message: "该快捷键已用于桌面浮窗全局呼出，请换一组。" };
        }
        return shortcutsEqual(candidate, shortcut) ? { status: "active" } : null;
      }}
      onProbe={async (candidate) => {
        const result = await checkFloatingShortcut(localShortcutForPlatform(candidate, mac));
        if (result === "active") {
          return { status: "occupied", message: "该快捷键已用于桌面浮窗全局呼出，请换一组。" };
        }
        if (result === "occupied") {
          return { status: "occupied" };
        }
        if (result === "reserved") {
          return { status: "reserved" };
        }
        // Main-window shortcuts do not require Win32 global registration outside Windows desktop.
        return { status: "available" };
      }}
      onCommit={async (value, fromEditor) => {
        // Re-enabling and resetting to the default bypass the recorder.
        const checked = validateNewTaskShortcut(value, floatingShortcut, mac);
        if (!checked.ok) {
          if (!fromEditor) onNotify(checked.reason, true);
          throw new Error(checked.reason);
        }
        await onSave(checked.normalized);
      }}
    />
  );
}
