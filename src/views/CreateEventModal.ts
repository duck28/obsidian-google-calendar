import { App, Modal, Notice } from "obsidian";
import { isGoogleCalendarError } from "../api/errors";
import { hasWriteCalendarScope } from "../auth/oauth";
import type GoogleCalendarPlugin from "../main";
import { CalendarInfo } from "../types";

export interface CreateEventModalOptions {
	initialDate?: string;
}

function toDateInputValue(date: Date): string {
	const y = date.getFullYear();
	const m = String(date.getMonth() + 1).padStart(2, "0");
	const d = String(date.getDate()).padStart(2, "0");
	return `${y}-${m}-${d}`;
}

function toTimeInputValue(date: Date): string {
	const h = String(date.getHours()).padStart(2, "0");
	const m = String(date.getMinutes()).padStart(2, "0");
	return `${h}:${m}`;
}

function parseLocalDateTime(dateStr: string, timeStr: string): Date {
	const [year, month, day] = dateStr.split("-").map(Number);
	const [hour, minute] = timeStr.split(":").map(Number);
	return new Date(year, month - 1, day, hour || 0, minute || 0, 0, 0);
}

function getDefaultSchedule(initialDate?: string): {
	startDate: string;
	startTime: string;
	endDate: string;
	endTime: string;
} {
	const now = new Date();
	const todayStr = toDateInputValue(now);

	if (initialDate && initialDate !== todayStr) {
		return {
			startDate: initialDate,
			startTime: "09:00",
			endDate: initialDate,
			endTime: "10:00",
		};
	}

	const start = new Date(now);
	start.setSeconds(0, 0);
	const remainder = start.getMinutes() % 30;
	const addMinutes = remainder === 0 ? 30 : 30 - remainder;
	start.setMinutes(start.getMinutes() + addMinutes);

	const end = new Date(start.getTime() + 60 * 60_000);
	return {
		startDate: toDateInputValue(start),
		startTime: toTimeInputValue(start),
		endDate: toDateInputValue(end),
		endTime: toTimeInputValue(end),
	};
}

function getWritableCalendars(calendars: CalendarInfo[]): CalendarInfo[] {
	const writable = calendars.filter(
		(cal) =>
			!cal.accessRole ||
			cal.accessRole === "owner" ||
			cal.accessRole === "writer"
	);
	if (writable.length > 0) {
		return writable;
	}
	return [
		{
			id: "primary",
			summary: "Primary",
			backgroundColor: "#4285f4",
			primary: true,
		},
	];
}

export class CreateEventModal extends Modal {
	private plugin: GoogleCalendarPlugin;
	private initialDate?: string;
	private isSubmitting = false;
	private isClosed = false;
	private lastDurationMs = 60 * 60_000;

	private scopeBannerEl!: HTMLElement;
	private errorBoxEl!: HTMLElement;
	private titleInput!: HTMLInputElement;
	private calendarSelect!: HTMLSelectElement;
	private allDayCheckbox!: HTMLInputElement;
	private startDateInput!: HTMLInputElement;
	private startTimeInput!: HTMLInputElement;
	private endDateInput!: HTMLInputElement;
	private endTimeInput!: HTMLInputElement;
	private locationInput!: HTMLInputElement;
	private attendeesInput!: HTMLInputElement;
	private descriptionInput!: HTMLTextAreaElement;
	private submitBtn!: HTMLButtonElement;

	private calendars: CalendarInfo[] = [];

	constructor(
		app: App,
		plugin: GoogleCalendarPlugin,
		options?: CreateEventModalOptions
	) {
		super(app);
		this.plugin = plugin;
		this.initialDate = options?.initialDate;
	}

	onOpen(): void {
		this.isClosed = false;
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass("gcal-create-modal");

		contentEl.createEl("h2", { text: "Create Google Calendar event" });

		this.scopeBannerEl = contentEl.createDiv({ cls: "gcal-modal-banner" });
		this.renderScopeBanner();

		this.errorBoxEl = contentEl.createDiv({ cls: "gcal-modal-error gcal-hidden" });

		const form = contentEl.createEl("form", { cls: "gcal-create-form" });
		form.addEventListener("submit", (e) => {
			e.preventDefault();
			void this.handleSubmit();
		});

		contentEl.addEventListener("keydown", (e) => {
			if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
				e.preventDefault();
				void this.handleSubmit();
			}
		});

