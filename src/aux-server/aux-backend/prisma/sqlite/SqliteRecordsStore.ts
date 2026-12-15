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
import type { StudioEmailServerConfig } from '@casual-simulation/aux-records/StudioEmailServerConfig';
import { STUDIO_EMAIL_SERVER_CONFIG } from '@casual-simulation/aux-records/StudioEmailServerConfig';
import { hasValue } from '@casual-simulation/aux-common';
import type {
    Record,
    RecordsStore,
    RecordKey,
    ListedRecord,
    Studio,
    StudioAssignment,
    ListedStudioAssignment,
    ListedUserAssignment,
    StoreListedStudio,
    ListStudioAssignmentFilters,
    StudioAssignmentRole,
    CountRecordsFilter,
    StudioComIdRequest,
    LoomConfig,
    HumeConfig,
    StripeAccountStatus,
    StripeRequirementsStatus,
    CustomDomainWithStudio,
    CustomDomain,
    CustomDomainVerificationUpdate,
    CustomDomainAppConfig,
} from '@casual-simulation/aux-records';
import {
    COM_ID_PLAYER_CONFIG,
    COM_ID_CONFIG_SCHEMA,
    LOOM_CONFIG,
    HUME_CONFIG,
} from '@casual-simulation/aux-records';
import type {
    PrismaClient,
    Studio as PrismaStudio,
    CustomDomain as PrismaCustomDomain,
} from '../generated-sqlite';
import { Prisma } from '../generated-sqlite';
import { traced } from '@casual-simulation/aux-records/tracing/TracingDecorators';
import type z from 'zod';
import { WEB_MANIFEST_SCHEMA } from '@casual-simulation/aux-common/common/WebManifest';

const TRACE_NAME = 'SqliteRecordsStore';

export class SqliteRecordsStore implements RecordsStore {
    private _client: PrismaClient;

    constructor(client: PrismaClient) {
        this._client = client;
    }

    async saveCustomDomain(domain: CustomDomain): Promise<void> {
        await this._client.customDomain.upsert({
            create: {
                id: domain.id,
                domainName: domain.domainName,
                studioId: domain.studioId,
                verificationKey: domain.verificationKey,
                verified: domain.verified,
                expectedHostName: domain.expectedHostName,
                createdAt: Date.now(),
                updatedAt: Date.now(),
            },
            update: {
                id: domain.id,
                domainName: domain.domainName,
                studioId: domain.studioId,
                verificationKey: domain.verificationKey,
                verified: domain.verified,
                expectedHostName: domain.expectedHostName,
                updatedAt: Date.now(),
            },
            where: {
                id: domain.id,
            },
        });
    }

    async deleteCustomDomain(domainId: string): Promise<void> {
        await this._client.customDomain.delete({
            where: {
                id: domainId,
            },
        });
    }
    async getCustomDomainById(
        domainId: string
    ): Promise<CustomDomainWithStudio | null> {
        const domain = await this._client.customDomain.findUnique({
            where: {
                id: domainId,
            },
            include: {
                studio: true,
            },
        });

        if (!domain) {
            return null;
        }

        return {
            ...this._convertToCustomDomain(domain),
            studio: this._convertToStudio(domain.studio),
        };
    }

    async listCustomDomainsByStudioId(
        studioId: string
    ): Promise<CustomDomain[]> {
        const domains = await this._client.customDomain.findMany({
            where: {
                studioId: studioId,
            },
        });

        return domains.map((domain) => this._convertToCustomDomain(domain));
    }

    async getVerifiedCustomDomainByName(
        domainName: string
    ): Promise<CustomDomainWithStudio | null> {
        if (!domainName) {
            return null;
        }
        const domain = await this._client.customDomain.findUnique({
            where: {
                domainName_verified: {
                    domainName,
                    verified: true,
                },
            },
            include: {
                studio: true,
            },
        });

        if (!domain) {
            return null;
        }

        return {
            ...this._convertToCustomDomain(domain),
            studio: this._convertToStudio(domain.studio),
        };
    }

    async listCustomDomainsByName(
        domainName: string
    ): Promise<CustomDomainWithStudio[]> {
        if (!domainName) {
            return [];
        }
        const domains = await this._client.customDomain.findMany({
            where: {
                domainName,
            },
            include: {
                studio: true,
            },
        });

        return domains.map((domain) => ({
            ...this._convertToCustomDomain(domain),
            studio: this._convertToStudio(domain.studio),
        }));
    }

