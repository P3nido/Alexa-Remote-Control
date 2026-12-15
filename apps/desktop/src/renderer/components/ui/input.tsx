import { forwardRef, type InputHTMLAttributes } from "react";
import { cn } from "../../lib/cn.js";

export type InputProps = InputHTMLAttributes<HTMLInputElement>;

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input({ className, type, ...rest }, ref) {
  return <input ref={ref} type={type ?? "text"} className={cn("rr-input", className)} {...rest} />;
});
