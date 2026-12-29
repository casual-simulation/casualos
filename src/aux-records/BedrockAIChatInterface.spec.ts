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
import {
    BedrockRuntimeClient,
    ConverseCommand,
    ConverseStreamCommand,
} from '@aws-sdk/client-bedrock-runtime';
import { BedrockAIChatInterface } from './BedrockAIChatInterface';
import type {
    AIChatInterfaceRequest,
    AIChatInterfaceStreamResponse,
} from './AIChatInterface';

jest.mock('@aws-sdk/client-bedrock-runtime', () => {
    const send = jest.fn();
    const client = jest.fn().mockImplementation(() => ({ send }));
    (client as unknown as { send: jest.Mock }).send = send;
    return {
        BedrockRuntimeClient: client,
        ConverseCommand: jest.fn().mockImplementation((input: unknown) => ({
            input,
        })),
        ConverseStreamCommand: jest
            .fn()
            .mockImplementation((input: unknown) => ({
                input,
            })),
    };
});

const sendMock = (BedrockRuntimeClient as unknown as { send: jest.Mock }).send;
const ClientMock = BedrockRuntimeClient as unknown as jest.Mock;
const ConverseCommandMock = ConverseCommand as unknown as jest.Mock;
const ConverseStreamCommandMock = ConverseStreamCommand as unknown as jest.Mock;

const MODEL = 'us.anthropic.claude-sonnet-4-6';

