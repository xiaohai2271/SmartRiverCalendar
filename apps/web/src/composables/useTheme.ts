import { ref, computed } from 'vue'

type Theme = 'light' | 'dark' | 'system'

const STORAGE_KEY = 'river-calendar-theme'

const theme = ref<Theme>(loadStoredTheme())

function loadStoredTheme(): Theme {
  const stored = localStorage.getItem(STORAGE_KEY)
  if (stored === 'light' || stored === 'dark' || stored === 'system') return stored
  return 'system'
}

function getEffectiveTheme(): 'light' | 'dark' {
  if (theme.value === 'system') {
    return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  }
  return theme.value
}

function applyTheme(): void {
  const effective = getEffectiveTheme()
  document.documentElement.setAttribute('data-theme', effective)
}

applyTheme()

if (typeof window.matchMedia === 'function') {
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (theme.value === 'system') applyTheme()
  })
}

export function useTheme() {
  const isDark = computed(() => getEffectiveTheme() === 'dark')

  function setTheme(t: Theme): void {
    theme.value = t
    localStorage.setItem(STORAGE_KEY, t)
    applyTheme()
  }

  function toggleTheme(): void {
    const effective = getEffectiveTheme()
    setTheme(effective === 'dark' ? 'light' : 'dark')
  }

  return { theme, isDark, setTheme, toggleTheme }
}
