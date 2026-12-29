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
import type { AIChatToolsConfig, AITool, AIToolContext } from './AITool';
import { AIToolRegistry } from './AIToolRegistry';
import { htmlToReadableText } from './htmlToText';
import type { DnsLookup, SafeGetTransport } from './SafeFetch';
import { safeGet } from './SafeFetch';

export const GET_CURRENT_TIME_TOOL_NAME = 'get_current_time';
export const GET_WEATHER_TOOL_NAME = 'get_weather';
export const WEB_SEARCH_TOOL_NAME = 'web_search';
export const FETCH_URL_TOOL_NAME = 'fetch_url';

const WEATHER_TIMEOUT_MS = 10_000;
const SEARCH_TIMEOUT_MS = 10_000;
const DEFAULT_SEARCH_RESULTS = 5;

const WEATHER_CODES: Record<number, string> = {
    0: 'Clear',
    1: 'Mainly clear',
    2: 'Partly cloudy',
    3: 'Overcast',
    45: 'Fog',
    48: 'Depositing rime fog',
    51: 'Light drizzle',
    53: 'Drizzle',
    55: 'Dense drizzle',
    61: 'Slight rain',
    63: 'Rain',
    65: 'Heavy rain',
    71: 'Slight snow',
    73: 'Snow',
    75: 'Heavy snow',
    80: 'Rain showers',
    81: 'Moderate rain showers',
    82: 'Violent rain showers',
    95: 'Thunderstorm',
    96: 'Thunderstorm with hail',
    99: 'Thunderstorm with heavy hail',
};

/**
 * Dependencies that tests replace. Production uses the platform defaults.
 */
export interface BuiltInToolDependencies {
    /**
     * Fetch used by weather and web search.
     */
    fetch?: typeof fetch;

    /**
     * Clock used by `get_current_time`.
     */
    now?: () => Date;

    /**
     * DNS lookup used by `fetch_url`.
     */
    lookup?: DnsLookup;

    /**
     * HTTP transport used by `fetch_url`.
     */
    transport?: SafeGetTransport;
}

/**
 * Builds the registry of built-in tools that `config` enables.
 *
 * `web_search` is omitted when no API key is configured.
 *
 * @param config The `ai.chat.tools` configuration.
 * @param dependencies Optional test doubles.
 */
export function createBuiltInToolRegistry(
    config: AIChatToolsConfig,
    dependencies: BuiltInToolDependencies = {}
): AIToolRegistry {
    const tools: AITool[] = [];
    if (config.builtIn.time) {
        tools.push(createGetCurrentTimeTool(dependencies.now));
    }
    if (config.builtIn.weather) {
        tools.push(createGetWeatherTool(dependencies.fetch));
    }
    if (config.builtIn.fetchUrl) {
        tools.push(
            createFetchUrlTool({
                lookup: dependencies.lookup,
                transport: dependencies.transport,
            })
        );
    }
    if (config.builtIn.webSearch?.apiKey && config.builtIn.webSearch.provider) {
        tools.push(createWebSearchTool(dependencies.fetch));
    }
    return new AIToolRegistry(tools);
}

/**
 * Creates the `get_current_time` tool.
 *
 * @param now Clock override for tests.
 */
export function createGetCurrentTimeTool(
    now: () => Date = () => new Date()
): AITool {
    return {
        name: GET_CURRENT_TIME_TOOL_NAME,
        description:
            'Get the current date and time. Optionally pass an IANA timezone such as America/New_York. Defaults to UTC.',
        inputSchema: {
            type: 'object',
            properties: {
                timezone: {
                    type: 'string',
                    description:
                        'IANA timezone name, for example Europe/Paris. Defaults to UTC.',
                },
            },
            additionalProperties: false,
        },
        async execute(args) {
            const record = asRecord(args);
            const timezone = asString(record.timezone) ?? 'UTC';
            if (!isValidTimeZone(timezone)) {
                throw new Error(
                    `Timezone "${timezone}" is not a valid IANA timezone.`
                );
            }
            const current = now();
            const local = new Intl.DateTimeFormat('en-US', {
                timeZone: timezone,
                dateStyle: 'full',
                timeStyle: 'long',
            }).format(current);
            return {
                utc: current.toISOString(),
                timezone,
                local,
            };
        },
    };
}

/**
 * Creates the `get_weather` tool. It calls Open-Meteo and does not use an API key.
 *
 * @param fetchImpl Fetch override for tests.
 */
