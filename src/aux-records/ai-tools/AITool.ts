/* CasualOS is a set of web-based tools designed to facilitate the creation of real-time, multi-user, context-aware interactive experiences.
 *
 * Copyright (c) 2019-2025 Casual Simulation, Inc.
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as
 * published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

/**
 * JSON Schema object describing a tool's arguments.
 *
 * Providers that support tool use send this schema to the model.
 */
export type AIToolInputSchema = Record<string, unknown>;

/**
 * Server configuration for built-in chat tools.
 *
 * This matches `ai.chat.tools` in SERVER_CONFIG.
 */
export interface AIChatToolsConfig {
    /**
     * Whether chat requests may use tools.
     *
     * Tools stay off unless this is true. A script can still disable them
     * for one request, and it can only use tools that are enabled here.
     */
    enabled: boolean;

    /**
     * The maximum number of model calls in one chat, including the final answer.
     */
    maxRounds: number;

    /**
     * Which built-in tools are available.
     */
    builtIn: AIChatBuiltInToolsConfig;
}

/**
 * Which built-in tools the server offers.
 */
export interface AIChatBuiltInToolsConfig {
    /**
     * Whether `get_weather` is offered. It uses Open-Meteo and needs no API key.
     */
    weather: boolean;

    /**
     * Whether `get_current_time` is offered.
     */
    time: boolean;

    /**
     * Whether `fetch_url` is offered.
     *
     * `true` uses the default timeout, size limit, and redirect cap.
     * An object enables the tool with those limits overridden.
     * `false` disables it.
     */
    fetchUrl: boolean | AIChatFetchUrlConfig;

    /**
     * Web search settings.
     *
     * The tool is offered only when this object includes a provider and an API key.
     */
    webSearch?: AIChatWebSearchConfig;
}

/**
 * Limits for the `fetch_url` tool.
 */
export interface AIChatFetchUrlConfig {
    /**
     * How long a single request, including redirects, may take.
     */
    timeoutMs?: number;

    /**
     * The maximum response body size, in bytes.
     */
    maxBytes?: number;

    /**
     * The maximum number of redirects to follow.
     */
    maxRedirects?: number;
}

/**
 * Settings for the `web_search` tool.
 */
export interface AIChatWebSearchConfig {
    /**
     * The search backend.
     */
    provider: 'brave' | 'tavily';

    /**
     * The API key for {@link provider}.
     */
    apiKey: string;

    /**
     * The maximum number of results to return. Defaults to 5.
     */
    maxResults?: number;
}

/**
 * Context passed to a tool when the server runs it.
 */
export interface AIToolContext {
    /**
     * The user that the chat request belongs to.
     */
    userId: string;

    /**
     * Aborted when the chat request is cancelled.
     */
    abortSignal: AbortSignal;

    /**
     * The server's chat tool configuration.
     */
    config: AIChatToolsConfig;
}

/**
 * A server-side tool the model can ask the chat API to run.
 */
export interface AITool {
    /**
     * The tool name sent to the model.
     *
     * Must be 1-64 characters and contain only letters, numbers, underscores, and hyphens.
     */
    name: string;

    /**
     * A short description of what the tool does and when to use it.
     */
    description: string;

    /**
     * JSON Schema for the tool arguments.
     */
    inputSchema: AIToolInputSchema;

    /**
     * Runs the tool.
     *
     * Return JSON-serializable data. Throw to report a failure; the error
     * message is sent back to the model so it can recover.
     *
     * @param args The arguments the model supplied.
     * @param context The user, abort signal, and server tool configuration.
     */
    execute(args: unknown, context: AIToolContext): Promise<unknown>;
}

/**
 * The text result of running a tool, ready to send back to the model.
 */
export interface AIToolExecutionResult {
    /**
     * Whether the tool ran successfully.
     */
    status: 'success' | 'error';

    /**
     * The text sent back to the model.
     */
    content: string;
}
