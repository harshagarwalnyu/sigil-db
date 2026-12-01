import type { ReactNode } from "react";

interface Props {
  caption: string;
  captionHidden?: boolean; // keep the caption for screen readers only
  columns: string[];
  numericColumns?: readonly number[]; // zero-based column indexes
  children: ReactNode; // the <tr> rows
}

// Table with a caption and column headers; the wrapper scrolls sideways on phones
// and can take keyboard focus so it can be scrolled without a mouse.
export function DataTable({ caption, captionHidden = true, columns, numericColumns, children }: Props) {
  return (
    <div className="table-wrap" role="region" aria-label={caption} tabIndex={0}>
      <table>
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
  );
}