describe('BedrockAIChatInterface', () => {
    let errorSpy: jest.SpyInstance;
    let logSpy: jest.SpyInstance;
    let warnSpy: jest.SpyInstance;

    beforeEach(() => {
        errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {
            // Keep test output focused on assertion failures.
        });
        logSpy = jest.spyOn(console, 'log').mockImplementation(() => {
            // Token logs are covered by the returned usage.
        });
        warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {
            // Precedence warnings are asserted through the client config.
        });
        sendMock.mockReset();
        ClientMock.mockClear();
        ConverseCommandMock.mockClear();
        ConverseStreamCommandMock.mockClear();
    });

    afterEach(() => {
        errorSpy.mockRestore();
        logSpy.mockRestore();
        warnSpy.mockRestore();
    });

    describe('constructor', () => {
        it('uses the default credential provider chain when no keys are set', () => {
            new BedrockAIChatInterface({
                region: 'us-west-2',
            });

            expect(ClientMock).toHaveBeenCalledWith({
                region: 'us-west-2',
            });
        });

        it('sends a Bedrock API key as an HTTP bearer token', () => {
            new BedrockAIChatInterface({
                region: 'us-east-1',
                apiKey: ' bedrock-api-key ',
                endpoint: 'https://bedrock-runtime.us-east-1.amazonaws.com',
            });

            expect(ClientMock).toHaveBeenCalledWith({
                region: 'us-east-1',
                endpoint: 'https://bedrock-runtime.us-east-1.amazonaws.com',
                token: { token: 'bedrock-api-key' },
                authSchemePreference: ['httpBearerAuth'],
            });
        });

        it('prefers the API key over IAM access keys', () => {
            new BedrockAIChatInterface({
                region: 'us-east-1',
                apiKey: 'bedrock-api-key',
                accessKeyId: 'AKIAEXAMPLE',
                secretAccessKey: 'secret',
                sessionToken: 'token',
            });

            expect(ClientMock).toHaveBeenCalledWith({
                region: 'us-east-1',
                token: { token: 'bedrock-api-key' },
                authSchemePreference: ['httpBearerAuth'],
            });
            expect(warnSpy).toHaveBeenCalled();
        });

        it('passes explicit credentials, a session token, and an endpoint', () => {
            new BedrockAIChatInterface({
                region: 'eu-west-1',
                accessKeyId: 'AKIAEXAMPLE',
                secretAccessKey: 'secret',
                sessionToken: 'token',
                endpoint: 'http://localhost:8080',
            });

            expect(ClientMock).toHaveBeenCalledWith({
                region: 'eu-west-1',
                endpoint: 'http://localhost:8080',
                credentials: {
                    accessKeyId: 'AKIAEXAMPLE',
                    secretAccessKey: 'secret',
                    sessionToken: 'token',
                },
            });
        });

        it('rejects a partial credential pair', () => {
            expect(
                () =>
                    new BedrockAIChatInterface({
                        region: 'us-east-1',
                        accessKeyId: 'AKIAEXAMPLE',
                    })
            ).toThrow(/secretAccessKey/);
            expect(ClientMock).not.toHaveBeenCalled();
        });

        it('rejects a session token without credentials', () => {
            expect(
                () =>
                    new BedrockAIChatInterface({
                        region: 'us-east-1',
                        sessionToken: 'token',
                    })
            ).toThrow(/sessionToken/);
            expect(ClientMock).not.toHaveBeenCalled();
        });
    });

    describe('chat()', () => {
        const chatInterface = new BedrockAIChatInterface({
            region: 'us-east-1',
            client: { send: sendMock } as unknown as BedrockRuntimeClient,
        });

        it('sends system messages, multi-turn history, and sampling options', async () => {
            sendMock.mockResolvedValueOnce({
                output: {
                    message: {
                        role: 'assistant',
                        content: [{ text: 'Hi there' }],
                    },
                },
                stopReason: 'end_turn',
                usage: {
                    inputTokens: 11,
                    outputTokens: 4,
                    totalTokens: 15,
                },
            });

            const result = await chatInterface.chat(
                request({
                    temperature: 0,
                    topP: 0.9,
                    maxTokens: 128,
                    stopWords: ['END'],
                    messages: [
                        { role: 'system', content: 'You are helpful.' },
                        { role: 'user', content: 'Hello' },
                        { role: 'user', content: 'Again' },
                        { role: 'assistant', content: 'Previous reply' },
                        { role: 'user', content: 'Continue' },
                    ],
                })
            );

            expect(converseInput()).toEqual({
                modelId: MODEL,
                system: [{ text: 'You are helpful.' }],
                messages: [
                    {
                        role: 'user',
                        content: [{ text: 'Hello' }, { text: 'Again' }],
                    },
                    {
                        role: 'assistant',
                        content: [{ text: 'Previous reply' }],
                    },
                    {
                        role: 'user',
                        content: [{ text: 'Continue' }],
                    },
                ],
                inferenceConfig: {
                    maxTokens: 128,
                    temperature: 0,
                    topP: 0.9,
                    stopSequences: ['END'],
                },
                requestMetadata: {
                    userId: 'user-1',
                },
            });
            expect(result).toMatchObject({
                choices: [
                    {
                        role: 'assistant',
                        content: 'Hi there',
                        finishReason: 'end_turn',
                    },
                ],
                totalTokens: 15,
                inputTokens: 11,
                outputTokens: 4,
            });
            expect(result.bedrock).toMatchObject({
                stopReason: 'end_turn',
                usage: { totalTokens: 15 },
            });
            expect(result.choices[0].bedrock).toMatchObject({
                stopReason: 'end_turn',
            });
        });

        it('omits request metadata when the user id is not safe to send', async () => {
            sendMock.mockResolvedValueOnce(textResponse('Ok'));

            await chatInterface.chat(
                request({
                    userId: 'bad*id',
                })
            );

            expect(converseInput().requestMetadata).toBeUndefined();
        });

        it('sends base64 images and reports token usage', async () => {
            sendMock.mockResolvedValueOnce(textResponse('A red square'));

            await chatInterface.chat(
                request({
                    messages: [
                        {
                            role: 'user',
                            content: [
                                {
                                    base64: Buffer.from('hello').toString(
                                        'base64'
                                    ),
                                    mimeType: 'image/jpeg',
                                },
                                { text: 'Describe this' },
                            ],
                        },
                    ],
                })
            );

            expect(converseInput().messages).toEqual([
                {
                    role: 'user',
                    content: [
                        {
                            image: {
                                format: 'jpeg',
                                source: {
                                    bytes: new Uint8Array(Buffer.from('hello')),
                                },
                            },
                        },
                        { text: 'Describe this' },
                    ],
                },
            ]);
        });

        it('returns an error choice for URL images without calling Bedrock', async () => {
            const result = await chatInterface.chat(
                request({
                    messages: [
                        {
                            role: 'user',
                            content: [{ url: 'https://example.com/cat.png' }],
                        },
                    ],
                })
            );

            expect(sendMock).not.toHaveBeenCalled();
            expect(result).toEqual({
                choices: [
                    {
                        role: 'system',
                        content:
                            'Error: URL content is not supported for AWS Bedrock models.',
                    },
                ],
                totalTokens: 0,
            });
        });

        it('returns an error choice for unsupported image types', async () => {
            const result = await chatInterface.chat(
                request({
                    messages: [
                        {
                            role: 'user',
                            content: [
                                {
                                    base64: 'aGVsbG8=',
                                    mimeType: 'image/bmp',
                                },
                            ],
                        },
                    ],
                })
            );

            expect(sendMock).not.toHaveBeenCalled();
            expect(result.choices[0].content).toContain('image/bmp');
            expect(result.totalTokens).toBe(0);
        });

        it('maps function-call history to tool use and tool-use responses back', async () => {
            sendMock.mockResolvedValueOnce({
                output: {
                    message: {
                        role: 'assistant',
                        content: [
                            { text: 'It is sunny.' },
                            {
                                toolUse: {
                                    toolUseId: 'model-tool',
                                    name: 'get_weather',
                                    input: { city: 'Paris' },
                                },
                            },
                        ],
                    },
                },
                stopReason: 'tool_use',
                usage: {
                    inputTokens: 8,
                    outputTokens: 6,
                    totalTokens: 14,
                },
            });

            const result = await chatInterface.chat(
                request({
                    messages: [
                        { role: 'user', content: 'What is the weather?' },
                        {
                            role: 'assistant',
                            content: '',
                            functionCall: {
                                name: 'get_weather',
                                arguments: { city: 'Paris' },
                            },
                        },
                        {
                            role: 'function',
                            author: 'get_weather',
                            content: 'sunny',
                        },
                    ],
                })
            );

            expect(converseInput().messages).toEqual([
                {
                    role: 'user',
                    content: [{ text: 'What is the weather?' }],
                },
                {
                    role: 'assistant',
                    content: [
                        {
                            toolUse: {
                                toolUseId: 'tooluse_0',
                                name: 'get_weather',
                                input: { city: 'Paris' },
                            },
                        },
                    ],
                },
                {
                    role: 'user',
                    content: [
                        {
                            toolResult: {
                                toolUseId: 'tooluse_0',
                                content: [{ text: 'sunny' }],
                                status: 'success',
                            },
                        },
                    ],
                },
            ]);
            expect(converseInput().toolConfig).toEqual({
                tools: [
                    {
                        toolSpec: {
                            name: 'get_weather',
                            description: 'Function get_weather',
                            inputSchema: {
                                json: {
                                    type: 'object',
                                    additionalProperties: true,
                                },
                            },
                        },
                    },
                ],
            });
            expect(result.choices[0]).toMatchObject({
                role: 'assistant',
                content: 'It is sunny.',
                finishReason: 'tool_use',
                functionCall: {
                    id: 'model-tool',
                    name: 'get_weather',
                    arguments: { city: 'Paris' },
                },
                functionCalls: [
                    {
                        id: 'model-tool',
                        name: 'get_weather',
                        arguments: { city: 'Paris' },
                    },
                ],
            });
        });

        it('sends request tool definitions and keeps tool use ids', async () => {
            sendMock.mockResolvedValueOnce(textResponse('Done'));

            await chatInterface.chat(
                request({
                    tools: [
                        {
                            name: 'get_weather',
                            description: 'Current weather for a place.',
                            inputSchema: {
                                type: 'object',
                                properties: {
                                    place: { type: 'string' },
                                },
                                required: ['place'],
                            },
                        },
                    ],
                    messages: [
                        { role: 'user', content: 'Weather?' },
                        {
                            role: 'assistant',
                            content: '',
                            functionCall: {
                                id: 'call-1',
                                name: 'get_weather',
                                arguments: { place: 'Paris' },
                            },
                            functionCalls: [
                                {
                                    id: 'call-1',
                                    name: 'get_weather',
                                    arguments: { place: 'Paris' },
                                },
                            ],
                        },
                        {
                            role: 'function',
                            author: 'get_weather',
                            content: '{"condition":"sunny"}',
                            toolStatus: 'success',
                            functionCall: {
                                id: 'call-1',
                                name: 'get_weather',
                                arguments: {},
                            },
                        },
                    ],
                })
            );

            expect(converseInput().toolConfig).toEqual({
                tools: [
                    {
                        toolSpec: {
                            name: 'get_weather',
                            description: 'Current weather for a place.',
                            inputSchema: {
                                json: {
                                    type: 'object',
                                    properties: {
                                        place: { type: 'string' },
                                    },
                                    required: ['place'],
                                },
                            },
                        },
                    },
                ],
            });
            expect(converseInput().messages[1].content[0].toolUse).toEqual({
                toolUseId: 'call-1',
                name: 'get_weather',
                input: { place: 'Paris' },
            });
            expect(
                converseInput().messages[2].content[0].toolResult.toolUseId
            ).toBe('call-1');
        });

        it('retries without tools when the model rejects tool use and then skips them', async () => {
            const chatInterface = new BedrockAIChatInterface({
                region: 'us-east-1',
                client: { send: sendMock } as unknown as BedrockRuntimeClient,
            });
            sendMock
                .mockRejectedValueOnce(
                    validationError(
                        "This model doesn't support tool use. Remove toolConfig and try again."
                    )
                )
                .mockResolvedValueOnce(textResponse('Plain'));

            const tools = [
                {
                    name: 'get_weather',
                    description: 'Weather',
                    inputSchema: { type: 'object' },
                },
            ];
            const result = await chatInterface.chat(
                request({
                    model: 'amazon.nova-micro-v1:0',
                    tools,
                })
            );

            expect(result.choices[0].content).toBe('Plain');
            expect(ConverseCommandMock.mock.calls[0][0].toolConfig).toEqual({
                tools: [
                    expect.objectContaining({
                        toolSpec: expect.objectContaining({
                            name: 'get_weather',
                        }),
                    }),
                ],
            });
            expect(
                ConverseCommandMock.mock.calls[1][0].toolConfig
            ).toBeUndefined();

            ConverseCommandMock.mockClear();
            sendMock.mockClear();
            sendMock.mockResolvedValueOnce(textResponse('Again'));
            await chatInterface.chat(
                request({
                    model: 'amazon.nova-micro-v1:0',
                    tools,
                })
            );
            expect(sendMock).toHaveBeenCalledTimes(1);
            expect(
                ConverseCommandMock.mock.calls[0][0].toolConfig
            ).toBeUndefined();
        });

        it('returns an error choice when the SDK call fails', async () => {
            sendMock.mockRejectedValueOnce(new Error('Access denied'));

            const result = await chatInterface.chat(request());

            expect(result).toEqual({
                choices: [
                    {
                        role: 'system',
                        content: 'Error: Access denied',
                    },
                ],
                totalTokens: 0,
            });
        });

        it('requires the conversation to start and end with a user message', async () => {
            const startsWithAssistant = await chatInterface.chat(
                request({
                    messages: [
                        { role: 'assistant', content: 'I started' },
                        { role: 'user', content: 'Hello' },
                    ],
                })
            );

            expect(sendMock).not.toHaveBeenCalled();
            expect(startsWithAssistant.choices[0].content).toContain(
                'must start with one'
            );

            const endsWithAssistant = await chatInterface.chat(
                request({
                    messages: [
                        { role: 'user', content: 'Hello' },
                        { role: 'assistant', content: 'I ended' },
                    ],
                })
            );

            expect(sendMock).not.toHaveBeenCalled();
            expect(endsWithAssistant.choices[0].content).toContain(
                'last message must be from the user'
            );
        });

        it('adds a prompt-cache checkpoint only when caching is enabled', async () => {
            const caching = new BedrockAIChatInterface({
                region: 'us-east-1',
                promptCaching: true,
                client: { send: sendMock } as unknown as BedrockRuntimeClient,
            });
            sendMock.mockResolvedValue(textResponse('Ok'));

            await caching.chat(
                request({
                    enableCaching: true,
                    messages: [
                        { role: 'system', content: 'Stay brief.' },
                        { role: 'user', content: 'Hello' },
                    ],
                })
            );

            expect(converseInput().system).toEqual([
                { text: 'Stay brief.' },
                { cachePoint: { type: 'default' } },
            ]);

            ConverseCommandMock.mockClear();
            await caching.chat(
                request({
                    enableCaching: false,
                    messages: [
                        { role: 'system', content: 'Stay brief.' },
                        { role: 'user', content: 'Hello' },
                    ],
                })
            );
            expect(converseInput().system).toEqual([{ text: 'Stay brief.' }]);

            ConverseCommandMock.mockClear();
            await chatInterface.chat(
                request({
                    enableCaching: true,
                    messages: [
                        { role: 'system', content: 'Stay brief.' },
                        { role: 'user', content: 'Hello' },
                    ],
                })
            );
            expect(converseInput().system).toEqual([{ text: 'Stay brief.' }]);
        });
    });

    describe('chatStream()', () => {
        const chatInterface = new BedrockAIChatInterface({
            region: 'us-east-1',
            client: { send: sendMock } as unknown as BedrockRuntimeClient,
        });

        it('yields text deltas and reports usage once', async () => {
            sendMock.mockResolvedValueOnce({
                stream: (async function* () {
                    yield {
                        contentBlockDelta: {
                            delta: { text: 'Hel' },
                            contentBlockIndex: 0,
                        },
                    };
                    yield {
                        contentBlockDelta: {
                            delta: { text: 'lo' },
                            contentBlockIndex: 0,
                        },
                    };
                    yield { messageStop: { stopReason: 'end_turn' } };
                    yield {
                        metadata: {
                            usage: {
                                inputTokens: 3,
                                outputTokens: 2,
                                totalTokens: 5,
                            },
                        },
                    };
                })(),
            });

            const chunks: AIChatInterfaceStreamResponse[] = [];
            for await (const chunk of chatInterface.chatStream(request())) {
                chunks.push(chunk);
            }

            expect(ConverseStreamCommandMock).toHaveBeenCalledWith(
                expect.objectContaining({
                    modelId: MODEL,
                    messages: [
                        {
                            role: 'user',
                            content: [{ text: 'Hello' }],
                        },
                    ],
                })
            );
            expect(chunks.map((chunk) => chunk.choices)).toEqual([
                [
                    {
                        role: 'assistant',
                        content: 'Hel',
                        bedrock: expect.any(Object),
                    },
                ],
                [
                    {
                        role: 'assistant',
                        content: 'lo',
                        bedrock: expect.any(Object),
                    },
                ],
                [
                    {
                        role: 'assistant',
                        content: null,
                        finishReason: 'end_turn',
                        bedrock: expect.any(Object),
                    },
                ],
                [],
            ]);
            expect(
                chunks.reduce((sum, chunk) => sum + chunk.totalTokens, 0)
            ).toBe(5);
            expect(chunks[chunks.length - 1]).toMatchObject({
                totalTokens: 5,
                inputTokens: 3,
                outputTokens: 2,
            });
        });

        it('yields a function call when the model streams a tool use', async () => {
            sendMock.mockResolvedValueOnce({
                stream: (async function* () {
                    yield {
                        contentBlockStart: {
                            start: {
                                toolUse: {
                                    toolUseId: 'abc',
                                    name: 'get_weather',
                                },
                            },
                            contentBlockIndex: 0,
                        },
                    };
                    yield {
                        contentBlockDelta: {
                            delta: { toolUse: { input: '{"city":' } },
                            contentBlockIndex: 0,
                        },
                    };
                    yield {
                        contentBlockDelta: {
                            delta: { toolUse: { input: '"Paris"}' } },
                            contentBlockIndex: 0,
                        },
                    };
                    yield { contentBlockStop: { contentBlockIndex: 0 } };
                    yield { messageStop: { stopReason: 'tool_use' } };
                    yield {
                        metadata: {
                            usage: {
                                inputTokens: 4,
                                outputTokens: 6,
                                totalTokens: 10,
                            },
                        },
                    };
                })(),
            });

            const chunks: AIChatInterfaceStreamResponse[] = [];
            for await (const chunk of chatInterface.chatStream(request())) {
                chunks.push(chunk);
            }

            expect(chunks[0].choices[0]).toMatchObject({
                role: 'assistant',
                content: null,
                functionCall: {
                    id: 'abc',
                    name: 'get_weather',
                    arguments: { city: 'Paris' },
                },
            });
            expect(chunks[0].totalTokens).toBe(0);
            expect(
                chunks.reduce((sum, chunk) => sum + chunk.totalTokens, 0)
            ).toBe(10);
        });

        it('yields an error choice when the stream fails', async () => {
            sendMock.mockRejectedValueOnce(new Error('throttled'));

            const chunks: AIChatInterfaceStreamResponse[] = [];
            for await (const chunk of chatInterface.chatStream(request())) {
                chunks.push(chunk);
            }

            expect(chunks).toEqual([
                {
                    choices: [
                        {
                            role: 'system',
                            content: 'Error: throttled',
                        },
                    ],
                    totalTokens: 0,
                },
            ]);
        });

        it('yields an error choice for a stream exception event', async () => {
            sendMock.mockResolvedValueOnce({
                stream: (async function* () {
                    yield {
                        validationException: {
                            message: 'unknown model',
                        },
                    };
                })(),
            });

            const chunks: AIChatInterfaceStreamResponse[] = [];
            for await (const chunk of chatInterface.chatStream(request())) {
                chunks.push(chunk);
            }

            expect(chunks[0].choices[0].content).toBe('Error: unknown model');
        });
    });
});

