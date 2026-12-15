import { useMemo, useState } from "react";
import type { RecurringOccurrence, Tag, Task } from "../types/dayweave";
import { buildFocusReview, focusDuration, type FocusGroup } from "../utils/focusStats";
import { useFocusHistory, SessionList } from "./FocusHistory";
import { tip } from "./TooltipHost";

interface ReviewProps {
  from: string;
  to: string;
  tasks: Task[];
  occurrences: RecurringOccurrence[];
  tags: Tag[];
}

export function FocusReview({ from, to, tasks, occurrences, tags }: ReviewProps) {
  const [heatmap, setHeatmap] = useState(false);
  const [byTag, setByTag] = useState(false);
  const scope = useMemo(() => ({ kind: "period", from, to } as const), [from, to]);
  const { sessions, status } = useFocusHistory(scope);
  const data = useMemo(() => sessions && buildFocusReview(sessions, from, to, tasks, occurrences, tags),
    [sessions, from, to, tasks, occurrences, tags]);
  if (!sessions || !data) return status;
  if (!sessions.length) return (
    <section className="dw-insights-viz-card dw-focus-empty">
      <h3 className="dw-insights-list-title">这段时间还没有完成的番茄</h3>
      <p>从任务或番茄浮窗开始专注，倒计时结束后就能在这里查看记录。</p>
    </section>
  );
  return <>
    <section className="dw-insights-viz-card dw-focus-review" aria-label="番茄专注统计">
      <div className="dw-insights-viz-head">
        <div className="dw-focus-summary">
          <div>专注时长<strong>{focusDuration(data.seconds)}</strong></div>
          <div>完成番茄<strong>{sessions.length} 次</strong></div>
          <div>专注天数<strong>{data.days.filter(day => day.count).length} 天</strong></div>
        </div>
        <div className="dw-tab-group" role="group" aria-label="专注图表">
          <button type="button" aria-pressed={!heatmap} onClick={() => setHeatmap(false)}
            className={`dw-tab-btn${!heatmap ? " is-active" : ""}`}>每日趋势</button>
          <button type="button" aria-pressed={heatmap} onClick={() => setHeatmap(true)}
            className={`dw-tab-btn${heatmap ? " is-active" : ""}`}>时段热力图</button>
        </div>
      </div>
      {heatmap ? <FocusSlots slots={data.slots} /> : <DailyTrend days={data.days} />}
    </section>
    <section className="dw-insights-list-card dw-focus-review" aria-label="专注时长分布">
      <div className="dw-insights-list-head">
        <div className="dw-insights-list-title-wrap">
          <h3 className="dw-insights-list-title">{byTag ? "标签分布" : "任务专注排行"}</h3>
          <span className="dw-focus-note">{byTag ? "按可查询到的任务标签归类" : "含子任务，展开查看每次专注"}</span>
        </div>
        <div className="dw-tab-group" role="group" aria-label="专注分组">
          <button type="button" className={`dw-tab-btn${!byTag ? " is-active" : ""}`}
            aria-pressed={!byTag} onClick={() => setByTag(false)}>按任务</button>
          <button type="button" className={`dw-tab-btn${byTag ? " is-active" : ""}`}
            aria-pressed={byTag} onClick={() => setByTag(true)}>按标签</button>
        </div>
      </div>
      <FocusRanking key={String(byTag)} groups={byTag ? data.tags : data.tasks} total={data.seconds} />
    </section>
  </>;
}

