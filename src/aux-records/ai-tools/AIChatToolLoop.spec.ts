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
} from '../AIChatInterface';
import type { AIToolExecutionResult } from './AITool';
import { runAIChatToolLoop, streamAIChatToolLoop } from './AIChatToolLoop';

const weatherTool = {
    name: 'get_weather',
    description: 'Weather',
    inputSchema: { type: 'object' },
};

function request(
    overrides: Partial<AIChatInterfaceRequest> = {}
): AIChatInterfaceRequest {
    return {
        model: 'test-model',
        messages: [{ role: 'user', content: 'Weather in Paris?' }],
        temperature: 1,
        userId: 'user-1',
        tools: [weatherTool],
        ...overrides,
    };
}

function toolCallResponse(
    calls: { id: string; name: string; arguments?: Record<string, unknown> }[],
    tokens: { total: number; input: number; output: number }
): AIChatInterfaceResponse {
    const functionCalls = calls.map((call) => ({
        id: call.id,
        name: call.name,
        arguments: call.arguments ?? {},
    }));
    return {
        choices: [
            {
                role: 'assistant',
                content: '',
                functionCall: functionCalls[0],
                functionCalls,
                finishReason: 'tool_use',
            },
        ],
        totalTokens: tokens.total,
        inputTokens: tokens.input,
        outputTokens: tokens.output,
    };
}

function textResponse(
    content: string,
    tokens: { total: number; input: number; output: number }
): AIChatInterfaceResponse {
    return {
        choices: [
            {
                role: 'assistant',
                content,
                finishReason: 'end_turn',
            },
        ],
        totalTokens: tokens.total,
        inputTokens: tokens.input,
        outputTokens: tokens.output,
    };
}

describe('runAIChatToolLoop', () => {
    it('runs tools and returns the final answer with the sum of every round', async () => {
        const chat = jest
            .fn<Promise<AIChatInterfaceResponse>, [AIChatInterfaceRequest]>()
            .mockResolvedValueOnce(
                toolCallResponse(
                    [
                        {
                            id: 'call-1',
                            name: 'get_weather',
                            arguments: { place: 'Paris' },
                        },
                    ],
                    { total: 10, input: 6, output: 4 }
                )
            )
            .mockResolvedValueOnce(
                textResponse('It is sunny.', { total: 8, input: 7, output: 1 })
            );
        const executeTool = jest.fn(
            async (): Promise<AIToolExecutionResult> => ({
                status: 'success',
                content: '{"condition":"sunny"}',
            })
        );
        const rounds: number[] = [];

        const result = await runAIChatToolLoop({
            request: request(),
            chat,
            executeTool,
            maxRounds: 5,
            onRound: (usage) => {
                rounds.push(usage.totalTokens);
                return true;
            },
        });

        expect(rounds).toEqual([10, 8]);
        expect(result.tokenLimitReached).toBe(false);
        expect(result.response).toMatchObject({
            totalTokens: 18,
            inputTokens: 13,
            outputTokens: 5,
            choices: [{ role: 'assistant', content: 'It is sunny.' }],
        });
        expect(chat).toHaveBeenCalledTimes(2);
        const followUp = chat.mock.calls[1][0];
        expect(followUp.messages.at(-1)).toMatchObject({
            role: 'function',
            author: 'get_weather',
            content: '{"condition":"sunny"}',
            toolStatus: 'success',
        });
    });

    it('sends a tool error back to the model', async () => {
        const chat = jest
            .fn<Promise<AIChatInterfaceResponse>, [AIChatInterfaceRequest]>()
            .mockResolvedValueOnce(
                toolCallResponse([{ id: 'call-1', name: 'get_weather' }], {
                    total: 4,
                    input: 3,
                    output: 1,
                })
            )
            .mockResolvedValueOnce(
                textResponse('I could not check.', {
                    total: 3,
                    input: 2,
                    output: 1,
                })
            );
        const executeTool = jest.fn(
            async (): Promise<AIToolExecutionResult> => ({
                status: 'error',
                content: '{"error":"geocoder down"}',
            })
        );

        const result = await runAIChatToolLoop({
            request: request(),
            chat,
            executeTool,
            maxRounds: 5,
        });

        expect(result.response.choices[0].content).toBe('I could not check.');
        expect(chat.mock.calls[1][0].messages.at(-1)).toMatchObject({
            role: 'function',
            toolStatus: 'error',
            content: '{"error":"geocoder down"}',
        });
    });

    it('runs several tools from one response in parallel', async () => {
        let started = 0;
        let release: () => void = () => {};
        const bothStarted = new Promise<void>((resolve) => {
            release = resolve;
        });
        const executeTool = jest.fn((call) => {
            started += 1;
            if (started === 2) {
                release();
            }
            return bothStarted.then(
                (): AIToolExecutionResult => ({
                    status: 'success',
                    content: call.name,
                })
            );
        });
        const chat = jest
            .fn<Promise<AIChatInterfaceResponse>, [AIChatInterfaceRequest]>()
            .mockResolvedValueOnce(
                toolCallResponse(
                    [
                        { id: 'a', name: 'get_weather' },
                        { id: 'b', name: 'get_current_time' },
                    ],
                    { total: 5, input: 2, output: 3 }
                )
            )
            .mockResolvedValueOnce(
                textResponse('Both done.', { total: 2, input: 1, output: 1 })
            );

        await runAIChatToolLoop({
            request: request({
                tools: [
                    weatherTool,
                    {
                        name: 'get_current_time',
                        description: 'Time',
                        inputSchema: { type: 'object' },
                    },
                ],
            }),
            chat,
            executeTool,
            maxRounds: 5,
        });

        expect(executeTool).toHaveBeenCalledTimes(2);
        const authors = chat.mock.calls[1][0].messages
            .filter((message) => message.role === 'function')
            .map((message) => message.author);
        expect(authors).toEqual(['get_weather', 'get_current_time']);
    });

    it('stops after the maximum number of rounds', async () => {
        const chat = jest
            .fn<Promise<AIChatInterfaceResponse>, [AIChatInterfaceRequest]>()
            .mockResolvedValue(
                toolCallResponse([{ id: 'call-1', name: 'get_weather' }], {
                    total: 2,
                    input: 1,
                    output: 1,
                })
            );
        const executeTool = jest.fn(
            async (): Promise<AIToolExecutionResult> => ({
                status: 'success',
                content: 'sunny',
            })
        );

        const result = await runAIChatToolLoop({
            request: request(),
            chat,
            executeTool,
            maxRounds: 2,
        });

        expect(chat).toHaveBeenCalledTimes(2);
        expect(executeTool).toHaveBeenCalledTimes(1);
        expect(result.response.choices[0].content).toContain(
            'maximum number of tool rounds'
        );
        expect(result.response.totalTokens).toBe(4);
        expect(result.tokenLimitReached).toBe(false);
    });

    it('stops before another round when the token budget is spent', async () => {
        const chat = jest
            .fn<Promise<AIChatInterfaceResponse>, [AIChatInterfaceRequest]>()
            .mockResolvedValue(
                toolCallResponse([{ id: 'call-1', name: 'get_weather' }], {
                    total: 20,
                    input: 10,
                    output: 10,
                })
            );

        const result = await runAIChatToolLoop({
            request: request(),
            chat,
            executeTool: async () => ({ status: 'success', content: 'x' }),
            maxRounds: 5,
            onRound: () => false,
        });

        expect(chat).toHaveBeenCalledTimes(1);
        expect(result.tokenLimitReached).toBe(true);
        expect(result.response.totalTokens).toBe(20);
    });
});

