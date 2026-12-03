import { useLayoutEffect, useRef, useState } from "react";
import type { Task } from "../types/dayweave";
import { SortableSubtasks } from "./SortableSubtasks";
import { tip } from "./TooltipHost";

interface AllTaskSubtasksProps {
  task: Task;
  onToggleSubtaskDone: (task: Task, subtaskId: string) => void;
  onReorderSubtasks: (task: Task, subtasks: Task["subtasks"]) => Promise<void>;
  onExpand?: (trigger: HTMLButtonElement) => void;
}

const SubtaskIcon = () => (
  <svg width="11.5" height="11.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
    <rect x="3" y="3" width="18" height="18" rx="3.5" />
    <path strokeLinecap="round" strokeLinejoin="round" d="M8 12l2.5 2.5L16 9" />
  </svg>
);

const ChevronIcon = () => (
  <svg
    className="dw-all-task-subtasks-chev"
    width="10"
    height="10"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.9"
    aria-hidden="true"
  >
    <path strokeLinecap="round" strokeLinejoin="round" d="M4.25 6.25L8 10l3.75-3.75" />
  </svg>
);

export function AllTaskSubtasks({ task, onToggleSubtaskDone, onReorderSubtasks, onExpand }: AllTaskSubtasksProps) {
  const [expanded, setExpanded] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (expanded && triggerRef.current) onExpand?.(triggerRef.current);
  }, [expanded, onExpand]);
  if (task.subtasks.length === 0) return null;

  const doneCount = task.subtasks.filter((subtask) => subtask.done).length;
  const allDone = doneCount === task.subtasks.length;
  const toggleText = expanded ? "收起子任务" : "查看子任务";

  return (
    <div
      className="dw-all-task-subtasks"
      aria-label={`${task.title} 子任务`}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <button
        ref={triggerRef}
        type="button"
        className={`dw-all-task-subtasks-toggle${allDone ? " is-complete" : ""}`}
        aria-expanded={expanded}
        aria-label={`${toggleText}（${doneCount}/${task.subtasks.length}）`}
        onClick={(event) => {
          event.stopPropagation();
          setExpanded((value) => !value);
        }}
        {...tip(toggleText, { side: "top" })}
      >
        <SubtaskIcon />
        <span className="tabular-nums">{doneCount}/{task.subtasks.length}</span>
        <ChevronIcon />
      </button>
      {expanded && (
        <SortableSubtasks className="dw-all-task-subtasks-list" subtasks={task.subtasks}
          onReorder={(subtasks) => onReorderSubtasks(task, subtasks)}>
          {(subtask) => (
            <label className="dw-all-task-subtask">
              <input
                type="checkbox"
                className="dw-checkbox"
                checked={subtask.done}
                aria-label={subtask.text}
                onChange={() => onToggleSubtaskDone(task, subtask.id)}
              />
              <span className={subtask.done ? "is-done" : undefined}>{subtask.text}</span>
            </label>
          )}
        </SortableSubtasks>
      )}
    </div>
  );
}