    async listVerifiedCustomDomains(
        afterId: string | null,
        limit: number
    ): Promise<CustomDomain[]> {
        const domains = await this._client.customDomain.findMany({
            where: {
                verified: true,
                ...(afterId ? { id: { gt: afterId } } : {}),
            },
            orderBy: {
                id: 'asc',
            },
            take: limit,
        });

        return domains.map((domain) => this._convertToCustomDomain(domain));
    }

    async updateCustomDomainVerification(
        domainId: string,
        update: CustomDomainVerificationUpdate
    ): Promise<void> {
        await this._client.customDomain.update({
            where: {
                id: domainId,
            },
            data: {
                verified: update.verified,
                lastCheckedAt: update.lastCheckedAtMs,
                consecutiveFailedChecks: update.consecutiveFailedChecks,
                updatedAt: Date.now(),
            },
        });
    }

    async updateCustomDomainAppConfig(
        domainId: string,
        appConfig: CustomDomainAppConfig | null
    ): Promise<void> {
        await this._client.customDomain.updateMany({
            where: {
                id: domainId,
            },
            data: {
                appConfig: appConfig
                    ? (appConfig as Prisma.InputJsonObject)
                    : Prisma.DbNull,
                updatedAt: Date.now(),
            },
        });
    }

    private _convertToCustomDomain(domain: PrismaCustomDomain): CustomDomain {
        return {
            id: domain.id,
            domainName: domain.domainName,
            studioId: domain.studioId,
            verificationKey: domain.verificationKey,
            verified: domain.verified as true | null,
            expectedHostName: domain.expectedHostName,
            lastCheckedAtMs: hasValue(domain.lastCheckedAt)
                ? Number(domain.lastCheckedAt)
                : null,
            consecutiveFailedChecks: domain.consecutiveFailedChecks,
            appConfig: (domain.appConfig as CustomDomainAppConfig) ?? null,
        };
    }

    @traced(TRACE_NAME)
    async getStudioHumeConfig(studioId: string): Promise<HumeConfig | null> {
        const studio = await this._client.studio.findUnique({
            where: {
                id: studioId,
            },
            select: {
                humeConfig: true,
            },
        });

        if (!studio) {
            return null;
        }

        return zodParseConfig(studio.humeConfig, HUME_CONFIG);
    }

    @traced(TRACE_NAME)
    async getStudioEmailServerConfig(
        studioId: string
    ): Promise<StudioEmailServerConfig | null> {
        const studio = await this._client.studio.findUnique({
            where: {
                id: studioId,
            },
            select: {
                emailServerConfig: true,
            },
        });

        if (!studio) {
            return null;
        }

        return (
            zodParseConfig(
                studio.emailServerConfig,
                STUDIO_EMAIL_SERVER_CONFIG
            ) ?? null
        );
    }

    async updateStudioEmailServerConfig(
        studioId: string,
        config: StudioEmailServerConfig | null
    ): Promise<void> {
        await this._client.studio.update({
            where: {
                id: studioId,
            },
            data: {
                emailServerConfig: config
                    ? (config as Prisma.InputJsonObject)
                    : Prisma.DbNull,
            },
        });
    }

    async updateStudioHumeConfig(
        studioId: string,
        config: HumeConfig
    ): Promise<void> {
        await this._client.studio.update({
            where: {
                id: studioId,
            },
            data: {
                humeConfig: config,
                updatedAt: Date.now(),
            },
        });
    }

    @traced(TRACE_NAME)
    async getStudioLoomConfig(studioId: string): Promise<LoomConfig> {
        const studio = await this._client.studio.findUnique({
            where: {
                id: studioId,
            },
            select: {
                loomConfig: true,
            },
        });

        if (!studio) {
            return null;
        }

        return zodParseConfig(studio.loomConfig, LOOM_CONFIG);
    }

    @traced(TRACE_NAME)
    async updateStudioLoomConfig(
        studioId: string,
        config: LoomConfig
    ): Promise<void> {
        await this._client.studio.update({
            where: {
                id: studioId,
            },
            data: {
                loomConfig: config,
                updatedAt: Date.now(),
            },
        });
    }

