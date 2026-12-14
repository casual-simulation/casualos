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
import { WEB_CONFIG_SCHEMA } from '@casual-simulation/aux-common';
import { z } from 'zod';
import { LOGIN_EMAIL_TEMPLATE_SCHEMA } from './LoginEmailTemplate';

const ALLOWED_STUDIO_CREATORS_SCHEMA = z.union([
    z.literal('anyone'),
    z.literal('only-members'),
]);

export type AllowedStudioCreators = z.infer<
    typeof ALLOWED_STUDIO_CREATORS_SCHEMA
>;

export const COM_ID_CONFIG_SCHEMA = z.object({
    allowedStudioCreators: ALLOWED_STUDIO_CREATORS_SCHEMA.describe(
        'Who is allowed to create studios in this comId.'
    ),
    loginEmail: LOGIN_EMAIL_TEMPLATE_SCHEMA.nullable()
        .optional()
        .describe(
            'The custom email that is sent to users when they request a login code for this comId. If null or omitted, then the default email is sent.'
        ),
});

export type ComIdConfig = z.infer<typeof COM_ID_CONFIG_SCHEMA>;

export const COM_ID_PLAYER_CONFIG = WEB_CONFIG_SCHEMA.pick({
    ab1BootstrapURL: true,
    allowedBiosOptions: true,
    arcGisApiKey: true,
    automaticBiosOption: true,
    automaticBiosOptionInst: true,
    defaultBiosOption: true,
    jitsiAppName: true,
    what3WordsApiKey: true,
    logoBackgroundColor: true,
    pageTitle: true,
    pageDescription: true,
    disableVM: true,
    postHogApiKey: true,
    postHogApiHost: true,
    noAutomaticGridPortal: true,
}).partial();

export type ComIdPlayerConfig = z.infer<typeof COM_ID_PLAYER_CONFIG>;

export const COM_ID_WEB_CONFIG_SCHEMA = z.object({
    playerConfig: COM_ID_PLAYER_CONFIG,
    name: z
        .string()
        .describe('The name of the studio that this comId represents.'),
    logoUrl: z
        .string()
        .nullable()
        .describe(
            'The URL of the logo that represents this comId. If null, then the comId does not have a logo.'
        ),
});
