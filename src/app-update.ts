import { useCallback, useEffect, useRef, useState } from "react";
import { checkAppUpdate, downloadAppUpdate, getAppUpdateInfo, installAppUpdate } from "./tauri";
import type { AppSettings } from "./types/dayweave";

type Result =
  | { phase: "checking" | "current" }
  | { phase: "available" | "downloading" | "installing"; version: string }
  | { phase: "ready"; version: string; error?: string }
  | { phase: "failed"; error: string };

export function useAppUpdate(loaded: boolean, settings: AppSettings, notify: (message: string) => void) {
  const { autoCheckAppUpdates: autoDownload } = settings;
  const [info, setInfo] = useState<Awaited<ReturnType<typeof getAppUpdateInfo>>>();
  const [infoFailed, setInfoFailed] = useState(false);
  const [value, setValue] = useState<Result>();
  const pending = useRef(false);
  const checked = useRef(false);
  const available = info?.enabled === true;
  const busy = value?.phase === "checking" || value?.phase === "downloading" || value?.phase === "installing";

  useEffect(() => {
    void getAppUpdateInfo().then(setInfo, () => setInfoFailed(true));
  }, []);

  const downloadVersion = useCallback(async (version: string) => {
    setValue({ phase: "downloading", version });
    await downloadAppUpdate(version);
    setValue({ phase: "ready", version });
  }, []);

  const check = useCallback(async (background = false) => {
    if (!loaded || !available || pending.current || (background && checked.current)) return;
    checked.current = true;
    pending.current = true;
    setValue({ phase: "checking" });
    try {
      const version = await checkAppUpdate();
      if (version && autoDownload) {
        await downloadVersion(version);
        if (background) notify(`新版本 ${version} 已下载，可在「偏好设置 → 关于」确认安装`);
      } else {
        setValue(version ? { phase: "available", version } : { phase: "current" });
        if (version && background) notify(`发现新版本 ${version}，可在「偏好设置 → 关于」手动下载`);
      }
    } catch (error) {
      setValue({ phase: "failed", error: String(error) });
    } finally {
      pending.current = false;
    }
  }, [loaded, available, autoDownload, downloadVersion, notify]);

  useEffect(() => {
    if (!loaded || !available) return;
    const timer = window.setTimeout(() => void check(true), 4000);
    return () => window.clearTimeout(timer);
  }, [loaded, available, check]);

  async function download() {
    if (!available || value?.phase !== "available" || pending.current) return;
    const { version } = value;
    pending.current = true;
    try {
      await downloadVersion(version);
    } catch (error) {
      setValue({ phase: "failed", error: String(error) });
    } finally {
      pending.current = false;
    }
  }

  async function install() {
    if (!available || value?.phase !== "ready" || pending.current) return;
    const { version } = value;
    pending.current = true;
    setValue({ phase: "installing", version });
    try {
      await installAppUpdate(version);
    } catch (error) {
      setValue({ phase: "ready", version, error: String(error) });
    } finally {
      pending.current = false;
    }
  }

  return { info, infoFailed, available, busy, value, check, download, install };
}
