import type { HTMLAttributes } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "../../lib/cn.js";

export const badgeVariants = cva("rr-badge", {
  variants: {
    tone: {
      neutral: "rr-badge-neutral",
      success: "rr-badge-success",
      warning: "rr-badge-warning",
      danger: "rr-badge-danger",
      info: "rr-badge-info",
    },
  },
  defaultVariants: { tone: "neutral" },
});

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement>, VariantProps<typeof badgeVariants> {}

export function Badge({ className, tone, ...rest }: BadgeProps) {
  return <span className={cn(badgeVariants({ tone }), className)} {...rest} />;
}
