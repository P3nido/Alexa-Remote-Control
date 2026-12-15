import { forwardRef, type ButtonHTMLAttributes } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { Slot } from "@radix-ui/react-slot";
import { cn } from "../../lib/cn.js";

export const buttonVariants = cva("rr-btn", {
  variants: {
    variant: {
      default: "rr-btn-default",
      secondary: "rr-btn-secondary",
      outline: "rr-btn-outline",
      ghost: "rr-btn-ghost",
      destructive: "rr-btn-destructive",
    },
    size: {
      sm: "rr-btn-sm",
      md: "rr-btn-md",
      lg: "rr-btn-lg",
      icon: "rr-btn-icon",
    },
  },
  defaultVariants: { variant: "default", size: "md" },
});

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant, size, asChild = false, type, ...rest },
  ref,
) {
  const Comp = asChild ? Slot : "button";
  return (
    <Comp
      ref={ref}
      type={asChild ? undefined : (type ?? "button")}
      className={cn(buttonVariants({ variant, size }), className)}
      {...rest}
    />
  );
});
