"use client";

import { useState } from "react";
import { DAYS, fmtTime } from "@/lib/time";

export interface Point {
  day: number;
  hour: number;
  predicted: number;
  lastWeek: number;
}

const FORECAST = "#257de0";
const LAST_WEEK = "#f47230";

export function DemandChart({ points }: { points: Point[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const width = 980;
  const height = 280;
  const padLeft = 44;
  const padRight = 12;
  const padTop = 12;
  const padBottom = 34;
  const plotWidth = width - padLeft - padRight;
  const plotHeight = height - padTop - padBottom;
  const lastIndex = points.length - 1;

  let peak = 10;
  for (const point of points) {
    peak = Math.max(peak, point.predicted, point.lastWeek);
  }
  const max = Math.ceil(peak / 20) * 20;
  const x = (index: number) => padLeft + (index / Math.max(1, lastIndex)) * plotWidth;
  const y = (value: number) => padTop + (1 - value / max) * plotHeight;

  function path(key: "predicted" | "lastWeek") {
    return points.map((point, index) => {
      const command = index === 0 ? "M" : "L";
      return `${command}${x(index).toFixed(1)},${y(point[key]).toFixed(1)}`;
    }).join("");
  }

  const ticks = [0, max / 2, max];
  const dayStarts = DAYS.map((_, day) => points.findIndex((point) => point.day === day))
    .filter((index) => index >= 0);
  const hoveredPoint = hover !== null ? points[hover] : null;

  return (
    <div>
      <div className="mb-2 flex gap-4 text-xs text-ink-700">
        <span className="flex items-center gap-1.5"><span className="h-0.5 w-4 rounded" style={{ background: FORECAST }} />Forecast</span>
        <span className="flex items-center gap-1.5"><span className="h-0.5 w-4 rounded border-t-2 border-dashed" style={{ borderColor: LAST_WEEK }} />Last week</span>
      </div>
      <div className="relative">
        <svg viewBox={`0 0 ${width} ${height}`} className="w-full" role="img" aria-label="Customers per hour, forecast versus last week"
          onMouseLeave={() => setHover(null)}
          onMouseMove={(e) => {
            const box = e.currentTarget.getBoundingClientRect();
            const mouseX = ((e.clientX - box.left) / box.width) * width;
            const index = Math.round(((mouseX - padLeft) / plotWidth) * lastIndex);
            setHover(index >= 0 && index <= lastIndex ? index : null);
          }}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={padLeft} x2={width - padRight} y1={y(t)} y2={y(t)} stroke="#eef0f3" />
              <text x={padLeft - 8} y={y(t) + 4} textAnchor="end" fontSize="11" fill="#6b7280">{t}</text>
            </g>
          ))}
          {dayStarts.map((i, d) => (
            <g key={d}>
              {i > 0 && <line x1={x(i) - 3} x2={x(i) - 3} y1={padTop} y2={height - padBottom} stroke="#e5e7eb" />}
              <text x={x(i) + 2} y={height - 12} fontSize="11" fill="#6b7280">{DAYS[points[i].day]}</text>
            </g>
          ))}
          <path d={path("lastWeek")} fill="none" stroke={LAST_WEEK} strokeWidth="2" strokeDasharray="4 3" strokeLinejoin="round" />
          <path d={path("predicted")} fill="none" stroke={FORECAST} strokeWidth="2" strokeLinejoin="round" />
          {hoveredPoint && hover !== null && (
            <g>
              <line x1={x(hover)} x2={x(hover)} y1={padTop} y2={height - padBottom} stroke="#9ca3af" />
              <circle cx={x(hover)} cy={y(hoveredPoint.predicted)} r="4" fill={FORECAST} stroke="#fff" strokeWidth="2" />
              <circle cx={x(hover)} cy={y(hoveredPoint.lastWeek)} r="4" fill={LAST_WEEK} stroke="#fff" strokeWidth="2" />
            </g>
          )}
        </svg>
        {hoveredPoint && hover !== null && (
          <div className="pointer-events-none absolute top-2 rounded-lg bg-white px-3 py-2 text-xs shadow-lg ring-1 ring-ink-100"
            style={{ left: `min(calc(${(x(hover) / width) * 100}% + 12px), calc(100% - 160px))` }}>
            <p className="font-semibold text-ink-900">{DAYS[hoveredPoint.day]} {fmtTime(hoveredPoint.hour * 60)}</p>
            <p className="text-ink-700">Forecast: <span className="font-medium">{Math.round(hoveredPoint.predicted)}</span> customers</p>
            <p className="text-ink-700">Last week: <span className="font-medium">{Math.round(hoveredPoint.lastWeek)}</span></p>
          </div>
        )}
      </div>
    </div>
  );
}
