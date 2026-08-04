"use client";

import { useEffect, useState } from "react";
import { Sun, Moon, Monitor } from "lucide-react";

type Pref = "light" | "dark" | "auto";

const STORAGE_KEY = "ledger-appearance";

function resolve(pref: Pref): "light" | "dark" {
  if (pref === "auto") {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  return pref;
}

function apply(pref: Pref) {
  document.documentElement.dataset.theme = resolve(pref);
  try {
    localStorage.setItem(STORAGE_KEY, pref);
  } catch {
    /* ignore */
  }
}

const OPTIONS: { value: Pref; label: string; icon: typeof Sun }[] = [
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
  { value: "auto", label: "Auto", icon: Monitor },
];

/**
 * Light / Dark / Auto appearance switch. Persists to localStorage under the
 * same key the no-flash init script in app/layout.tsx reads, and sets
 * data-theme on <html>, which the token blocks in globals.css key off of.
 */
export function ThemeToggle() {
  const [pref, setPref] = useState<Pref>("light");

  // Hydrate from storage on mount (the init script already applied it to the DOM).
  useEffect(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY) as Pref | null;
      if (saved === "light" || saved === "dark" || saved === "auto") setPref(saved);
    } catch {
      /* ignore */
    }
  }, []);

  // When on Auto, follow live OS changes.
  useEffect(() => {
    if (pref !== "auto") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const handler = () => apply("auto");
    mq.addEventListener("change", handler);
    return () => mq.removeEventListener("change", handler);
  }, [pref]);

  const select = (next: Pref) => {
    setPref(next);
    apply(next);
  };

  return (
    <div
      role="radiogroup"
      aria-label="Appearance"
      style={{
        display: "inline-flex",
        gap: 2,
        padding: 3,
        borderRadius: 999,
        background: "rgba(var(--ink-rgb), 0.05)",
        boxShadow: "inset 0 0 0 1px var(--line)",
      }}
    >
      {OPTIONS.map(({ value, label, icon: Icon }) => {
        const active = pref === value;
        return (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => select(value)}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 7,
              padding: "7px 14px",
              borderRadius: 999,
              border: "none",
              cursor: "pointer",
              fontSize: 13,
              fontWeight: 500,
              letterSpacing: "-0.01em",
              color: active ? "var(--ink)" : "var(--steel)",
              background: active ? "var(--surface)" : "transparent",
              boxShadow: active ? "var(--glass-edge), var(--sh-sm)" : "none",
              transition: "color .15s, background .15s",
            }}
          >
            <Icon style={{ width: 15, height: 15 }} />
            {label}
          </button>
        );
      })}
    </div>
  );
}
