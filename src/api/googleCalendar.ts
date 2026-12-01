import { requestUrl } from "obsidian";
import { refreshAccessToken } from "../auth/oauth";
import {
	CalendarEvent,
	CalendarInfo,
	CreateEventInput,
	EventAttendee,
} from "../types";
import { GoogleCalendarError } from "./errors";

const CALENDAR_API_BASE = "https://www.googleapis.com/calendar/v3";
const TOKEN_EXPIRY_BUFFER_MS = 60_000;

interface GoogleCalendarListResponse {
	items?: Array<{
		id: string;
		summary?: string;
		backgroundColor?: string;
		primary?: boolean;
		accessRole?: string;
	}>;
	nextPageToken?: string;
}

interface GoogleEventDateTime {
	date?: string;
	dateTime?: string;
	timeZone?: string;
}

interface GoogleEventItem {
	id: string;
	summary?: string;
	description?: string;
	location?: string;
	htmlLink?: string;
	hangoutLink?: string;
	status?: string;
	recurringEventId?: string;
	start?: GoogleEventDateTime;
	end?: GoogleEventDateTime;
	attendees?: EventAttendee[];
}

interface GoogleEventsResponse {
	items?: GoogleEventItem[];
	nextPageToken?: string;
}

interface GoogleApiErrorBody {
	error?: {
		code?: number;
		message?: string;
		status?: string;
		errors?: Array<{
			reason?: string;
			message?: string;
		}>;
	};
}

export interface TokenProvider {
	getCredentials(): {
		clientId: string;
		clientSecret: string;
		accessToken: string;
		refreshToken: string;
		tokenExpiry: number;
		grantedScope: string;
	};
	updateTokens(
		accessToken: string,
		refreshToken: string,
		tokenExpiry: number,
		grantedScope?: string
	): Promise<void>;
}

/**
 * Parses a YYYY-MM-DD all-day date string into a local Date at midnight.
 */
function parseLocalDate(dateStr: string): Date {
	const [year, month, day] = dateStr.split("-").map(Number);
	return new Date(year, month - 1, day, 0, 0, 0, 0);
}

/**
 * Adds a whole number of local calendar days to a YYYY-MM-DD string without UTC drift.
 */
function addDaysToDateString(dateStr: string, days: number): string {
	const [year, month, day] = dateStr.split("-").map(Number);
	const date = new Date(year, month - 1, day + days);
	const y = date.getFullYear();
	const m = String(date.getMonth() + 1).padStart(2, "0");
	const d = String(date.getDate()).padStart(2, "0");
	return `${y}-${m}-${d}`;
}

function parseLocalDateTime(dateStr: string, timeStr: string): Date {
	const [year, month, day] = dateStr.split("-").map(Number);
	const [hour, minute] = timeStr.split(":").map(Number);
	return new Date(year, month - 1, day, hour || 0, minute || 0, 0, 0);
}

function parseGoogleEvent(
	item: GoogleEventItem,
	calendar: CalendarInfo
): CalendarEvent | null {
	if (!item.start || !item.end) {
		return null;
	}

	const isAllDay = Boolean(item.start.date && !item.start.dateTime);
	const start = isAllDay
		? parseLocalDate(item.start.date!)
		: new Date(item.start.dateTime!);
	const end = isAllDay
		? parseLocalDate(item.end.date!)
		: new Date(item.end.dateTime!);

	const canWrite =
		!calendar.accessRole ||
		calendar.accessRole === "owner" ||
		calendar.accessRole === "writer";

	return {
		id: item.id,
		calendarId: calendar.id,
		calendarName: calendar.summary,
		calendarColor: calendar.backgroundColor ?? "#4285f4",
		summary: item.summary || "(No title)",
		description: item.description,
		location: item.location,
		htmlLink: item.htmlLink,
		hangoutLink: item.hangoutLink,
		start,
		end,
		isAllDay,
		status: item.status,
		attendees: item.attendees,
		canWrite,
		recurringEventId: item.recurringEventId,
	};
}

export class GoogleCalendarClient {
	private tokenProvider: TokenProvider;
	private refreshPromise: Promise<string> | null = null;
	private lastCalendars: CalendarInfo[] = [];

	constructor(tokenProvider: TokenProvider) {
		this.tokenProvider = tokenProvider;
	}

	getCachedCalendars(): CalendarInfo[] {
		return [...this.lastCalendars];
	}

	async forceRefreshAccessToken(): Promise<string> {
		return this.getValidAccessToken(true);
	}

