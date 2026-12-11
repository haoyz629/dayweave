import { checkFloatingShortcut } from "../tauri";
import {
  DEFAULT_NEW_TASK_SHORTCUT,
  isReservedShortcutChord,
  LOCAL_SHORTCUT_MODIFIER_ORDER,
  shortcutsEqual,
} from "../utils/newTaskShortcut";
import { ShortcutSettingRow } from "./ShortcutSettingRow";

const SHORTCUT_LABEL = "新建任务快捷键";

export function NewTaskShortcutSetting({
  shortcut,
  floatingShortcut,
  disabled,
  onSave,
}: {
  shortcut: string;
  floatingShortcut: string;
  disabled: boolean;
  onSave: (next: string) => void | Promise<void>;
}) {
  return (
    <ShortcutSettingRow
      title={SHORTCUT_LABEL}
      subtitle="打开详细新建弹窗 · 仅在主窗口内生效"
      shortcut={shortcut}
      defaultShortcut={DEFAULT_NEW_TASK_SHORTCUT}
      allowedModifiers={LOCAL_SHORTCUT_MODIFIER_ORDER}
      requireCtrlOrAlt
      disallowedModifierMessage="主窗口快捷键不支持 Win 键，请使用 Ctrl 或 Alt 组合。"
      invalidMessage="请至少使用 Ctrl 或 Alt（可加 Shift）搭配受支持的主键。"
      availableMessage="可用于主窗口新建任务"
      pickNeedKeyText="请选择一个主键即可免触发检测占用状态。"
      pickNeedModText="请至少点选 Ctrl 或 Alt（可搭配 Shift）。"
      recorderAriaLabel="录入新建任务快捷键"
      triggerAriaLabelEnabled={(cur) => `${SHORTCUT_LABEL}：${cur}，点击修改`}
      triggerAriaLabelDisabled={`${SHORTCUT_LABEL}：已关闭，点击录入`}
      triggerTipEditing="收起快捷键录入"
      triggerTipEnabled="点击修改主窗口新建任务快捷键"
      triggerTipDisabled="点击直接录入主窗口新建任务快捷键"
      switchAriaLabel="启用新建任务快捷键"
      switchTipEnabled="关闭新建任务快捷键"
      switchTipDisabled={(fallback) => `启用新建任务快捷键（${fallback}）`}
      resetTip={`恢复为默认快捷键 ${DEFAULT_NEW_TASK_SHORTCUT}`}
      disabled={disabled}
      onPrecheck={(candidate) => {
        if (shortcutsEqual(candidate, shortcut)) {
          return { status: "active" };
        }
        if (isReservedShortcutChord(candidate)) {
          return { status: "reserved", message: "该组合键已用于编辑、保存或窗口操作，请换一组。" };
        }
        if (shortcutsEqual(candidate, floatingShortcut)) {
          return { status: "occupied", message: "该快捷键已用于桌面浮窗全局呼出，请换一组。" };
        }
        return null;
      }}
      onProbe={async (candidate) => {
        const result = await checkFloatingShortcut(candidate);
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
      onCommit={async (value) => {
        await onSave(value);
      }}
    />
  );
}
