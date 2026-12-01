import * as nodeHttp from "http";
import { requestUrl } from "obsidian";
import { GoogleCalendarError } from "../api/errors";

interface LoopbackRequest {
	url?: string;
}

interface LoopbackResponse {
	writeHead(statusCode: number, headers?: Record<string, string>): void;
	end(data?: string): void;
}

interface LoopbackAddress {
	port: number;
}

interface LoopbackServer {
	address(): LoopbackAddress | string | null;
	close(): void;
	listen(port: number, hostname: string, listeningListener: () => void): void;
	on(event: "error", listener: (err: Error) => void): void;
}

interface LoopbackHttpModule {
	createServer(
		requestListener: (req: LoopbackRequest, res: LoopbackResponse) => void
	): LoopbackServer;
}

const GOOGLE_AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const GOOGLE_REVOKE_ENDPOINT = "https://oauth2.googleapis.com/revoke";
export const CALENDAR_READ_SCOPE = "https://www.googleapis.com/auth/calendar.readonly";
export const CALENDAR_EVENTS_SCOPE = "https://www.googleapis.com/auth/calendar.events";
export const CALENDAR_SCOPE = `${CALENDAR_READ_SCOPE} ${CALENDAR_EVENTS_SCOPE}`;
const OAUTH_TIMEOUT_MS = 120_000;

export interface OAuthTokens {
	accessToken: string;
	refreshToken: string;
	tokenExpiry: number;
	scope?: string;
}

/**
 * Returns whether the granted scope string includes event creation permissions,
 * or null if the scope has not been recorded yet (e.g., legacy tokens).
 */
export function hasWriteCalendarScope(grantedScope: string): boolean | null {
	const trimmed = grantedScope.trim();
	if (!trimmed) {
		return null;
	}
	const scopes = new Set(trimmed.split(/\s+/));
	return (
		scopes.has(CALENDAR_EVENTS_SCOPE) ||
		scopes.has("https://www.googleapis.com/auth/calendar")
	);
}

function base64UrlEncode(bytes: Uint8Array): string {
	let binary = "";
	for (let i = 0; i < bytes.length; i++) {
		binary += String.fromCharCode(bytes[i]);
	}
	return btoa(binary)
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
}

function randomBase64Url(byteLength: number): string {
	const bytes = new Uint8Array(byteLength);
	window.crypto.getRandomValues(bytes);
	return base64UrlEncode(bytes);
}

async function createPkcePair(): Promise<{
	verifier: string;
	challenge: string;
}> {
	const verifier = randomBase64Url(32);
	const data = new TextEncoder().encode(verifier);
	const digest = await window.crypto.subtle.digest("SHA-256", data);
	const challenge = base64UrlEncode(new Uint8Array(digest));
	return { verifier, challenge };
}

