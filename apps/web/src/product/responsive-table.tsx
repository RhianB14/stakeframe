import { useLayoutEffect, useRef, type ComponentPropsWithoutRef } from 'react';
import './responsive-table.css';

// Single header row, optionally followed by full-width detail rows.
// Measure the table itself so translated headings, column preferences and amounts
// use the same breakpoint as their actual content.
export function ResponsiveTable({ children, ...props }: ComponentPropsWithoutRef<'table'>) {
  const ref = useRef<HTMLTableElement>(null);
  useLayoutEffect(() => {
    const table = ref.current;
    const box = table?.parentElement;
    const head = table?.tHead;
    if (!table || !box || !head || !table.closest('.sf-modern #product-main')) return;
    let width = -1;
    const fit = () => {
      width = box.clientWidth;
      if (!width) return;
      const headers = Array.from(head.rows[0]?.cells ?? []);
      // Reserve space for legible values before testing the natural table width.
      if (width >= headers.length * 90) {
        table.removeAttribute('data-stacked');
        if (table.scrollWidth <= width) return;
      }
      const labels = headers.map((th) => th.textContent?.trim() ?? '');
      for (const body of table.tBodies) {
        for (const row of body.rows) {
          for (const cell of row.cells) {
            const label = labels[cell.cellIndex];
            if (cell.colSpan === 1 && label !== undefined && cell.dataset.label !== label)
              cell.dataset.label = label;
          }
        }
      }
      table.toggleAttribute('data-stacked', true);
    };
    fit();
    // Switching to cards changes the observed box's height. Perform that
    // write outside the resize callback and coalesce rapid width changes.
    let frame: number | undefined;
    const resize = new ResizeObserver(() => {
      if (box.clientWidth === width || frame !== undefined) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        if (box.clientWidth !== width) fit();
      });
    });
    resize.observe(box);
    // Language changes can update text nodes without a React render.
    const language = new MutationObserver(fit);
    language.observe(head, { characterData: true, childList: true, subtree: true });
    return () => {
      resize.disconnect();
      if (frame !== undefined) cancelAnimationFrame(frame);
      language.disconnect();
    };
  }, [children]);
  return (
    <table ref={ref} data-responsive="" {...props}>
      {children}
    </table>
  );
}
