"use client";

import { useState } from "react";

const MS_PER_DAY = 24 * 60 * 60 * 1000;

type DateRangeSliderProps = {
  startName: string;
  endName: string;
  minMs: number;
  maxMs: number;
  defaultStartMs: number;
  defaultEndMs: number;
  stepMs?: number;
  labelFormat?: "date" | "weekRange";
  disabled?: boolean;
  presetWeeks?: number[];
};

const formatDate = (ms: number) =>
  new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(ms));

const formatWeekRange = (weekStartMs: number) => {
  const formatter = new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
  const weekEndMs = weekStartMs + 6 * MS_PER_DAY;
  return `${formatter.format(new Date(weekStartMs))} - ${formatter.format(new Date(weekEndMs))}`;
};

export function DateRangeSlider({
  startName,
  endName,
  minMs,
  maxMs,
  defaultStartMs,
  defaultEndMs,
  stepMs = MS_PER_DAY,
  labelFormat = "date",
  disabled = false,
  presetWeeks = [],
}: DateRangeSliderProps) {
  const formatLabel = labelFormat === "weekRange" ? formatWeekRange : formatDate;
  const [startMs, setStartMs] = useState(defaultStartMs);
  const [endMs, setEndMs] = useState(defaultEndMs);

  const range = Math.max(maxMs - minMs, 1);
  const startPercent = ((startMs - minMs) / range) * 100;
  const endPercent = ((endMs - minMs) / range) * 100;

  const handleStartChange = (nextValue: number) => {
    setStartMs(Math.min(nextValue, endMs));
  };

  const handleEndChange = (nextValue: number) => {
    setEndMs(Math.max(nextValue, startMs));
  };

  const applyLastWeeks = (weeks: number) => {
    setStartMs(Math.max(minMs, maxMs - (weeks - 1) * stepMs));
    setEndMs(maxMs);
  };

  const applyAll = () => {
    setStartMs(minMs);
    setEndMs(maxMs);
  };

  const isLastWeeksActive = (weeks: number) =>
    startMs === Math.max(minMs, maxMs - (weeks - 1) * stepMs) && endMs === maxMs;
  const isAllActive = startMs === minMs && endMs === maxMs;

  return (
    <div className="w-full max-w-md">
      {presetWeeks.length > 0 ? (
        <div className="mb-2 flex flex-wrap gap-1.5">
          {presetWeeks.map((weeks) => (
            <button
              key={weeks}
              type="button"
              disabled={disabled}
              onClick={() => applyLastWeeks(weeks)}
              className={`app-button rounded-full px-2.5 py-1 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-60 ${
                isLastWeeksActive(weeks) ? "ring-2 ring-[var(--accent)]" : ""
              }`}
            >
              Last {weeks} weeks
            </button>
          ))}
          <button
            type="button"
            disabled={disabled}
            onClick={applyAll}
            className={`app-button rounded-full px-2.5 py-1 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-60 ${
              isAllActive ? "ring-2 ring-[var(--accent)]" : ""
            }`}
          >
            All weeks
          </button>
        </div>
      ) : null}
      <div className="app-muted flex items-center justify-between text-xs font-medium">
        <span>{formatLabel(startMs)}</span>
        <span>{formatLabel(endMs)}</span>
      </div>
      <div className="relative mt-2 h-5 w-full">
        <div className="absolute top-1/2 h-1.5 w-full -translate-y-1/2 rounded-full bg-slate-400/30" />
        <div
          className="absolute top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-[var(--accent)]"
          style={{
            left: `${startPercent}%`,
            right: `${100 - endPercent}%`,
          }}
        />
        <input
          type="range"
          aria-label="Range start"
          min={minMs}
          max={maxMs}
          step={stepMs}
          value={startMs}
          disabled={disabled}
          onChange={(event) => handleStartChange(Number(event.target.value))}
          className="range-thumb-input absolute inset-0 h-5 w-full cursor-pointer appearance-none bg-transparent"
        />
        <input
          type="range"
          aria-label="Range end"
          min={minMs}
          max={maxMs}
          step={stepMs}
          value={endMs}
          disabled={disabled}
          onChange={(event) => handleEndChange(Number(event.target.value))}
          className="range-thumb-input absolute inset-0 h-5 w-full cursor-pointer appearance-none bg-transparent"
        />
      </div>
      <input type="hidden" name={startName} value={startMs} />
      <input type="hidden" name={endName} value={endMs} />
    </div>
  );
}