		// Title
		const titleGroup = form.createDiv({ cls: "gcal-form-group" });
		const titleLabel = titleGroup.createEl("label", { text: "Title" });
		this.titleInput = titleGroup.createEl("input", {
			type: "text",
			attr: {
				placeholder: "Add title",
				required: "true",
			},
		});
		titleLabel.htmlFor = "gcal-event-title";
		this.titleInput.id = "gcal-event-title";

		// Calendar
		const calGroup = form.createDiv({ cls: "gcal-form-group" });
		const calLabel = calGroup.createEl("label", { text: "Calendar" });
		this.calendarSelect = calGroup.createEl("select");
		calLabel.htmlFor = "gcal-event-calendar";
		this.calendarSelect.id = "gcal-event-calendar";
		this.populateCalendarOptions(this.plugin.client.getCachedCalendars());
		if (this.plugin.client.getCachedCalendars().length === 0) {
			void this.loadCalendarsInBackground();
		}

		// All-day toggle
		const allDayRow = form.createDiv({ cls: "gcal-form-checkbox" });
		this.allDayCheckbox = allDayRow.createEl("input", {
			type: "checkbox",
			attr: { id: "gcal-event-all-day" },
		});
		allDayRow.createEl("label", {
			text: "All-day event",
			attr: { for: "gcal-event-all-day" },
		});

		const defaults = getDefaultSchedule(this.initialDate);

		// Start row
		const startGroup = form.createDiv({ cls: "gcal-form-group" });
		startGroup.createEl("label", { text: "Start" });
		const startRow = startGroup.createDiv({ cls: "gcal-form-row" });
		this.startDateInput = startRow.createEl("input", {
			type: "date",
			value: defaults.startDate,
			attr: { required: "true" },
		});
		this.startTimeInput = startRow.createEl("input", {
			type: "time",
			value: defaults.startTime,
		});

		// End row
		const endGroup = form.createDiv({ cls: "gcal-form-group" });
		endGroup.createEl("label", { text: "End" });
		const endRow = endGroup.createDiv({ cls: "gcal-form-row" });
		this.endDateInput = endRow.createEl("input", {
			type: "date",
			value: defaults.endDate,
			attr: { required: "true" },
		});
		this.endTimeInput = endRow.createEl("input", {
			type: "time",
			value: defaults.endTime,
		});

		this.allDayCheckbox.addEventListener("change", () => {
			const isAllDay = this.allDayCheckbox.checked;
			this.startTimeInput.toggleClass("gcal-hidden", isAllDay);
			this.endTimeInput.toggleClass("gcal-hidden", isAllDay);
			if (isAllDay && this.endDateInput.value < this.startDateInput.value) {
				this.endDateInput.value = this.startDateInput.value;
			}
		});

		const onStartChange = () => {
			if (this.allDayCheckbox.checked) {
				if (this.endDateInput.value < this.startDateInput.value) {
					this.endDateInput.value = this.startDateInput.value;
				}
				return;
			}
			const startDt = parseLocalDateTime(
				this.startDateInput.value,
				this.startTimeInput.value || "09:00"
			);
			const endDt = parseLocalDateTime(
				this.endDateInput.value,
				this.endTimeInput.value || "10:00"
			);
			if (!Number.isNaN(startDt.getTime()) && (Number.isNaN(endDt.getTime()) || endDt <= startDt)) {
				const nextEnd = new Date(
					startDt.getTime() + Math.max(15 * 60_000, this.lastDurationMs)
				);
				this.endDateInput.value = toDateInputValue(nextEnd);
				this.endTimeInput.value = toTimeInputValue(nextEnd);
			}
		};

		const onEndChange = () => {
			if (this.allDayCheckbox.checked) {
				return;
			}
			const startDt = parseLocalDateTime(
				this.startDateInput.value,
				this.startTimeInput.value || "09:00"
			);
			const endDt = parseLocalDateTime(
				this.endDateInput.value,
				this.endTimeInput.value || "10:00"
			);
			if (!Number.isNaN(startDt.getTime()) && !Number.isNaN(endDt.getTime()) && endDt > startDt) {
				this.lastDurationMs = endDt.getTime() - startDt.getTime();
			}
		};

