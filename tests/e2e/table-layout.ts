import { expect, type Locator } from '@playwright/test';

// Check the local viewport too. A page-width assertion alone misses a nested scrollbar.
export async function expectTableFits(table: Locator) {
  await expect(table).toBeVisible();
  await expect
    .poll(() =>
      table.evaluate((node) => {
        const box = node.parentElement!;
        const bounds = box.getBoundingClientRect();
        const right = Math.min(bounds.right, document.documentElement.clientWidth);
        const overflow = [
          ...node.querySelectorAll('tbody td, tbody th, tbody button, tbody a'),
        ].filter((cell) => {
          const rect = cell.getBoundingClientRect();
          return (
            rect.width > 0 &&
            (rect.left < bounds.left - 1 ||
              rect.right > right + 1 ||
              (cell.clientWidth > 0 && cell.scrollWidth > cell.clientWidth + 1))
          );
        });
        return {
          hidden: overflow
            .slice(0, 3)
            .map((cell) => cell.getAttribute('data-label') || cell.tagName),
          extra: Math.max(0, box.scrollWidth - box.clientWidth - 1),
        };
      }),
    )
    .toEqual({ hidden: [], extra: 0 });
}
