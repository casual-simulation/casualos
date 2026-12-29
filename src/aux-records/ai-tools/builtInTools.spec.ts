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
import type { AIChatToolsConfig, AIToolContext } from './AITool';
import {
    createFetchUrlTool,
    createGetCurrentTimeTool,
    createGetWeatherTool,
    createWebSearchTool,
} from './builtInTools';
import { htmlToReadableText } from './htmlToText';

const config: AIChatToolsConfig = {
    enabled: true,
    maxRounds: 5,
    builtIn: {
        weather: true,
        time: true,
        fetchUrl: true,
        webSearch: { provider: 'brave', apiKey: 'brave-key' },
    },
};

function context(overrides: Partial<AIChatToolsConfig> = {}): AIToolContext {
    return {
        userId: 'user-1',
        abortSignal: new AbortController().signal,
        config: {
            ...config,
            ...overrides,
            builtIn: {
                ...config.builtIn,
                ...overrides.builtIn,
            },
        },
    };
}

function jsonResponse(body: unknown, status = 200): Response {
    return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => body,
    } as Response;
}

describe('get_current_time', () => {
    const now = () => new Date('2026-12-15T19:37:00.000Z');

    it('defaults to UTC', async () => {
        const tool = createGetCurrentTimeTool(now);
        await expect(tool.execute({}, context())).resolves.toMatchObject({
            utc: '2026-12-15T19:37:00.000Z',
            timezone: 'UTC',
        });
    });

    it('formats an IANA timezone and rejects an unknown one', async () => {
        const tool = createGetCurrentTimeTool(now);
        const result = await tool.execute(
            { timezone: 'America/New_York' },
            context()
        );
        expect(result).toMatchObject({
            utc: '2026-12-15T19:37:00.000Z',
            timezone: 'America/New_York',
        });
        expect((result as { local: string }).local).toContain('2026');

        await expect(
            tool.execute({ timezone: 'Not/AZone' }, context())
        ).rejects.toThrow(/IANA timezone/);
    });
});

describe('get_weather', () => {
    it('geocodes a place and returns the forecast', async () => {
        const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
            const url = String(input);
            if (url.includes('geocoding-api.open-meteo.com')) {
                expect(url).toContain('name=Paris');
                return jsonResponse({
                    results: [
                        {
                            name: 'Paris',
                            latitude: 48.86,
                            longitude: 2.35,
                            country: 'France',
                            timezone: 'Europe/Paris',
                        },
                    ],
                });
            }
            expect(url).toContain('latitude=48.86');
            expect(url).toContain('longitude=2.35');
            return jsonResponse({
                current: {
                    temperature_2m: 7.5,
                    relative_humidity_2m: 80,
                    weather_code: 3,
                    wind_speed_10m: 12,
                },
                daily: {
                    time: ['2026-12-15', '2026-12-16'],
                    weather_code: [3, 61],
                    temperature_2m_max: [9, 8],
                    temperature_2m_min: [4, 3],
                },
            });
        });

        const tool = createGetWeatherTool(fetchMock as typeof fetch);
        const result = await tool.execute({ place: 'Paris' }, context());

        expect(result).toMatchObject({
            location: { name: 'Paris', country: 'France' },
            current: { temperatureC: 7.5, condition: 'Overcast' },
            forecast: [
                {
                    date: '2026-12-15',
                    condition: 'Overcast',
                    highC: 9,
                    lowC: 4,
                },
                { date: '2026-12-16', condition: 'Slight rain' },
            ],
        });
    });

    it('uses latitude and longitude without geocoding', async () => {
        const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
            expect(String(input)).toContain('api.open-meteo.com/v1/forecast');
            return jsonResponse({
                current: { temperature_2m: 1, weather_code: 0 },
                daily: { time: [], weather_code: [] },
            });
        });
        const tool = createGetWeatherTool(fetchMock as typeof fetch);
        await tool.execute({ latitude: 40.7, longitude: -74 }, context());
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('reports a place that cannot be found', async () => {
        const fetchMock = jest.fn(async () => jsonResponse({ results: [] }));
        const tool = createGetWeatherTool(fetchMock as typeof fetch);
        await expect(
            tool.execute({ place: 'Nowhereville' }, context())
        ).rejects.toThrow(/No location found/);
    });
});