export function createGetWeatherTool(fetchImpl: typeof fetch = fetch): AITool {
    return {
        name: GET_WEATHER_TOOL_NAME,
        description:
            'Get the current weather and a short forecast for a place name or latitude and longitude. Uses Open-Meteo.',
        inputSchema: {
            type: 'object',
            properties: {
                place: {
                    type: 'string',
                    description:
                        'Place name to look up, for example Seattle or Paris, France.',
                },
                latitude: {
                    type: 'number',
                    description:
                        'Latitude in decimal degrees. Use with longitude.',
                },
                longitude: {
                    type: 'number',
                    description:
                        'Longitude in decimal degrees. Use with latitude.',
                },
            },
            additionalProperties: false,
        },
        async execute(args, context) {
            const record = asRecord(args);
            const latitude = asNumber(record.latitude);
            const longitude = asNumber(record.longitude);
            let location: {
                name: string;
                latitude: number;
                longitude: number;
                country?: string;
                timezone?: string;
            };

            if (latitude !== undefined || longitude !== undefined) {
                if (
                    latitude === undefined ||
                    longitude === undefined ||
                    latitude < -90 ||
                    latitude > 90 ||
                    longitude < -180 ||
                    longitude > 180
                ) {
                    throw new Error(
                        'latitude and longitude must both be valid coordinates.'
                    );
                }
                location = {
                    name: asString(record.place) ?? `${latitude}, ${longitude}`,
                    latitude,
                    longitude,
                };
            } else {
                const place = asString(record.place);
                if (!place || place.length > 200) {
                    throw new Error(
                        'Provide a place name or latitude and longitude.'
                    );
                }
                location = await geocodePlace(place, fetchImpl, context);
            }

            const forecastUrl =
                'https://api.open-meteo.com/v1/forecast?' +
                new URLSearchParams({
                    latitude: String(location.latitude),
                    longitude: String(location.longitude),
                    current:
                        'temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m',
                    daily: 'weather_code,temperature_2m_max,temperature_2m_min',
                    forecast_days: '3',
                    timezone: 'auto',
                }).toString();
            const forecast = asRecord(
                await fetchJson(
                    forecastUrl,
                    fetchImpl,
                    context,
                    WEATHER_TIMEOUT_MS
                )
            );
            const current = asRecord(forecast.current);
            const daily = asRecord(forecast.daily);
            const days = zipDaily(daily);
            return {
                location,
                current: {
                    temperatureC: asNumber(current.temperature_2m) ?? null,
                    humidityPercent:
                        asNumber(current.relative_humidity_2m) ?? null,
                    windSpeedKmh: asNumber(current.wind_speed_10m) ?? null,
                    condition: weatherLabel(asNumber(current.weather_code)),
                },
                forecast: days,
            };
        },
    };
}

/**
 * Creates the `web_search` tool.
 *
 * The tool reads the provider and API key from the chat tool configuration.
 * It should not be registered when no key is configured.
 *
 * @param fetchImpl Fetch override for tests.
 */
export function createWebSearchTool(fetchImpl: typeof fetch = fetch): AITool {
    return {
        name: WEB_SEARCH_TOOL_NAME,
        description:
            'Search the public web. Use this for recent events, facts that may have changed, or sources.',
        inputSchema: {
            type: 'object',
            properties: {
                query: {
                    type: 'string',
                    description: 'The search query.',
                },
                maxResults: {
                    type: 'integer',
                    minimum: 1,
                    maximum: 10,
                    description: 'How many results to return. Defaults to 5.',
                },
            },
            required: ['query'],
            additionalProperties: false,
        },
        async execute(args, context) {
            const search = context.config.builtIn.webSearch;
            if (!search?.apiKey || !search.provider) {
                throw new Error('Web search is not configured.');
            }
            const record = asRecord(args);
            const query = asString(record.query);
            if (!query || query.length > 500) {
                throw new Error('Provide a search query.');
            }
            const maxResults = clampResults(
                asNumber(record.maxResults) ??
                    search.maxResults ??
                    DEFAULT_SEARCH_RESULTS
            );
            if (search.provider === 'brave') {
                return searchBrave(
                    query,
                    maxResults,
                    search.apiKey,
                    fetchImpl,
                    context
                );
            }
            if (search.provider === 'tavily') {
                return searchTavily(
                    query,
                    maxResults,
                    search.apiKey,
                    fetchImpl,
                    context
                );
            }
            throw new Error('Web search provider is not supported.');
        },
    };
}

/**
 * Creates the `fetch_url` tool.
 *
 * GET only. The page is reduced to readable text. Private, loopback,
 * link-local, and metadata addresses are refused, including after DNS
 * resolution and redirects.
 *
 * @param dependencies Optional DNS and HTTP test doubles.
 */
