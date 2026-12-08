import type { Vec3 } from '../core/types';

/**
 * Eingaben der Werkzeuge lesen und prüfen.
 *
 * Der Serverprozess prüft die Argumente bereits gegen das Schema des Katalogs. Der Editor verlässt
 * sich nicht darauf: Er liest jede Angabe selbst, mit Meldungen in ganzen Sätzen, die dem Modell
 * sagen, was zu ändern ist. `null` und fehlende Angaben bedeuten überall dasselbe: nicht angegeben.
 */

/** Fehler, dessen Meldung für das Modell bzw. den Benutzer bestimmt ist. */
export class ToolError extends Error {}

export type Json = Record<string, unknown>;

export function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const given = (value: unknown): boolean => value !== undefined && value !== null;

function show(value: unknown): string {
  if (typeof value === 'string') return `„${value.length > 60 ? `${value.slice(0, 60)}…` : value}“`;
  try {
    const text = JSON.stringify(value);
    return text.length > 80 ? `${text.slice(0, 80)}…` : text;
  } catch {
    return String(value);
  }
}

export interface NumberRule {
  min?: number;
  max?: number;
  /** Untergrenze ausgeschlossen (Wert muss größer sein). */
  above?: number;
  integer?: boolean;
}

/** Liest die Angaben eines Objekts; `path` benennt die Stelle in Fehlermeldungen. */
export class Reader {
  constructor(
    readonly data: Json,
    readonly path = '',
  ) {}

  private at(key: string): string {
    return this.path === '' ? key : `${this.path}.${key}`;
  }

  has(key: string): boolean {
    return given(this.data[key]);
  }

  /** Angegebene Schlüssel (ohne null). */
  keys(): string[] {
    return Object.keys(this.data).filter((key) => given(this.data[key]));
  }

  /** Weist unbekannte Angaben zurück – Tippfehler sollen nicht stillschweigend verpuffen. */
  only(allowed: readonly string[]): void {
    const unknown = this.keys().filter((key) => !allowed.includes(key));
    if (unknown.length === 0) return;
    const list = unknown.map((key) => `„${this.at(key)}“`).join(', ');
    throw new ToolError(`Unbekannte Angabe ${list}. Möglich ${this.path === '' ? 'sind' : `in „${this.path}“ sind`}: ${allowed.join(', ')}.`);
  }

  string(key: string, options: { max?: number; allowEmpty?: boolean } = {}): string | undefined {
    const value = this.data[key];
    if (!given(value)) return undefined;
    if (typeof value !== 'string') throw new ToolError(`„${this.at(key)}“ muss ein Text sein, nicht ${show(value)}.`);
    const text = value.trim();
    if (text === '' && !options.allowEmpty) throw new ToolError(`„${this.at(key)}“ darf nicht leer sein.`);
    const max = options.max ?? 200;
    if (text.length > max) throw new ToolError(`„${this.at(key)}“ ist zu lang (höchstens ${max} Zeichen).`);
    return text;
  }

  requireString(key: string, options: { max?: number } = {}): string {
    const value = this.string(key, options);
    if (value === undefined) throw new ToolError(`„${this.at(key)}“ fehlt.`);
    return value;
  }

  number(key: string, rule: NumberRule = {}): number | undefined {
    const value = this.data[key];
    if (!given(value)) return undefined;
    return checkNumber(value, this.at(key), rule);
  }

  requireNumber(key: string, rule: NumberRule = {}): number {
    const value = this.number(key, rule);
    if (value === undefined) throw new ToolError(`„${this.at(key)}“ fehlt.`);
    return value;
  }

  boolean(key: string): boolean | undefined {
    const value = this.data[key];
    if (!given(value)) return undefined;
    if (typeof value !== 'boolean') throw new ToolError(`„${this.at(key)}“ muss true oder false sein, nicht ${show(value)}.`);
    return value;
  }

  enum<T extends string>(key: string, values: readonly T[]): T | undefined {
    const value = this.data[key];
    if (!given(value)) return undefined;
    if (typeof value !== 'string' || !values.includes(value as T)) {
      throw new ToolError(`„${this.at(key)}“ muss einer dieser Werte sein: ${values.join(', ')} – nicht ${show(value)}.`);
    }
    return value as T;
  }

  vec3(key: string, rule: NumberRule = {}): Vec3 | undefined {
    const value = this.data[key];
    if (!given(value)) return undefined;
    return checkVec3(value, this.at(key), rule);
  }

  requireVec3(key: string, rule: NumberRule = {}): Vec3 {
    const value = this.vec3(key, rule);
    if (value === undefined) throw new ToolError(`„${this.at(key)}“ fehlt.`);
    return value;
  }