		this.startDateInput.addEventListener("change", onStartChange);
		this.startTimeInput.addEventListener("change", onStartChange);
		this.endDateInput.addEventListener("change", onEndChange);
		this.endTimeInput.addEventListener("change", onEndChange);

		// Location
		const locGroup = form.createDiv({ cls: "gcal-form-group" });
		const locLabel = locGroup.createEl("label", { text: "Location" });
		this.locationInput = locGroup.createEl("input", {
			type: "text",
			attr: { placeholder: "Optional location or meeting link" },
		});
		locLabel.htmlFor = "gcal-event-location";
		this.locationInput.id = "gcal-event-location";

		// Attendees
		const attGroup = form.createDiv({ cls: "gcal-form-group" });
		const attLabel = attGroup.createEl("label", {
			text: "Attendees (comma-separated emails)",
		});
		this.attendeesInput = attGroup.createEl("input", {
			type: "text",
			attr: { placeholder: "alice@example.com, bob@example.com" },
		});
		attLabel.htmlFor = "gcal-event-attendees";
		this.attendeesInput.id = "gcal-event-attendees";

		// Description
		const descGroup = form.createDiv({ cls: "gcal-form-group" });
		const descLabel = descGroup.createEl("label", { text: "Description" });
		this.descriptionInput = descGroup.createEl("textarea", {
			attr: {
				rows: "3",
				placeholder: "Optional notes or agenda",
			},
		});
		descLabel.htmlFor = "gcal-event-description";
		this.descriptionInput.id = "gcal-event-description";

		// Footer buttons
		const footer = form.createDiv({ cls: "gcal-modal-footer" });
		const cancelBtn = footer.createEl("button", {
			type: "button",
			text: "Cancel",
		});
		cancelBtn.addEventListener("click", () => {
			this.close();
		});

		this.submitBtn = footer.createEl("button", {
			type: "submit",
			text: "Create event",
			cls: "mod-cta",
		});