	private async getValidAccessToken(forceRefresh = false): Promise<string> {
		const creds = this.tokenProvider.getCredentials();
		if (!creds.refreshToken && !creds.accessToken) {
			throw new GoogleCalendarError("Not connected to Google Calendar.", {
				kind: "not_connected",
				retryable: false,
			});
		}

		const isExpired = Date.now() >= creds.tokenExpiry - TOKEN_EXPIRY_BUFFER_MS;
		if (!forceRefresh && !isExpired && creds.accessToken) {
			return creds.accessToken;
		}

		if (!creds.refreshToken) {
			throw new GoogleCalendarError(
				"Session expired. Please reconnect in plugin settings.",
				{ kind: "auth_expired", retryable: false }
			);
		}

		if (!this.refreshPromise) {
			this.refreshPromise = (async () => {
				const refreshed = await refreshAccessToken({
					clientId: creds.clientId,
					clientSecret: creds.clientSecret,
					refreshToken: creds.refreshToken,
				});

				await this.tokenProvider.updateTokens(
					refreshed.accessToken,
					refreshed.refreshToken,
					refreshed.tokenExpiry,
					refreshed.scope
				);

				return refreshed.accessToken;
			})().finally(() => {
				this.refreshPromise = null;
			});
		}

		return this.refreshPromise;
	}

	private async requestJson<T>(
		url: string,
		options: { method?: "GET" | "POST" | "DELETE"; body?: unknown } = {},
		hasRetriedAuth = false
	): Promise<T> {
		const accessToken = await this.getValidAccessToken();
		const method = options.method ?? "GET";
		const headers: Record<string, string> = {
			Authorization: `Bearer ${accessToken}`,
		};
		let bodyStr: string | undefined;
		if (options.body !== undefined) {
			headers["Content-Type"] = "application/json";
			bodyStr = JSON.stringify(options.body);
		}

		let response;
		try {
			response = await requestUrl({
				url,
				method,
				headers,
				body: bodyStr,
				throw: false,
			});
		} catch {
			throw new GoogleCalendarError(
				"Network error while contacting Google Calendar. Check your internet connection.",
				{ kind: "network", retryable: true }
			);
		}

		if (response.status === 204) {
			return undefined as T;
		}

		let data: unknown = {};
		try {
			data = response.json ?? {};
		} catch {
			data = {};
		}

		if (response.status === 401) {
			if (!hasRetriedAuth) {
				await this.getValidAccessToken(true);
				return this.requestJson<T>(url, options, true);
			}
			throw new GoogleCalendarError(
				"Google Calendar authorization expired. Please reconnect your account.",
				{ kind: "auth_expired", status: 401, retryable: false }
			);
		}

		if (response.status >= 400) {
			const errBody = data as GoogleApiErrorBody;
			const apiMessage =
				errBody?.error?.message ||
				`Google Calendar API request failed (HTTP ${response.status}).`;
			const reasons =
				errBody?.error?.errors?.map((e) => e.reason).filter(Boolean) ?? [];
			const lowerMsg = apiMessage.toLowerCase();

			if (
				response.status === 403 &&
				(reasons.includes("insufficientPermissions") ||
					lowerMsg.includes("insufficient authentication scopes") ||
					lowerMsg.includes("insufficient permission"))
			) {
				throw new GoogleCalendarError(
					"Your Google session only has read-only access. Reconnect your account to create or delete events.",
					{ kind: "insufficient_scope", status: 403, retryable: false }
				);
			}

			throw new GoogleCalendarError(apiMessage, {
				kind: "api",
				status: response.status,
				retryable: response.status >= 500 || response.status === 429,
			});
		}

		return data as T;
	}

	async listCalendars(): Promise<CalendarInfo[]> {
		const calendars: CalendarInfo[] = [];
		let pageToken: string | undefined;

		do {
			const url = new URL(`${CALENDAR_API_BASE}/users/me/calendarList`);
			if (pageToken) {
				url.searchParams.set("pageToken", pageToken);
			}

			const data = await this.requestJson<GoogleCalendarListResponse>(
				url.toString()
			);
			for (const item of data.items ?? []) {
				calendars.push({
					id: item.id,
					summary: item.summary || item.id,
					backgroundColor: item.backgroundColor,
					primary: item.primary,
					accessRole: item.accessRole,
				});
			}
			pageToken = data.nextPageToken;
		} while (pageToken);

		const sorted = calendars.sort((a, b) => {
			if (a.primary && !b.primary) return -1;
			if (!a.primary && b.primary) return 1;
			return a.summary.localeCompare(b.summary);
		});
		this.lastCalendars = sorted;
		return sorted;
	}

	async fetchEventsForCalendar(params: {
		calendar: CalendarInfo;
		timeMin: Date;
		timeMax: Date;
		showDeclined: boolean;
	}): Promise<CalendarEvent[]> {
		const events: CalendarEvent[] = [];
		let pageToken: string | undefined;

		do {
			const encodedId = encodeURIComponent(params.calendar.id);
			const url = new URL(`${CALENDAR_API_BASE}/calendars/${encodedId}/events`);
			url.searchParams.set("singleEvents", "true");
			url.searchParams.set("orderBy", "startTime");
			url.searchParams.set("timeMin", params.timeMin.toISOString());
			url.searchParams.set("timeMax", params.timeMax.toISOString());
			url.searchParams.set("maxResults", "250");
			if (pageToken) {
				url.searchParams.set("pageToken", pageToken);
			}

			const data = await this.requestJson<GoogleEventsResponse>(url.toString());
			for (const item of data.items ?? []) {
				if (item.status === "cancelled") {
					continue;
				}

				if (!params.showDeclined) {
					const selfAttendee = item.attendees?.find((a) => a.self);
					if (selfAttendee?.responseStatus === "declined") {
						continue;
					}
				}

				const parsed = parseGoogleEvent(item, params.calendar);
				if (parsed) {
					events.push(parsed);
				}
			}

			pageToken = data.nextPageToken;
		} while (pageToken);

		return events;
	}

