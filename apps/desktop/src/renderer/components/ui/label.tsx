import { forwardRef, type LabelHTMLAttributes } from "react";
import { cn } from "../../lib/cn.js";

export const Label = forwardRef<HTMLLabelElement, LabelHTMLAttributes<HTMLLabelElement>>(function Label(
  { className, ...rest },
  ref,
) {
  return <label ref={ref} className={cn("rr-label", className)} {...rest} />;
});
