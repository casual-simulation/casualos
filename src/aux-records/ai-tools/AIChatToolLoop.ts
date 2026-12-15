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
    AIChatMessage,
    AIFunctionCall,
} from '../AIChatInterface';
import { listAIToolCalls } from '../AIChatInterface';
import type { AIToolExecutionResult } from './AITool';

const TOOL_ROUND_LIMIT_MESSAGE =
    'The assistant reached the maximum number of tool rounds before it could answer.';

const TOKEN_LIMIT_MESSAGE = 'Error: The subscription token limit was reached.';

/**
 * Token counts from one model call.
 */
export interface AIChatRoundUsage {
    totalTokens: number;
    inputTokens: number;
    outputTokens: number;
}

/**
 * The outcome of a non-streaming tool loop.
 */
export interface AIChatToolLoopResult {
    /**
     * The final model response. Token counts are the sum of every round.
     */
    response: AIChatInterfaceResponse;

    /**
     * True when another tool round was required but the token budget was spent.
     */
    tokenLimitReached: boolean;
}

/**
 * Mutable flags shared with the caller of the streaming tool loop.
 */
export interface AIChatToolLoopState {
    /**
     * Set when the loop stops because the token budget cannot cover another round.
     */
    tokenLimitReached: boolean;
}

/**
 * Runs a chat completion, executing tool calls until the model answers
 * or the round limit is reached.
 *
 * Tool calls in one response run together. A tool failure is sent back to
 * the model as an error result instead of failing the chat.
 *
 * @param options The model call, the tool runner, and the round limit.
 */
export async function runAIChatToolLoop(options: {
    request: AIChatInterfaceRequest;
    chat: (request: AIChatInterfaceRequest) => Promise<AIChatInterfaceResponse>;
    executeTool: (call: AIFunctionCall) => Promise<AIToolExecutionResult>;
    maxRounds: number;
    onRound?: (usage: AIChatRoundUsage) => Promise<boolean> | boolean;
}): Promise<AIChatToolLoopResult> {
    if (!options.request.tools?.length) {
        const response = await options.chat(options.request);
        await options.onRound?.(usageOf(response));
        return {
            response,
            tokenLimitReached: false,
        };
    }

    let request = options.request;
    const usage = emptyUsage();
    let last = emptyResponse();

    for (let round = 0; round < options.maxRounds; round++) {
        const response = await options.chat(request);
        addUsage(usage, response);
        last = response;
        const allowAnother =
            (await options.onRound?.(usageOf(response))) !== false;

        if (isProviderError(response)) {
            return {
                response: withUsage(response, usage),
                tokenLimitReached: false,
            };
        }

        const calls = normalizeToolCalls(
            response.choices.flatMap((choice) => listAIToolCalls(choice))
        );
        if (calls.length === 0) {
            return {
                response: withUsage(response, usage),
                tokenLimitReached: false,
            };
        }

        const canContinue =
            allowAnother &&
            round < options.maxRounds - 1 &&
            hasOutputBudget(request, usageOf(response));
        if (!canContinue) {
            return {
                response: withUsage(
                    {
                        ...response,
                        choices: [
                            {
                                role: 'assistant',
                                content: allowAnother
                                    ? TOOL_ROUND_LIMIT_MESSAGE
                                    : TOKEN_LIMIT_MESSAGE.replace(
                                          /^Error: /,
                                          ''
                                      ),
                                finishReason: allowAnother
                                    ? 'tool_round_limit'
                                    : 'token_limit',
                            },
                        ],
                    },
                    usage
                ),
                tokenLimitReached: !allowAnother,
            };
        }

        request = await continueWithTools(
            request,
            response,
            calls,
            options.executeTool
        );
    }

    return {
        response: withUsage(last, usage),
        tokenLimitReached: false,
    };
}

/**
 * Streams a chat completion, running tools between rounds.
 *
 * Text from the round that does not call a tool is emitted as it arrives.
 * Tool-call payloads are not emitted. Before each tool runs, a system chunk
 * such as "using tool get_weather" is emitted. Usage chunks from every round
 * are emitted so the caller can record tokens.
 *
 * @param options The model stream, the tool runner, and the round limit.
 */
