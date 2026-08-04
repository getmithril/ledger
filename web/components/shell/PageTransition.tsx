"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { usePathname, useRouter } from "next/navigation";

/** How long the outgoing page is given before the router is told to move.
 *  Must cover the `page-out` duration in globals.css. */
const OUT_MS = 120;

// The transition runs on any change of ADDRESS — a different tab, a different
// chat, a different agent. Not on a change of query string: `?invite=1` opens a
// dialog on the page you are already looking at.
//
// The out phase is driven by the CLICK, not by the route change, and that is the
// whole design. There is no render in which this component can be handed the
// outgoing page: Next swaps `children` BEFORE `usePathname()` reports the new
// route, so a snapshot taken when the path changes is already the incoming tree
// — which then plays the leave animation, and the new screen appears to fade
// in, out, and in again. Deferring the navigation instead means the page on
// screen when we start fading is provably the one we mean to fade.
type NavTransition = {
  /** The address being faded out, or null. */
  leavingFrom: string | null;
  /** Fade the current page out, then navigate. For a programmatic push; a
   *  plain link click is already intercepted for you. */
  leaveTo: (href: string) => void;
  /** Declare that an address change is a REWRITE — the URL moves, the screen
   *  does not — so it draws no transition. `ChatView` binding a fresh chat to
   *  its new id is the case this exists for. */
  markRewrite: (href: string) => void;
  /** Whether `pathname` was reached that way. Consumes the mark. */
  takeRewrite: (pathname: string) => boolean;
};

const Ctx = createContext<NavTransition>({
  leavingFrom: null,
  leaveTo: () => {},
  markRewrite: () => {},
  takeRewrite: () => false,
});

export const useNav = () => useContext(Ctx);

export function NavTransitionProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [leavingFrom, setLeavingFrom] = useState<string | null>(null);
  const rewrite = useRef<string | null>(null);

  const leaveTo = useCallback(
    (href: string) => {
      setLeavingFrom(window.location.pathname);
      setTimeout(() => router.push(href), OUT_MS);
      // If the navigation never lands, the page must not stay faded out —
      // clearing is always safe (it plays the enter, which is the graceful
      // recovery) so this needs no coordination with the push above.
      setTimeout(() => setLeavingFrom(null), OUT_MS + 2000);
    },
    [router],
  );

  const markRewrite = useCallback((href: string) => {
    rewrite.current = new URL(href, window.location.href).pathname;
  }, []);

  const takeRewrite = useCallback((pathname: string) => {
    if (rewrite.current !== pathname) return false;
    rewrite.current = null;
    return true;
  }, []);

  // ONE listener rather than a handler threaded through every link. Links are
  // the app's whole navigation surface — sidebar rows, recent chats, agent
  // cards, file rows — and a per-link opt-in means the ones added later quietly
  // don't animate. Capture phase, so `preventDefault` lands before next/link's
  // own handler, which respects it.
  useEffect(() => {
    function onClick(e: MouseEvent) {
      if (e.defaultPrevented || e.button !== 0) return;
      // Leave the browser's own gestures — new tab, new window — alone.
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const anchor = (e.target as Element | null)?.closest?.("a");
      if (!(anchor instanceof HTMLAnchorElement)) return;
      // A download or a new tab isn't leaving this page at all.
      if (anchor.hasAttribute("download")) return;
      if (anchor.target && anchor.target !== "_self") return;
      if (anchor.closest("[data-no-transition]")) return;
      const url = new URL(anchor.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      if (url.pathname === window.location.pathname) return;
      e.preventDefault();
      leaveTo(url.pathname + url.search + url.hash);
    }
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [leaveTo]);

  const value = useMemo(
    () => ({ leavingFrom, leaveTo, markRewrite, takeRewrite }),
    [leavingFrom, leaveTo, markRewrite, takeRewrite],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function PageTransition({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { leavingFrom, takeRewrite } = useNav();
  const ref = useRef<HTMLDivElement>(null);

  // DERIVED, not a flag the provider flips off on arrival. Read from state and
  // the arriving page would render for one commit while the flag was still set,
  // flashing a frame of the LEAVE animation before switching to the enter.
  const leaving = leavingFrom === pathname;

  // Nothing here is keyed on the address, deliberately: remounting on every URL
  // change would tear down `ChatView` the moment it rewrites its own address to
  // the chat it just created — mid-send, losing the pending turn. So the enter
  // is replayed on the element instead of being restarted by a fresh mount.
  useEffect(() => {
    const el = ref.current;
    if (!el || leaving) return;
    if (takeRewrite(pathname)) return;
    // An intercepted click replays by itself — its class changes from
    // `page-leave` to `page-enter`, which is a new animation-name. This is for
    // the arrivals we did not originate: back, forward, a pasted address.
    for (const anim of el.getAnimations()) {
      anim.cancel();
      anim.play();
    }
  }, [pathname, leaving, takeRewrite]);

  return (
    <div
      ref={ref}
      className={leaving ? "page-leave" : "page-enter"}
      // The inset's flex column, which this component stands in for.
      style={{ flex: 1, minWidth: 0, minHeight: 0, display: "flex", flexDirection: "column" }}
    >
      {children}
    </div>
  );
}
