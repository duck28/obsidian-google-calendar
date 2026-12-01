import { Notice, Plugin, WorkspaceLeaf } from "obsidian";
import { isGoogleCalendarError } from "./api/errors";
import { GoogleCalendarClient, TokenProvider } from "./api/googleCalendar";
import { authenticateWithGoogle } from "./auth/oauth";
import { GoogleCalendarSettingTab } from "./settings";
import {
	ConnectionStatus,
	DEFAULT_SETTINGS,
	GoogleCalendarSettings,
} from "./types";
import {
	CalendarSidebarView,
	VIEW_TYPE_GOOGLE_CALENDAR,
} from "./views/CalendarSidebarView";
import { CreateEventModal } from "./views/CreateEventModal";

const WAKE_HEARTBEAT_INTERVAL_MS = 15_000;
const WAKE_SLEEP_GAP_MS = 45_000;
const RECONNECT_INITIAL_DELAY_MS = 1_500;
const RECONNECT_RETRY_DELAYS_MS = [3_000, 8_000, 20_000, 45_000];
const RESUME_STALE_MS = 120_000;

export interface ReconnectOptions {
	forceTokenRefresh?: boolean;
	allowInteractiveFallback?: boolean;
	showNotice?: boolean;
	isAutoRetry?: boolean;
}

