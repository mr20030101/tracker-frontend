import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'

/** What can be picked in Settings → Appearance. Black, Neon and Christmas are dark themes with their own colours. */
export type Theme = 'light' | 'dark' | 'black' | 'neon' | 'christmas'
const THEMES: Theme[] = ['light', 'dark', 'black', 'neon', 'christmas']

/** A theme, or 'system' to follow the device's light/dark setting. */
export type ThemeChoice = Theme | 'system'

/**
 * What someone gets until they pick a theme in Settings. Set it back to 'system' to follow the
 * device again; index.html has the same default for the first paint, so change both together.
 */
export const DEFAULT_THEME_CHOICE: ThemeChoice = 'christmas'

/** Themes painted with their own colours on top of the dark theme (index.css, [data-palette]). */
const PALETTE_THEMES: Theme[] = ['black', 'neon', 'christmas']

/** Light or dark, whatever the theme: what charts, logos and the login owl go by. */
export type ThemeMode = 'light' | 'dark'
export const modeOf = (theme: Theme): ThemeMode => (theme === 'light' ? 'light' : 'dark')

function getSystemTheme(): Theme {
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

// The pick from Settings, 'system' included, or the default when nothing has been picked.
function getStoredChoice(): ThemeChoice {
  try {
    const stored = localStorage.getItem('theme')
    if (stored === 'system' || THEMES.includes(stored as Theme)) return stored as ThemeChoice
  } catch {
    // Storage unavailable: fall through to the default.
  }
  return DEFAULT_THEME_CHOICE
}

const resolve = (choice: ThemeChoice): Theme => (choice === 'system' ? getSystemTheme() : choice)

// data-theme is light or dark, which every dark-mode rule keys off; data-palette adds Black's,
// Neon's or Christmas's own colours on top. index.html sets both before the first paint, the same way.
function applyTheme(theme: Theme) {
  const root = document.documentElement
  root.setAttribute('data-theme', modeOf(theme))
  if (PALETTE_THEMES.includes(theme)) root.setAttribute('data-palette', theme)
  else root.removeAttribute('data-palette')
}

interface ThemeContextValue {
  theme: Theme
  mode: ThemeMode
  /** What's selected in Settings → Appearance: a theme, or 'system' while following the device. */
  choice: ThemeChoice
  /** Picks a theme in Settings → Appearance, remembered on the device. 'system' follows the device's light/dark setting. */
  chooseTheme: (choice: ThemeChoice) => void
}

const ThemeContext = createContext<ThemeContextValue | null>(null)

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [choice, setChoice] = useState<ThemeChoice>(getStoredChoice)
  const [theme, setTheme] = useState<Theme>(() => resolve(choice))

  useEffect(() => applyTheme(theme), [theme])

  // Following the system: switches along with the device (e.g. its own sunset schedule).
  useEffect(() => {
    if (choice !== 'system') return
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const listener = (e: MediaQueryListEvent) => setTheme(e.matches ? 'dark' : 'light')
    media.addEventListener('change', listener)
    return () => media.removeEventListener('change', listener)
  }, [choice])

  function chooseTheme(next: ThemeChoice) {
    setChoice(next)
    setTheme(resolve(next))
    try {
      // 'system' is stored too, so it isn't mistaken for never having picked (which gets the default).
      localStorage.setItem('theme', next)
    } catch {
      // Storage may be unavailable (private mode, blocked cookies) — theme still applies for this session.
    }
  }

  return <ThemeContext.Provider value={{ theme, mode: modeOf(theme), choice, chooseTheme }}>{children}</ThemeContext.Provider>
}

export function useTheme() {
  const ctx = useContext(ThemeContext)
  if (!ctx) {
    throw new Error('useTheme must be used within ThemeProvider')
  }
  return ctx
}