describe('streamAIChatToolLoop', () => {
    async function* toolStream(): AsyncGenerator<AIChatInterfaceStreamResponse> {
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
            totalTokens: 0,
            inputTokens: 0,
            outputTokens: 0,
        };
        yield {
            choices: [
                {
                    role: 'assistant',
                    content: null,
                    finishReason: 'tool_use',
                },
            ],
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
    }

    async function* answerStream(): AsyncGenerator<AIChatInterfaceStreamResponse> {
        yield {
            choices: [{ role: 'assistant', content: 'It is ' }],
            totalTokens: 0,
            inputTokens: 0,
            outputTokens: 0,
        };
        yield {
            choices: [{ role: 'assistant', content: 'sunny.' }],
            totalTokens: 0,
            inputTokens: 0,
            outputTokens: 0,
        };
        yield {
            choices: [],
            totalTokens: 3,
            inputTokens: 2,
            outputTokens: 1,
        };
    }

    it('emits a tool status and then the final text', async () => {
        const chatStream = jest
            .fn<
                AsyncIterable<AIChatInterfaceStreamResponse>,
                [AIChatInterfaceRequest]
            >()
            .mockReturnValueOnce(toolStream())
            .mockReturnValueOnce(answerStream());
        const chunks: AIChatInterfaceStreamResponse[] = [];

        for await (const chunk of streamAIChatToolLoop({
            request: request(),
            chatStream,
            executeTool: async () => ({
                status: 'success',
                content: '{"condition":"sunny"}',
            }),
            maxRounds: 5,
        })) {
            chunks.push(chunk);
        }

        const text = chunks
            .flatMap((chunk) => chunk.choices)
            .map((choice) => choice.content)
            .filter((content) => typeof content === 'string');
        expect(text).toEqual(['using tool get_weather', 'It is ', 'sunny.']);
        expect(
            chunks.some((chunk) =>
                chunk.choices.some((choice) => choice.functionCall)
            )
        ).toBe(false);
        expect(chunks.reduce((sum, chunk) => sum + chunk.totalTokens, 0)).toBe(
            9
        );
        expect(chatStream.mock.calls[1][0].messages.at(-1)).toMatchObject({
            role: 'function',
            author: 'get_weather',
        });
    });

    it('does not call the model again after the round limit', async () => {
        const chatStream = jest
            .fn<
                AsyncIterable<AIChatInterfaceStreamResponse>,
                [AIChatInterfaceRequest]
            >()
            .mockReturnValueOnce(toolStream());
        const chunks: AIChatInterfaceStreamResponse[] = [];
        for await (const chunk of streamAIChatToolLoop({
            request: request(),
            chatStream,
            executeTool: async () => ({ status: 'success', content: 'x' }),
            maxRounds: 1,
        })) {
            chunks.push(chunk);
        }

        expect(chatStream).toHaveBeenCalledTimes(1);
        expect(
            chunks.some((chunk) =>
                chunk.choices.some(
                    (choice) =>
                        typeof choice.content === 'string' &&
                        choice.content.includes('maximum number of tool rounds')
                )
            )
        ).toBe(true);
    });

    it('sends a streamed tool error back to the model', async () => {
        const chatStream = jest
            .fn<
                AsyncIterable<AIChatInterfaceStreamResponse>,
                [AIChatInterfaceRequest]
            >()
            .mockReturnValueOnce(toolStream())
            .mockReturnValueOnce(answerStream());

        for await (const _chunk of streamAIChatToolLoop({
            request: request(),
            chatStream,
            executeTool: async () => ({
                status: 'error',
                content: '{"error":"down"}',
            }),
            maxRounds: 5,
        })) {
            // The assertions are on the follow-up request.
        }

        expect(chatStream.mock.calls[1][0].messages.at(-1)).toMatchObject({
            role: 'function',
            toolStatus: 'error',
            content: '{"error":"down"}',
        });
    });
});