describe('web_search', () => {
    it('calls Brave with the subscription token and does not return the key', async () => {
        const fetchMock = jest.fn(
            async (input: RequestInfo | URL, init?: RequestInit) => {
                expect(String(input)).toContain('api.search.brave.com');
                expect(String(input)).toContain('q=casualos');
                const headers = init?.headers as Record<string, string>;
                expect(headers['x-subscription-token']).toBe('brave-key');
                return jsonResponse({
                    web: {
                        results: [
                            {
                                title: 'CasualOS',
                                url: 'https://casualos.com',
                                description: 'A multiplayer OS',
                            },
                        ],
                    },
                });
            }
        );
        const tool = createWebSearchTool(fetchMock as typeof fetch);
        const result = await tool.execute({ query: 'casualos' }, context());
        expect(result).toEqual({
            results: [
                {
                    title: 'CasualOS',
                    url: 'https://casualos.com',
                    snippet: 'A multiplayer OS',
                },
            ],
        });
        expect(JSON.stringify(result)).not.toContain('brave-key');
    });

    it('posts a Tavily search', async () => {
        const fetchMock = jest.fn(
            async (input: RequestInfo | URL, init?: RequestInit) => {
                expect(String(input)).toBe('https://api.tavily.com/search');
                expect(init?.method).toBe('POST');
                const body = JSON.parse(String(init?.body));
                expect(body).toMatchObject({
                    api_key: 'tvly-key',
                    query: 'weather satellites',
                    max_results: 2,
                });
                return jsonResponse({
                    results: [
                        {
                            title: 'Satellites',
                            url: 'https://example.com/sat',
                            content: 'They watch clouds.',
                        },
                    ],
                });
            }
        );
        const tool = createWebSearchTool(fetchMock as typeof fetch);
        const result = await tool.execute(
            { query: 'weather satellites', maxResults: 2 },
            context({
                builtIn: {
                    weather: true,
                    time: true,
                    fetchUrl: true,
                    webSearch: { provider: 'tavily', apiKey: 'tvly-key' },
                },
            })
        );
        expect(result).toEqual({
            results: [
                {
                    title: 'Satellites',
                    url: 'https://example.com/sat',
                    snippet: 'They watch clouds.',
                },
            ],
        });
        expect(JSON.stringify(result)).not.toContain('tvly-key');
    });
});

describe('fetch_url', () => {
    const lookup = async (hostname: string) => {
        if (hostname === 'example.com') {
            return [{ address: '93.184.216.34', family: 4 }];
        }
        if (hostname === 'rebind.example') {
            return [{ address: '10.0.0.4', family: 4 }];
        }
        throw new Error(`ENOTFOUND ${hostname}`);
    };

    it('returns readable text for an HTML page', async () => {
        const tool = createFetchUrlTool({
            lookup,
            transport: async () => ({
                statusCode: 200,
                headers: { 'content-type': 'text/html' },
                body: Buffer.from(
                    '<html><head><style>p{}</style></head><body><h1>Hello</h1><script>alert(1)</script><p>World</p></body></html>'
                ),
            }),
        });

        const result = await tool.execute(
            { url: 'https://example.com/page' },
            context()
        );
        expect(result).toMatchObject({
            url: 'https://example.com/page',
            statusCode: 200,
            content: expect.stringContaining('Hello'),
        });
        expect((result as { content: string }).content).toContain('World');
        expect((result as { content: string }).content).not.toContain('alert');
    });

    it.each([
        'http://127.0.0.1/',
        'http://169.254.169.254/latest/meta-data',
        'http://[::1]/',
        'https://rebind.example/secret',
        'file:///etc/passwd',
    ])('refuses %s', async (url) => {
        const transport = jest.fn();
        const tool = createFetchUrlTool({ lookup, transport });
        await expect(tool.execute({ url }, context())).rejects.toThrow(
            /not allowed|Only http/
        );
        expect(transport).not.toHaveBeenCalled();
    });
});

describe('htmlToReadableText', () => {
    it('drops scripts and keeps link targets', () => {
        const text = htmlToReadableText(
            '<p>See <a href="https://example.com">docs</a>.</p><script>secret()</script>'
        );
        expect(text).toContain('docs (https://example.com)');
        expect(text).not.toContain('secret');
    });
});
