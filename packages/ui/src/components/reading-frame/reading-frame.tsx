import { useRender } from "@base-ui/react/use-render";
import { cn } from "@/lib/cn";

// The frame of reading content (docs/design/guidelines.md §2.4): settings, forms, detail pages and
// empty states stop at size.reading (1000 px, max-w-reading). A wider window leaves the space on the
// right, so the frame starts at the page's start edge and is never centred. Its children are blocks
// spaced by space.stack.xl, the space between settings groups. Tables, logs, editors, maps and
// diagrams use the full width: do not put them in a ReadingFrame. On Base UI's useRender.

/** Classes per variant prop. The manifest's `variants` lists the same keys; a test compares them. */
export const readingFrameVariants = {} as const;

const base = "flex w-full max-w-reading min-w-0 flex-col gap-stack-xl";

export interface ReadingFrameProps extends Omit<useRender.ComponentProps<"div">, "className"> {
  /** Extra classes, merged after the component's own so they win. */
  className?: string;
}

/** A column that stops at the reading width. `render` swaps the element (a `<main>`, a `<form>`), the ref reaches it. */
export function ReadingFrame({ className, render, ...props }: ReadingFrameProps) {
  return useRender({ defaultTagName: "div", render, props: { "data-slot": "reading-frame", ...props, className: cn(base, className) } });
}
