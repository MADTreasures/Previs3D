import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';

/** Kleine, einheitliche Bedienelemente für alle Bereiche der Oberfläche. */

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}

export function formatNumber(value: number, precision: number): string {
  if (!Number.isFinite(value)) return '0';
  const s = value.toFixed(precision);
  // Überflüssige Nullen entfernen, aber "-0" vermeiden.
  const trimmed = precision > 0 ? s.replace(/\.?0+$/, '') : s;
  return trimmed === '-0' ? '0' : trimmed;
}

// ---------------------------------------------------------------------------
// Zahlenfeld mit Ziehen am Etikett
// ---------------------------------------------------------------------------

export interface NumberFieldProps {
  value: number;
  onChange: (value: number) => void;
  label?: ReactNode;
  title?: string;
  min?: number;
  max?: number;
  step?: number;
  precision?: number;
  unit?: string;
  disabled?: boolean;
  /** Hervorhebung, z. B. wenn der Wert animiert ist. */
  tone?: 'keyed' | 'animated' | 'pending' | null;
  className?: string;
  integer?: boolean;
  testId?: string;
}

export function NumberField(props: NumberFieldProps) {
  const { value, onChange, label, min = -Infinity, max = Infinity, step = 0.01, precision = 3, unit, disabled, tone, integer } = props;
  const [text, setText] = useState<string | null>(null);
  const drag = useRef<{ x: number; start: number; moved: boolean } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  /** Esc: Eingabe verwerfen – das anschließende Verlassen des Feldes darf sie nicht mehr übernehmen. */
  const cancelled = useRef(false);

  const clampValue = useCallback(
    (v: number) => {
      let out = Math.min(max, Math.max(min, v));
      if (integer) out = Math.round(out);
      return out;
    },
    [min, max, integer],
  );

  const commitText = () => {
    if (cancelled.current) {
      cancelled.current = false;
      setText(null);
      return;
    }
    if (text === null) return;
    const normalized = text.replace(',', '.').trim();
    // Einfache Rechenausdrücke wie "1.5+0.2" oder "3*2" zulassen.
    let parsed = Number(normalized);
    if (!Number.isFinite(parsed) && /^[-+*/().\d\s]+$/.test(normalized)) {
      try {
        parsed = Number(new Function(`"use strict"; return (${normalized});`)());
      } catch {
        parsed = NaN;
      }
    }
    setText(null);
    if (Number.isFinite(parsed)) {
      const v = clampValue(parsed);
      if (v !== value) onChange(v);
    }
  };

  const onLabelPointerDown = (e: React.PointerEvent) => {
    if (disabled || e.button !== 0) return;
    drag.current = { x: e.clientX, start: value, moved: false };
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onLabelPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    if (!d.moved && Math.abs(dx) < 3) return;
    d.moved = true;
    const factor = e.shiftKey ? 0.1 : e.ctrlKey || e.metaKey ? 10 : 1;
    const raw = d.start + dx * step * factor;
    const digits = Math.max(0, precision);
    const rounded = Number(raw.toFixed(digits));
    const v = clampValue(rounded);
    if (v !== value) onChange(v);
  };
  const onLabelPointerUp = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    try {
      (e.target as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {
      // bereits freigegeben
    }
    if (d && !d.moved) inputRef.current?.select();
  };

  return (
    <label className={cx('num', disabled && 'is-disabled', tone && `tone-${tone}`, props.className)} title={props.title}>
      {label !== undefined && (
        <span className="num-label" onPointerDown={onLabelPointerDown} onPointerMove={onLabelPointerMove} onPointerUp={onLabelPointerUp}>
          {label}
        </span>
      )}
      <input
        ref={inputRef}
        type="text"
        inputMode="decimal"
        spellCheck={false}
        disabled={disabled}
        data-testid={props.testId}
        value={text ?? formatNumber(value, precision)}
        onFocus={(e) => {
          setText(formatNumber(value, precision));
          e.target.select();
        }}
        onChange={(e) => setText(e.target.value)}
        onBlur={commitText}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            // Übernommen wird beim Verlassen des Feldes.
            (e.target as HTMLInputElement).blur();
          } else if (e.key === 'Escape') {
            cancelled.current = true;
            (e.target as HTMLInputElement).blur();
          } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            const dir = e.key === 'ArrowUp' ? 1 : -1;
            const factor = e.shiftKey ? 10 : e.altKey ? 0.1 : 1;
            const v = clampValue(Number((value + dir * step * factor).toFixed(Math.max(precision, 4))));
            setText(null);
            if (v !== value) onChange(v);
          }
          e.stopPropagation();
        }}
      />
      {unit && <span className="num-unit">{unit}</span>}
    </label>
  );
}

