import type { InputHTMLAttributes, FocusEvent } from "react";

type CurrencyInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "value" | "onChange" | "onBlur"> & {
  value: string | number | null | undefined;
  onChange: (value: string) => void;
  onBlur?: (event: FocusEvent<HTMLInputElement>) => void;
  decimalOnly?: boolean;
};

/** Text-based currency input that filters to digits/one decimal and formats entered values on blur. */
export default function CurrencyInput({ value, onChange, onBlur, decimalOnly = true, placeholder = "0.00", ...props }: CurrencyInputProps) {
  return (
    <input
      {...props}
      type="text"
      inputMode="decimal"
      placeholder={placeholder}
      value={value ?? ""}
      onChange={(event) => {
        const nextValue = event.target.value;
        if (!decimalOnly) {
          onChange(nextValue);
          return;
        }
        let sanitized = "";
        let hasDecimal = false;
        for (const character of nextValue) {
          if (character >= "0" && character <= "9") sanitized += character;
          else if (character === "." && !hasDecimal) { sanitized += character; hasDecimal = true; }
        }
        onChange(sanitized);
      }}
      onBlur={(event) => {
        const currentValue = event.currentTarget.value;
        if (decimalOnly) {
          if (/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(currentValue)) {
            const numericValue = Number(currentValue);
            if (Number.isFinite(numericValue)) onChange(numericValue.toFixed(2));
            else onChange("");
          } else onChange("");
        } else {
          if (!currentValue.trim()) onChange("");
          else {
            const numericValue = Number(currentValue);
            onChange(Number.isFinite(numericValue) ? numericValue.toFixed(2) : "");
          }
        }
        onBlur?.(event);
      }}
    />
  );
}
