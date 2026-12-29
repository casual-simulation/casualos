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
    ContentBlock,
    ConverseCommandInput,
    ConverseCommandOutput,
    ConverseStreamCommandOutput,
    ConverseStreamOutput,
    ImageFormat,
    InferenceConfiguration,
    Message,
    SystemContentBlock,
    ToolConfiguration,
    ToolUseBlock,
} from '@aws-sdk/client-bedrock-runtime';
import {
    BedrockRuntimeClient,
    ConverseCommand,
    ConverseStreamCommand,
} from '@aws-sdk/client-bedrock-runtime';
import type { SpanOptions } from '@opentelemetry/api';
import { SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import type {
    AIChatInterface,
    AIChatInterfaceRequest,
    AIChatInterfaceResponse,
    AIChatInterfaceStreamResponse,
    AIChatMessage,
    AIFunctionCall,
} from './AIChatInterface';
import { traced } from './tracing/TracingDecorators';

const TRACE_NAME = 'BedrockAIChatInterface';
const SPAN_OPTIONS: SpanOptions = {
    kind: SpanKind.CLIENT,
    attributes: {
        'peer.service': 'bedrock',
        'service.name': 'bedrock',
    },
};

/**
 * Keys and values sent as Bedrock request metadata must match this pattern.
 * @see https://docs.aws.amazon.com/bedrock/latest/APIReference/API_runtime_Converse.html
 */
const REQUEST_METADATA_PATTERN = /^[A-Za-z0-9\s:_@$#=/+,\-.]{1,256}$/;

const TOOL_NAME_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Converse inference parameters that some Bedrock models reject.
 *
 * `topP` is the Converse field. AWS error text may say `topP` or `top_p`.
 * `maxTokens` may appear as `maxTokens` or `max_tokens`.
 */
export type BedrockInferenceParameter = 'temperature' | 'topP' | 'maxTokens';

const INFERENCE_PARAMETER_PATTERNS: {
    parameter: BedrockInferenceParameter;
    pattern: RegExp;
}[] = [
    { parameter: 'temperature', pattern: /\btemperature\b/i },
    { parameter: 'topP', pattern: /\btop[_\s-]?p\b/i },
    { parameter: 'maxTokens', pattern: /\bmax[_\s-]?tokens\b/i },
];

const STREAM_EXCEPTION_KEYS = [
    'internalServerException',
    'modelStreamErrorException',
    'validationException',
    'throttlingException',
    'serviceUnavailableException',
] as const;

export interface BedrockAIChatOptions {
    /**
     * The AWS region that Bedrock Runtime requests are sent to.
     * For example, "us-east-1".
     */
    region: string;

    /**
     * Amazon Bedrock API key.
     *
     * This is the bearer token AWS issues for Bedrock (the same value as the
     * `AWS_BEARER_TOKEN_BEDROCK` environment variable). When set, requests are
     * signed with HTTP bearer authentication and this key is preferred over
     * IAM access keys and the default credential chain.
     */
    apiKey?: string;

    /**
     * Optional AWS access key ID.
     *
     * Used only when {@link apiKey} is omitted. When this and
     * {@link secretAccessKey} are also omitted, the AWS SDK default resolution
     * is used. That resolution checks `AWS_BEARER_TOKEN_BEDROCK` and then the
     * default credential provider chain (environment variables, the shared
     * credentials file, and IAM roles).
     */
    accessKeyId?: string;

    /**
     * Optional AWS secret access key. Required when {@link accessKeyId} is set.
     */
    secretAccessKey?: string;

    /**
     * Optional session token for temporary credentials.
     */
    sessionToken?: string;

    /**
     * Optional Bedrock Runtime endpoint override.
     * When omitted, the default endpoint for {@link region} is used.
     */
    endpoint?: string;

    /**
     * Inference parameters that should never be sent for specific models.
     *
     * Keys are Bedrock model ids or inference profile ids. The provider also
     * learns unsupported parameters from ValidationException responses and
     * remembers them for the life of this process.
     */
    unsupportedInferenceParameters?: {
        [model: string]: readonly BedrockInferenceParameter[];
    };

    /**
     * Whether to send a Bedrock prompt-cache checkpoint when a chat request
     * has caching enabled.
     *
     * Defaults to false. Caching is off unless this is set, because Bedrock
     * rejects cache checkpoints for models that do not support them, and chat
     * requests enable caching by default.
     */
    promptCaching?: boolean;

    /**
     * The client used to call Bedrock. When omitted, a client is created from
     * the options above.
     */
    client?: BedrockRuntimeClient;
}

/**
 * Implements {@link AIChatInterface} using the AWS Bedrock Runtime Converse API.
 *
 * Converse and ConverseStream are used so the same request shape works across
 * Bedrock model families that support the Converse API.
 */
export class BedrockAIChatInterface implements AIChatInterface {
    private _client: BedrockRuntimeClient;
    private _promptCaching: boolean;
    private _unsupportedInferenceParameters = new Map<
        string,
        Set<BedrockInferenceParameter>
    >();

    constructor(options: BedrockAIChatOptions) {
        if (!options.region || options.region.trim().length === 0) {
            throw new Error(
                'Bedrock region is required. Set bedrock.region in SERVER_CONFIG.'
            );
        }

        const apiKey = options.apiKey?.trim();
        const hasAccessKey = !!options.accessKeyId;
        const hasSecret = !!options.secretAccessKey;
        if (hasAccessKey !== hasSecret) {
            throw new Error(
                'Bedrock accessKeyId and secretAccessKey must be provided together. Omit both to use bedrock.apiKey or the AWS default credential provider chain.'
            );
        }
        if (options.sessionToken && !hasAccessKey) {
            throw new Error(
                'Bedrock sessionToken requires accessKeyId and secretAccessKey.'
            );
        }
        if (
            apiKey &&
            (hasAccessKey || hasSecret || options.sessionToken)
        ) {
            console.warn(
                '[BedrockAIChatInterface] bedrock.apiKey is set, so accessKeyId, secretAccessKey, and sessionToken are not used.'
            );
        }

        this._promptCaching = options.promptCaching ?? false;
        for (const [model, parameters] of Object.entries(
            options.unsupportedInferenceParameters ?? {}
        )) {
            this.rememberUnsupportedParameters(model, parameters);
        }
        this._client =
            options.client ??
            new BedrockRuntimeClient({
                region: options.region.trim(),
                ...(options.endpoint ? { endpoint: options.endpoint } : {}),
                ...bedrockAuthConfig(options, apiKey),
            });
    }

    @traced(TRACE_NAME, SPAN_OPTIONS)
    async chat(
        request: AIChatInterfaceRequest
    ): Promise<AIChatInterfaceResponse> {
        const omitted = this.omittedInferenceParameters(request.model);

        for (let attempt = 0; attempt < 2; attempt++) {
            const built = buildConverseInput(
                request,
                this._promptCaching && request.enableCaching === true,
                omitted
            );
            if (built.success === false) {
                return errorResponse(built.error);
            }

            try {
                const response = (await this._client.send(
                    new ConverseCommand(built.input)
                )) as ConverseCommandOutput;

                const message = response.output?.message;
                if (!message) {
                    return {
                        ...errorResponse('Bedrock returned no message.'),
                        ...payloadField(response),
                    };
                }

                const usage = tokenUsage(response.usage);
                console.log(
                    `[BedrockAIChatInterface] [${request.userId}] [chat]: Total tokens: ${usage.totalTokens}`
                );

                const payload = toSerializable(response);
                return {
                    choices: [
                        mapAssistantMessage(
                            message.content,
                            response.stopReason,
                            payload
                        ),
                    ],
                    totalTokens: usage.totalTokens,
                    inputTokens: usage.inputTokens,
                    outputTokens: usage.outputTokens,
                    ...payloadField(response),
                };
            } catch (err) {
                if (
                    this.noteUnsupportedParameters(
                        request.model,
                        unsupportedParametersFromError(err),
                        omitted,
                        attempt
                    )
                ) {
                    continue;
                }

                const message = readError(err);
                if (message) {
                    return errorResponse(message);
                }
                throw err;
            }
        }

        return errorResponse('Bedrock rejected the inference parameters.');
    }

    @traced(TRACE_NAME, SPAN_OPTIONS)
    async *chatStream(
        request: AIChatInterfaceRequest
    ): AsyncIterable<AIChatInterfaceStreamResponse> {
        const omitted = this.omittedInferenceParameters(request.model);

        for (let attempt = 0; attempt < 2; attempt++) {
            const built = buildConverseInput(
                request,
                this._promptCaching && request.enableCaching === true,
                omitted
            );
            if (built.success === false) {
                yield streamError(built.error);
                return;
            }

            let response: ConverseStreamCommandOutput;
            try {
                response = (await this._client.send(
                    new ConverseStreamCommand(built.input)
                )) as ConverseStreamCommandOutput;
            } catch (err) {
                if (
                    this.noteUnsupportedParameters(
                        request.model,
                        unsupportedParametersFromError(err),
                        omitted,
                        attempt
                    )
                ) {
                    continue;
                }

                const message = readError(err);
                if (message) {
                    yield streamError(message);
                    return;
                }
                throw err;
            }

            if (!response.stream) {
                yield streamError('Bedrock returned an empty stream.');
                return;
            }

            const openTools = new Map<number, OpenToolUse>();
            let yieldedOutput = false;
            let retry = false;

            try {
                for await (const event of response.stream) {
                    const exception = streamExceptionMessage(event);
                    if (exception) {
                        if (
                            !yieldedOutput &&
                            this.noteUnsupportedParameters(
                                request.model,
                                unsupportedParametersFromMessage(exception),
                                omitted,
                                attempt
                            )
                        ) {
                            retry = true;
                            break;
                        }
                        yield streamError(exception);
                        return;
                    }

                const toolStart = event.contentBlockStart?.start?.toolUse;
                if (toolStart) {
                    const index =
                        event.contentBlockStart.contentBlockIndex ?? 0;
                    openTools.set(index, {
                        id: toolStart.toolUseId ?? '',
                        name: toolStart.name ?? '',
                        input: '',
                    });
                }

                const delta = event.contentBlockDelta?.delta;
                if (typeof delta?.text === 'string' && delta.text.length > 0) {
                    yieldedOutput = true;
                    yield {
                        choices: [
                            {
                                role: 'assistant',
                                content: delta.text,
                                ...payloadField(event),
                            },
                        ],
                        totalTokens: 0,
                        inputTokens: 0,
                        outputTokens: 0,
                        ...payloadField(event),
                    };
                } else if (delta?.toolUse?.input) {
                    const index =
                        event.contentBlockDelta.contentBlockIndex ?? 0;
                    const tool = openTools.get(index);
                    if (tool) {
                        tool.input += delta.toolUse.input;
                    }
                }

                if (event.contentBlockStop) {
                    const index = event.contentBlockStop.contentBlockIndex ?? 0;
                    const tool = openTools.get(index);
                    if (tool) {
                        openTools.delete(index);
                        yieldedOutput = true;
                        yield {
                            choices: [
                                {
                                    role: 'assistant',
                                    content: null,
                                    functionCall: {
                                        name: tool.name,
                                        arguments: parseToolArguments(
                                            tool.input
                                        ),
                                    },
                                    ...payloadField(event),
                                },
                            ],
                            totalTokens: 0,
                            inputTokens: 0,
                            outputTokens: 0,
                            ...payloadField(event),
                        };
                    }
                }

                if (event.messageStop?.stopReason) {
                    yieldedOutput = true;
                    yield {
                        choices: [
                            {
                                role: 'assistant',
                                content: null,
                                finishReason: event.messageStop.stopReason,
                                ...payloadField(event),
                            },
                        ],
                        totalTokens: 0,
                        inputTokens: 0,
                        outputTokens: 0,
                        ...payloadField(event),
                    };
                }

                if (event.metadata?.usage) {
                    const usage = tokenUsage(event.metadata.usage);
                    console.log(
                        `[BedrockAIChatInterface] [${request.userId}] [chatStream]: Total tokens: ${usage.totalTokens}`
                    );
                    yieldedOutput = true;
                    yield {
                        choices: [],
                        totalTokens: usage.totalTokens,
                        inputTokens: usage.inputTokens,
                        outputTokens: usage.outputTokens,
                        ...payloadField(event),
                    };
                }
            }
            } catch (err) {
                if (
                    !yieldedOutput &&
                    this.noteUnsupportedParameters(
                        request.model,
                        unsupportedParametersFromError(err),
                        omitted,
                        attempt
                    )
                ) {
                    continue;
                }

                const message = readError(err);
                if (message) {
                    yield streamError(message);
                    return;
                }
                throw err;
            }

            if (retry) {
                continue;
            }
            return;
        }
    }

    private omittedInferenceParameters(
        model: string
    ): Set<BedrockInferenceParameter> {
        return new Set(this._unsupportedInferenceParameters.get(model) ?? []);
    }

    /**
     * Records unsupported parameters and reports whether this attempt should
     * be retried once without them. A retry happens only on the first attempt
     * and only for a parameter that was still being sent.
     */
    private noteUnsupportedParameters(
        model: string,
        parameters: readonly BedrockInferenceParameter[],
        omitted: Set<BedrockInferenceParameter>,
        attempt: number
    ): boolean {
        if (parameters.length === 0) {
            return false;
        }

        const learned = this.rememberUnsupportedParameters(model, parameters);
        if (learned.length > 0) {
            console.warn(
                `[BedrockAIChatInterface] Model (${model}) does not support inference parameter(s): ${learned.join(
                    ', '
                )}. Later requests will omit them.`
            );
        }

        const novel = parameters.filter((parameter) => !omitted.has(parameter));
        if (attempt !== 0 || novel.length === 0) {
            return false;
        }

        for (const parameter of novel) {
            omitted.add(parameter);
        }
        return true;
    }

    private rememberUnsupportedParameters(
        model: string,
        parameters: readonly BedrockInferenceParameter[]
    ): BedrockInferenceParameter[] {
        let known = this._unsupportedInferenceParameters.get(model);
        if (!known) {
            known = new Set();
            this._unsupportedInferenceParameters.set(model, known);
        }

        const learned: BedrockInferenceParameter[] = [];
        for (const parameter of parameters) {
            if (!known.has(parameter)) {
                known.add(parameter);
                learned.push(parameter);
            }
        }
        return learned;
    }
}

/**
 * Auth settings for the Bedrock Runtime client.
 *
 * Precedence:
 * 1. `apiKey` uses HTTP bearer auth (`Authorization: Bearer <apiKey>`).
 * 2. An access key pair uses SigV4 with those static credentials.
 * 3. Otherwise the client is left unset so the SDK can resolve
 *    `AWS_BEARER_TOKEN_BEDROCK` and then the default credential chain.
 *
 * Bearer auth has to be selected explicitly. With no preference, this SDK
 * tries SigV4 first and never reaches the token.
 */
function bedrockAuthConfig(
    options: BedrockAIChatOptions,
    apiKey: string | undefined
): Pick<
    ConstructorParameters<typeof BedrockRuntimeClient>[0],
    'token' | 'authSchemePreference' | 'credentials'
> {
    if (apiKey) {
        return {
            token: { token: apiKey },
            authSchemePreference: ['httpBearerAuth'],
        };
    }

    if (options.accessKeyId && options.secretAccessKey) {
        return {
            credentials: {
                accessKeyId: options.accessKeyId,
                secretAccessKey: options.secretAccessKey,
                ...(options.sessionToken
                    ? { sessionToken: options.sessionToken }
                    : {}),
            },
        };
    }

    return {};
}

interface OpenToolUse {
    id: string;
    name: string;
    input: string;
}

interface PendingToolUse {
    name: string;
    id: string;
}

type BuildResult =
    | { success: true; input: ConverseCommandInput }
    | { success: false; error: string };

function buildConverseInput(
    request: AIChatInterfaceRequest,
    usePromptCache: boolean,
    omitted: ReadonlySet<BedrockInferenceParameter> = new Set()
): BuildResult {
    const system: SystemContentBlock[] = [];
    const messages: Message[] = [];
    const pendingTools: PendingToolUse[] = [];
    const toolNames: string[] = [];
    let toolSequence = 0;

    for (const message of request.messages) {
        if (message.role === 'system') {
            const mapped = mapSystemMessage(message);
            if (mapped.success === false) {
                return mapped;
            }
            system.push(...mapped.blocks);
            continue;
        }

        if (message.role === 'function') {
            const mapped = mapFunctionResult(message, pendingTools);
            if (mapped.success === false) {
                return mapped;
            }
            pushMessage(messages, 'user', mapped.blocks);
            continue;
        }

        if (message.role === 'assistant') {
            const mapped = mapAssistantInput(
                message,
                pendingTools,
                toolNames,
                () => `tooluse_${toolSequence++}`
            );
            if (mapped.success === false) {
                return mapped;
            }
            pushMessage(messages, 'assistant', mapped.blocks);
            continue;
        }

        const mapped = mapUserContent(message.content);
        if (mapped.success === false) {
            return mapped;
        }
        pushMessage(messages, 'user', mapped.blocks);
    }

    if (messages.length === 0 || messages[0].role !== 'user') {
        return {
            success: false,
            error: 'When using AWS Bedrock, the conversation must include a user message and must start with one. System messages are sent separately.',
        };
    }

    if (messages[messages.length - 1].role !== 'user') {
        return {
            success: false,
            error: 'When using AWS Bedrock, the last message must be from the user.',
        };
    }

    if (usePromptCache) {
        if (system.length > 0) {
            system.push({ cachePoint: { type: 'default' } });
        } else {
            messages[messages.length - 1].content.push({
                cachePoint: { type: 'default' },
            });
        }
    }

    const input: ConverseCommandInput = {
        modelId: request.model,
        messages,
    };

    if (system.length > 0) {
        input.system = system;
    }

    const inferenceConfig = inferenceConfigFor(request, omitted);
    if (inferenceConfig) {
        input.inferenceConfig = inferenceConfig;
    }

    const metadata = requestMetadataForUser(request.userId);
    if (metadata) {
        input.requestMetadata = metadata;
    }

    if (toolNames.length > 0) {
        input.toolConfig = toolConfigFor(toolNames);
    }

    return { success: true, input };
}

function mapSystemMessage(
    message: AIChatMessage
):
    | { success: true; blocks: SystemContentBlock[] }
    | { success: false; error: string } {
    if (typeof message.content !== 'string') {
        for (const part of message.content) {
            if (!('text' in part)) {
                return {
                    success: false,
                    error: 'Only text is supported in system messages for AWS Bedrock.',
                };
            }
        }
    }

    const blocks: SystemContentBlock[] = [];
    if (typeof message.content === 'string') {
        if (message.content.length > 0) {
            blocks.push({ text: message.content });
        }
    } else {
        for (const part of message.content) {
            if ('text' in part && part.text.length > 0) {
                blocks.push({ text: part.text });
            }
        }
    }

    return { success: true, blocks };
}

function mapAssistantInput(
    message: AIChatMessage,
    pendingTools: PendingToolUse[],
    toolNames: string[],
    nextToolId: () => string
):
    | { success: true; blocks: ContentBlock[] }
    | { success: false; error: string } {
    const mapped = mapUserContent(message.content);
    if (mapped.success === false) {
        return mapped;
    }

    const blocks = mapped.blocks.filter((block) => !('image' in block));
    if (blocks.length !== mapped.blocks.length) {
        return {
            success: false,
            error: 'Images are only supported on user messages for AWS Bedrock.',
        };
    }

    if (message.functionCall) {
        const name = message.functionCall.name;
        if (!TOOL_NAME_PATTERN.test(name)) {
            return {
                success: false,
                error: `Function name "${name}" cannot be used with AWS Bedrock. Tool names must be 1-64 characters and contain only letters, numbers, underscores, and hyphens.`,
            };
        }
        const id = nextToolId();
        pendingTools.push({ name, id });
        if (!toolNames.includes(name)) {
            toolNames.push(name);
        }
        blocks.push({
            toolUse: {
                toolUseId: id,
                name,
                input: toolInput(message.functionCall.arguments),
            },
        });
    }

    return { success: true, blocks };
}

function mapFunctionResult(
    message: AIChatMessage,
    pendingTools: PendingToolUse[]
):
    | { success: true; blocks: ContentBlock[] }
    | { success: false; error: string } {
    const name = message.author;
    const index = pendingTools.findIndex((tool) => !name || tool.name === name);
    if (index < 0) {
        return {
            success: false,
            error: name
                ? `Function result for "${name}" does not match a previous function call.`
                : 'Function result does not match a previous function call.',
        };
    }

    const tool = pendingTools.splice(index, 1)[0];
    const mapped = mapUserContent(message.content);
    if (mapped.success === false) {
        return mapped;
    }

    const content = mapped.blocks.filter(
        (block): block is { text: string } | { image: ContentBlock['image'] } =>
            'text' in block || 'image' in block
    );

    return {
        success: true,
        blocks: [
            {
                toolResult: {
                    toolUseId: tool.id,
                    content: content.length > 0 ? content : [{ text: '' }],
                    status: 'success',
                },
            },
        ],
    };
}

function mapUserContent(
    content: AIChatMessage['content']
):
    | { success: true; blocks: ContentBlock[] }
    | { success: false; error: string } {
    if (typeof content === 'string') {
        return {
            success: true,
            blocks: content.length > 0 ? [{ text: content }] : [],
        };
    }

    const blocks: ContentBlock[] = [];
    for (const part of content) {
        if ('text' in part) {
            if (part.text.length > 0) {
                blocks.push({ text: part.text });
            }
            continue;
        }

        if ('base64' in part) {
            const format = imageFormatForMimeType(part.mimeType);
            if (!format) {
                return {
                    success: false,
                    error: `Image MIME type "${part.mimeType}" is not supported for AWS Bedrock. Supported types are image/png, image/jpeg, image/gif, and image/webp.`,
                };
            }
            blocks.push({
                image: {
                    format,
                    source: {
                        bytes: decodeBase64(part.base64),
                    },
                },
            });
            continue;
        }

        return {
            success: false,
            error: 'URL content is not supported for AWS Bedrock models.',
        };
    }

    return { success: true, blocks };
}

function pushMessage(
    messages: Message[],
    role: 'user' | 'assistant',
    blocks: ContentBlock[]
): void {
    if (blocks.length === 0) {
        return;
    }

    const last = messages[messages.length - 1];
    if (last && last.role === role) {
        last.content.push(...blocks);
        return;
    }

    messages.push({
        role,
        content: blocks,
    });
}

function inferenceConfigFor(
    request: AIChatInterfaceRequest,
    omitted: ReadonlySet<BedrockInferenceParameter>
): InferenceConfiguration | undefined {
    const config: InferenceConfiguration = {};
    if (
        typeof request.maxTokens === 'number' &&
        !omitted.has('maxTokens')
    ) {
        config.maxTokens = request.maxTokens;
    }
    if (
        typeof request.temperature === 'number' &&
        !omitted.has('temperature')
    ) {
        config.temperature = request.temperature;
    }
    if (typeof request.topP === 'number' && !omitted.has('topP')) {
        config.topP = request.topP;
    }
    if (request.stopWords && request.stopWords.length > 0) {
        config.stopSequences = request.stopWords;
    }
    return Object.keys(config).length > 0 ? config : undefined;
}

function requestMetadataForUser(
    userId: string
): Record<string, string> | undefined {
    if (!userId || !REQUEST_METADATA_PATTERN.test(userId)) {
        return undefined;
    }
    return { userId };
}

function toolConfigFor(names: string[]): ToolConfiguration {
    return {
        tools: names.map((name) => ({
            toolSpec: {
                name,
                description: `Function ${name}`,
                inputSchema: {
                    json: {
                        type: 'object',
                        additionalProperties: true,
                    },
                },
            },
        })),
    };
}

function toolInput(value: unknown): NonNullable<ToolUseBlock['input']> {
    if (typeof value === 'string') {
        try {
            const parsed = JSON.parse(value);
            if (isJsonObject(parsed)) {
                return asDocument(parsed);
            }
        } catch {
            // The arguments were not JSON. Send them as a single field.
        }
        return asDocument({ input: value });
    }
    if (isJsonObject(value)) {
        return asDocument(value);
    }
    if (value === undefined || value === null) {
        return asDocument({});
    }
    return asDocument({ input: value });
}

function asDocument(
    value: Record<string, unknown>
): NonNullable<ToolUseBlock['input']> {
    return value as NonNullable<ToolUseBlock['input']>;
}

function parseToolArguments(input: string): AIFunctionCall['arguments'] {
    if (!input) {
        return {};
    }
    try {
        const parsed = JSON.parse(input);
        if (isJsonObject(parsed)) {
            return parsed;
        }
        return { input: parsed };
    } catch {
        return { input };
    }
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

function imageFormatForMimeType(mimeType: string): ImageFormat | null {
    const mime = mimeType.toLowerCase().split(';')[0].trim();
    switch (mime) {
        case 'image/png':
            return 'png';
        case 'image/jpeg':
        case 'image/jpg':
            return 'jpeg';
        case 'image/gif':
            return 'gif';
        case 'image/webp':
            return 'webp';
        default:
            return null;
    }
}

function decodeBase64(value: string): Uint8Array {
    return new Uint8Array(Buffer.from(value.replace(/\s/g, ''), 'base64'));
}

function tokenUsage(
    usage:
        | {
              inputTokens?: number;
              outputTokens?: number;
              totalTokens?: number;
          }
        | null
        | undefined
): {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
} {
    const inputTokens = usage?.inputTokens ?? 0;
    const outputTokens = usage?.outputTokens ?? 0;
    return {
        inputTokens,
        outputTokens,
        totalTokens: usage?.totalTokens ?? inputTokens + outputTokens,
    };
}

function mapAssistantMessage(
    content: ContentBlock[] | undefined,
    stopReason: string | undefined,
    payload: unknown
): AIChatMessage {
    const texts: string[] = [];
    let functionCall: AIFunctionCall | undefined;

    for (const block of content ?? []) {
        if ('text' in block && typeof block.text === 'string') {
            texts.push(block.text);
        }
        if ('toolUse' in block && block.toolUse && !functionCall) {
            functionCall = {
                name: block.toolUse.name ?? '',
                arguments: isJsonObject(block.toolUse.input)
                    ? block.toolUse.input
                    : block.toolUse.input === undefined
                    ? {}
                    : { input: block.toolUse.input as never },
            };
        }
    }

    const choice: AIChatMessage = {
        role: 'assistant',
        content:
            texts.length === 0
                ? ''
                : texts.length === 1
                ? texts[0]
                : texts.map((text) => ({ text })),
        ...(stopReason ? { finishReason: stopReason } : {}),
        ...(functionCall ? { functionCall } : {}),
        ...(payload !== undefined ? { bedrock: payload } : {}),
    };
    return choice;
}

function errorResponse(message: string): AIChatInterfaceResponse {
    return {
        choices: [
            {
                role: 'system',
                content: `Error: ${message}`,
            },
        ],
        totalTokens: 0,
    };
}

function streamError(message: string): AIChatInterfaceStreamResponse {
    return {
        choices: [
            {
                role: 'system',
                content: `Error: ${message}`,
            },
        ],
        totalTokens: 0,
    };
}

function payloadField(value: unknown): { bedrock?: unknown } {
    const payload = toSerializable(value);
    return payload === undefined ? {} : { bedrock: payload };
}

function toSerializable(value: unknown): unknown {
    try {
        return JSON.parse(
            JSON.stringify(value, (_key, nested) => {
                if (nested instanceof Uint8Array) {
                    return Buffer.from(nested).toString('base64');
                }
                return nested;
            })
        );
    } catch {
        return undefined;
    }
}

function unsupportedParametersFromError(
    err: unknown
): BedrockInferenceParameter[] {
    if (!isValidationException(err)) {
        return [];
    }
    const message = err instanceof Error ? err.message : '';
    return unsupportedParametersFromMessage(message);
}

function isValidationException(err: unknown): boolean {
    if (!err || typeof err !== 'object') {
        return false;
    }
    return (err as { name?: string }).name === 'ValidationException';
}

/**
 * Reads a Bedrock ValidationException that names an inference parameter the
 * model does not accept. Matches the wording AWS returns, for example
 * "This model doesn't support the temperature field. Remove temperature and
 * try again." `top_p` and `max_tokens` are accepted aliases.
 */
function unsupportedParametersFromMessage(
    message: string
): BedrockInferenceParameter[] {
    const unsupported =
        /does(?:\s|n['’]t|\s+not)\s+support/i.test(message) ||
        /is(?:\s|n['’]t|\s+not)\s+supported/i.test(message) ||
        /isn['’]t supported/i.test(message) ||
        /not permitted/i.test(message) ||
        /remove\s+[A-Za-z_]+\s+and try again/i.test(message);

    if (!unsupported) {
        return [];
    }

    return INFERENCE_PARAMETER_PATTERNS.filter(({ pattern }) =>
        pattern.test(message)
    ).map(({ parameter }) => parameter);
}

function streamExceptionMessage(event: ConverseStreamOutput): string | null {
    for (const key of STREAM_EXCEPTION_KEYS) {
        const exception = event[key];
        if (exception && typeof exception.message === 'string') {
            return exception.message;
        }
    }
    return null;
}

function readError(err: unknown): string | null {
    const span = trace.getActiveSpan();
    span?.setStatus({ code: SpanStatusCode.ERROR });

    if (err instanceof Error) {
        span?.recordException(err);
        console.error(
            '[BedrockAIChatInterface] Error occurred while generating content.',
            err
        );
        return err.message;
    }

    return null;
}
