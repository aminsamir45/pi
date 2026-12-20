import type { AssistantMessage } from "../types.ts";
import { appendAssistantMessageDiagnostic, type ProviderFailureDetails } from "../utils/diagnostics.ts";

/** Keep only structured facts. SDK error bodies and response headers can contain request data. */
export function appendOpenAIFailure(output: AssistantMessage, error: unknown, status: number | undefined): void {
	if (output.stopReason !== "error" || !(error instanceof Error)) return;
	const details: ProviderFailureDetails = {};
	if (status !== undefined) details.status = status;
	if ("code" in error) {
		const code = error.code;
		if (typeof code === "number" || (typeof code === "string" && /^[\w.-]{1,128}$/.test(code))) {
			details.errorCode = code;
		}
	}
	if ("headers" in error && error.headers instanceof Headers) {
		const hint = error.headers.get("x-should-retry");
		if (hint === "true" || hint === "false") details.retryable = hint === "true";
	}
	if (Object.keys(details).length === 0) return;
	appendAssistantMessageDiagnostic(output, { type: "provider_response_failure", timestamp: Date.now(), details });
}
