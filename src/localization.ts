/** Provides typed local dictionaries and formats messages without changing sketch state. */
import en from './locales/en-US.json';
import zh from './locales/zh-CN.json';

export type Language = 'en-US' | 'zh-CN';
export type Messages = typeof en;
type Values = Readonly<Record<string, string | number>>;
type ErrorCode = Exclude<keyof Messages['errors'], 'unexpected'>;

export const defaultLanguage: Language = 'en-US';
export const messages: Readonly<Record<Language, Messages>> = { 'en-US': en, 'zh-CN': zh };

export type Notice = { kind: 'error'; error: unknown } | { kind: 'constrained'; error?: unknown };

/** Replaces named placeholders using the supplied display values. */
export function formatText(template: string, values: Values): string {
    return template.replace(/\{(\w+)\}/g, (_: string, key: string): string => {
        if (!Object.hasOwn(values, key)) {
            throw new Error(`Missing message value: ${key}`);
        }
        return String(values[key]);
    });
}

/** Carries independent error codes and details from the model layer to the UI. */
export class SketchError extends Error {
    readonly code: ErrorCode;
    readonly values: Values;

    /** Creates an error with an English diagnostic and localizable message values. */
    constructor(code: ErrorCode, values: Values = {}) {
        super(formatText(messages[defaultLanguage].errors[code], values));
        this.code = code;
        this.values = values;
    }
}

/** Renders a validation or solver diagnostic in the active UI language. */
export function formatNotice(notice: Notice | null, text: Messages): string {
    if (!notice) {
        return '';
    }
    if (notice.kind === 'constrained' && !('error' in notice)) {
        return text.canvas.constrained;
    }
    const error: unknown = notice.error;
    const detail: string =
        error instanceof SketchError
            ? formatText(text.errors[error.code], error.values)
            : formatText(text.errors.unexpected, { detail: String(error) });
    return notice.kind === 'constrained' ? formatText(text.canvas.constrainedError, { detail }) : detail;
}