    @traced(TRACE_NAME)
    async updateRecord(record: Record): Promise<void> {
        await this._client
            .$executeRaw`INSERT INTO "Record" ("name", "ownerId", "studioId", "secretHashes", "secretSalt", "createdAt", "updatedAt")
            VALUES (${record.name}, ${record.ownerId}, ${
            record.studioId
        }, ${JSON.stringify(record.secretHashes)}, ${
            record.secretSalt
        }, unixepoch(), unixepoch()) 
            ON CONFLICT("name") DO UPDATE SET 
                "ownerId" = excluded."ownerId",
                "studioId" = excluded."studioId",
                "secretHashes" = excluded."secretHashes",
                "secretSalt" = excluded."secretSalt",
                "updatedAt" = excluded."updatedAt";`;
    }

    @traced(TRACE_NAME)
    async addRecord(record: Record): Promise<void> {
        await this.updateRecord(record);
    }

    @traced(TRACE_NAME)
    async getRecordByName(name: string): Promise<Record> {
        const record = await this._client.record.findUnique({
            where: {
                name: name,
            },
        });
        return record as any;
    }

    /**
     * Adds the given record key to the store.
     * @param key The key to add.
     */
    @traced(TRACE_NAME)
    async addRecordKey(key: RecordKey): Promise<void> {
        await this._client.recordKey.create({
            data: {
                recordName: key.recordName,
                secretHash: key.secretHash,
                creatorId: key.creatorId,
                policy: key.policy as any,
                createdAt: Date.now(),
                updatedAt: Date.now(),
            },
        });
    }

    /**
     * Gets the record key for the given record name that has the given hash.
     * @param recordName The name of the record.
     * @param hash The scrypt hash of the key that should be retrieved.
     */
    @traced(TRACE_NAME)
    async getRecordKeyByRecordAndHash(
        recordName: string,
        hash: string
    ): Promise<RecordKey> {
        const recordKey = await this._client.recordKey.findUnique({
            where: {
                recordName_secretHash: {
                    recordName,
                    secretHash: hash,
                },
            },
        });

        return recordKey as any;
    }

    @traced(TRACE_NAME)
    listRecordsByOwnerId(ownerId: string): Promise<ListedRecord[]> {
        return this._client.record.findMany({
            where: {
                ownerId: ownerId,
            },
            select: {
                name: true,
                ownerId: true,
                studioId: true,
            },
        });
    }

    @traced(TRACE_NAME)
    listRecordsByStudioId(studioId: string): Promise<ListedRecord[]> {
        return this._client.record.findMany({
            where: {
                studioId: studioId,
            },
            select: {
                name: true,
                ownerId: true,
                studioId: true,
            },
        });
    }

    @traced(TRACE_NAME)
    listRecordsByStudioIdAndUserId(
        studioId: string,
        userId: string
    ): Promise<ListedRecord[]> {
        return this._client.record.findMany({
            where: {
                studioId: studioId,
                studio: {
                    assignments: {
                        some: {
                            userId: userId,
                        },
                    },
                },
            },
            select: {
                name: true,
                ownerId: true,
                studioId: true,
            },
        });
    }

    @traced(TRACE_NAME)
    async addStudio(studio: Studio): Promise<void> {
        await this._client.studio.create({
            data: {
                id: studio.id,
                displayName: studio.displayName,
                stripeCustomerId: studio.stripeCustomerId,
                subscriptionId: studio.subscriptionId,
                subscriptionStatus: studio.subscriptionStatus,
                subscriptionPeriodStart: studio.subscriptionPeriodStartMs,
                subscriptionPeriodEnd: studio.subscriptionPeriodEndMs,
                subscriptionInfoId: studio.subscriptionInfoId,
                comId: studio.comId,
                comIdConfig: studio.comIdConfig,
                logoUrl: studio.logoUrl,
                ownerStudioComId: studio.ownerStudioComId,
                playerConfig: studio.playerConfig,
                createdAt: Date.now(),
                updatedAt: Date.now(),
            },
        });
    }

