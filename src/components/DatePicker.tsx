"use client";

import { useEffect, useRef, useState } from "react";
import { formatDateMDY } from "@/lib/format";

type DatePickerProps = {
  value: string;
  onChange: (isoDate: string) => void;
  className?: string;
  inputClassName?: string;
  required?: boolean;
  min?: string;
  ariaLabel?: string;
  name?: string;
};

function displayDate(isoDate: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return "";
  return formatDateMDY(isoDate);
}

function parseDisplayDate(value: string) {
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
  if (!match) return "";
  const month = Number(match[1]);
  const day = Number(match[2]);
  const year = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return "";
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function formatTypedDate(raw: string) {
  const digits = raw.replace(/\D/g, "").slice(0, 8);
  if (digits.length <= 2) return digits;
  if (digits.length <= 4) return `${digits.slice(0, 2)}/${digits.slice(2)}`;
  return `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`;
}

export default function DatePicker({ value, onChange, className = "", inputClassName = "", required = false, min, ariaLabel, name }: DatePickerProps) {
  const [displayValue, setDisplayValue] = useState(() => displayDate(value));
  const nativePickerRef = useRef<HTMLInputElement>(null);

  useEffect(() => setDisplayValue(displayDate(value)), [value]);

  function updateText(raw: string) {
    if (raw.includes("/")) {
      const slashDate = raw.replace(/[^\d/]/g, "").slice(0, 10);
      setDisplayValue(slashDate);
      const parsed = parseDisplayDate(slashDate);
      if (parsed) {
        setDisplayValue(displayDate(parsed));
        onChange(parsed);
      } else if (!slashDate) {
        onChange("");
      }
      return;
    }
    const formatted = formatTypedDate(raw);
    setDisplayValue(formatted);
    if (!formatted) {
      onChange("");
      return;
    }
    const parsed = parseDisplayDate(formatted);
    if (parsed) {
      setDisplayValue(displayDate(parsed));
      onChange(parsed);
    }
  }

  function openNativePicker() {
    const input = nativePickerRef.current;
    if (!input) return;
    try {
      if (typeof input.showPicker === "function") input.showPicker();
      else input.click();
    } catch {
      input.click();
    }
  }

  return (
    <div className={`relative inline-flex min-w-40 items-center ${className}`}>
      <input
        type="text"
        name={name}
        value={displayValue}
        onChange={(event) => updateText(event.target.value)}
        placeholder="MM/DD/YYYY"
        inputMode="numeric"
        autoComplete="off"
        maxLength={10}
        required={required}
        pattern="(0[1-9]|1[0-2])/(0[1-9]|[12][0-9]|3[01])/[0-9]{4}"
        aria-label={ariaLabel ?? "Date (MM/DD/YYYY)"}
        className={`min-w-0 w-full rounded-lg border border-[#e2e8f0] bg-white px-3 py-2 pr-10 text-sm text-slate-800 placeholder:text-slate-400 ${inputClassName}`}
      />
      <input
        ref={nativePickerRef}
        type="date"
        value={value}
        min={min}
        onChange={(event) => onChange(event.target.value)}
        aria-hidden="true"
        tabIndex={-1}
        className="pointer-events-none absolute right-9 h-px w-px opacity-0"
      />
      <button
        type="button"
        onClick={openNativePicker}
        aria-label={ariaLabel ? `Open calendar for ${ariaLabel}` : "Open calendar"}
        className="absolute right-2 inline-flex h-7 w-7 items-center justify-center rounded text-slate-500 hover:bg-slate-100 hover:text-slate-800"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8">
          <rect x="3.5" y="5" width="17" height="15.5" rx="2" />
          <path d="M7.5 3.5v3M16.5 3.5v3M3.5 9h17M7.5 12.5h.01M12 12.5h.01M16.5 12.5h.01M7.5 16h.01M12 16h.01" strokeLinecap="round" />
        </svg>
      </button>
    </div>
  );
}
