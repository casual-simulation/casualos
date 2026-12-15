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
import { mapAllowedChatModels } from './AIChatModels';

describe('mapAllowedChatModels()', () => {
    it('assigns a plain model list to the default provider', () => {
        expect(
            mapAllowedChatModels('bedrock', [
                'us.anthropic.claude-sonnet-4-6',
                'amazon.nova-lite-v1:0',
            ])
        ).toEqual([
            {
                provider: 'bedrock',
                model: 'us.anthropic.claude-sonnet-4-6',
            },
            {
                provider: 'bedrock',
                model: 'amazon.nova-lite-v1:0',
            },
        ]);
    });

    it('uses the default provider for every built-in provider name', () => {
        for (const provider of ['openai', 'google', 'anthropic', 'bedrock']) {
            expect(mapAllowedChatModels(provider, ['model-a'])).toEqual([
                { provider, model: 'model-a' },
            ]);
        }
    });

    it('keeps explicit provider objects and fills in a missing provider', () => {
        expect(
            mapAllowedChatModels('bedrock', [
                'amazon.nova-lite-v1:0',
                {
                    model: 'us.anthropic.claude-haiku-4-5-20251001-v1:0',
                },
                { provider: 'openai', model: 'gpt-4o' },
            ])
        ).toEqual([
            { provider: 'bedrock', model: 'amazon.nova-lite-v1:0' },
            {
                provider: 'bedrock',
                model: 'us.anthropic.claude-haiku-4-5-20251001-v1:0',
            },
            { provider: 'openai', model: 'gpt-4o' },
        ]);
    });

    it('maps a custom OpenAI-compatible entry by its name', () => {
        expect(
            mapAllowedChatModels('bedrock', [
                {
                    provider: 'custom-openai-completions',
                    name: 'local',
                    models: ['local-model'],
                },
            ])
        ).toEqual([{ provider: 'local', model: 'local-model' }]);
    });
});
