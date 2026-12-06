import React, {type ReactNode} from "react";
import {createRoot} from "react-dom/client";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
export type Reading = { date: string; value: number | null; period?: string; source?: string };
export type Series = { key: string; name: string; kind: "account" | "index" | "macro"; unit: string; points: Reading[]; color: string };
const dayMs = 86400000;
export const dayNumber = (date: string) => Date.parse(date + "T00:00:00Z") / dayMs;
export const dateLabel = (day: number) => new Date(day * dayMs).toISOString().slice(0, 10);

export type ReturnMode = "cumulative" | "interval";

export function comparisonReturns(series: Series[], start: string, end: string, mode: ReturnMode = "interval") {
  const values = series.map(line => new Map(line.points.filter(p => p.date >= start && p.date <= end).map(p => [p.date, p.value])));
  const base = mode === "interval"
    ? [...(values[0]?.keys() ?? [])].sort().find(date => values.every(points => (points.get(date) ?? 0) > 0))
    : undefined;
  const rows: { day: number; [key: string]: number | null }[] = [];
  if (mode === "interval" && !base) return { base, rows };
  const dates = new Set(values.flatMap(points => [...points.keys()]));
  for (const date of [...dates].sort()) {
    if (base && date < base) continue;
    const row: typeof rows[number] = { day: dayNumber(date) };
    values.forEach((points, i) => {
      const value = points.get(date) ?? null;
      row["line" + i] = base && value !== null ? (value / points.get(base)! - 1) * 100 : value;
    });
    rows.push(row);
  }
  return { base, rows };
}

const number=(value:number,digits:number)=>value.toLocaleString("zh-CN",{minimumFractionDigits:digits,maximumFractionDigits:digits}); const percent=(value:unknown)=>number(Number(value),2)+"%";
type TracePoint = { x?: number | null; y?: number | null; payload?: { day: number } };
function DailyTrace({ points = [], stroke }: { points?: readonly TracePoint[]; stroke?: string }) {
  const path: string[] = [];
  const starts = [];
  let previous: number | undefined;
  for (const {x, y, payload} of points) {
    if (x == null || y == null || !payload) { previous = undefined; continue; }
    const start = previous === undefined || payload.day - previous > 14;
    path.push((start ? "M" : "L") + x + "," + y);
    if (start) starts.push(<circle key={payload.day} cx={x} cy={y} r={2} fill={stroke}/>);
    previous = payload.day;
  }
  return <g><path d={path.join(" ")} fill="none" stroke={stroke} strokeWidth={2}/>{starts}</g>;
}

export function ComparisonPlot({ series, rows, start, end, unit, returns = false, periodLabels, children, emphasizedKey, breadth }: {
  series: Series[]; rows: {day: number; [key: string]: number | null}[]; start: string; end: string; unit: string; returns?: boolean; periodLabels?: Map<number, string>;
  children?: ReactNode; emphasizedKey?: string; breadth?: boolean;
}) {
  const first = dayNumber(start), last = dayNumber(end);
  const domain = first === last ? [first - 1, last + 1] : [first, last];
  const ticks = [...new Set(Array.from({length: 5}, (_, i) => first + Math.round((last - first) * i / 4)))];
  return <div className={"ac-plot " + (returns ? "ac-returns" : "ac-macro")}>
    <ResponsiveContainer width="100%" height="100%">
      <LineChart data={rows} accessibilityLayer={!children} margin={{top: 10, left: 0, right: 18, bottom: 2}}>
        <CartesianGrid vertical={false} stroke="var(--line)"/>
        <XAxis dataKey="day" type="number" domain={domain} ticks={ticks}
          tickFormatter={day => start.slice(0, 4) === end.slice(0, 4) ? dateLabel(day).slice(5) : dateLabel(day)}
          tick={{fontSize: 10}} minTickGap={6} axisLine={false} tickLine={false}/>
        <YAxis domain={breadth && !series.some(line => line.key.startsWith("volume_breadth_rally/")) ? [0, 100] : ["auto", "auto"]} width={72} tick={{fontSize: 11}} axisLine={false} tickLine={false}
          tickFormatter={v => returns ? number(v, 1) + "%" : Number(v).toLocaleString("zh-CN", {maximumFractionDigits: 4})}/>
        {!children && <Tooltip labelFormatter={day => periodLabels?.get(Number(day)) || dateLabel(Number(day))}
          formatter={(v, name) => [returns ? percent(v) : Number(v).toLocaleString("zh-CN", {maximumFractionDigits: 6}) + " " + unit, name]}
          wrapperStyle={{maxWidth: "92%"}} contentStyle={{fontSize: 12, whiteSpace: "normal", overflowWrap: "anywhere"}}/>}
        {series.map((line, i) => <Line key={line.key} dataKey={"line" + i} name={line.name} type="linear" stroke={line.color}
          strokeWidth={2} dot={rows.length <= 180 ? {r: 2, strokeWidth: 0, fill: line.color} : false}
          className={emphasizedKey && line.key !== emphasizedKey ? "ac-trace-dim" : undefined}
          activeDot={{r: 4}} shape={series[0].kind !== "macro" ? <DailyTrace/> : undefined} connectNulls={false} isAnimationActive={false}/>)}
        {children}
      </LineChart>
    </ResponsiveContainer>
  </div>;
}


const roots=new WeakMap<Element, ReturnType<typeof createRoot>>();
window.researchComparisonPlot=(host:Element,series:Series[],start:string,end:string,mode:ReturnMode)=>{
 const {base,rows}=comparisonReturns(series,start,end,mode);
 const root=roots.get(host) || createRoot(host); roots.set(host,root);
 root.render(rows.length ? <ComparisonPlot series={series} rows={rows} start={start} end={end} unit="%" returns/> : <p>所选序列没有可比较的共同日期。</p>);
 return {base,rows};
};
window.disposeResearchComparison=(host:Element)=>{roots.get(host)?.unmount();roots.delete(host);};
