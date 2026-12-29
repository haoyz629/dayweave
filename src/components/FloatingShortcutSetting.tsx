import { checkFloatingShortcut, setFloatingShortcut } from "../tauri";
import { DEFAULT_FLOATING_STATE, type FloatingState } from "../types/dayweave";
import { isReservedShortcutChord, localShortcutForPlatform, SHORTCUT_MODIFIER_ORDER, shortcutsEqual } from "../utils/newTaskShortcut";
import { formatShortcutDisplay, isMacOS } from "../utils/platform";
import { ShortcutSettingRow } from "./ShortcutSettingRow";

const SHORTCUT_LABEL = "全局呼出与快录快捷键";
const DEFAULT_SHORTCUT = DEFAULT_FLOATING_STATE.shortcut;

export function FloatingShortcutSetting({
  shortcut,
  newTaskShortcut = "",
  onChange,
  onNotify,
}: {
  shortcut: string;
  newTaskShortcut?: string;
  onChange: (next: FloatingState) => void;
  onNotify: (message: string, isError?: boolean) => void;
}) {
  const mac = isMacOS();
  const displayDefault = formatShortcutDisplay(DEFAULT_SHORTCUT, mac);

  return (
    <ShortcutSettingRow
      title={SHORTCUT_LABEL}
      subtitle="计时中或停留在专注页时，直接打开专注面板。其他视图唤出快录。再按一次收回或隐藏浮窗。"
      shortcut={shortcut}
      defaultShortcut={DEFAULT_SHORTCUT}
      allowedModifiers={SHORTCUT_MODIFIER_ORDER}
      invalidMessage="请按至少一个修饰键和一个受支持的主键。"
      availableMessage={mac ? "当前可注册" : "Windows 当前可注册"}
      pickNeedKeyText="请选择一个主键即可免触发检测占用状态。"
      pickNeedModText={
        mac ? "请至少点选一个修饰键（⌃ / ⌥ / ⇧ / ⌘）。" : "请至少点选一个修饰键（Ctrl / Alt / Shift / Win）。"
      }
      recorderAriaLabel="录入快捷键"
      triggerAriaLabelEnabled={(cur) => `${SHORTCUT_LABEL}：${formatShortcutDisplay(cur, mac)}，点击修改`}
      triggerAriaLabelDisabled={`${SHORTCUT_LABEL}：已关闭，点击录入`}
      triggerTipEditing="收起快捷键录入"
      triggerTipEnabled="点击录入新的自定义快捷键"
      triggerTipDisabled="点击直接录入新的全局快捷键"
      switchAriaLabel="启用全局呼出与快录快捷键"
      switchTipEnabled="关闭全局快捷键"
      switchTipDisabled={(fallback) => `启用全局快捷键（${formatShortcutDisplay(fallback, mac)}）`}
      resetTip={`恢复为默认快捷键 ${displayDefault}`}
      onPrecheck={(candidate) => {
        if (isReservedShortcutChord(candidate, mac)) {
          return { status: "reserved", message: "该组合键已用于编辑、保存或窗口操作，请换一组。" };
        }
        if (shortcutsEqual(candidate, localShortcutForPlatform(newTaskShortcut, mac))) {
          return { status: "occupied", message: "该快捷键已用于主窗口新建任务，请换一组。" };
        }
        return null;
      }}
      onProbe={async (candidate) => {
        const result = await checkFloatingShortcut(candidate);
        return { status: result };
      }}
      onCommit={async (value, fromEditor) => {
        if (value && shortcutsEqual(value, localShortcutForPlatform(newTaskShortcut, mac))) {
          const message = "该快捷键已用于主窗口新建任务，请换一组。";
          if (!fromEditor) onNotify(message, true);
          throw new Error(message);
        }
        try {
          const next = await setFloatingShortcut(value);
          onChange(next);
          onNotify(
            next.shortcut
              ? `全局快录快捷键已设为 ${formatShortcutDisplay(next.shortcut, mac)}`
              : "已关闭全局快录快捷键",
          );
        } catch (err) {
          if (!fromEditor) onNotify(String(err), true);
          throw err;
        }
      }}
    />
  );
}
