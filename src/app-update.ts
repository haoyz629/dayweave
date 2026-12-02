import { useCallback, useEffect, useRef, useState } from "react";
import { checkAppUpdate, downloadAppUpdate, getAppUpdateInfo, installAppUpdate } from "./tauri";
import type { AppSettings, AppUpdateSource } from "./types/dayweave";

export const UPDATE_SOURCE_LABEL = { github: "GitHub", gitee: "Gitee" } as const;

type Result =
  | { phase: "checking" | "current" }
  | { phase: "available" | "downloading" | "installing"; version: string }
  | { phase: "ready"; version: string; error?: string }
  | { phase: "failed"; error: string };

export function useAppUpdate(loaded: boolean, settings: AppSettings, notify: (message: string) => void) {
  const { appUpdateSource: source, autoCheckAppUpdates: autoDownload } = settings;
  const [info, setInfo] = useState<Awaited<ReturnType<typeof getAppUpdateInfo>>>();
  const [infoFailed, setInfoFailed] = useState(false);
  const [result, setResult] = useState<{ source: AppUpdateSource; value: Result }>();
  const pending = useRef(false);
  const checkedSources = useRef(new Set<AppUpdateSource>());
  const value = result?.source === source ? result.value : undefined;
  const available = info?.sources.includes(source) === true;
  const busy = result?.value.phase === "checking" || result?.value.phase === "downloading" || result?.value.phase === "installing";

  useEffect(() => {
    void getAppUpdateInfo().then(setInfo, () => setInfoFailed(true));
  }, []);

  const downloadVersion = useCallback(async (version: string) => {
    setResult({ source, value: { phase: "downloading", version } });
    await downloadAppUpdate(source, version);
    setResult({ source, value: { phase: "ready", version } });
  }, [source]);

  const check = useCallback(async (background = false) => {
    if (!loaded || !available || pending.current || (background && checkedSources.current.has(source))) return;
    checkedSources.current.add(source);
    pending.current = true;
    setResult({ source, value: { phase: "checking" } });
    try {
      const version = await checkAppUpdate(source);
      if (version && autoDownload) {
        await downloadVersion(version);
        if (background) notify(`新版本 ${version} 已下载，可在「偏好设置 → 关于」确认安装`);
      } else {
        setResult({ source, value: version ? { phase: "available", version } : { phase: "current" } });
        if (version && background) notify(`发现新版本 ${version}，可在「偏好设置 → 关于」手动下载`);
      }
    } catch (error) {
      setResult({ source, value: { phase: "failed", error: String(error) } });
    } finally {
      pending.current = false;
    }
  }, [loaded, available, source, autoDownload, downloadVersion, notify]);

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
      setResult({ source, value: { phase: "failed", error: String(error) } });
    } finally {
      pending.current = false;
    }
  }

  async function install() {
    if (!available || value?.phase !== "ready" || pending.current) return;
    const { version } = value;
    pending.current = true;
    setResult({ source, value: { phase: "installing", version } });
    try {
      await installAppUpdate(source, version);
    } catch (error) {
      setResult({ source, value: { phase: "ready", version, error: String(error) } });
    } finally {
      pending.current = false;
    }
  }

  return { source, info, infoFailed, available, busy, value, check, download, install };
}