    @traced(TRACE_NAME)
    async createStudioForUser(
        studio: Studio,
        adminId: string
    ): Promise<{ studio: Studio; assignment: StudioAssignment }> {
        const result = await this._client.studio.create({
            data: {
                id: studio.id,
                displayName: studio.displayName,
                stripeCustomerId: studio.stripeCustomerId,
                subscriptionId: studio.subscriptionId,
                subscriptionStatus: studio.subscriptionStatus,
                subscriptionPeriodStart: studio.subscriptionPeriodStartMs,
                subscriptionPeriodEnd: studio.subscriptionPeriodEndMs,
                subscriptionInfoId: studio.subscriptionInfoId,
                comId: studio.comId,
                comIdConfig: studio.comIdConfig,
                logoUrl: studio.logoUrl,
                ownerStudioComId: studio.ownerStudioComId,
                playerConfig: studio.playerConfig,
                assignments: {
                    create: {
                        userId: adminId,
                        isPrimaryContact: true,
                        role: 'admin',
                        createdAt: Date.now(),
                        updatedAt: Date.now(),
                    },
                },
                createdAt: Date.now(),
                updatedAt: Date.now(),
            },
        });

        return {
            studio: this._convertToStudio(result),
            assignment: {
                studioId: result.id,
                userId: adminId,
                isPrimaryContact: true,
                role: 'admin',
            },
        };
    }

    @traced(TRACE_NAME)
    async getStudioByStripeAccountId(
        accountId: string
    ): Promise<Studio | null> {
        const studio = await this._client.studio.findUnique({
            where: {
                stripeAccountId: accountId,
            },
        });

        return this._convertToStudio(studio);
    }

    @traced(TRACE_NAME)
    async getStudioById(id: string): Promise<Studio> {
        const studio = await this._client.studio.findUnique({
            where: {
                id: id,
            },
        });

        return this._convertToStudio(studio);
    }

    @traced(TRACE_NAME)
    async getStudioByComId(comId: string): Promise<Studio> {
        const studio = await this._client.studio.findUnique({
            where: {
                comId: comId,
            },
        });

        if (!studio) {
            return null;
        }

        return this._convertToStudio(studio);
    }

    @traced(TRACE_NAME)
    async getStudioByStripeCustomerId(customerId: string): Promise<Studio> {
        const studio = await this._client.studio.findUnique({
            where: {
                stripeCustomerId: customerId,
            },
        });

        if (!studio) {
            return null;
        }

        return this._convertToStudio(studio);
    }

    @traced(TRACE_NAME)
    async updateStudio(studio: Studio): Promise<void> {
        await this._client.studio.update({
            where: {
                id: studio.id,
            },
            data: {
                displayName: studio.displayName,
                stripeCustomerId: studio.stripeCustomerId,
                subscriptionId: studio.subscriptionId,
                subscriptionStatus: studio.subscriptionStatus,
                subscriptionInfoId: studio.subscriptionInfoId,
                subscriptionPeriodStart: studio.subscriptionPeriodStartMs,
                subscriptionPeriodEnd: studio.subscriptionPeriodEndMs,
                comIdConfig: studio.comIdConfig,
                playerConfig: studio.playerConfig,
                playerWebManifest: studio.playerWebManifest as Prisma.JsonValue,
                logoUrl: studio.logoUrl,
                comId: studio.comId,
                ownerStudioComId: studio.ownerStudioComId,
                updatedAt: Date.now(),
            },
        });
    }

    @traced(TRACE_NAME)
    async saveComIdRequest(request: StudioComIdRequest): Promise<void> {
        //  await this._client
        //     .$executeRaw`INSERT INTO "Record" ("name", "ownerId", "studioId", "secretHashes", "secretSalt", "updatedAt")
        //     VALUES (${record.name}, ${record.ownerId}, ${record.studioId}, ${record.secretHashes}, ${record.secretSalt}, datetime())
        //     ON CONFLICT("name") DO UPDATE SET
        //         "ownerId" = excluded."ownerId",
        //         "studioId" = excluded."studioId",
        //         "secretHashes" = excluded."secretHashes",
        //         "secretSalt" = excluded."secretSalt",
        //         "updatedAt" = excluded."updatedAt";`;
        await this._client
            .$executeRaw`INSERT INTO "StudioComIdRequest" ("id", "studioId", "userId", "requestedComId", "requestingIpAddress", "createdAt", "updatedAt")
            VALUES (${request.id}, ${request.studioId}, ${request.userId}, ${request.requestedComId}, ${request.requestingIpAddress}, ${request.createdAtMs}, unixepoch())
        ON CONFLICT("id") DO UPDATE SET
            "studioId" = excluded."studioId",
            "userId" = excluded."userId",
            "requestedComId" = excluded."requestedComId",
            "requestingIpAddress" = excluded."requestingIpAddress",
            "createdAt" = excluded."createdAt",
            "updatedAt" = excluded."updatedAt";`;
    }