export async function* streamAIChatToolLoop(options: {
    request: AIChatInterfaceRequest;
    chatStream: (
        request: AIChatInterfaceRequest
    ) => AsyncIterable<AIChatInterfaceStreamResponse>;
    executeTool: (call: AIFunctionCall) => Promise<AIToolExecutionResult>;
    maxRounds: number;
    allowAnotherRound?: () => boolean;
    state?: AIChatToolLoopState;
}): AsyncGenerator<AIChatInterfaceStreamResponse> {
    if (!options.request.tools?.length) {
        yield* options.chatStream(options.request);
        return;
    }

    let request = options.request;

    for (let round = 0; round < options.maxRounds; round++) {
        const calls: AIFunctionCall[] = [];
        let sawTool = false;
        let assistantText = '';
        let streamedText = false;
        const roundUsage = emptyUsage();

        for await (const chunk of options.chatStream(request)) {
            addUsage(roundUsage, chunk);
            const chunkCalls = (chunk.choices ?? []).flatMap((choice) =>
                listAIToolCalls(choice)
            );
            if (chunkCalls.length > 0) {
                sawTool = true;
                calls.push(...chunkCalls);
            }

            let sawError = false;
            const visible = [];
            for (const choice of chunk.choices ?? []) {
                if (
                    typeof choice.content === 'string' &&
                    choice.content.length > 0 &&
                    choice.role !== 'system'
                ) {
                    assistantText += choice.content;
                }
                if (
                    choice.role === 'system' &&
                    typeof choice.content === 'string' &&
                    choice.content.startsWith('Error:')
                ) {
                    sawError = true;
                    visible.push(choice);
                    continue;
                }
                if (listAIToolCalls(choice).length > 0) {
                    continue;
                }
                if (choice.finishReason === 'tool_use') {
                    continue;
                }
                if (
                    typeof choice.content === 'string' &&
                    choice.content.length > 0 &&
                    choice.role !== 'system'
                ) {
                    if (!sawTool) {
                        streamedText = true;
                        visible.push(withoutToolCalls(choice));
                    }
                    continue;
                }
                if (
                    !sawTool &&
                    (choice.finishReason || choice.content === null)
                ) {
                    visible.push(withoutToolCalls(choice));
                }
            }

            if (
                visible.length > 0 ||
                (chunk.totalTokens ?? 0) > 0 ||
                (chunk.inputTokens ?? 0) > 0 ||
                (chunk.outputTokens ?? 0) > 0
            ) {
                yield {
                    ...chunk,
                    choices: visible,
                    totalTokens: chunk.totalTokens ?? 0,
                    inputTokens: chunk.inputTokens ?? 0,
                    outputTokens: chunk.outputTokens ?? 0,
                };
            }

            if (sawError) {
                return;
            }
        }

        if (!sawTool) {
            return;
        }

        const allowAnother = options.allowAnotherRound?.() !== false;
        const normalized = normalizeToolCalls(calls);
        const canContinue =
            allowAnother &&
            round < options.maxRounds - 1 &&
            hasOutputBudget(request, roundUsage);
        if (!canContinue) {
            if (options.state && !allowAnother) {
                options.state.tokenLimitReached = true;
            }
            if (!streamedText) {
                yield {
                    choices: [
                        allowAnother
                            ? {
                                  role: 'assistant',
                                  content: TOOL_ROUND_LIMIT_MESSAGE,
                              }
                            : {
                                  role: 'system',
                                  content: TOKEN_LIMIT_MESSAGE,
                              },
                    ],
                    totalTokens: 0,
                    inputTokens: 0,
                    outputTokens: 0,
                };
            }
            return;
        }

        for (const call of normalized) {
            yield {
                choices: [
                    {
                        role: 'system',
                        content: `using tool ${call.name}`,
                    },
                ],
                totalTokens: 0,
                inputTokens: 0,
                outputTokens: 0,
            };
        }

        request = await continueWithTools(
            request,
            {
                choices: [
                    {
                        role: 'assistant',
                        content: assistantText,
                    },
                ],
                totalTokens: roundUsage.totalTokens,
                inputTokens: roundUsage.inputTokens,
                outputTokens: roundUsage.outputTokens,
            },
            normalized,
            options.executeTool
        );
    }
}