function DailyTrend({ days }: { days: ReturnType<typeof buildFocusReview>["days"] }) {
  const [cursor, setCursor] = useState<number>();
  const max = Math.max(...days.map(day => day.seconds));
  const ceiling = Math.max(10, Math.ceil(max / 600) * 10);
  const last = days.length - 1;
  const index = cursor ?? days.reduce((previous, day, i) => day.count ? i : previous, 0);
  const day = days[index];
  const x = (i: number) => last ? i / last : 0.5;
  const y = (i: number) => 1 - days[i].seconds / (ceiling * 60);
  const value = `${day.date}，${focusDuration(day.seconds)}，${day.count} 次`;
  const ticks = Math.min(5, last);
  return <div className="dw-focus-trend">
    <div className="dw-focus-readout">{value}</div>
    <div className="dw-focus-plot">
      {[0, 0.5, 1].map(pos => <div key={pos} className="dw-focus-gridline" style={{ top: `${pos * 100}%` }}>
        <span>{(1 - pos) * ceiling} 分</span>
      </div>)}
      <svg viewBox="0 0 1000 160" preserveAspectRatio="none" aria-hidden="true">
        <polyline points={days.map((_, i) => `${x(i) * 1000},${y(i) * 160}`).join(" ")}
          stroke="currentColor" strokeWidth="2" strokeLinejoin="round" fill="none" vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="dw-focus-marker" style={{ left: `${100 * x(index)}%` }}>
        <span style={{ top: `${100 * y(index)}%` }} />
      </div>
      {last > 0 && <input type="range" min={0} max={last} value={index} aria-label="查看每日专注时长"
        aria-valuetext={value} onChange={e => setCursor(e.currentTarget.valueAsNumber)}
        onPointerMove={e => {
          const rect = e.currentTarget.getBoundingClientRect();
          setCursor(Math.max(0, Math.min(last, Math.round((e.clientX - rect.left) / rect.width * last))));
        }} />}
      {Array.from({ length: ticks + 1 }, (_, i) => {
        const n = ticks ? Math.round(i * last / ticks) : 0;
        return <span key={n} className="dw-focus-date" style={{ left: `${100 * x(n)}%` }}>
          {days[n].date.slice(5).replace("-", "/")}
        </span>;
      })}
    </div>
  </div>;
}

function FocusSlots({ slots }: { slots: number[] }) {
  const peak = Math.max(...slots);
  const [picked, setPicked] = useState(slots.indexOf(peak));
  const label = (i: number) => `周${"一二三四五六日"[Math.floor(i / 24)]} ${i % 24}:00–${i % 24 + 1}:00，${slots[i]} 次`;
  return <div className="dw-focus-slots">
    <div className="dw-focus-readout">按开始时段统计　{label(picked)}</div>
    <div className="dw-focus-matrix">
      <span />
      {Array.from({ length: 24 }, (_, i) => <span key={i}>{i % 3 ? "" : i + "时"}</span>)}
      {slots.map((count, i) => <div className="dw-focus-hour" key={i}>
        {i % 24 === 0 && <span>周{"一二三四五六日"[i / 24]}</span>}
        <span role="img" tabIndex={count ? 0 : undefined} aria-label={label(i)}
          onPointerEnter={() => setPicked(i)} onFocus={() => setPicked(i)}
          style={{ background: count ? `color-mix(in srgb, var(--w-accent-ink) ${25 + count / peak * 75}%, var(--w-subtle))` : "var(--w-subtle)" }} />
      </div>)}
    </div>
  </div>;
}

function FocusRanking({ groups, total }: { groups: FocusGroup[]; total: number }) {
  return <div className="dw-focus-ranking">
    {groups.map(group => <RankingRow key={JSON.stringify(group.key)} group={group} total={total} />)}
  </div>;
}

function RankingRow({ group, total }: { group: FocusGroup; total: number }) {
  const [open, setOpen] = useState(false);
  const percent = total ? group.seconds / total * 100 : 0;
  return <div className="dw-focus-group">
    <button type="button" aria-expanded={open} onClick={() => setOpen(v => !v)}>
      <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d={open ? "M3 6l5 5 5-5" : "M6 3l5 5-5 5"} fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>
      <span className="dw-focus-label" {...tip(group.title)}>{group.title}</span>
      <span className="dw-focus-track"><span style={{ transform: `scaleX(${percent / 100})` }} /></span>
      <span>{percent > 0 && percent < 1 ? "<1" : Math.round(percent)}%</span>
      <span>{group.sessions.length} 次</span>
      <strong>{focusDuration(group.seconds)}</strong>
    </button>
    {open && <SessionList sessions={group.sessions} />}
  </div>;
}
