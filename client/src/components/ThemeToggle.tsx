import { useState } from "react";

// Theme choice: "system" follows prefers-color-scheme; light/dark set data-theme on <html>.
export type ThemeChoice = "system" | "light" | "dark";
const KEY = "sigil-theme";
const order: ThemeChoice[] = ["system", "light", "dark"];

export function loadTheme(): ThemeChoice {
  try {
    const saved = localStorage.getItem(KEY);
    return saved === "light" || saved === "dark" ? saved : "system";
  } catch {
    return "system"; // storage blocked (private mode, etc.)
  }
}

export function applyTheme(choice: ThemeChoice) {
  const root = document.documentElement;
  if (choice === "system") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", choice);
}

function saveTheme(choice: ThemeChoice) {
  try {
    if (choice === "system") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, choice);
  } catch {
    // not saved, but still applied for this visit
  }
}

const label: Record<ThemeChoice, string> = { system: "System", light: "Light", dark: "Dark" };

export function ThemeToggle() {
  const [choice, setChoice] = useState<ThemeChoice>(loadTheme);

  function cycle() {
    const next = order[(order.indexOf(choice) + 1) % order.length];
    setChoice(next);
    applyTheme(next);
    saveTheme(next);
  }

  return (
    <button
      type="button"
      className="btn-link theme-toggle"
      onClick={cycle}
      aria-label={`Theme: ${label[choice]}. Change theme`}
    >
      Theme: {label[choice]}
    </button>
  );
}
