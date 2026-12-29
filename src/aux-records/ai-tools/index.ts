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
export type {
    AIChatBuiltInToolsConfig,
    AIChatFetchUrlConfig,
    AIChatToolsConfig,
    AIChatWebSearchConfig,
    AITool,
    AIToolContext,
    AIToolExecutionResult,
    AIToolInputSchema,
} from './AITool';
export {
    AI_TOOL_NAME_PATTERN,
    AIToolRegistry,
    MAX_TOOL_RESULT_CHARACTERS,
} from './AIToolRegistry';
export type {
    DnsLookup,
    SafeGetFailure,
    SafeGetOptions,
    SafeGetRequest,
    SafeGetResponse,
    SafeGetResult,
    SafeGetSuccess,
    SafeGetTransport,
    ResolvedSocketAddress,
} from './SafeFetch';
export {
    DEFAULT_SAFE_GET_MAX_BYTES,
    DEFAULT_SAFE_GET_MAX_REDIRECTS,
    DEFAULT_SAFE_GET_TIMEOUT_MS,
    safeGet,
    unsafeUrlReason,
} from './SafeFetch';
export { htmlToReadableText } from './htmlToText';
export type { BuiltInToolDependencies } from './builtInTools';
export {
    FETCH_URL_TOOL_NAME,
    GET_CURRENT_TIME_TOOL_NAME,
    GET_WEATHER_TOOL_NAME,
    WEB_SEARCH_TOOL_NAME,
    createBuiltInToolRegistry,
    createFetchUrlTool,
    createGetCurrentTimeTool,
    createGetWeatherTool,
    createWebSearchTool,
} from './builtInTools';
export type {
    AIChatRoundUsage,
    AIChatToolLoopResult,
    AIChatToolLoopState,
} from './AIChatToolLoop';
export { runAIChatToolLoop, streamAIChatToolLoop } from './AIChatToolLoop';
