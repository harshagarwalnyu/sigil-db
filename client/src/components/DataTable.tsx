import { useEffect, useRef, useState, type ReactNode } from "react";

interface Props {
  caption: string;
  captionHidden?: boolean; // keep the caption for screen readers only
  columns: string[];
  grow?: boolean;
  numericColumns?: readonly number[]; // zero-based column indexes
  children: ReactNode; // the <tr> rows
}

// Table with a caption and column headers; the wrapper scrolls sideways on phones
// and can take keyboard focus so it can be scrolled without a mouse.
export function DataTable({ caption, captionHidden = true, columns, numericColumns, grow = false, children }: Props) {
  const wrapper = useRef<HTMLDivElement>(null);
  const table = useRef<HTMLTableElement>(null);
  const [canScroll, setCanScroll] = useState(false);

  useEffect(() => {
    const region = wrapper.current;
    const content = table.current;
    if (!region || !content) return;
    const update = () => setCanScroll(region.scrollWidth > region.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(region);
    observer.observe(content);
    return () => observer.disconnect();
  }, []);

  return (
    <>
      {canScroll && <p className="table-scroll-hint muted small">Scroll sideways to see all columns →</p>}
      <div ref={wrapper} className={grow ? "table-wrap table-wrap-grow" : "table-wrap"} role="region" aria-label={caption} tabIndex={0}>
        <table ref={table}>
          <caption className={captionHidden ? "sr-only" : undefined}>{caption}</caption>
          <thead>
            <tr>
              {columns.map((c, index) => (
                <th key={c} scope="col" className={numericColumns?.includes(index) ? "number" : undefined}>
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>{children}</tbody>
        </table>
      </div>
    </>
  );
}