describe('unsupported inference parameters', () => {
    const ERGO = 'us.amazon.ergo-1.0';

    beforeEach(() => {
        sendMock.mockReset();
        ConverseCommandMock.mockClear();
        ConverseStreamCommandMock.mockClear();
        jest.spyOn(console, 'warn').mockImplementation(() => {
            // Expected when a model rejects an inference parameter.
        });
        jest.spyOn(console, 'log').mockImplementation(() => {
            // Token logs are not part of these assertions.
        });
        jest.spyOn(console, 'error').mockImplementation(() => {
            // Failed attempts are asserted through the returned choices.
        });
    });

    function ergoInterface(
        unsupported?: readonly ('temperature' | 'topP' | 'maxTokens')[]
    ) {
        return new BedrockAIChatInterface({
            region: 'us-east-1',
            unsupportedInferenceParameters: unsupported
                ? { [ERGO]: unsupported }
                : undefined,
            client: { send: sendMock } as unknown as BedrockRuntimeClient,
        });
    }

    it('retries chat once without temperature and then skips it', async () => {
        const chatInterface = ergoInterface();
        sendMock
            .mockRejectedValueOnce(
                validationError(
                    "This model doesn't support the temperature field. Remove temperature and try again."
                )
            )
            .mockResolvedValueOnce(textResponse('Ok'));

        const result = await chatInterface.chat(
            request({
                model: ERGO,
                temperature: 0.2,
                topP: 0.9,
                maxTokens: 32,
            })
        );

        expect(result.choices[0].content).toBe('Ok');
        expect(ConverseCommandMock.mock.calls[0][0].inferenceConfig).toEqual({
            temperature: 0.2,
            topP: 0.9,
            maxTokens: 32,
        });
        expect(ConverseCommandMock.mock.calls[1][0].inferenceConfig).toEqual({
            topP: 0.9,
            maxTokens: 32,
        });

        ConverseCommandMock.mockClear();
        sendMock.mockClear();
        sendMock.mockResolvedValueOnce(textResponse('Again'));
        await chatInterface.chat(
            request({
                model: ERGO,
                temperature: 0.2,
                topP: 0.9,
            })
        );

        expect(sendMock).toHaveBeenCalledTimes(1);
        expect(ConverseCommandMock.mock.calls[0][0].inferenceConfig).toEqual({
            topP: 0.9,
        });
    });

    it('retries a stream that fails before any output and caches top_p', async () => {
        const chatInterface = ergoInterface();
        sendMock
            .mockResolvedValueOnce({
                stream: (async function* () {
                    yield {
                        validationException: {
                            message:
                                "This model doesn't support the top_p field. Remove top_p and try again.",
                        },
                    };
                })(),
            })
            .mockResolvedValueOnce({
                stream: (async function* () {
                    yield {
                        contentBlockDelta: {
                            delta: { text: 'Hi' },
                            contentBlockIndex: 0,
                        },
                    };
                })(),
            });

        const chunks: AIChatInterfaceStreamResponse[] = [];
        for await (const chunk of chatInterface.chatStream(
            request({
                model: ERGO,
                temperature: 0.4,
                topP: 0.8,
            })
        )) {
            chunks.push(chunk);
        }

        expect(chunks.map((chunk) => chunk.choices[0]?.content)).toEqual([
            'Hi',
        ]);
        expect(
            ConverseStreamCommandMock.mock.calls[0][0].inferenceConfig
        ).toMatchObject({ temperature: 0.4, topP: 0.8 });
        expect(
            ConverseStreamCommandMock.mock.calls[1][0].inferenceConfig
        ).toEqual({ temperature: 0.4 });

        ConverseStreamCommandMock.mockClear();
        sendMock.mockClear();
        sendMock.mockResolvedValueOnce({
            stream: (async function* () {
                yield {
                    contentBlockDelta: {
                        delta: { text: 'Next' },
                        contentBlockIndex: 0,
                    },
                };
            })(),
        });
        const cached: AIChatInterfaceStreamResponse[] = [];
        for await (const chunk of chatInterface.chatStream(
            request({ model: ERGO, temperature: 0.4, topP: 0.8 })
        )) {
            cached.push(chunk);
        }

        expect(sendMock).toHaveBeenCalledTimes(1);
        expect(
            ConverseStreamCommandMock.mock.calls[0][0].inferenceConfig
        ).toEqual({ temperature: 0.4 });
        expect(cached[0].choices[0].content).toBe('Next');
    });

    it('does not retry a stream after output has already been sent', async () => {
        const chatInterface = ergoInterface();
        sendMock.mockResolvedValueOnce({
            stream: (async function* () {
                yield {
                    contentBlockDelta: {
                        delta: { text: 'Partial' },
                        contentBlockIndex: 0,
                    },
                };
                yield {
                    validationException: {
                        message:
                            "This model doesn't support the max_tokens field. Remove max_tokens and try again.",
                    },
                };
            })(),
        });

        const chunks: AIChatInterfaceStreamResponse[] = [];
        for await (const chunk of chatInterface.chatStream(
            request({ model: ERGO, maxTokens: 16, temperature: 1 })
        )) {
            chunks.push(chunk);
        }

        expect(sendMock).toHaveBeenCalledTimes(1);
        expect(chunks.map((chunk) => chunk.choices[0]?.content)).toEqual([
            'Partial',
            "Error: This model doesn't support the max_tokens field. Remove max_tokens and try again.",
        ]);
    });

    it('omits parameters declared in the server config without a failed request', async () => {
        const chatInterface = ergoInterface(['temperature']);
        sendMock.mockResolvedValueOnce(textResponse('Ready'));

        await chatInterface.chat(
            request({
                model: ERGO,
                temperature: 1,
                topP: 0.5,
            })
        );

        expect(sendMock).toHaveBeenCalledTimes(1);
        expect(converseInput().inferenceConfig).toEqual({ topP: 0.5 });
    });
});

function validationError(message: string): Error {
    const error = new Error(message);
    error.name = 'ValidationException';
    return error;
}

function request(
    overrides: Partial<AIChatInterfaceRequest> = {}
): AIChatInterfaceRequest {
    return {
        model: MODEL,
        messages: [{ role: 'user', content: 'Hello' }],
        temperature: 0.5,
        userId: 'user-1',
        ...overrides,
    };
}

function converseInput(): Record<string, any> {
    return ConverseCommandMock.mock.calls[
        ConverseCommandMock.mock.calls.length - 1
    ][0];
}

function textResponse(text: string) {
    return {
        output: {
            message: {
                role: 'assistant',
                content: [{ text }],
            },
        },
        stopReason: 'end_turn',
        usage: {
            inputTokens: 1,
            outputTokens: 1,
            totalTokens: 2,
        },
    };
}
