import { useCallback, useEffect, useState } from "react";

// The list's bottom padding and last row's margin: nothing to scroll for
const SLACK_PX = 12;

/**
 * Whether a scrolling list has more in it below what's showing.
 * @param {React.RefObject<HTMLElement>} listRef
 * @returns {[boolean, () => void]} that, and a function to scroll on to it
 */
export default function useMoreBelow(listRef) {
  const [moreBelow, setMoreBelow] = useState(false);

  // After every render, because rows come, go and grow with the controls
  useEffect(() => {
    const list = listRef.current;
    if (!list) {
      setMoreBelow(false);
      return;
    }
    const check = () =>
      setMoreBelow(
        list.scrollHeight - list.clientHeight - list.scrollTop > SLACK_PX,
      );
    const observer = new ResizeObserver(check);
    observer.observe(list);
    for (const row of list.children) observer.observe(row);
    list.addEventListener("scroll", check, { passive: true });
    return () => {
      observer.disconnect();
      list.removeEventListener("scroll", check);
    };
  });

  const scrollDown = useCallback(() => {
    const list = listRef.current;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    list?.scrollBy({
      top: list.clientHeight * 0.8,
      behavior: still ? "auto" : "smooth",
    });
  }, [listRef]);

  return [moreBelow, scrollDown];
}
