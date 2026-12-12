import { createContext, useContext, useLayoutEffect, useState } from 'react';

const STORAGE_KEY = 'global360-theme';
const PREFERENCES = ['system', 'light', 'dark'];
const ThemeContext = createContext(null);

function readPreference() {
  try {
    const preference = window.localStorage.getItem(STORAGE_KEY);
    return PREFERENCES.includes(preference) ? preference : 'system';
  } catch {
    return 'system';
  }
}

export function ThemeProvider({ children }) {
  const [preference, setPreference] = useState(readPreference);

  useLayoutEffect(() => {
    const media = window.matchMedia?.('(prefers-color-scheme: dark)');
    const applyTheme = () => {
      const theme = preference === 'system' ? (media?.matches ? 'dark' : 'light') : preference;
      document.documentElement.dataset.theme = theme;
      document.documentElement.style.colorScheme = theme;
    };

    applyTheme();
    media?.addEventListener('change', applyTheme);
    try {
      window.localStorage.setItem(STORAGE_KEY, preference);
    } catch {
      // Theme selection still works for this session when browser storage is unavailable.
    }

    return () => media?.removeEventListener('change', applyTheme);
  }, [preference]);

  return <ThemeContext.Provider value={{ preference, setPreference }}>{children}</ThemeContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useTheme() {
  const context = useContext(ThemeContext);
  if (!context) throw new Error('useTheme must be used within a ThemeProvider');
  return context;
}
