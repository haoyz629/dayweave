import { useEffect, useRef, useState } from "react";
import type { DragEvent } from "react";
import type { Subtask, SubtaskSchedule, Task } from "../types/dayweave";
import { snapMinutes } from "../utils/timelineLayout";

const MIME = "application/x-dayweave-subtask";
interface Source { taskId: string; subtaskId: string }

function readSource(data: DataTransfer | null): Source | null {
  const raw = data?.getData(MIME);
  if (!raw) return null;
  try {
    const value = JSON.parse(raw);
    return typeof value?.taskId === "string" && typeof value.subtaskId === "string" ? value : null;
  } catch { return null; }
}

export function useTimelineSubtaskDrop(parents: Task[], date: string, snapStep: number,
  schedule: (task: Task, subtask: Subtask, next: SubtaskSchedule) => void, notify: (message: string) => void) {
  const source = useRef<Source | null>(null);
  const [ghost, setGhost] = useState<{ top: number; height: number; title: string } | null>(null);
  // During dragover browsers protect the payload. Read it at dragstart for the preview,
  // then resolve the dropped IDs again against current data before committing.
  useEffect(() => {
    const start = (e: globalThis.DragEvent) => { source.current = readSource(e.dataTransfer); };
    const end = () => { source.current = null; setGhost(null); };
    document.addEventListener("dragstart", start);
    document.addEventListener("dragend", end, true);
    return () => { document.removeEventListener("dragstart", start); document.removeEventListener("dragend", end, true); };
  }, []);

  function handle(e: DragEvent<HTMLDivElement>, drop: boolean) {
    if (!e.dataTransfer.types.includes(MIME)) return;
    e.preventDefault();
    e.stopPropagation();
    const ids = drop ? readSource(e.dataTransfer) : source.current;
    const task = ids && parents.find((t) => t.id === ids.taskId && !t.deletedAt && t.mode === "flex");
    const subtask = task?.subtasks.find((s) => s.id === ids?.subtaskId);
    const outOfRange = task && (date < task.dateStart || date > (task.dateEnd || task.dateStart));
    const invalid = ids && (!task || !subtask || subtask.done || outOfRange);
    if (drop || invalid) setGhost(null);
    if (invalid) {
      e.dataTransfer.dropEffect = "none";
      if (drop) notify(outOfRange ? "子任务只能安排在母任务日期范围内" : "该子任务目前不能安排时间");
      return;
    }
    const duration = subtask?.schedule?.duration ?? 30;
    const step = snapStep;
    const y = e.clientY - e.currentTarget.getBoundingClientRect().top;
    const lastStart = Math.floor((1440 - duration) / step) * step;
    const startMin = Math.max(0, Math.min(lastStart, snapMinutes(y, step)));
    if (drop) {
      if (task && subtask) schedule(task, subtask, { date, startMin, duration });
    } else {
      e.dataTransfer.dropEffect = "move";
      setGhost({ top: startMin, height: duration, title: subtask ? `安排：${subtask.text}` : "安排子任务" });
    }
  }
  return { ghost, handlers: {
    onDragOver: (e: DragEvent<HTMLDivElement>) => handle(e, false),
    onDragLeave: (e: DragEvent<HTMLDivElement>) => {
      if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) setGhost(null);
    },
    onDrop: (e: DragEvent<HTMLDivElement>) => handle(e, true),
  } };
}
