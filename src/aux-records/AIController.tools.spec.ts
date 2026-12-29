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
import type {
    AIChatInterfaceRequest,
    AIChatInterfaceResponse,
    AIChatInterfaceStreamResponse,
} from './AIChatInterface';
import { AIController } from './AIController';
import type { AIChatToolsConfig, AITool } from './ai-tools';
import { AIToolRegistry } from './ai-tools';
import { buildSubscriptionConfig } from './SubscriptionConfigBuilder';
import { createTestControllers, unwindAndCaptureAsync } from './TestUtils';

console.log = jest.fn();
console.warn = jest.fn();

describe('AIController tools', () => {
    const userId = 'test-user';
    const userSubscriptionTier = 'test-tier';
    const toolConfig: AIChatToolsConfig = {
        enabled: true,
        maxRounds: 5,
        builtIn: {
            weather: true,
            time: false,
            fetchUrl: false,
        },
    };

    let execute: jest.Mock;
    let chatInterface: {
        chat: jest.Mock<
            Promise<AIChatInterfaceResponse>,
            [AIChatInterfaceRequest]
        >;
        chatStream: jest.Mock<
            AsyncIterable<AIChatInterfaceStreamResponse>,
            [AIChatInterfaceRequest]
        >;
    };

    function controllerFor(registry: AIToolRegistry) {
        const services = createTestControllers(null);
        const controller = new AIController({
            chat: {
                interfaces: {
                    provider1: chatInterface,
                },
                options: {
                    defaultModel: 'default-model',
                    defaultModelProvider: 'provider1',
                    allowedChatModels: [
                        { provider: 'provider1', model: 'test-model1' },
                    ],
                    allowedChatSubscriptionTiers: [userSubscriptionTier],
                    tokenModifierRatio: {},
                    tools: {
                        enabled: true,
                        maxRounds: 5,
                        registry,
                        config: toolConfig,
                    },
                },
            },
            generateSkybox: null,
            images: null,
            hume: null,
            sloyd: null,
            openai: null,
            metrics: services.store,
            config: services.store,
            policies: null,
            policyController: null,
            records: services.store,
        });
        return { controller, store: services.store };
    }

    beforeEach(() => {
        execute = jest.fn(async () => ({ summary: 'sunny' }));
        chatInterface = {
            chat: jest.fn(),
            chatStream: jest.fn(),
        };
    });

    function registry(): AIToolRegistry {
        const weather: AITool = {
            name: 'get_weather',
            description: 'Weather',
            inputSchema: {
                type: 'object',
                properties: { place: { type: 'string' } },
            },
            execute,
        };
        return new AIToolRegistry([weather]);
    }

    it('counts every round toward chat metrics', async () => {
        const { controller, store } = controllerFor(registry());
        chatInterface.chat
            .mockResolvedValueOnce({
                choices: [
                    {
                        role: 'assistant',
                        content: '',
                        functionCall: {
                            id: 'call-1',
                            name: 'get_weather',
                            arguments: { place: 'Paris' },
                        },
                        finishReason: 'tool_use',
                    },
                ],
                totalTokens: 10,
                inputTokens: 6,
                outputTokens: 4,
            })
            .mockResolvedValueOnce({
                choices: [
                    {
                        role: 'assistant',
                        content: 'It is sunny.',
                        finishReason: 'end_turn',
                    },
                ],
                totalTokens: 7,
                inputTokens: 5,
                outputTokens: 2,
            });

        const result = await controller.chat({
            model: 'test-model1',
            messages: [{ role: 'user', content: 'Weather?' }],
            userId,
            userSubscriptionTier,
            tools: ['get_weather'],
        });

        expect(result).toMatchObject({
            success: true,
            choices: [{ role: 'assistant', content: 'It is sunny.' }],
        });
        expect(execute).toHaveBeenCalledTimes(1);
        expect(chatInterface.chat.mock.calls[0][0].tools).toEqual([
            expect.objectContaining({ name: 'get_weather' }),
        ]);
        const metrics = await store.getSubscriptionAiChatMetrics({
            ownerId: userId,
        });
        expect(metrics.totalTokensInCurrentPeriod).toBe(17);
    });

    it('does not offer tools unless the script asks', async () => {
        const { controller } = controllerFor(registry());
        chatInterface.chat.mockResolvedValueOnce({
            choices: [
                { role: 'assistant', content: 'Hi', finishReason: 'stop' },
            ],
            totalTokens: 1,
            inputTokens: 1,
            outputTokens: 0,
        });

        await controller.chat({
            model: 'test-model1',
            messages: [{ role: 'user', content: 'Hi' }],
            userId,
            userSubscriptionTier,
        });

        expect(chatInterface.chat.mock.calls[0][0].tools).toBeUndefined();
        expect(execute).not.toHaveBeenCalled();
    });

    it('records both stream rounds and emits the tool status', async () => {
        const { controller, store } = controllerFor(registry());
        chatInterface.chatStream
            .mockImplementationOnce(async function* () {
                yield {
                    choices: [
                        {
                            role: 'assistant',
                            content: null,
                            functionCall: {
                                id: 'call-1',
                                name: 'get_weather',
                                arguments: { place: 'Paris' },
                            },
                        },
                    ],
                    totalTokens: 11,
                    inputTokens: 7,
                    outputTokens: 4,
                };
            })
            .mockImplementationOnce(async function* () {
                yield {
                    choices: [{ role: 'assistant', content: 'Sunny' }],
                    totalTokens: 0,
                    inputTokens: 0,
                    outputTokens: 0,
                };
                yield {
                    choices: [],
                    totalTokens: 6,
                    inputTokens: 4,
                    outputTokens: 2,
                };
            });

        const result = await unwindAndCaptureAsync(
            controller.chatStream({
                model: 'test-model1',
                messages: [{ role: 'user', content: 'Weather?' }],
                userId,
                userSubscriptionTier,
                tools: true,
            })
        );

        expect(result.result).toEqual({ success: true });
        expect(
            result.states
                .flatMap((state) => state.choices)
                .map((choice) => choice.content)
                .filter((content) => typeof content === 'string')
        ).toEqual(['using tool get_weather', 'Sunny']);
        const metrics = await store.getSubscriptionAiChatMetrics({
            ownerId: userId,
        });
        expect(metrics.totalTokensInCurrentPeriod).toBe(17);
    });

    it('stops a tool loop that would pass the subscription token limit', async () => {
        const services = createTestControllers(null);
        services.store.subscriptionConfiguration = buildSubscriptionConfig(
            (builder) =>
                builder.addSubscription('sub1', (sub) =>
                    sub
                        .withTier('tier1')
                        .withAllDefaultFeatures()
                        .withAI()
                        .withAIChat({
                            allowed: true,
                            maxTokensPerPeriod: 12,
                        })
                )
        );
        await services.store.saveUser({
            id: userId,
            email: 'test@example.com',
            phoneNumber: null,
            allSessionRevokeTimeMs: null,
            currentLoginRequestId: null,
            subscriptionId: 'sub1',
            subscriptionStatus: 'active',
        });
        const controller = new AIController({
            chat: {
                interfaces: { provider1: chatInterface },
                options: {
                    defaultModel: 'default-model',
                    defaultModelProvider: 'provider1',
                    allowedChatModels: [
                        { provider: 'provider1', model: 'test-model1' },
                    ],
                    allowedChatSubscriptionTiers: [userSubscriptionTier],
                    tokenModifierRatio: {},
                    tools: {
                        enabled: true,
                        maxRounds: 5,
                        registry: registry(),
                        config: toolConfig,
                    },
                },
            },
            generateSkybox: null,
            images: null,
            hume: null,
            sloyd: null,
            openai: null,
            metrics: services.store,
            config: services.store,
            policies: null,
            policyController: null,
            records: services.store,
        });
        chatInterface.chat.mockResolvedValueOnce({
            choices: [
                {
                    role: 'assistant',
                    content: '',
                    functionCall: {
                        id: 'call-1',
                        name: 'get_weather',
                        arguments: { place: 'Paris' },
                    },
                },
            ],
            totalTokens: 12,
            inputTokens: 8,
            outputTokens: 4,
        });

        const result = await controller.chat({
            model: 'test-model1',
            messages: [{ role: 'user', content: 'Weather?' }],
            userId,
            userSubscriptionTier,
            tools: true,
        });

        expect(result).toMatchObject({
            success: false,
            errorCode: 'subscription_limit_reached',
        });
        expect(chatInterface.chat).toHaveBeenCalledTimes(1);
        expect(execute).not.toHaveBeenCalled();
        const metrics = await services.store.getSubscriptionAiChatMetrics({
            ownerId: userId,
        });
        expect(metrics.totalTokensInCurrentPeriod).toBe(12);
    });

    it('stops a streamed tool loop at the subscription token limit', async () => {
        const services = createTestControllers(null);
        services.store.subscriptionConfiguration = buildSubscriptionConfig(
            (builder) =>
                builder.addSubscription('sub1', (sub) =>
                    sub
                        .withTier('tier1')
                        .withAllDefaultFeatures()
                        .withAI()
                        .withAIChat({
                            allowed: true,
                            maxTokensPerPeriod: 12,
                        })
                )
        );
        await services.store.saveUser({
            id: userId,
            email: 'test@example.com',
            phoneNumber: null,
            allSessionRevokeTimeMs: null,
            currentLoginRequestId: null,
            subscriptionId: 'sub1',
            subscriptionStatus: 'active',
        });
        const controller = new AIController({
            chat: {
                interfaces: { provider1: chatInterface },
                options: {
                    defaultModel: 'default-model',
                    defaultModelProvider: 'provider1',
                    allowedChatModels: [
                        { provider: 'provider1', model: 'test-model1' },
                    ],
                    allowedChatSubscriptionTiers: [userSubscriptionTier],
                    tokenModifierRatio: {},
                    tools: {
                        enabled: true,
                        maxRounds: 5,
                        registry: registry(),
                        config: toolConfig,
                    },
                },
            },
            generateSkybox: null,
            images: null,
            hume: null,
            sloyd: null,
            openai: null,
            metrics: services.store,
            config: services.store,
            policies: null,
            policyController: null,
            records: services.store,
        });
        chatInterface.chatStream.mockImplementationOnce(async function* () {
            yield {
                choices: [
                    {
                        role: 'assistant',
                        content: null,
                        functionCall: {
                            id: 'call-1',
                            name: 'get_weather',
                            arguments: { place: 'Paris' },
                        },
                    },
                ],
                totalTokens: 12,
                inputTokens: 8,
                outputTokens: 4,
            };
        });

        const result = await unwindAndCaptureAsync(
            controller.chatStream({
                model: 'test-model1',
                messages: [{ role: 'user', content: 'Weather?' }],
                userId,
                userSubscriptionTier,
                tools: true,
            })
        );

        expect(result.result).toMatchObject({
            success: false,
            errorCode: 'subscription_limit_reached',
        });
        expect(chatInterface.chatStream).toHaveBeenCalledTimes(1);
        expect(execute).not.toHaveBeenCalled();
        expect(
            result.states.some((state) =>
                state.choices.some(
                    (choice) =>
                        typeof choice.content === 'string' &&
                        choice.content.includes('token limit')
                )
            )
        ).toBe(true);
    });
});