    @traced(TRACE_NAME)
    async listStudiosForUser(userId: string): Promise<StoreListedStudio[]> {
        const assignments = await this._client.studioAssignment.findMany({
            where: {
                userId: userId,
                studio: {
                    ownerStudioComId: null,
                },
            },
            select: {
                studioId: true,
                userId: true,
                role: true,
                isPrimaryContact: true,
                studio: {
                    select: {
                        displayName: true,
                        subscriptionId: true,
                        subscriptionStatus: true,
                        comId: true,
                        logoUrl: true,
                        ownerStudioComId: true,
                    },
                },
            },
        });

        return assignments.map((a) => ({
            studioId: a.studioId,
            userId: a.userId,
            role: a.role as StudioAssignmentRole,
            isPrimaryContact: a.isPrimaryContact,
            displayName: a.studio.displayName,
            subscriptionId: a.studio.subscriptionId,
            subscriptionStatus: a.studio.subscriptionStatus,
            comId: a.studio.comId,
            logoUrl: a.studio.logoUrl,
            ownerStudioComId: a.studio.ownerStudioComId,
        }));
    }

    @traced(TRACE_NAME)
    async listStudiosForUserAndComId(
        userId: string,
        comId: string
    ): Promise<StoreListedStudio[]> {
        const assignments = await this._client.studioAssignment.findMany({
            where: {
                userId: userId,
                studio: {
                    ownerStudioComId: comId,
                },
            },
            select: {
                studioId: true,
                userId: true,
                role: true,
                isPrimaryContact: true,
                studio: {
                    select: {
                        displayName: true,
                        subscriptionId: true,
                        subscriptionStatus: true,
                        comId: true,
                        logoUrl: true,
                        ownerStudioComId: true,
                    },
                },
            },
        });

        return assignments.map((a) => ({
            studioId: a.studioId,
            userId: a.userId,
            role: a.role as StudioAssignmentRole,
            isPrimaryContact: a.isPrimaryContact,
            displayName: a.studio.displayName,
            subscriptionId: a.studio.subscriptionId,
            subscriptionStatus: a.studio.subscriptionStatus,
            comId: a.studio.comId,
            logoUrl: a.studio.logoUrl,
            ownerStudioComId: a.studio.ownerStudioComId,
        }));
    }

    @traced(TRACE_NAME)
    async countStudiosInComId(comId: string): Promise<number> {
        return this._client.studio.count({
            where: {
                ownerStudioComId: comId,
            },
        });
    }

    @traced(TRACE_NAME)
    async addStudioAssignment(assignment: StudioAssignment): Promise<void> {
        await this._client.studioAssignment.create({
            data: {
                studioId: assignment.studioId,
                userId: assignment.userId,
                isPrimaryContact: assignment.isPrimaryContact,
                role: assignment.role,
                createdAt: Date.now(),
                updatedAt: Date.now(),
            },
        });
    }

    @traced(TRACE_NAME)
    async updateStudioAssignment(assignment: StudioAssignment): Promise<void> {
        await this._client.studioAssignment.update({
            where: {
                studioId_userId: {
                    studioId: assignment.studioId,
                    userId: assignment.userId,
                },
            },
            data: {
                isPrimaryContact: assignment.isPrimaryContact,
                role: assignment.role,
                updatedAt: Date.now(),
            },
        });
    }

    @traced(TRACE_NAME)
    async removeStudioAssignment(
        studioId: string,
        userId: string
    ): Promise<void> {
        await this._client.studioAssignment.delete({
            where: {
                studioId_userId: {
                    studioId: studioId,
                    userId: userId,
                },
            },
        });
    }

