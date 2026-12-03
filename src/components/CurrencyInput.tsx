import type { InputHTMLAttributes, FocusEvent } from "react";

type CurrencyInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "value" | "onChange" | "onBlur"> & {
  value: string | number | null | undefined;
  onChange: (value: string) => void;
  onBlur?: (event: FocusEvent<HTMLInputElement>) => void;
};

/** Text-based decimal input that stays editable while blank and normalizes to 0.00 on blur. */
export default function CurrencyInput({ value, onChange, onBlur, ...props }: CurrencyInputProps) {
  return (
    <input
      {...props}
      type="text"
      inputMode="decimal"
      value={value ?? ""}
      onChange={(event) => onChange(event.target.value)}
      onBlur={(event) => {
        const numericValue = Number(event.currentTarget.value);
        onChange(Number.isFinite(numericValue) ? numericValue.toFixed(2) : "0.00");
        onBlur?.(event);
      }}
    />
  );
}