	async createEvent(input: CreateEventInput): Promise<CalendarEvent> {
		const summary = input.summary.trim();
		if (!summary) {
			throw new Error("Event title is required.");
		}

		let start: GoogleEventDateTime;
		let end: GoogleEventDateTime;

		if (input.isAllDay) {
			if (!input.startDate || !input.endDate) {
				throw new Error("Start and end dates are required.");
			}
			if (input.endDate < input.startDate) {
				throw new Error("End date must be on or after start date.");
			}
			start = { date: input.startDate };
			// Google Calendar treats all-day end dates as exclusive.
			end = { date: addDaysToDateString(input.endDate, 1) };
		} else {
			const startDt = parseLocalDateTime(
				input.startDate,
				input.startTime || "09:00"
			);
			const endDt = parseLocalDateTime(
				input.endDate,
				input.endTime || "10:00"
			);
			if (Number.isNaN(startDt.getTime()) || Number.isNaN(endDt.getTime())) {
				throw new Error("Invalid start or end date/time.");
			}
			if (endDt.getTime() <= startDt.getTime()) {
				throw new Error("End time must be after start time.");
			}
			const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
			start = { dateTime: startDt.toISOString(), timeZone };
			end = { dateTime: endDt.toISOString(), timeZone };
		}

		const payload: Record<string, unknown> = {
			summary,
			start,
			end,
		};

		const description = input.description?.trim();
		if (description) {
			payload.description = description;
		}

		const location = input.location?.trim();
		if (location) {
			payload.location = location;
		}

		const attendees = (input.attendees ?? [])
			.map((email) => email.trim())
			.filter(Boolean);
		if (attendees.length > 0) {
			payload.attendees = attendees.map((email) => ({ email }));
		}

		const encodedId = encodeURIComponent(input.calendarId || "primary");
		const url = `${CALENDAR_API_BASE}/calendars/${encodedId}/events`;
		const created = await this.requestJson<GoogleEventItem>(url, {
			method: "POST",
			body: payload,
		});

		const knownCalendar = this.lastCalendars.find(
			(cal) => cal.id === input.calendarId
		) ?? {
			id: input.calendarId || "primary",
			summary: input.calendarName || "Primary",
			backgroundColor: input.calendarColor || "#4285f4",
		};

		const parsed = parseGoogleEvent(created, knownCalendar);
		if (!parsed) {
			throw new Error("Google Calendar returned an incomplete event.");
		}
		return parsed;
	}

	async deleteEvent(calendarId: string, eventId: string): Promise<void> {
		if (!calendarId.trim() || !eventId.trim()) {
			throw new Error("Calendar ID and Event ID are required.");
		}
		const encodedCalendarId = encodeURIComponent(calendarId);
		const encodedEventId = encodeURIComponent(eventId);
		const url = `${CALENDAR_API_BASE}/calendars/${encodedCalendarId}/events/${encodedEventId}`;
		await this.requestJson<void>(url, { method: "DELETE" });
	}

	async fetchUpcomingEvents(params: {
		selectedCalendarIds: string[];
		daysAhead: number;
		showDeclined: boolean;
	}): Promise<CalendarEvent[]> {
		const startOfToday = new Date();
		startOfToday.setHours(0, 0, 0, 0);

		const endWindow = new Date(startOfToday);
		endWindow.setDate(endWindow.getDate() + Math.max(1, params.daysAhead));

		const allCalendars = await this.listCalendars();
		const targetSet = new Set(
			params.selectedCalendarIds.length > 0
				? params.selectedCalendarIds
				: ["primary"]
		);

		const targetCalendars = allCalendars.filter(
			(cal) => targetSet.has(cal.id) || (targetSet.has("primary") && cal.primary)
		);

		const calendarsToQuery =
			targetCalendars.length > 0
				? targetCalendars
				: [
						{
							id: "primary",
							summary: "Primary",
							backgroundColor: "#4285f4",
							primary: true,
						},
					];

		const results = await Promise.all(
			calendarsToQuery.map((calendar) =>
				this.fetchEventsForCalendar({
					calendar,
					timeMin: startOfToday,
					timeMax: endWindow,
					showDeclined: params.showDeclined,
				})
			)
		);

		return results.flat().sort((a, b) => {
			const timeDiff = a.start.getTime() - b.start.getTime();
			if (timeDiff !== 0) return timeDiff;
			if (a.isAllDay && !b.isAllDay) return -1;
			if (!a.isAllDay && b.isAllDay) return 1;
			return a.summary.localeCompare(b.summary);
		});
	}
}
