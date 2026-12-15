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
import { createBuiltInToolRegistry } from './builtInTools';

const config: AIChatToolsConfig = {
    enabled: true,
    maxRounds: 5,
    builtIn: {
        weather: true,
        time: true,
        fetchUrl: true,
    },
};

function context(): AIToolContext {
    return {
        userId: 'user-1',
        abortSignal: new AbortController().signal,
        config,
    };
}

function tool(name: string, execute: AITool['execute']): AITool {
    return {
        name,
        description: `${name} description`,
        inputSchema: { type: 'object' },
        execute,
    };
}

describe('AIToolRegistry', () => {
    beforeEach(() => {
        jest.spyOn(console, 'log').mockImplementation(() => {
            // Tool execution logs are not part of these assertions.
        });
        jest.spyOn(console, 'warn').mockImplementation(() => {
            // Tool failures are asserted through the result.
        });
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('lists tools in registration order and exposes their definitions', () => {
        const registry = new AIToolRegistry([
            tool('get_weather', async () => ({})),
            tool('get_current_time', async () => ({})),
        ]);

        expect(registry.list().map((item) => item.name)).toEqual([
            'get_weather',
            'get_current_time',
        ]);
        expect(registry.definitions()).toEqual([
            {
                name: 'get_weather',
                description: 'get_weather description',
                inputSchema: { type: 'object' },
            },
            {
                name: 'get_current_time',
                description: 'get_current_time description',
                inputSchema: { type: 'object' },
            },
        ]);
    });

    it('rejects duplicate and invalid names', () => {
        const registry = new AIToolRegistry();
        registry.register(tool('get_weather', async () => ({})));
        expect(() =>
            registry.register(tool('get_weather', async () => ({})))
        ).toThrow(/already registered/);
        expect(() =>
            registry.register(tool('has a space', async () => ({})))
        ).toThrow(/invalid/);
    });

    it('serializes a successful result and returns tool errors to the caller', async () => {
        const registry = new AIToolRegistry([
            tool('get_weather', async (args) => ({ ok: true, args })),
            tool('get_current_time', async () => {
                throw new Error('clock unavailable');
            }),
        ]);

        await expect(
            registry.execute('get_weather', { place: 'Paris' }, context())
        ).resolves.toEqual({
            status: 'success',
            content: JSON.stringify({ ok: true, args: { place: 'Paris' } }),
        });
        await expect(
            registry.execute('get_current_time', {}, context())
        ).resolves.toEqual({
            status: 'error',
            content: JSON.stringify({ error: 'clock unavailable' }),
        });
        await expect(
            registry.execute('missing', {}, context())
        ).resolves.toEqual({
            status: 'error',
            content: JSON.stringify({ error: 'Unknown tool: missing' }),
        });
    });

    it('offers built-in tools that the config enables', () => {
        const withSearch = createBuiltInToolRegistry({
            enabled: true,
            maxRounds: 5,
            builtIn: {
                weather: true,
                time: false,
                fetchUrl: false,
                webSearch: { provider: 'brave', apiKey: 'brave-key' },
            },
        });
        expect(withSearch.list().map((item) => item.name)).toEqual([
            'get_weather',
            'web_search',
        ]);

        const withoutSearch = createBuiltInToolRegistry({
            enabled: true,
            maxRounds: 5,
            builtIn: {
                weather: false,
                time: true,
                fetchUrl: true,
            },
        });
        expect(withoutSearch.list().map((item) => item.name)).toEqual([
            'get_current_time',
            'fetch_url',
        ]);
    });
});