function escapeHtml(text: string): string {
	return text
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

function renderCallbackPage(success: boolean, message: string): string {
	const title = success ? "Connected to Google Calendar" : "Authentication failed";
	const color = success ? "#16a34a" : "#dc2626";
	const safeTitle = escapeHtml(title);
	const safeMessage = escapeHtml(message);
	return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${safeTitle}</title>
  <style>
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      display: flex;
      align-items: center;
      justify-content: center;
      min-height: 100vh;
      margin: 0;
      background: #111827;
      color: #f9fafb;
    }
    .card {
      background: #1f2937;
      border-radius: 12px;
      padding: 32px 36px;
      max-width: 440px;
      text-align: center;
      box-shadow: 0 10px 30px rgba(0, 0, 0, 0.4);
    }
    h1 { color: ${color}; font-size: 20px; margin: 0 0 12px; }
    p { color: #d1d5db; font-size: 14px; line-height: 1.5; margin: 0; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${safeTitle}</h1>
    <p>${safeMessage}</p>
  </div>
</body>
</html>`;
}

interface GoogleTokenResponse {
	access_token?: string;
	refresh_token?: string;
	expires_in?: number;
	scope?: string;
	error?: string;
	error_description?: string;
}

async function postTokenRequest(
	body: URLSearchParams,
	fallbackError: string
): Promise<GoogleTokenResponse> {
	let response;
	try {
		response = await requestUrl({
			url: GOOGLE_TOKEN_ENDPOINT,
			method: "POST",
			headers: {
				"Content-Type": "application/x-www-form-urlencoded",
			},
			body: body.toString(),
			throw: false,
		});
	} catch {
		throw new GoogleCalendarError(
			"Unable to reach Google servers. Check your internet connection.",
			{ kind: "network", retryable: true }
		);
	}

	let data: GoogleTokenResponse = {};
	try {
		data = (response.json ?? {}) as GoogleTokenResponse;
	} catch {
		data = {};
	}

	if (response.status >= 400 || !data.access_token) {
		const message = data.error_description || data.error || fallbackError;
		if (
			data.error === "invalid_grant" ||
			data.error === "invalid_client" ||
			data.error === "unauthorized_client"
		) {
			throw new GoogleCalendarError(message, {
				kind: "auth_expired",
				status: response.status,
				retryable: false,
			});
		}
		throw new GoogleCalendarError(message, {
			kind: "api",
			status: response.status,
			retryable: response.status >= 500 || response.status === 429,
		});
	}

	return data;
}

async function exchangeCodeForTokens(params: {
	code: string;
	codeVerifier: string;
	redirectUri: string;
	clientId: string;
	clientSecret: string;
}): Promise<OAuthTokens> {
	const body = new URLSearchParams({
		code: params.code,
		client_id: params.clientId,
		client_secret: params.clientSecret,
		redirect_uri: params.redirectUri,
		grant_type: "authorization_code",
		code_verifier: params.codeVerifier,
	});

	const data = await postTokenRequest(body, "Failed to obtain access token.");
	const expiresInSec = data.expires_in ?? 3600;
	return {
		accessToken: data.access_token!,
		refreshToken: data.refresh_token ?? "",
		tokenExpiry: Date.now() + expiresInSec * 1000,
		scope: data.scope,
	};
}

/**
 * Runs a desktop loopback OAuth 2.0 + PKCE flow on 127.0.0.1.
 * Opens the Google consent screen in the user's browser and awaits the callback.
 */
export async function authenticateWithGoogle(
	clientId: string,
	clientSecret: string,
	signal?: AbortSignal
): Promise<OAuthTokens> {
	if (!clientId.trim() || !clientSecret.trim()) {
		throw new Error(
			"Please enter both your Google client ID and client secret first."
		);
	}

	if (signal?.aborted) {
		throw new Error("Google authentication was cancelled.");
	}

	const { verifier, challenge } = await createPkcePair();
	const state = randomBase64Url(16);
	const httpModule = nodeHttp as unknown as LoopbackHttpModule;

	return new Promise<OAuthTokens>((resolve, reject) => {
		let settled = false;
		let timeoutHandle: number | undefined;

		const cleanup = (srv: LoopbackServer) => {
			if (timeoutHandle !== undefined) {
				window.clearTimeout(timeoutHandle);
				timeoutHandle = undefined;
			}
			signal?.removeEventListener("abort", onAbort);
			srv.close();
		};

		const handleCallback = async (
			req: LoopbackRequest,
			res: LoopbackResponse
		) => {
			if (!req.url) {
				res.writeHead(400);
				res.end("Bad request");
				return;
			}

			const url = new URL(req.url, "http://127.0.0.1");
			if (url.pathname !== "/callback") {
				res.writeHead(404);
				res.end("Not found");
				return;
			}

			const returnedState = url.searchParams.get("state");
			const error = url.searchParams.get("error");
			const code = url.searchParams.get("code");

			if (error) {
				res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
				res.end(
					renderCallbackPage(
						false,
						`Google returned an error: ${error}. You can close this tab.`
					)
				);
				if (!settled) {
					settled = true;
					cleanup(server);
					reject(new Error(`Google OAuth error: ${error}`));
				}
				return;
			}

			if (!code || returnedState !== state) {
				res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
				res.end(
					renderCallbackPage(
						false,
						"Invalid or missing authorization code/state. Please try again."
					)
				);
				if (!settled) {
					settled = true;
					cleanup(server);
					reject(new Error("Invalid OAuth state or missing authorization code."));
				}
				return;
			}

			const address = server.address();
			const port = typeof address === "object" && address ? address.port : 0;
			const redirectUri = `http://127.0.0.1:${port}/callback`;

			try {
				const tokens = await exchangeCodeForTokens({
					code,
					codeVerifier: verifier,
					redirectUri,
					clientId: clientId.trim(),
					clientSecret: clientSecret.trim(),
				});

				res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
				res.end(
					renderCallbackPage(
						true,
						"Authorization successful! You can close this browser tab and return to Obsidian."
					)
				);

				if (!settled) {
					settled = true;
					cleanup(server);
					resolve(tokens);
				}
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				res.writeHead(500, { "Content-Type": "text/html; charset=utf-8" });
				res.end(
					renderCallbackPage(false, `Token exchange failed: ${message}`)
				);
				if (!settled) {
					settled = true;
					cleanup(server);
					reject(err instanceof Error ? err : new Error(message));
				}
			}
		};

		const server = httpModule.createServer((req, res) => {
			void handleCallback(req, res);
		});

		const onAbort = () => {
			if (!settled) {
				settled = true;
				cleanup(server);
				reject(new Error("Google authentication was cancelled."));
			}
		};

		signal?.addEventListener("abort", onAbort, { once: true });

		server.on("error", (err: Error) => {
			if (!settled) {
				settled = true;
				cleanup(server);
				reject(err instanceof Error ? err : new Error(String(err)));
			}
		});

		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			if (!address || typeof address === "string") {
				settled = true;
				cleanup(server);
				reject(new Error("Failed to bind local OAuth callback server."));
				return;
			}

			const redirectUri = `http://127.0.0.1:${address.port}/callback`;
			const authUrl = new URL(GOOGLE_AUTH_ENDPOINT);
			authUrl.searchParams.set("client_id", clientId.trim());
			authUrl.searchParams.set("redirect_uri", redirectUri);
			authUrl.searchParams.set("response_type", "code");
			authUrl.searchParams.set("scope", CALENDAR_SCOPE);
			authUrl.searchParams.set("access_type", "offline");
			authUrl.searchParams.set("prompt", "consent");
			authUrl.searchParams.set("state", state);
			authUrl.searchParams.set("code_challenge", challenge);
			authUrl.searchParams.set("code_challenge_method", "S256");

			timeoutHandle = window.setTimeout(() => {
				if (!settled) {
					settled = true;
					cleanup(server);
					reject(
						new Error(
							"Google authentication timed out after 2 minutes. Please try again."
						)
					);
				}
			}, OAUTH_TIMEOUT_MS);

			window.open(authUrl.toString(), "_blank");
		});
	});
}

export async function refreshAccessToken(params: {
	clientId: string;
	clientSecret: string;
	refreshToken: string;
}): Promise<OAuthTokens> {
	const body = new URLSearchParams({
		client_id: params.clientId.trim(),
		client_secret: params.clientSecret.trim(),
		refresh_token: params.refreshToken,
		grant_type: "refresh_token",
	});

	const data = await postTokenRequest(body, "Failed to refresh access token.");
	const expiresInSec = data.expires_in ?? 3600;
	return {
		accessToken: data.access_token!,
		refreshToken: data.refresh_token || params.refreshToken,
		tokenExpiry: Date.now() + expiresInSec * 1000,
		scope: data.scope,
	};
}

export async function revokeToken(token: string): Promise<void> {
	if (!token) return;
	try {
		await requestUrl({
			url: `${GOOGLE_REVOKE_ENDPOINT}?token=${encodeURIComponent(token)}`,
			method: "POST",
		});
	} catch {
		// Best-effort revocation; local tokens are still cleared by the caller.
	}
}