async function continueWithTools(
    request: AIChatInterfaceRequest,
    response: {
        choices: AIChatMessage[];
        totalTokens?: number;
        inputTokens?: number;
        outputTokens?: number;
    },
    calls: AIFunctionCall[],
    executeTool: (call: AIFunctionCall) => Promise<AIToolExecutionResult>
): Promise<AIChatInterfaceRequest> {
    const results = await Promise.all(calls.map((call) => executeTool(call)));
    const assistant = response.choices.find(
        (choice) => choice.role !== 'system'
    );
    const text =
        typeof assistant?.content === 'string' ? assistant.content : '';
    const assistantMessage: AIChatMessage = {
        role: 'assistant',
        content: text,
        functionCall: calls[0],
        functionCalls: calls,
    };
    const functionMessages: AIChatMessage[] = calls.map((call, index) => ({
        role: 'function',
        author: call.name,
        content: results[index]?.content ?? '',
        toolStatus: results[index]?.status === 'error' ? 'error' : 'success',
        functionCall: {
            id: call.id,
            name: call.name,
            arguments: {},
        },
    }));

    const next: AIChatInterfaceRequest = {
        ...request,
        messages: [...request.messages, assistantMessage, ...functionMessages],
    };
    if (typeof request.maxTokens === 'number') {
        const spent = responseTokenSpend(response);
        const remaining = request.maxTokens - spent;
        if (remaining > 0) {
            next.maxTokens = remaining;
        }
    }
    return next;
}

function responseTokenSpend(response: {
    choices: AIChatMessage[];
    totalTokens?: number;
    outputTokens?: number;
}): number {
    return response.outputTokens ?? 0;
}

function hasOutputBudget(
    request: AIChatInterfaceRequest,
    usage: AIChatRoundUsage
): boolean {
    if (typeof request.maxTokens !== 'number') {
        return true;
    }
    return request.maxTokens - usage.outputTokens > 0;
}

function normalizeToolCalls(calls: AIFunctionCall[]): AIFunctionCall[] {
    const seen = new Set<string>();
    const normalized: AIFunctionCall[] = [];
    calls.forEach((call, index) => {
        if (!call?.name) {
            return;
        }
        const id =
            call.id && call.id.trim().length > 0
                ? call.id
                : `tool_${index}_${call.name}`;
        if (seen.has(id)) {
            return;
        }
        seen.add(id);
        normalized.push({
            name: call.name,
            id,
            arguments:
                call.arguments && typeof call.arguments === 'object'
                    ? call.arguments
                    : {},
        });
    });
    return normalized;
}

function withoutToolCalls(
    choice: AIChatInterfaceStreamResponse['choices'][number]
): AIChatInterfaceStreamResponse['choices'][number] {
    const {
        functionCall: _functionCall,
        functionCalls: _functionCalls,
        ...rest
    } = choice;
    return rest;
}

function isProviderError(response: AIChatInterfaceResponse): boolean {
    const choice = response.choices[0];
    return (
        choice?.role === 'system' &&
        typeof choice.content === 'string' &&
        choice.content.startsWith('Error:')
    );
}

function emptyUsage(): AIChatRoundUsage {
    return { totalTokens: 0, inputTokens: 0, outputTokens: 0 };
}

function emptyResponse(): AIChatInterfaceResponse {
    return { choices: [], totalTokens: 0, inputTokens: 0, outputTokens: 0 };
}

function usageOf(response: {
    totalTokens?: number;
    inputTokens?: number;
    outputTokens?: number;
}): AIChatRoundUsage {
    return {
        totalTokens: response.totalTokens ?? 0,
        inputTokens: response.inputTokens ?? 0,
        outputTokens: response.outputTokens ?? 0,
    };
}

function addUsage(
    total: AIChatRoundUsage,
    response: {
        totalTokens?: number;
        inputTokens?: number;
        outputTokens?: number;
    }
): void {
    total.totalTokens += response.totalTokens ?? 0;
    total.inputTokens += response.inputTokens ?? 0;
    total.outputTokens += response.outputTokens ?? 0;
}

function withUsage(
    response: AIChatInterfaceResponse,
    usage: AIChatRoundUsage
): AIChatInterfaceResponse {
    return {
        ...response,
        totalTokens: usage.totalTokens,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
    };
}
