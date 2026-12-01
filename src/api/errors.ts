export type GoogleCalendarErrorKind =
	| "network"
	| "auth_expired"
	| "insufficient_scope"
	| "api"
	| "not_connected";

export class GoogleCalendarError extends Error {
	readonly kind: GoogleCalendarErrorKind;
	readonly status?: number;
	readonly retryable: boolean;

	constructor(
		message: string,
		options: {
			kind: GoogleCalendarErrorKind;
			status?: number;
			retryable?: boolean;
		}
	) {
		super(message);
		this.name = "GoogleCalendarError";
		this.kind = options.kind;
		this.status = options.status;
		this.retryable =
			options.retryable ??
			(options.kind === "network" ||
				(options.status !== undefined &&
					(options.status >= 500 || options.status === 429)));
	}
}

export function isGoogleCalendarError(err: unknown): err is GoogleCalendarError {
	return err instanceof GoogleCalendarError;
}
