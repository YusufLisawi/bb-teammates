import { useEffect } from "react";
import type { SidebarLayout } from "./layout";

const NAV_SELECTOR = '[data-testid="plugin-nav-sidebar-items"]';
const PRIMARY_SELECTOR = '[data-testid="app-sidebar-primary-actions"]';

/**
 * Applies the icon-grid treatment to the HOST's nav rows. The rows stay
 * host-rendered (reorder, hide, context menus, split-drag all keep working);
 * app.css restyles them into tiles while `html[data-sbp-nav-grid]` is set.
 * Because the tiles hide their labels, we copy each label into a `title`
 * attribute so hovering still names the page.
 */
export function useNavGrid(layout: SidebarLayout) {
  const { navGrid, navGridColumns, primaryStyle } = layout;
  useEffect(() => {
    const root = document.documentElement;
    if (navGrid) {
      root.dataset.sbpNavGrid = "1";
      root.style.setProperty("--sbp-nav-cols", String(navGridColumns));
    } else {
      delete root.dataset.sbpNavGrid;
      root.style.removeProperty("--sbp-nav-cols");
    }
    if (primaryStyle === "default") delete root.dataset.sbpPrimary;
    else root.dataset.sbpPrimary = primaryStyle;
    if (!navGrid && primaryStyle === "default") return;

    const labelButtons = () => {
      const containers = document.querySelectorAll(
        `${NAV_SELECTOR}, ${PRIMARY_SELECTOR}`,
      );
      for (const container of Array.from(containers)) {
        for (const button of Array.from(container.querySelectorAll("button"))) {
          const text =
            button.getAttribute("aria-label") ??
            button.textContent?.trim() ??
            "";
          if (text && button.title !== text) button.title = text;
        }
      }
    };
    // The chrome style moves New thread and Search into the top row, except
    // while the search box is open. app.css keys that off this flag rather
    // than `:not(:has(input))`: with that selector Chrome restyled every svg,
    // button and span on the page after any DOM change, about 200 ms a
    // keystroke beside a long chat.
    const markSearching = () => {
      const searching =
        document.querySelector(`${PRIMARY_SELECTOR} input`) !== null;
      if (searching && root.dataset.sbpSearching !== "1")
        root.dataset.sbpSearching = "1";
      else if (!searching && root.dataset.sbpSearching !== undefined)
        delete root.dataset.sbpSearching;
    };
    const sync = () => {
      labelButtons();
      markSearching();
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      delete root.dataset.sbpNavGrid;
      delete root.dataset.sbpPrimary;
      delete root.dataset.sbpSearching;
      root.style.removeProperty("--sbp-nav-cols");
    };
  }, [navGrid, navGridColumns, primaryStyle]);
}