    @traced(TRACE_NAME)
    async listStudioAssignments(
        studioId: string,
        filters?: ListStudioAssignmentFilters
    ): Promise<ListedStudioAssignment[]> {
        let filter: Prisma.StudioAssignmentWhereInput = {
            studioId: studioId,
        };

        if (hasValue(filters?.userId)) {
            filter.userId = filters.userId;
        }

        if (hasValue(filters?.role)) {
            filter.role = filters.role;
        }

        if (hasValue(filters?.isPrimaryContact)) {
            filter.isPrimaryContact = filters.isPrimaryContact;
        }

        const assignments = await this._client.studioAssignment.findMany({
            where: filter,
            select: {
                studioId: true,
                userId: true,
                user: {
                    select: {
                        id: true,
                        name: true,
                        email: true,
                        phoneNumber: true,
                        privoServiceId: true,
                        privo2ServiceId: true,
                        isServiceAccount: true,
                    },
                },
                role: true,
                isPrimaryContact: true,
            },
            orderBy: [
                {
                    user: {
                        email: 'asc',
                    },
                },
                {
                    user: {
                        phoneNumber: 'asc',
                    },
                },
            ],
        });

        return assignments.map((a) => {
            const assignment: ListedStudioAssignment = {
                studioId: a.studioId,
                userId: a.userId,
                role: a.role as StudioAssignmentRole,
                isPrimaryContact: a.isPrimaryContact,
                user: {
                    id: a.user.id,
                    name: a.user.name,
                    email: a.user.email,
                    phoneNumber: a.user.phoneNumber,
                    privoServiceId: a.user.privoServiceId,
                    privo2ServiceId: a.user.privo2ServiceId,
                    ...(a.user.isServiceAccount
                        ? { isServiceAccount: true }
                        : {}),
                },
            };

            return assignment;
        });
    }

    @traced(TRACE_NAME)
    async listUserAssignments(userId: string): Promise<ListedUserAssignment[]> {
        const assignments = await this._client.studioAssignment.findMany({
            where: {
                userId: userId,
            },
            select: {
                studioId: true,
                userId: true,
                isPrimaryContact: true,
                role: true,
                studio: {
                    select: {
                        displayName: true,
                    },
                },
            },
        });

        return assignments.map((a) => {
            const assignment: ListedUserAssignment = {
                studioId: a.studioId,
                userId: a.userId,
                role: a.role as StudioAssignmentRole,
                isPrimaryContact: a.isPrimaryContact,
                displayName: a.studio.displayName,
            };

            return assignment;
        });
    }

    @traced(TRACE_NAME)
    async countRecords(filter: CountRecordsFilter): Promise<number> {
        let where: Prisma.RecordWhereInput = {};
        if ('ownerId' in filter) {
            where.ownerId = filter.ownerId;
        }
        if ('studioId' in filter) {
            where.studioId = filter.studioId;
        }
        return await this._client.record.count({
            where,
        });
    }

    private _convertToStudio(studio: PrismaStudio): Studio {
        if (!studio) {
            return null;
        }
        return {
            id: studio.id,
            displayName: studio.displayName,
            stripeCustomerId: studio.stripeCustomerId,
            subscriptionId: studio.subscriptionId,
            subscriptionStatus: studio.subscriptionStatus,
            comId: studio.comId,
            logoUrl: studio.logoUrl,
            subscriptionInfoId: studio.subscriptionInfoId,
            subscriptionPeriodEndMs: studio.subscriptionPeriodEnd?.toNumber(),
            subscriptionPeriodStartMs:
                studio.subscriptionPeriodStart?.toNumber(),
            comIdConfig: zodParseConfig(
                studio.comIdConfig,
                COM_ID_CONFIG_SCHEMA
            ),
            ownerStudioComId: studio.ownerStudioComId,
            playerConfig: zodParseConfig(
                studio.playerConfig,
                COM_ID_PLAYER_CONFIG
            ),
            playerWebManifest: zodParseConfig(
                studio.playerWebManifest,
                WEB_MANIFEST_SCHEMA
            ),
            stripeAccountId: studio.stripeAccountId,
            stripeAccountStatus:
                studio.stripeAccountStatus as StripeAccountStatus,
            stripeAccountRequirementsStatus:
                studio.stripeAccountRequirementsStatus as StripeRequirementsStatus,
        };
    }
}

function zodParseConfig<T extends z.ZodType>(
    value: Prisma.JsonValue,
    schema: T
): z.infer<T> | undefined {
    if (!value) {
        return undefined;
    }
    const result = schema.safeParse(value);
    if (result.success) {
        return result.data;
    } else {
        return undefined;
    }
}
