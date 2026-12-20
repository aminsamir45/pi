import { describe, expect, it } from "vitest";
import { stream as streamOpenAICompletions } from "../src/api/openai-completions.ts";
import { stream as streamOpenAIResponses } from "../src/api/openai-responses.ts";
import type { Model } from "../src/types.ts";
import { getProviderFailure } from "../src/utils/diagnostics.ts";
import { isRetryableAssistantError } from "../src/utils/retry.ts";
import { normalizeContext } from "../src/utils/transcript.ts";

const usageLimitError = {
	code: "subscription_sharing_usage_limit_exceeded",
	message: "Usage limit reached.",
};

const model: Model<"openai-responses"> = {
	id: "gpt-5-mini",
	name: "GPT-5 Mini",
	api: "openai-responses",
	provider: "openai",
	baseUrl: "https://api.openai.com/v1",
	reasoning: true,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 400000,
	maxTokens: 128000,
};

const context = normalizeContext({
	systemPrompt: "",
	messages: [{ role: "user", content: [{ type: "text", text: "hi" }], timestamp: 0 }],
	tools: [],
});

async function getErrorMessage(response: Response): Promise<string | undefined> {
	const result = await streamOpenAIResponses(model, context, {
		apiKey: "test",
		fetch: async () => response,
	}).result();
	expect(result.stopReason).toBe("error");
	return result.errorMessage;
}

// #11071: the same status and user-facing text can represent different provider failures.
describe("OpenAI-compatible provider failures", () => {
	for (const api of ["openai-completions", "openai-responses"] as const) {
		it.each([
			{ code: "rate_limit_exceeded", retryable: true },
			{ code: "insufficient_quota", retryable: false },
		])(`${api} preserves $code on a terminal 429`, async ({ code, retryable }) => {
			const options = {
				apiKey: "test",
				maxRetries: 0,
				fetch: async () =>
					new Response(JSON.stringify({ error: { code, message: "Limit reached" } }), {
						status: 429,
						headers: {
							"content-type": "application/json",
							"x-should-retry": String(retryable),
							"x-private": "private",
						},
					}),
			};
			const stream =
				api === "openai-completions"
					? streamOpenAICompletions({ ...model, api }, context, options)
					: streamOpenAIResponses(model, context, options);
			const result = await stream.result();
			expect(result.stopReason).toBe("error");
			expect(getProviderFailure(result)).toEqual({ status: 429, errorCode: code, retryable });
			expect(isRetryableAssistantError(result)).toBe(retryable);
		});
	}

	it("preserves the failure code after a successful Responses handshake", async () => {
		const event = {
			type: "response.failed",
			response: { status: "failed", error: { code: "server_is_overloaded", message: "Busy" } },
		};
		const result = await streamOpenAIResponses(model, context, {
			apiKey: "test",
			fetch: async () =>
				new Response(`data: ${JSON.stringify(event)}\n\n`, { headers: { "content-type": "text/event-stream" } }),
		}).result();
		expect(getProviderFailure(result)).toEqual({ status: 200, errorCode: "server_is_overloaded" });
		expect(result.errorMessage).toContain("server_is_overloaded: Busy");
	});
});

describe("OpenAI Responses ChatGPT usage limit", () => {
	it("links to ChatGPT usage when the request is rejected", async () => {
		const response = new Response(JSON.stringify({ error: { ...usageLimitError, type: "rate_limit_error" } }), {
			status: 429,
			headers: { "content-type": "application/json" },
		});

		const errorMessage = await getErrorMessage(response);

		expect(errorMessage).toContain("subscription_sharing_usage_limit_exceeded");
		expect(errorMessage).toContain("Check your ChatGPT usage: https://chatgpt.com/settings/usage");
	});

	it("links to ChatGPT usage when the stream fails", async () => {
		const event = {
			type: "response.failed",
			sequence_number: 0,
			response: { id: "resp_failed", status: "failed", error: usageLimitError },
		};
		const response = new Response(`event: response.failed\ndata: ${JSON.stringify(event)}\n\n`, {
			status: 200,
			headers: { "content-type": "text/event-stream" },
		});

		const errorMessage = await getErrorMessage(response);

		expect(errorMessage).toContain("subscription_sharing_usage_limit_exceeded: Usage limit reached.");
		expect(errorMessage).toContain("Check your ChatGPT usage: https://chatgpt.com/settings/usage");
	});
});