  /** Hexfarbe wie #c8a27a (auch die Kurzform #abc); geliefert wird immer die lange Form in Kleinbuchstaben. */
  color(key: string): string | undefined {
    const value = this.data[key];
    if (!given(value)) return undefined;
    if (typeof value === 'string') {
      const text = value.trim().toLowerCase();
      if (/^#[0-9a-f]{6}$/.test(text)) return text;
      if (/^#[0-9a-f]{3}$/.test(text)) return `#${text[1]}${text[1]}${text[2]}${text[2]}${text[3]}${text[3]}`;
    }
    throw new ToolError(`„${this.at(key)}“ muss eine Hexfarbe wie #c8a27a sein, nicht ${show(value)}.`);
  }

  /** Liste beliebiger Werte. */
  list(key: string, options: { min?: number; max?: number } = {}): unknown[] | undefined {
    const value = this.data[key];
    if (!given(value)) return undefined;
    if (!Array.isArray(value)) throw new ToolError(`„${this.at(key)}“ muss eine Liste sein, nicht ${show(value)}.`);
    if (options.min !== undefined && value.length < options.min) throw new ToolError(`„${this.at(key)}“ braucht mindestens ${options.min} ${options.min === 1 ? 'Eintrag' : 'Einträge'}.`);
    if (options.max !== undefined && value.length > options.max) throw new ToolError(`„${this.at(key)}“ darf höchstens ${options.max} Einträge haben (angegeben: ${value.length}).`);
    return value;
  }

  strings(key: string, options: { min?: number; max?: number } = {}): string[] | undefined {
    const list = this.list(key, options);
    if (!list) return undefined;
    return list.map((value, index) => {
      if (typeof value !== 'string' || value.trim() === '') throw new ToolError(`„${this.at(key)}[${index}]“ muss ein nicht leerer Text sein, nicht ${show(value)}.`);
      return value.trim();
    });
  }

  enums<T extends string>(key: string, values: readonly T[], options: { min?: number; max?: number } = {}): T[] | undefined {
    const list = this.list(key, options);
    if (!list) return undefined;
    const out: T[] = [];
    list.forEach((value, index) => {
      if (typeof value !== 'string' || !values.includes(value as T)) {
        throw new ToolError(`„${this.at(key)}[${index}]“ muss einer dieser Werte sein: ${values.join(', ')} – nicht ${show(value)}.`);
      }
      if (!out.includes(value as T)) out.push(value as T);
    });
    return out;
  }

  numbers(key: string, rule: NumberRule = {}, options: { min?: number; max?: number; length?: number } = {}): number[] | undefined {
    const list = this.list(key, options);
    if (!list) return undefined;
    if (options.length !== undefined && list.length !== options.length) throw new ToolError(`„${this.at(key)}“ muss genau ${options.length} Zahlen enthalten (angegeben: ${list.length}).`);
    return list.map((value, index) => checkNumber(value, `${this.at(key)}[${index}]`, rule));
  }

  object(key: string): Reader | undefined {
    const value = this.data[key];
    if (!given(value)) return undefined;
    if (!isRecord(value)) throw new ToolError(`„${this.at(key)}“ muss ein Objekt mit benannten Angaben sein, nicht ${show(value)}.`);
    return new Reader(value, this.at(key));
  }

  objects(key: string, options: { min?: number; max?: number } = {}): Reader[] | undefined {
    const list = this.list(key, options);
    if (!list) return undefined;
    return list.map((value, index) => {
      if (!isRecord(value)) throw new ToolError(`„${this.at(key)}[${index}]“ muss ein Objekt mit benannten Angaben sein, nicht ${show(value)}.`);
      return new Reader(value, `${this.at(key)}[${index}]`);
    });
  }

  requireObjects(key: string, options: { min?: number; max?: number } = {}): Reader[] {
    const value = this.objects(key, options);
    if (value === undefined) throw new ToolError(`„${this.at(key)}“ fehlt.`);
    return value;
  }

  /** Rohwert einer Angabe (für Angaben mit mehreren zulässigen Formen). */
  raw(key: string): unknown {
    const value = this.data[key];
    return given(value) ? value : undefined;
  }

  /** Bezeichnung einer Angabe für eigene Meldungen. */
  label(key: string): string {
    return this.at(key);
  }
}

export function checkNumber(value: unknown, label: string, rule: NumberRule = {}): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new ToolError(`„${label}“ muss eine Zahl sein, nicht ${show(value)}.`);
  if (rule.integer && !Number.isInteger(value)) throw new ToolError(`„${label}“ muss eine ganze Zahl sein, nicht ${value}.`);
  if (rule.above !== undefined && !(value > rule.above)) throw new ToolError(`„${label}“ muss größer als ${rule.above} sein (angegeben: ${value}).`);
  if (rule.min !== undefined && value < rule.min) throw new ToolError(`„${label}“ muss mindestens ${rule.min} sein (angegeben: ${value}).`);
  if (rule.max !== undefined && value > rule.max) throw new ToolError(`„${label}“ darf höchstens ${rule.max} sein (angegeben: ${value}).`);
  return value;
}

export function checkVec3(value: unknown, label: string, rule: NumberRule = {}): Vec3 {
  if (!Array.isArray(value) || value.length !== 3) throw new ToolError(`„${label}“ muss eine Liste aus drei Zahlen [x, y, z] sein, nicht ${show(value)}.`);
  return [checkNumber(value[0], `${label}[0]`, rule), checkNumber(value[1], `${label}[1]`, rule), checkNumber(value[2], `${label}[2]`, rule)];
}

/** Zahl auf einen Bereich begrenzen. */
export const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

/** Rundet für die Ausgabe: kurze Zahlen statt 15 Nachkommastellen. */
export function round(value: number, digits = 3): number {
  const f = 10 ** digits;
  const r = Math.round(value * f) / f;
  return Object.is(r, -0) ? 0 : r;
}

export function roundVec3(v: readonly number[], digits = 3): Vec3 {
  return [round(v[0], digits), round(v[1], digits), round(v[2], digits)];
}
