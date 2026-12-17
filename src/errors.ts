/**
 * Typed errors. Every failure the core can report has a stable `code`, so
 * front ends map it to an exit code or a status without parsing messages.
 * Add a code only when a caller needs to tell it apart from the others.
 */

export const ERROR_CODES = ["not_found", "invalid", "conflict"] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export class AppError extends Error {
	readonly code: ErrorCode;
	readonly hint: string | undefined;

	constructor(code: ErrorCode, message: string, hint?: string) {
		super(message);
		this.name = "AppError";
		this.code = code;
		this.hint = hint;
	}
}