export function createFetchUrlTool(
    dependencies: Pick<BuiltInToolDependencies, 'lookup' | 'transport'> = {}
): AITool {
    return {
        name: FETCH_URL_TOOL_NAME,
        description:
            'Fetch a public http or https URL and return readable text. Use this to read a specific page. Does not run page scripts.',
        inputSchema: {
            type: 'object',
            properties: {
                url: {
                    type: 'string',
                    description: 'The http or https URL to fetch.',
                },
            },
            required: ['url'],
            additionalProperties: false,
        },
        async execute(args, context) {
            const url = asString(asRecord(args).url);
            if (!url || url.length > 2000) {
                throw new Error('Provide an http or https URL.');
            }
            const limits = fetchLimits(context.config);
            const result = await safeGet(url, {
                timeoutMs: limits.timeoutMs,
                maxBytes: limits.maxBytes,
                maxRedirects: limits.maxRedirects,
                signal: context.abortSignal,
                lookup: dependencies.lookup,
                transport: dependencies.transport,
            });
            if (result.ok === false) {
                throw new Error(result.error);
            }
            const text = readableBody(result.body, result.contentType);
            return {
                url: result.url,
                statusCode: result.statusCode,
                contentType: result.contentType,
                content: text,
            };
        },
    };
}

function fetchLimits(config: AIChatToolsConfig): {
    timeoutMs?: number;
    maxBytes?: number;
    maxRedirects?: number;
} {
    const fetchUrl = config.builtIn.fetchUrl;
    if (!fetchUrl || typeof fetchUrl === 'boolean') {
        return {};
    }
    return fetchUrl;
}

async function geocodePlace(
    place: string,
    fetchImpl: typeof fetch,
    context: AIToolContext
): Promise<{
    name: string;
    latitude: number;
    longitude: number;
    country?: string;
    timezone?: string;
}> {
    const url =
        'https://geocoding-api.open-meteo.com/v1/search?' +
        new URLSearchParams({
            name: place,
            count: '1',
            language: 'en',
            format: 'json',
        }).toString();
    const body = asRecord(
        await fetchJson(url, fetchImpl, context, WEATHER_TIMEOUT_MS)
    );
    const results = Array.isArray(body.results) ? body.results : [];
    const first = asRecord(results[0]);
    const latitude = asNumber(first.latitude);
    const longitude = asNumber(first.longitude);
    if (latitude === undefined || longitude === undefined) {
        throw new Error(`No location found for "${place}".`);
    }
    const country = asString(first.country);
    const timezone = asString(first.timezone);
    return {
        name: asString(first.name) ?? place,
        latitude,
        longitude,
        ...(country ? { country } : {}),
        ...(timezone ? { timezone } : {}),
    };
}

function zipDaily(daily: Record<string, unknown>): Array<{
    date: string;
    condition: string;
    highC: number | null;
    lowC: number | null;
}> {
    const dates = Array.isArray(daily.time) ? daily.time : [];
    const codes = Array.isArray(daily.weather_code) ? daily.weather_code : [];
    const highs = Array.isArray(daily.temperature_2m_max)
        ? daily.temperature_2m_max
        : [];
    const lows = Array.isArray(daily.temperature_2m_min)
        ? daily.temperature_2m_min
        : [];
    const days = [];
    for (let i = 0; i < dates.length && i < 3; i++) {
        const date = asString(dates[i]);
        if (!date) {
            continue;
        }
        days.push({
            date,
            condition: weatherLabel(asNumber(codes[i])),
            highC: asNumber(highs[i]) ?? null,
            lowC: asNumber(lows[i]) ?? null,
        });
    }
    return days;
}

function weatherLabel(code: number | undefined): string {
    if (code === undefined) {
        return 'Unknown';
    }
    return WEATHER_CODES[code] ?? `Weather code ${code}`;
}

async function searchBrave(
    query: string,
    maxResults: number,
    apiKey: string,
    fetchImpl: typeof fetch,
    context: AIToolContext
): Promise<{ results: SearchResult[] }> {
    const url =
        'https://api.search.brave.com/res/v1/web/search?' +
        new URLSearchParams({
            q: query,
            count: String(maxResults),
        }).toString();
    const body = asRecord(
        await fetchJson(url, fetchImpl, context, SEARCH_TIMEOUT_MS, {
            accept: 'application/json',
            'x-subscription-token': apiKey,
        })
    );
    const web = asRecord(body.web);
    const results = Array.isArray(web.results) ? web.results : [];
    return {
        results: results.slice(0, maxResults).map((item) => {
            const record = asRecord(item);
            return {
                title: asString(record.title) ?? '',
                url: asString(record.url) ?? '',
                snippet: asString(record.description) ?? '',
            };
        }),
    };
}