export interface Vec3FieldProps {
  value: readonly [number, number, number];
  onChange: (value: [number, number, number]) => void;
  step?: number;
  precision?: number;
  min?: number;
  max?: number;
  unit?: string;
  disabled?: boolean;
  tone?: NumberFieldProps['tone'];
  labels?: [string, string, string];
  /** Alle drei Werte gemeinsam ändern (z. B. gleichmäßig skalieren). */
  linked?: boolean;
  testId?: string;
}

export function Vec3Field({ value, onChange, labels = ['X', 'Y', 'Z'], linked, testId, ...rest }: Vec3FieldProps) {
  const set = (i: number, v: number) => {
    const next: [number, number, number] = [value[0], value[1], value[2]];
    if (linked && Math.abs(value[i]) > 1e-9) {
      const k = v / value[i];
      next[0] *= k;
      next[1] *= k;
      next[2] *= k;
    }
    next[i] = v;
    onChange(next);
  };
  return (
    <div className="vec3">
      {[0, 1, 2].map((i) => (
        <NumberField key={i} label={labels[i]} value={value[i]} onChange={(v) => set(i, v)} className={`axis-${i}`} testId={testId ? `${testId}-${i}` : undefined} {...rest} />
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Zeilen, Abschnitte
// ---------------------------------------------------------------------------

export function Row({ label, children, title, className }: { label?: ReactNode; children: ReactNode; title?: string; className?: string }) {
  return (
    <div className={cx('row', className)} title={title}>
      {label !== undefined && <div className="row-label">{label}</div>}
      <div className="row-body">{children}</div>
    </div>
  );
}

const sectionState = new Map<string, boolean>();

export function Section({ title, children, defaultOpen = true, id, actions }: { title: ReactNode; children: ReactNode; defaultOpen?: boolean; id?: string; actions?: ReactNode }) {
  const key = id ?? (typeof title === 'string' ? title : '');
  const [open, setOpen] = useState(() => (key && sectionState.has(key) ? sectionState.get(key)! : defaultOpen));
  const toggle = () => {
    setOpen((o) => {
      if (key) sectionState.set(key, !o);
      return !o;
    });
  };
  return (
    <section className={cx('section', open && 'is-open')}>
      <header className="section-head">
        <button type="button" className="section-toggle" onClick={toggle} aria-expanded={open}>
          {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          <span>{title}</span>
        </button>
        {actions && <div className="section-actions">{actions}</div>}
      </header>
      {open && <div className="section-body">{children}</div>}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Schaltflächen und Auswahlfelder
// ---------------------------------------------------------------------------

export interface IconButtonProps {
  icon: ReactNode;
  label: string;
  onClick?: (e: React.MouseEvent) => void;
  active?: boolean;
  disabled?: boolean;
  shortcut?: string;
  children?: ReactNode;
  className?: string;
  tip?: 'bottom' | 'top' | 'left' | 'right';
  testId?: string;
  danger?: boolean;
}

export function IconButton({ icon, label, onClick, active, disabled, shortcut, children, className, tip = 'bottom', testId, danger }: IconButtonProps) {
  return (
    <button
      type="button"
      className={cx('icon-btn', active && 'is-active', children ? 'has-text' : null, danger && 'is-danger', className)}
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      aria-pressed={active}
      data-tip={shortcut ? `${label} (${shortcut})` : label}
      data-tip-pos={tip}
      data-testid={testId}
    >
      {icon}
      {children && <span>{children}</span>}
    </button>
  );
}

export function Button({
  children,
  onClick,
  variant = 'default',
  disabled,
  title,
  icon,
  testId,
  className,
}: {
  children: ReactNode;
  onClick?: () => void;
  variant?: 'default' | 'primary' | 'ghost' | 'danger';
  disabled?: boolean;
  title?: string;
  icon?: ReactNode;
  testId?: string;
  className?: string;
}) {
  return (
    <button type="button" className={cx('btn', `btn-${variant}`, className)} onClick={onClick} disabled={disabled} title={title} data-testid={testId}>
      {icon}
      <span>{children}</span>
    </button>
  );
}

export function Select<T extends string>({
  value,
  options,
  onChange,
  disabled,
  title,
  testId,
}: {
  value: T;
  options: readonly { value: T; label: string; disabled?: boolean }[];
  onChange: (value: T) => void;
  disabled?: boolean;
  title?: string;
  testId?: string;
}) {
  return (
    <select className="select" value={value} disabled={disabled} title={title} data-testid={testId} onChange={(e) => onChange(e.target.value as T)}>
      {options.map((o) => (
        <option key={o.value} value={o.value} disabled={o.disabled}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  disabled,
  testId,
}: {
  value: T;
  options: readonly { value: T; label: ReactNode; title?: string }[];
  onChange: (value: T) => void;
  disabled?: boolean;
  testId?: string;
}) {
  return (
    <div className={cx('segmented', disabled && 'is-disabled')} role="radiogroup" data-testid={testId}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          className={cx(o.value === value && 'is-active')}
          title={o.title}
          disabled={disabled}
          data-testid={testId ? `${testId}-${o.value}` : undefined}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Toggle({ checked, onChange, label, disabled, title, testId }: { checked: boolean; onChange: (v: boolean) => void; label?: ReactNode; disabled?: boolean; title?: string; testId?: string }) {
  const id = useId();
  return (
    <label className={cx('toggle', disabled && 'is-disabled')} htmlFor={id} title={title}>
      <input id={id} type="checkbox" checked={checked} disabled={disabled} data-testid={testId} onChange={(e) => onChange(e.target.checked)} />
      <span className="toggle-track" aria-hidden />
      {label !== undefined && <span className="toggle-label">{label}</span>}
    </label>
  );
}

export function Slider({
  value,
  onChange,
  min,
  max,
  step = 0.01,
  precision = 2,
  disabled,
  unit,
  testId,
}: {
  value: number;
  onChange: (v: number) => void;
  min: number;
  max: number;
  step?: number;
  precision?: number;
  disabled?: boolean;
  unit?: string;
  testId?: string;
}) {
  return (
    <div className={cx('slider', disabled && 'is-disabled')}>
      <input type="range" min={min} max={max} step={step} value={Math.min(max, Math.max(min, value))} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))} />
      <NumberField value={value} onChange={onChange} min={min} max={max} step={step} precision={precision} disabled={disabled} unit={unit} testId={testId} />
    </div>
  );
}

export function ColorField({ value, onChange, disabled, testId }: { value: string; onChange: (v: string) => void; disabled?: boolean; testId?: string }) {
  const [text, setText] = useState<string | null>(null);
  const cancelled = useRef(false);
  const commit = () => {
    if (cancelled.current) {
      cancelled.current = false;
      setText(null);
      return;
    }
    if (text === null) return;
    let t = text.trim();
    if (!t.startsWith('#')) t = `#${t}`;
    if (/^#[0-9a-fA-F]{3}$/.test(t)) t = `#${t[1]}${t[1]}${t[2]}${t[2]}${t[3]}${t[3]}`;
    setText(null);
    if (/^#[0-9a-fA-F]{6}$/.test(t) && t.toLowerCase() !== value.toLowerCase()) onChange(t.toLowerCase());
  };
  return (
    <div className={cx('color', disabled && 'is-disabled')}>
      <input type="color" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} />
      <input
        type="text"
        spellCheck={false}
        value={text ?? value}
        disabled={disabled}
        data-testid={testId}
        onFocus={() => setText(value)}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          if (e.key === 'Escape') {
            cancelled.current = true;
            (e.target as HTMLInputElement).blur();
          }
          e.stopPropagation();
        }}
      />
    </div>
  );
}

export function TextField({
  value,
  onChange,
  placeholder,
  disabled,
  testId,
  secret,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  disabled?: boolean;
  testId?: string;
  /** Eingabe verdeckt anzeigen (Zugangsschlüssel). */
  secret?: boolean;
}) {
  const [text, setText] = useState<string | null>(null);
  const cancelled = useRef(false);
  const commit = () => {
    if (!cancelled.current && text !== null && text !== value) onChange(text);
    cancelled.current = false;
    setText(null);
  };
  return (
    <input
      className="text"
      type={secret ? 'password' : 'text'}
      autoComplete={secret ? 'off' : undefined}
      spellCheck={false}
      placeholder={placeholder}
      disabled={disabled}
      data-testid={testId}
      value={text ?? value}
      onFocus={() => setText(value)}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') {
          cancelled.current = true;
          (e.target as HTMLInputElement).blur();
        }
        e.stopPropagation();
      }}
    />
  );
}

/** Kennzeichnung für angekündigte, noch nicht verfügbare Funktionen. */
export function PendingBadge({ label = 'ausstehend' }: { label?: string }) {
  return (
    <span className="badge badge-pending" title="Diese Funktion ist geplant, aber noch nicht verfügbar.">
      {label}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Aufklappmenü
// ---------------------------------------------------------------------------

export interface MenuItem {
  label: string;
  onClick?: () => void;
  icon?: ReactNode;
  shortcut?: string;
  disabled?: boolean;
  pending?: boolean;
  separator?: boolean;
  checked?: boolean;
  testId?: string;
}

export function Menu({ trigger, items, align = 'left', testId }: { trigger: ReactNode; items: MenuItem[]; align?: 'left' | 'right'; testId?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('keydown', close, true);
    return () => {
      window.removeEventListener('pointerdown', close, true);
      window.removeEventListener('keydown', close, true);
    };
  }, [open]);
  return (
    <div className="menu" ref={ref}>
      <button type="button" className={cx('menu-trigger', open && 'is-open')} onClick={() => setOpen((o) => !o)} data-testid={testId}>
        {trigger}
        <ChevronDown size={12} />
      </button>
      {open && (
        <div className={cx('menu-list', `align-${align}`)} role="menu">
          {items.map((item, i) =>
            item.separator ? (
              <div key={i} className="menu-sep" />
            ) : (
              <button
                key={i}
                type="button"
                role="menuitem"
                className="menu-item"
                disabled={item.disabled || item.pending}
                data-testid={item.testId}
                onClick={() => {
                  setOpen(false);
                  item.onClick?.();
                }}
              >
                <span className="menu-icon">{item.checked ? '✓' : item.icon}</span>
                <span className="menu-label">{item.label}</span>
                {item.pending && <PendingBadge />}
                {item.shortcut && <kbd>{item.shortcut}</kbd>}
              </button>
            ),
          )}
        </div>
      )}
    </div>
  );
}

/** Modaler Dialog mit Titelzeile. */
export function Dialog({
  title,
  children,
  onClose,
  width = 720,
  footer,
  testId,
  bodyClass,
}: {
  title: ReactNode;
  children: ReactNode;
  onClose?: () => void;
  width?: number;
  footer?: ReactNode;
  testId?: string;
  /** Zusätzliche Klasse für den Inhaltsbereich, z. B. für ein eigenes Spaltenlayout. */
  bodyClass?: string;
}) {
  useEffect(() => {
    if (!onClose) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Esc gehört zuerst dem, was gerade offen oder in Bearbeitung ist: einem Menü oder einem Eingabefeld.
      if (document.querySelector('.dialog .menu-list')) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') && !['checkbox', 'radio', 'range', 'button', 'color'].includes((target as HTMLInputElement).type)) return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);
  return (
    <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <div className="dialog" style={{ width }} role="dialog" aria-modal data-testid={testId}>
        <header className="dialog-head">
          <h2>{title}</h2>
          {onClose && (
            <button type="button" className="dialog-close" onClick={onClose} aria-label="Schließen">
              ×
            </button>
          )}
        </header>
        <div className={cx('dialog-body', bodyClass)}>{children}</div>
        {footer && <footer className="dialog-foot">{footer}</footer>}
      </div>
    </div>
  );
}
