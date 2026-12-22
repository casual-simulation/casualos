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
import type { AllowedAIChatModel } from './AIController';

/**
 * One entry from `ai.chat.allowedModels`.
 *
 * A string uses {@link mapAllowedChatModels}'s default provider. An object
 * may name a provider, or omit it and use that same default.
 */
export type AllowedChatModelConfig =
    | string
    | {
          provider?: string;
          model?: string;
          name?: string;
          models?: readonly string[];
      };

/**
 * Resolves `ai.chat.allowedModels` into provider/model pairs.
 *
 * String entries, and objects that omit `provider`, use `defaultProvider`.
 * That is the `ai.chat.provider` value. Explicit `{ provider, model }`
 * entries keep their own provider. Custom OpenAI-compatible entries map
 * each of their model ids to the entry's name.
 */
export function mapAllowedChatModels(
    defaultProvider: string,
    allowedModels: readonly AllowedChatModelConfig[]
): AllowedAIChatModel[] {
    const allowed: AllowedAIChatModel[] = [];

    for (const entry of allowedModels) {
        if (typeof entry === 'string') {
            allowed.push({
                provider: defaultProvider,
                model: entry,
            });
            continue;
        }

        if (entry.provider === 'custom-openai-completions') {
            const provider = entry.name ?? entry.provider;
            for (const model of entry.models ?? []) {
                allowed.push({
                    provider,
                    model,
                });
            }
            continue;
        }

        if (entry.model) {
            allowed.push({
                provider: entry.provider ?? defaultProvider,
                model: entry.model,
            });
        }
    }

    return allowed;
}
