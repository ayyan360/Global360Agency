import { useEffect, useRef, useState } from 'react';
import { Check, Monitor, Moon, Sun } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext.jsx';

const OPTIONS = [
  { value: 'system', label: 'System', Icon: Monitor },
  { value: 'light', label: 'Light', Icon: Sun },
  { value: 'dark', label: 'Dark', Icon: Moon },
];

export function ThemePicker() {
  const { preference, setPreference } = useTheme();
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const CurrentIcon = OPTIONS.find((option) => option.value === preference)?.Icon || Monitor;

  useEffect(() => {
    if (!open) return undefined;
    const onDoc = (event) => !ref.current?.contains(event.target) && setOpen(false);
    const onKey = (event) => event.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        aria-label={`Color theme: ${preference}`}
        aria-expanded={open}
        aria-haspopup="true"
        title={`Color theme: ${preference}`}
        onClick={() => setOpen((value) => !value)}
        className="grid size-10 place-items-center rounded-xl text-ink transition-colors hover:bg-primary-light"
      >
        <CurrentIcon className="size-5" aria-hidden="true" />
      </button>
      {open && (
        <div role="group" aria-label="Color theme options" className="card absolute right-0 z-50 mt-2 w-36 animate-fade-in p-1.5 shadow-[var(--shadow-pop)]">
          {OPTIONS.map(({ value, label, Icon }) => (
            <button
              key={value}
              type="button"
              aria-pressed={preference === value}
              onClick={() => {
                setPreference(value);
                setOpen(false);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm text-ink hover:bg-primary-light"
            >
              <Icon className="size-4 text-muted" aria-hidden="true" />
              <span className="flex-1">{label}</span>
              {preference === value && <Check className="size-4 text-primary" aria-hidden="true" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