		window.setTimeout(() => {
			if (!this.isClosed) {
				this.titleInput.focus();
			}
		}, 10);
	}

	onClose(): void {
		this.isClosed = true;
		this.contentEl.empty();
	}

	private renderScopeBanner(): void {
		this.scopeBannerEl.empty();
		const hasWriteScope = hasWriteCalendarScope(
			this.plugin.settings.grantedScope
		);
		if (hasWriteScope !== false) {
			this.scopeBannerEl.addClass("gcal-hidden");
			return;
		}

		this.scopeBannerEl.removeClass("gcal-hidden");
		this.scopeBannerEl.createSpan({
			text: "Your Google connection currently only has read-only access. Reconnect to grant permission to create events.",
		});
		const reconnectBtn = this.scopeBannerEl.createEl("button", {
			type: "button",
			text: "Reconnect to enable creating events",
			cls: "mod-cta",
		});
		reconnectBtn.addEventListener("click", () => {
			void (async () => {
				reconnectBtn.disabled = true;
				const ok = await this.plugin.authenticateInteractive();
				if (!this.isClosed) {
					reconnectBtn.disabled = false;
					if (ok) {
						this.renderScopeBanner();
						this.clearError();
						void this.loadCalendarsInBackground();
					}
				}
			})();
		});
	}

	private populateCalendarOptions(allCalendars: CalendarInfo[]): void {
		const prevValue = this.calendarSelect.value;
		this.calendars = getWritableCalendars(allCalendars);
		this.calendarSelect.empty();

		for (const cal of this.calendars) {
			const label = cal.primary ? `${cal.summary} (Primary)` : cal.summary;
			this.calendarSelect.createEl("option", {
				value: cal.id,
				text: label,
			});
		}

		if (prevValue && this.calendars.some((c) => c.id === prevValue)) {
			this.calendarSelect.value = prevValue;
			return;
		}

		const selectedSet = new Set(this.plugin.settings.selectedCalendarIds);
		const defaultCal =
			this.calendars.find((c) => c.primary) ??
			this.calendars.find((c) => selectedSet.has(c.id)) ??
			this.calendars[0];
		if (defaultCal) {
			this.calendarSelect.value = defaultCal.id;
		}
	}

	private async loadCalendarsInBackground(): Promise<void> {
		try {
			const calendars = await this.plugin.client.listCalendars();
			if (!this.isClosed) {
				this.populateCalendarOptions(calendars);
			}
		} catch {
			// Fallback "primary" option remains usable if calendar list fails.
		}
	}

	private clearError(): void {
		this.errorBoxEl.empty();
		this.errorBoxEl.addClass("gcal-hidden");
	}

	private showError(message: string, showReconnect = false): void {
		this.errorBoxEl.empty();
		this.errorBoxEl.removeClass("gcal-hidden");
		this.errorBoxEl.createDiv({ text: message });

		if (showReconnect) {
			const reconnectBtn = this.errorBoxEl.createEl("button", {
				type: "button",
				text: "Reconnect Google account",
				cls: "mod-cta",
			});
			reconnectBtn.addEventListener("click", () => {
				void (async () => {
					reconnectBtn.disabled = true;
					const ok = await this.plugin.authenticateInteractive();
					if (!this.isClosed) {
						reconnectBtn.disabled = false;
						if (ok) {
							this.renderScopeBanner();
							this.clearError();
							void this.loadCalendarsInBackground();
						}
					}
				})();
			});
		}
	}

	private async handleSubmit(): Promise<void> {
		if (this.isSubmitting) {
			return;
		}

		this.clearError();
		const summary = this.titleInput.value.trim();
		if (!summary) {
			this.showError("Please enter an event title.");
			this.titleInput.focus();
			return;
		}

		const isAllDay = this.allDayCheckbox.checked;
		const startDate = this.startDateInput.value;
		const endDate = this.endDateInput.value;
		const startTime = this.startTimeInput.value;
		const endTime = this.endTimeInput.value;

		if (!startDate || !endDate) {
			this.showError("Please enter both start and end dates.");
			return;
		}

		if (isAllDay) {
			if (endDate < startDate) {
				this.showError("End date must be on or after start date.");
				return;
			}
		} else {
			if (!startTime || !endTime) {
				this.showError("Please enter both start and end times.");
				return;
			}
			const startDt = parseLocalDateTime(startDate, startTime);
			const endDt = parseLocalDateTime(endDate, endTime);
			if (endDt.getTime() <= startDt.getTime()) {
				this.showError("End time must be after start time.");
				return;
			}
		}

		const rawAttendees = this.attendeesInput.value
			.split(",")
			.map((s) => s.trim())
			.filter(Boolean);
		const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
		const invalidEmail = rawAttendees.find((email) => !emailRegex.test(email));
		if (invalidEmail) {
			this.showError(`Invalid attendee email address: ${invalidEmail}`);
			this.attendeesInput.focus();
			return;
		}

		const selectedCal = this.calendars.find(
			(c) => c.id === this.calendarSelect.value
		);

		this.isSubmitting = true;
		this.submitBtn.disabled = true;
		this.submitBtn.setText("Creating...");

		try {
			const created = await this.plugin.client.createEvent({
				calendarId: selectedCal?.id || this.calendarSelect.value || "primary",
				calendarName: selectedCal?.summary,
				calendarColor: selectedCal?.backgroundColor,
				summary,
				description: this.descriptionInput.value,
				location: this.locationInput.value,
				isAllDay,
				startDate,
				startTime,
				endDate,
				endTime,
				attendees: rawAttendees,
			});

			this.plugin.recordSyncSuccess();
			new Notice(`Created event: ${created.summary}`);
			this.close();
			void this.plugin.refreshSidebarView(false);
		} catch (err) {
			this.plugin.recordSyncError(err);
			const msg = err instanceof Error ? err.message : String(err);
			const needsReconnect =
				isGoogleCalendarError(err) &&
				(err.kind === "auth_expired" || err.kind === "insufficient_scope");
			this.showError(msg, needsReconnect);
		} finally {
			this.isSubmitting = false;
			if (!this.isClosed) {
				this.submitBtn.disabled = false;
				this.submitBtn.setText("Create event");
			}
		}
	}
}
