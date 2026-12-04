import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

const VARIANTS = {
  primary: "bg-accent text-white hover:bg-accent-hover",
  secondary: "border border-line bg-surface text-ink-2 hover:bg-hover hover:text-ink",
  ghost: "text-ink-3 hover:bg-subtle hover:text-ink",
  danger: "bg-rose-600 text-white hover:bg-rose-700",
  "danger-outline": "border border-rose-200 bg-surface text-rose-700 hover:bg-rose-50",
} as const;

const SIZES = {
  xs: "h-7 gap-1.5 px-2.5 text-[12.5px] [&_svg]:size-3.5",
  sm: "h-8 gap-1.5 px-3 text-[13px] [&_svg]:size-4",
  md: "h-9 gap-2 px-3.5 text-[13.5px] [&_svg]:size-4",
  icon: "size-8 [&_svg]:size-[17px]",
} as const;

export type ButtonVariant = keyof typeof VARIANTS;
export type ButtonSize = keyof typeof SIZES;

export function buttonClasses(variant: ButtonVariant = "primary", size: ButtonSize = "md") {
  return cn(
    "inline-flex shrink-0 select-none items-center justify-center whitespace-nowrap rounded-lg font-medium transition-colors duration-150 disabled:pointer-events-none disabled:opacity-55 [&_svg]:shrink-0",
    VARIANTS[variant],
    SIZES[size],
  );
}

export function Button({
  variant = "primary",
  size = "md",
  className,
  type = "button",
  ...props
}: ComponentProps<"button"> & { variant?: ButtonVariant; size?: ButtonSize }) {
  return <button type={type} className={cn(buttonClasses(variant, size), className)} {...props} />;
}
