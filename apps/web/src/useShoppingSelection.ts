/**
 * The set of recipes ticked for the shopping list (issue #14).
 *
 * A separate file from `ShoppingList.tsx` because a file that exports components should
 * export only components (React's fast refresh), and this is a hook.
 */
import { useState } from "react";

/** The selected item IDs and the actions on them. */
export interface ShoppingSelection {
  selected: ReadonlySet<string>;
  toggle: (itemId: string) => void;
  clear: () => void;
}

/**
 * Keep the set of selected item IDs.
 *
 * The state lives in the list (not in the cards) so the selection survives paging:
 * the user can pick a recipe on page 1 and another on page 2. A new `Set` is created on
 * every change, because React only re-renders when the state value is a different object.
 */
export function useShoppingSelection(): ShoppingSelection {
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  return {
    selected,
    toggle: (itemId) =>
      setSelected((current) => {
        const next = new Set(current);
        if (!next.delete(itemId)) next.add(itemId);
        return next;
      }),
    clear: () => setSelected(new Set()),
  };
}