export default class GoogleCalendarPlugin
	extends Plugin
	implements TokenProvider
{
	settings: GoogleCalendarSettings = DEFAULT_SETTINGS;
	client!: GoogleCalendarClient;
	connectionStatus: ConnectionStatus = "disconnected";

	private refreshTimerId: number | null = null;
	private wakeCheckTimerId: number | null = null;
	private reconnectTimeoutId: number | null = null;
	private lastHeartbeatAt = Date.now();
	private lastSuccessfulSyncAt = 0;
	private reconnectAttempt = 0;
	private isReconnecting = false;
	private activeAuthPromise: Promise<boolean> | null = null;
	private authAbortController: AbortController | null = null;

	async onload(): Promise<void> {
		await this.loadSettings();
		this.client = new GoogleCalendarClient(this);
		this.connectionStatus = this.isConnected() ? "connected" : "disconnected";
		this.lastHeartbeatAt = Date.now();

		this.registerView(
			VIEW_TYPE_GOOGLE_CALENDAR,
			(leaf) => new CalendarSidebarView(leaf, this)
		);

		this.addRibbonIcon("calendar", "Open Google Calendar", () => {
			void this.activateSidebarView();
		});

		this.addCommand({
			id: "open-sidebar",
			name: "Open sidebar",
			callback: () => {
				void this.activateSidebarView();
			},
		});

		this.addCommand({
			id: "refresh-events",
			name: "Refresh events",
			callback: () => {
				void this.refreshSidebarView(true);
			},
		});

		this.addCommand({
			id: "reconnect",
			name: "Reconnect",
			callback: () => {
				void this.reconnectSession({
					forceTokenRefresh: true,
					allowInteractiveFallback: true,
					showNotice: true,
				});
			},
		});

		this.addCommand({
			id: "create-event",
			name: "Create event",
			callback: () => {
				this.openCreateEventModal();
			},
		});

		this.addSettingTab(new GoogleCalendarSettingTab(this.app, this));
		this.resetAutoRefreshTimer();
		this.startWakeAndNetworkMonitoring();
	}

	onunload(): void {
		if (this.refreshTimerId !== null) {
			window.clearInterval(this.refreshTimerId);
			this.refreshTimerId = null;
		}
		if (this.wakeCheckTimerId !== null) {
			window.clearInterval(this.wakeCheckTimerId);
			this.wakeCheckTimerId = null;
		}
		this.cancelScheduledReconnect();
		this.authAbortController?.abort();
		this.authAbortController = null;
	}

	isConnected(): boolean {
		return Boolean(this.settings.refreshToken || this.settings.accessToken);
	}

	getCredentials() {
		return {
			clientId: this.settings.clientId,
			clientSecret: this.settings.clientSecret,
			accessToken: this.settings.accessToken,
			refreshToken: this.settings.refreshToken,
			tokenExpiry: this.settings.tokenExpiry,
			grantedScope: this.settings.grantedScope,
		};
	}

	async updateTokens(
		accessToken: string,
		refreshToken: string,
		tokenExpiry: number,
		grantedScope?: string
	): Promise<void> {
		this.settings.accessToken = accessToken;
		if (refreshToken) {
			this.settings.refreshToken = refreshToken;
		}
		this.settings.tokenExpiry = tokenExpiry;
		if (grantedScope && grantedScope.trim()) {
			this.settings.grantedScope = grantedScope.trim();
		}
		this.connectionStatus = "connected";
		await this.saveSettings();
	}

	async clearTokens(): Promise<void> {
		this.cancelScheduledReconnect();
		this.settings.accessToken = "";
		this.settings.refreshToken = "";
		this.settings.tokenExpiry = 0;
		this.settings.grantedScope = "";
		this.connectionStatus = "disconnected";
		this.lastSuccessfulSyncAt = 0;
		this.reconnectAttempt = 0;
		await this.saveSettings();
	}

	async loadSettings(): Promise<void> {
		const loaded = (await this.loadData()) as Partial<GoogleCalendarSettings> | null;
		this.settings = Object.assign({}, DEFAULT_SETTINGS, loaded);
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	resetAutoRefreshTimer(): void {
		if (this.refreshTimerId !== null) {
			window.clearInterval(this.refreshTimerId);
			this.refreshTimerId = null;
		}

		const minutes = this.settings.refreshIntervalMinutes;
		if (minutes > 0) {
			const intervalMs = minutes * 60 * 1000;
			this.refreshTimerId = this.registerInterval(
				window.setInterval(() => {
					void this.refreshSidebarView(false);
				}, intervalMs)
			);
		}
	}

	private startWakeAndNetworkMonitoring(): void {
		// Detect system sleep/hibernate by watching for large wall-clock jumps between timer ticks.
		this.wakeCheckTimerId = this.registerInterval(
			window.setInterval(() => {
				const now = Date.now();
				const elapsed = now - this.lastHeartbeatAt;
				this.lastHeartbeatAt = now;
				if (elapsed > WAKE_SLEEP_GAP_MS && this.settings.autoReconnectOnWake) {
					this.handleSystemResume("wake");
				}
			}, WAKE_HEARTBEAT_INTERVAL_MS)
		);

		this.registerDomEvent(window, "online", () => {
			if (this.settings.autoReconnectOnWake) {
				this.handleSystemResume("online");
			}
		});

		this.registerDomEvent(window, "offline", () => {
			this.cancelScheduledReconnect();
			if (this.isConnected()) {
				this.connectionStatus = "offline";
				this.renderSidebarViews();
			}
		});

		this.registerDomEvent(activeDocument, "visibilitychange", () => {
			if (
				activeDocument.visibilityState === "visible" &&
				this.settings.autoReconnectOnWake
			) {
				this.handleFocusOrVisibility();
			}
		});

		this.registerDomEvent(window, "focus", () => {
			if (this.settings.autoReconnectOnWake) {
				this.handleFocusOrVisibility();
			}
		});
	}

	private handleFocusOrVisibility(): void {
		const now = Date.now();
		const elapsed = now - this.lastHeartbeatAt;
		this.lastHeartbeatAt = now;

		if (elapsed > WAKE_SLEEP_GAP_MS) {
			this.handleSystemResume("wake");
			return;
		}

		if (!this.isConnected()) {
			return;
		}

		const refreshMs =
			(this.settings.refreshIntervalMinutes > 0
				? this.settings.refreshIntervalMinutes
				: 15) * 60_000;
		const staleThreshold = Math.max(RESUME_STALE_MS, refreshMs);
		const isStale =
			this.lastSuccessfulSyncAt > 0 &&
			now - this.lastSuccessfulSyncAt > staleThreshold;

		if (
			(this.connectionStatus === "offline" ||
				this.connectionStatus === "reconnecting" ||
				isStale) &&
			navigator.onLine !== false
		) {
			this.scheduleReconnect(500);
		}
	}

	private handleSystemResume(_reason: "wake" | "online"): void {
		if (!this.isConnected()) {
			return;
		}
		this.reconnectAttempt = 0;
		this.connectionStatus = "reconnecting";
		this.renderSidebarViews();
		this.resetAutoRefreshTimer();
		this.scheduleReconnect(RECONNECT_INITIAL_DELAY_MS);
	}

	private cancelScheduledReconnect(): void {
		if (this.reconnectTimeoutId !== null) {
			window.clearTimeout(this.reconnectTimeoutId);
			this.reconnectTimeoutId = null;
		}
	}

	private scheduleReconnect(delayMs: number): void {
		this.cancelScheduledReconnect();
		this.reconnectTimeoutId = window.setTimeout(() => {
			this.reconnectTimeoutId = null;
			void this.reconnectSession({
				forceTokenRefresh: true,
				allowInteractiveFallback: false,
				showNotice: false,
				isAutoRetry: true,
			});
		}, delayMs);
	}

	private scheduleNextAutoRetry(): boolean {
		if (
			!this.settings.autoReconnectOnWake ||
			this.reconnectAttempt >= RECONNECT_RETRY_DELAYS_MS.length
		) {
			return false;
		}
		const delay = RECONNECT_RETRY_DELAYS_MS[this.reconnectAttempt];
		this.reconnectAttempt += 1;
		this.scheduleReconnect(delay);
		return true;
	}

	recordSyncSuccess(): void {
		this.connectionStatus = this.isConnected() ? "connected" : "disconnected";
		this.lastSuccessfulSyncAt = Date.now();
		this.lastHeartbeatAt = Date.now();
		this.reconnectAttempt = 0;
		this.cancelScheduledReconnect();
	}

	recordSyncError(err: unknown): void {
		if (this.isReconnecting) {
			return;
		}
		if (isGoogleCalendarError(err)) {
			if (err.kind === "not_connected") {
				this.connectionStatus = "disconnected";
				this.cancelScheduledReconnect();
				return;
			}
			if (err.kind === "auth_expired" || err.kind === "insufficient_scope") {
				this.connectionStatus = "auth_required";
				this.cancelScheduledReconnect();
				return;
			}
			if (err.retryable) {
				this.connectionStatus = "offline";
				if (this.settings.autoReconnectOnWake) {
					this.scheduleNextAutoRetry();
				}
				return;
			}
		}
	}

	async reconnectSession(options: ReconnectOptions = {}): Promise<boolean> {
		const {
			forceTokenRefresh = true,
			allowInteractiveFallback = false,
			showNotice = false,
			isAutoRetry = false,
		} = options;

		this.cancelScheduledReconnect();

		if (!this.isConnected()) {
			if (allowInteractiveFallback) {
				return this.authenticateInteractive();
			}
			return false;
		}

		if (this.isReconnecting) {
			return false;
		}

		this.isReconnecting = true;
		this.connectionStatus = "reconnecting";
		this.renderSidebarViews();

		let lastError: unknown = null;

		try {
			if (forceTokenRefresh && this.settings.refreshToken) {
				await this.client.forceRefreshAccessToken();
			}

			const leaves = this.app.workspace.getLeavesOfType(
				VIEW_TYPE_GOOGLE_CALENDAR
			);
			if (leaves.length > 0) {
				let anyFailed = false;
				for (const leaf of leaves) {
					if (leaf.view instanceof CalendarSidebarView) {
						const res = await leaf.view.refreshEvents(false);
						if (!res.ok) {
							anyFailed = true;
							lastError = res.error;
						}
					}
				}
				if (anyFailed) {
					throw lastError instanceof Error
						? lastError
						: new Error("Failed to refresh calendar events.");
				}
			} else {
				await this.client.listCalendars();
			}

			this.recordSyncSuccess();
			if (showNotice) {
				new Notice("Reconnected to Google Calendar.");
			}
			this.renderSidebarViews();
			return true;
		} catch (err) {
			const isAuthFailure =
				isGoogleCalendarError(err) &&
				(err.kind === "auth_expired" ||
					err.kind === "insufficient_scope" ||
					err.kind === "not_connected");

			if (isAuthFailure) {
				this.connectionStatus =
					err.kind === "not_connected" ? "disconnected" : "auth_required";
				this.renderSidebarViews();

				if (allowInteractiveFallback) {
					new Notice(
						"Google authorization expired or needs updated permissions. Opening browser to reconnect..."
					);
					return await this.authenticateInteractive();
				}
				return false;
			}

			const isRetryable = !isGoogleCalendarError(err) || err.retryable;
			this.connectionStatus = isRetryable ? "offline" : "connected";
			this.renderSidebarViews();

			if (isRetryable && (isAutoRetry || this.settings.autoReconnectOnWake)) {
				this.scheduleNextAutoRetry();
			}

			if (showNotice) {
				const msg = err instanceof Error ? err.message : String(err);
				new Notice(`Reconnect failed: ${msg}`);
			}
			return false;
		} finally {
			this.isReconnecting = false;
		}
	}

	async authenticateInteractive(): Promise<boolean> {
		if (this.activeAuthPromise) {
			return this.activeAuthPromise;
		}

		if (
			!this.settings.clientId.trim() ||
			!this.settings.clientSecret.trim()
		) {
			new Notice(
				"Please enter your Google client ID and client secret in settings first."
			);
			this.openSettings();
			return false;
		}

		const controller = new AbortController();
		this.authAbortController = controller;

		this.activeAuthPromise = (async () => {
			try {
				const tokens = await authenticateWithGoogle(
					this.settings.clientId,
					this.settings.clientSecret,
					controller.signal
				);
				await this.updateTokens(
					tokens.accessToken,
					tokens.refreshToken,
					tokens.tokenExpiry,
					tokens.scope
				);
				this.recordSyncSuccess();
				new Notice("Successfully connected to Google Calendar!");
				await this.refreshSidebarView(false);
				return true;
			} catch (err) {
				const msg = err instanceof Error ? err.message : String(err);
				new Notice(`Google Calendar auth failed: ${msg}`);
				return false;
			} finally {
				if (this.authAbortController === controller) {
					this.authAbortController = null;
				}
				this.activeAuthPromise = null;
			}
		})();

		return this.activeAuthPromise;
	}

	openCreateEventModal(initialDate?: string): void {
		if (!this.isConnected()) {
			new Notice("Connect your Google account in settings to create events.");
			this.openSettings();
			return;
		}
		new CreateEventModal(this.app, this, { initialDate }).open();
	}

	renderSidebarViews(): void {
		const leaves = this.app.workspace.getLeavesOfType(
			VIEW_TYPE_GOOGLE_CALENDAR
		);
		for (const leaf of leaves) {
			if (leaf.view instanceof CalendarSidebarView) {
				leaf.view.render();
			}
		}
	}

	async activateSidebarView(): Promise<void> {
		const { workspace } = this.app;
		let leaf: WorkspaceLeaf | null = null;
		const leaves = workspace.getLeavesOfType(VIEW_TYPE_GOOGLE_CALENDAR);

		if (leaves.length > 0) {
			leaf = leaves[0];
		} else {
			leaf = workspace.getRightLeaf(false);
			if (leaf) {
				await leaf.setViewState({
					type: VIEW_TYPE_GOOGLE_CALENDAR,
					active: true,
				});
			}
		}

		if (leaf) {
			await workspace.revealLeaf(leaf);
		}
	}

	async refreshSidebarView(showNotice = false): Promise<void> {
		const leaves = this.app.workspace.getLeavesOfType(
			VIEW_TYPE_GOOGLE_CALENDAR
		);
		for (const leaf of leaves) {
			if (leaf.view instanceof CalendarSidebarView) {
				await leaf.view.refreshEvents(showNotice);
			}
		}
	}

	openSettings(): void {
		const appWithSetting = this.app as unknown as {
			setting?: {
				open: () => void;
				openTabById: (id: string) => void;
			};
		};
		appWithSetting.setting?.open();
		appWithSetting.setting?.openTabById(this.manifest.id);
	}
}
