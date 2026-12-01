export type ConnectionStatus =
	| "disconnected"
	| "connected"
	| "reconnecting"
	| "offline"
	| "auth_required";

export interface GoogleCalendarSettings {
	clientId: string;
	clientSecret: string;
	accessToken: string;
	refreshToken: string;
	tokenExpiry: number;
	grantedScope: string;
	selectedCalendarIds: string[];
	daysAhead: number;
	refreshIntervalMinutes: number;
	autoReconnectOnWake: boolean;
	showDeclinedEvents: boolean;
	use24HourFormat: boolean;
}

export const DEFAULT_SETTINGS: GoogleCalendarSettings = {
	clientId: "",
	clientSecret: "",
	accessToken: "",
	refreshToken: "",
	tokenExpiry: 0,
	grantedScope: "",
	selectedCalendarIds: ["primary"],
	daysAhead: 7,
	refreshIntervalMinutes: 15,
	autoReconnectOnWake: true,
	showDeclinedEvents: false,
	use24HourFormat: true,
};

export interface CalendarInfo {
	id: string;
	summary: string;
	backgroundColor?: string;
	primary?: boolean;
	accessRole?: string;
}

export interface EventAttendee {
	email: string;
	displayName?: string;
	responseStatus?: "needsAction" | "declined" | "tentative" | "accepted";
	self?: boolean;
}

export interface CalendarEvent {
	id: string;
	calendarId: string;
	calendarName: string;
	calendarColor: string;
	summary: string;
	description?: string;
	location?: string;
	htmlLink?: string;
	hangoutLink?: string;
	start: Date;
	end: Date;
	isAllDay: boolean;
	status?: string;
	attendees?: EventAttendee[];
	canWrite?: boolean;
	recurringEventId?: string;
}

export interface CreateEventInput {
	calendarId: string;
	calendarName?: string;
	calendarColor?: string;
	summary: string;
	description?: string;
	location?: string;
	isAllDay: boolean;
	startDate: string; // YYYY-MM-DD
	startTime?: string; // HH:mm
	endDate: string; // YYYY-MM-DD (inclusive for all-day events)
	endTime?: string; // HH:mm
	attendees?: string[];
}
