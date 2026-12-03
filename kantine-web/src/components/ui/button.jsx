import React from "react";
import { cn } from "@/lib/utils";

const VARIANTS = {
  primary:   { bg: "#2563eb",                  hover: "#1d4ed8",                  color: "#fff",                      border: "none" },
  secondary: { bg: "var(--btn-sec-bg)",         hover: "var(--btn-sec-hover)",     color: "var(--btn-sec-color)",      border: "var(--btn-sec-border)" },
  danger:    { bg: "#ef4444",                  hover: "#dc2626",                  color: "#fff",                      border: "none" },
  success:   { bg: "#22c55e",                  hover: "#16a34a",                  color: "#fff",                      border: "none" },
  ghost:     { bg: "transparent",              hover: "var(--btn-ghost-hover)",   color: "var(--btn-ghost-color)",    border: "none" },
  warning:   { bg: "#f59e0b",                  hover: "#d97706",                  color: "#fff",                      border: "none" },
};

const SIZES = {
  xs: { padding: "2px 8px",   fontSize: 11, borderRadius: 5 },
  sm: { padding: "5px 10px",  fontSize: 12, borderRadius: 6 },
  md: { padding: "7px 14px",  fontSize: 13, borderRadius: 6 },
  lg: { padding: "9px 18px",  fontSize: 14, borderRadius: 7 },
};

export function Button({ variant = "primary", size = "md", children, disabled, style: extraStyle, className, ...props }) {
  const [hov, setHov] = React.useState(false);
  const v = VARIANTS[variant] ?? VARIANTS.primary;
  const s = SIZES[size] ?? SIZES.md;

  return (
    <button
      disabled={disabled}
      className={cn("inline-flex items-center justify-center gap-1.5 font-medium transition-colors whitespace-nowrap", className)}
      style={{
        background: hov && !disabled ? v.hover : v.bg,
        color: v.color,
        border: v.border,
        opacity: disabled ? 0.5 : 1,
        cursor: disabled ? "not-allowed" : "pointer",
        transform: "none",
        boxShadow: "none",
        ...s,
        ...extraStyle,
      }}
      onMouseEnter={() => setHov(true)}
      onMouseLeave={() => setHov(false)}
      {...props}
    >
      {children}
    </button>
  );
}
