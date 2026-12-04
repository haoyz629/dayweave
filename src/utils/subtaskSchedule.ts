import type { Subtask, Task } from "../types/dayweave";

const pad2 = (n: number) => String(n).padStart(2, "0");

export function subtaskCompletionLabel(subtask: Subtask, viewedDate?: string): string | null {
  if (!subtask.completedAt) return null;
  const d = new Date(subtask.completedAt);
  if (Number.isNaN(d.getTime())) return null;
  const date = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const time = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  if (viewedDate && viewedDate === date) return `✓ ${time}`;
  return `✓ ${date} ${time}`;
}

export function findConflictingSubtaskSchedules(orig: Task, draft: Task): Subtask[] {
  const kept = new Set(draft.subtasks.filter((s) => s.text.trim()).map((s) => s.id));
  const nextStart = draft.dateStart;
  const nextEnd = draft.dateEnd >= nextStart ? draft.dateEnd : nextStart;
  return orig.subtasks.filter((sub) => {
    const s = sub.schedule;
    if (!s) return false;
    return !kept.has(sub.id) || draft.mode !== "flex" || s.date < nextStart || s.date > nextEnd;
  });
}
