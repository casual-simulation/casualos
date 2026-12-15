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
import type { AIChatToolDefinition } from '../AIChatInterface';
import type { AITool, AIToolContext, AIToolExecutionResult } from './AITool';

/**
 * Tool names accepted by providers that follow the Bedrock Converse rules.
 */
export const AI_TOOL_NAME_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * The maximum number of characters of a tool result that are sent to the model.
 */
export const MAX_TOOL_RESULT_CHARACTERS = 20_000;

/**
 * Holds the tools a chat request is allowed to run.
 */
export class AIToolRegistry {
    private _tools = new Map<string, AITool>();

    constructor(tools: readonly AITool[] = []) {
        for (const tool of tools) {
            this.register(tool);
        }
    }

    /**
     * Adds a tool.
     *
     * Throws if the name is invalid or already registered.
     *
     * @param tool The tool to add.
     */
    register(tool: AITool): void {
        if (!AI_TOOL_NAME_PATTERN.test(tool.name)) {
            throw new Error(
                `Tool name "${tool.name}" is invalid. Use 1-64 letters, numbers, underscores, or hyphens.`
            );
        }
        if (this._tools.has(tool.name)) {
            throw new Error(`Tool "${tool.name}" is already registered.`);
        }
        this._tools.set(tool.name, tool);
    }

    /**
     * Returns the tool with the given name, if it was registered.
     *
     * @param name The tool name.
     */
    get(name: string): AITool | undefined {
        return this._tools.get(name);
    }

    /**
     * Lists the registered tools in registration order.
     */
    list(): AITool[] {
        return [...this._tools.values()];
    }

    /**
     * Returns the tool definitions that should be sent to a model.
     */
    definitions(): AIChatToolDefinition[] {
        return this.list().map((tool) => ({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema,
        }));
    }

    /**
     * Runs a tool and converts the outcome into text for the model.
     *
     * Unknown tools and thrown errors become an error result. They are not
     * thrown, so the chat loop can hand the failure back to the model.
     *
     * @param name The tool name from the model.
     * @param args The arguments from the model.
     * @param context The user, abort signal, and server configuration.
     */
    async execute(
        name: string,
        args: unknown,
        context: AIToolContext
    ): Promise<AIToolExecutionResult> {
        const tool = this._tools.get(name);
        if (!tool) {
            return {
                status: 'error',
                content: JSON.stringify({
                    error: `Unknown tool: ${name}`,
                }),
            };
        }

        try {
            console.log(
                `[AIToolRegistry] [${context.userId}] Executing tool ${name}.`
            );
            const value = await tool.execute(args, context);
            return {
                status: 'success',
                content: limitToolText(serializeToolValue(value)),
            };
        } catch (err) {
            const message =
                err instanceof Error && err.message
                    ? err.message
                    : 'The tool failed.';
            console.warn(
                `[AIToolRegistry] [${context.userId}] Tool ${name} failed: ${message}`
            );
            return {
                status: 'error',
                content: limitToolText(JSON.stringify({ error: message })),
            };
        }
    }
}

function serializeToolValue(value: unknown): string {
    if (typeof value === 'string') {
        return value;
    }
    try {
        const json = JSON.stringify(value);
        return typeof json === 'string' ? json : 'null';
    } catch {
        return JSON.stringify({
            error: 'The tool result could not be serialized.',
        });
    }
}

function limitToolText(value: string): string {
    if (value.length <= MAX_TOOL_RESULT_CHARACTERS) {
        return value;
    }
    return `${value.slice(0, MAX_TOOL_RESULT_CHARACTERS)}\n[truncated]`;
}