async function searchTavily(
    query: string,
    maxResults: number,
    apiKey: string,
    fetchImpl: typeof fetch,
    context: AIToolContext
): Promise<{ results: SearchResult[] }> {
    const signal = AbortSignal.any([
        context.abortSignal,
        AbortSignal.timeout(SEARCH_TIMEOUT_MS),
    ]);
    let response: Response;
    try {
        response = await fetchImpl('https://api.tavily.com/search', {
            method: 'POST',
            headers: {
                accept: 'application/json',
                'content-type': 'application/json',
            },
            body: JSON.stringify({
                api_key: apiKey,
                query,
                max_results: maxResults,
                search_depth: 'basic',
            }),
            signal,
        });
    } catch (err) {
        if (signal.aborted && context.abortSignal.aborted) {
            throw new Error('The request was cancelled.');
        }
        if (signal.aborted) {
            throw new Error('The search timed out.');
        }
        throw err instanceof Error ? err : new Error('The search failed.');
    }
    if (!response.ok) {
        throw new Error(`The search failed (${response.status}).`);
    }
    const body = asRecord(await response.json());
    const results = Array.isArray(body.results) ? body.results : [];
    return {
        results: results.slice(0, maxResults).map((item) => {
            const record = asRecord(item);
            return {
                title: asString(record.title) ?? '',
                url: asString(record.url) ?? '',
                snippet: asString(record.content) ?? '',
            };
        }),
    };
}

interface SearchResult {
    title: string;
    url: string;
    snippet: string;
}

async function fetchJson(
    url: string,
    fetchImpl: typeof fetch,
    context: AIToolContext,
    timeoutMs: number,
    headers: Record<string, string> = {}
): Promise<unknown> {
    const signal = AbortSignal.any([
        context.abortSignal,
        AbortSignal.timeout(timeoutMs),
    ]);
    let response: Response;
    try {
        response = await fetchImpl(url, {
            method: 'GET',
            headers: {
                accept: 'application/json',
                'user-agent': 'CasualOS AI tools',
                ...headers,
            },
            signal,
        });
    } catch (err) {
        if (context.abortSignal.aborted) {
            throw new Error('The request was cancelled.');
        }
        if (signal.aborted) {
            throw new Error('The request timed out.');
        }
        throw err instanceof Error ? err : new Error('The request failed.');
    }
    if (!response.ok) {
        throw new Error(`The request failed (${response.status}).`);
    }
    return response.json();
}

function readableBody(body: Buffer, contentType: string): string {
    const mime = contentType.toLowerCase().split(';')[0].trim();
    if (
        mime &&
        mime !== 'text/html' &&
        mime !== 'application/xhtml+xml' &&
        mime !== 'text/plain' &&
        mime !== 'application/json' &&
        mime !== 'text/xml' &&
        mime !== 'application/xml' &&
        !mime.startsWith('text/')
    ) {
        throw new Error(
            `The URL did not return readable text (${mime || 'unknown type'}).`
        );
    }
    const raw = body.toString('utf8');
    if (raw.includes('\0')) {
        throw new Error('The URL did not return readable text.');
    }
    if (
        mime === 'text/html' ||
        mime === 'application/xhtml+xml' ||
        (!mime && /<html[\s>]/i.test(raw))
    ) {
        return htmlToReadableText(raw);
    }
    return raw.trim();
}

function clampResults(value: number): number {
    if (!Number.isFinite(value)) {
        return DEFAULT_SEARCH_RESULTS;
    }
    return Math.min(10, Math.max(1, Math.floor(value)));
}

function isValidTimeZone(timeZone: string): boolean {
    try {
        Intl.DateTimeFormat(undefined, { timeZone });
        return true;
    } catch {
        return false;
    }
}

function asRecord(value: unknown): Record<string, unknown> {
    if (typeof value === 'string') {
        try {
            return asRecord(JSON.parse(value));
        } catch {
            return {};
        }
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) {
        return value as Record<string, unknown>;
    }
    return {};
}

function asString(value: unknown): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
}

function asNumber(value: unknown): number | undefined {
    if (typeof value === 'number' && Number.isFinite(value)) {
        return value;
    }
    if (typeof value === 'string' && value.trim()) {
        const parsed = Number(value);
        if (Number.isFinite(parsed)) {
            return parsed;
        }
    }
    return undefined;
}
