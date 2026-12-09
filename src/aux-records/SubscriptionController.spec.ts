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
    ClaimActivationKeySuccess,
    FulfillCheckoutSessionSuccess,
    ListedTransfer,
} from './SubscriptionController';
import {
    SubscriptionController,
    charactarizeTransfer,
    formatV1ActivationKey,
    getAccountStatus,
    parseActivationKey,
} from './SubscriptionController';
import type { AuthController } from './AuthController';
import { INVALID_KEY_ERROR_MESSAGE } from './AuthController';
import type { AuthUser } from './AuthStore';
import type { MemoryAuthMessenger } from './MemoryAuthMessenger';
import {
    AccountBalance,
    failure,
    formatV1SessionKey,
    generateV1ConnectionToken,
    parseSessionKey,
    PUBLIC_WRITE_MARKER,
    success,
    unwrap,
} from '@casual-simulation/aux-common';
import type {
    StripeAccountStatus,
    StripeCheckoutSession,
    StripeInterface,
    StripeProduct,
} from './StripeInterface';
import type {
    FeaturesConfiguration,
    SubscriptionConfiguration,
} from './SubscriptionConfiguration';
import { allowAllFeatures } from './SubscriptionConfiguration';
import type { Studio } from './RecordsStore';
import type { MemoryStore } from './MemoryStore';
import type { TestServices } from './TestUtils';
import {
    checkAccounts,
    checkTransfers,
    createStripeMock,
    createTestControllers,
    createTestSubConfiguration,
    createTestUser,
    randomBigInt,
} from './TestUtils';
import { merge } from 'es-toolkit/compat';
import { MemoryPurchasableItemRecordsStore } from './purchasable-items/MemoryPurchasableItemRecordsStore';
import {
    PRIVATE_MARKER,
    PUBLIC_READ_MARKER,
    toBase64String,
} from '@casual-simulation/aux-common';
import type { AccountWithDetails, FinancialController } from './financial';
import {
    ACCOUNT_IDS,
    AccountCodes,
    CREDITS_DISPLAY_FACTOR,
    CurrencyCodes,
    LEDGERS,
    TigerBeetleFinancialInterface,
    TransferCodes,
    USD_TO_CREDITS,
} from './financial';
import { AccountFlags, TransferFlags } from 'tigerbeetle-node';
import { MemoryContractRecordsStore } from './contracts/MemoryContractRecordsStore';
import type { Client } from 'tigerbeetle-node';
import { createClient } from 'tigerbeetle-node';
import type { ChildProcess } from 'child_process';
import { runTigerBeetle } from './financial/TigerBeetleTestUtils';

jest.setTimeout(10000); // 10 seconds

const originalDateNow = Date.now;
console.log = jest.fn();
console.warn = jest.fn();
// console.error = jest.fn();

describe('SubscriptionController', () => {
    let controller: SubscriptionController;
    let auth: AuthController;
    let store: MemoryStore;
    let authMessenger: MemoryAuthMessenger;
    let financialInterface: TigerBeetleFinancialInterface;
    let financialController: FinancialController;
    let purchasableItemsStore: MemoryPurchasableItemRecordsStore;
    let contractStore: MemoryContractRecordsStore;

    let stripeMock: jest.Mocked<StripeInterface>;

    let stripe: StripeInterface;
    let userId: string;
    let sessionKey: string;
    let nowMock: jest.Mock<number>;
    let currentId = 1n;

    let tbClient: Client;
    let tbProcess: ChildProcess;

    let services: TestServices;

    beforeAll(async () => {
        const { port, process } = await runTigerBeetle(
            'subscription-controller'
        );

        tbProcess = process;
        if (!port) {
            throw new Error('Failed to start TigerBeetle!');
        }

        tbClient = createClient({
            replica_addresses: [port],
            cluster_id: 0n,
        });
    });

    beforeEach(async () => {
        currentId = 1n;
        nowMock = Date.now = jest.fn();
        const idOffset = randomBigInt();
        financialInterface = new TigerBeetleFinancialInterface({
            client: tbClient,
            id: () => currentId++,
            idOffset: idOffset,
        });
        services = createTestControllers(
            {
                subscriptions: [
                    {
                        id: 'sub_1',
                        product: 'product_99_id',
                        eligibleProducts: [
                            'product_99_id',
                            'product_1_id',
                            'product_2_id',
                            'product_3_id',
                        ],
                        featureList: ['Feature 1', 'Feature 2', 'Feature 3'],
                        creditExpiration: 'never-expire',
                    },
                    {
                        id: 'sub_2',
                        product: 'product_1000_id',
                        eligibleProducts: ['product_1000_id'],
                        featureList: [
                            'Feature 1000',
                            'Feature 2000',
                            'Feature 3000',
                        ],
                        purchasable: false,
                        creditExpiration: 'never-expire',
                    },
                ],
                webhookSecret: 'webhook_secret',
                cancelUrl: 'http://cancel_url/',
                returnUrl: 'http://return_url/',
                successUrl: 'http://success_url/',
                tiers: {},
                defaultFeatures: {
                    user: allowAllFeatures(),
                    studio: allowAllFeatures(),
                },
            },
            financialInterface
        );

        store = services.store;
        authMessenger = services.authMessenger;
        purchasableItemsStore = new MemoryPurchasableItemRecordsStore(store);
        contractStore = new MemoryContractRecordsStore(store);
        auth = services.auth;
        financialController = services.financialController;

        await financialController.init();

        stripe = stripeMock = createStripeMock();

        stripeMock.getProductAndPriceInfo.mockImplementation(async (id) => {
            if (id === 'product_99_id') {
                return {
                    id,
                    name: 'Product 99',
                    description: 'A product named 99.',
                    default_price: {
                        id: 'price_99',
                        currency: 'usd',
                        recurring: {
                            interval: 'month',
                            interval_count: 1,
                        },
                        unit_amount: 100,
                    },
                };
            } else if (id === 'product_1000_id') {
                return {
                    id,
                    name: 'Product 1000',
                    description: 'A product named 1000.',
                    default_price: {
                        id: 'default_price',
                        currency: 'usd',
                        recurring: {
                            interval: 'month',
                            interval_count: 1,
                        },
                        unit_amount: 9999,
                    },
                };
            }
            return null as StripeProduct;
        });

        controller = new SubscriptionController(
            stripe,
            auth,
            store,
            store,
            store,
            services.policies,
            store,
            purchasableItemsStore,
            services.financialController,
            store,
            contractStore
        );

        const request = await auth.requestLogin({
            address: 'test@example.com',
            addressType: 'email',
            ipAddress: '123.456.789',
        });

        if (!request.success) {
            throw new Error('Unable to request login!');
        }

        const code = authMessenger.messages[0].code;

        const result = await auth.completeLogin({
            code: code,
            ipAddress: '123.456.789',
            requestId: request.requestId,
            userId: request.userId,
        });

        if (!result.success) {
            throw new Error('Unable to complete login');
        }

        userId = result.userId;
        sessionKey = result.sessionKey;
    });

    afterAll(() => {
        if (tbClient) {
            const client = tbClient;
            tbClient = null!;
            client.destroy();
        }
        if (tbProcess) {
            tbProcess.kill();
        }
        Date.now = originalDateNow;
    });

    describe('getSubscriptionStatus()', () => {
        let user: AuthUser;

        beforeEach(async () => {
            user = await store.findUserByAddress('test@example.com', 'email');
            expect(user.stripeCustomerId).toBeFalsy();
        });

        describe('user', () => {
            it('should be able list subscriptions when the user has no customer ID', async () => {
                const result = await controller.getSubscriptionStatus({
                    sessionKey,
                    userId,
                });

                expect(result).toEqual({
                    success: true,
                    userId,
                    publishableKey: 'publishable_key',
                    subscriptions: [],
                    purchasableSubscriptions: [
                        {
                            id: 'sub_1',
                            name: 'Product 99',
                            description: 'A product named 99.',
                            featureList: [
                                'Feature 1',
                                'Feature 2',
                                'Feature 3',
                            ],
                            prices: [
                                {
                                    id: 'default',
                                    interval: 'month',
                                    intervalLength: 1,
                                    currency: 'usd',
                                    cost: 100,
                                },
                            ],
                        },
                    ],
                });
            });

            it('should work when there is no financial controller', async () => {
                controller = new SubscriptionController(
                    stripe,
                    auth,
                    store,
                    store,
                    store,
                    services.policies,
                    store,
                    purchasableItemsStore,
                    null,
                    store,
                    contractStore
                );

                const result = await controller.getSubscriptionStatus({
                    sessionKey,
                    userId,
                });

                expect(result).toEqual({
                    success: true,
                    userId,
                    publishableKey: 'publishable_key',
                    subscriptions: [],
                    purchasableSubscriptions: [
                        {
                            id: 'sub_1',
                            name: 'Product 99',
                            description: 'A product named 99.',
                            featureList: [
                                'Feature 1',
                                'Feature 2',
                                'Feature 3',
                            ],
                            prices: [
                                {
                                    id: 'default',
                                    interval: 'month',
                                    intervalLength: 1,
                                    currency: 'usd',
                                    cost: 100,
                                },
                            ],
                        },
                    ],
                });
            });

            it('should only list subscriptions purchasable by users', async () => {
                store.subscriptionConfiguration.subscriptions = [
                    ...store.subscriptionConfiguration.subscriptions,
                    {
                        id: 'sub_3',
                        eligibleProducts: ['product_99_id'],
                        product: 'product_99_id',
                        studioOnly: true,
                        featureList: ['Feature 1'],
                        creditExpiration: 'never-expire',
                    },
                    {
                        id: 'sub_4',
                        eligibleProducts: ['product_1000_id'],
                        product: 'product_1000_id',
                        userOnly: true,
                        featureList: ['Feature 1'],
                        creditExpiration: 'never-expire',
                    },
                ];

                const result = await controller.getSubscriptionStatus({
                    sessionKey,
                    userId,
                });

                expect(result).toEqual({
                    success: true,
                    userId,
                    publishableKey: 'publishable_key',
                    subscriptions: [],
                    purchasableSubscriptions: [
                        {
                            id: 'sub_1',
                            name: 'Product 99',
                            description: 'A product named 99.',
                            featureList: [
                                'Feature 1',
                                'Feature 2',
                                'Feature 3',
                            ],
                            prices: [
                                {
                                    id: 'default',
                                    interval: 'month',
                                    intervalLength: 1,
                                    currency: 'usd',
                                    cost: 100,
                                },
                            ],
                        },
                        {
                            id: 'sub_4',
                            name: 'Product 1000',
                            description: 'A product named 1000.',
                            featureList: ['Feature 1'],
                            prices: [
                                {
                                    id: 'default',
                                    interval: 'month',
                                    intervalLength: 1,
                                    currency: 'usd',
                                    cost: 9999,
                                },
                            ],
                        },
                    ],
                });
            });

            it('should list the default subscription even though it may not be purchasable', async () => {
                store.subscriptionConfiguration.subscriptions = [
                    ...store.subscriptionConfiguration.subscriptions,
                    {
                        id: 'sub_3',
                        eligibleProducts: ['product_99_id'],
                        product: 'product_99_id',
                        studioOnly: true,
                        featureList: ['Feature 1'],
                        creditExpiration: 'never-expire',
                    },
                    {
                        id: 'sub_4',
                        eligibleProducts: ['product_1000_id'],
                        product: 'product_1000_id',
                        userOnly: true,
                        featureList: ['Feature 1'],
                        creditExpiration: 'never-expire',
                    },
                    {
                        id: 'sub_5',
                        name: 'Default Product',
                        description: 'A default product.',
                        featureList: ['Feature 1'],
                        defaultSubscription: true,
                        creditExpiration: 'never-expire',
                    },
                ];

                const result = await controller.getSubscriptionStatus({
                    sessionKey,
                    userId,
                });

                expect(result).toEqual({
                    success: true,
                    userId,
                    publishableKey: 'publishable_key',
                    subscriptions: [],
                    purchasableSubscriptions: [
                        {
                            id: 'sub_1',
                            name: 'Product 99',
                            description: 'A product named 99.',
                            featureList: [
                                'Feature 1',
                                'Feature 2',
                                'Feature 3',
                            ],
                            prices: [
                                {
                                    id: 'default',
                                    interval: 'month',
                                    intervalLength: 1,
                                    currency: 'usd',
                                    cost: 100,
                                },
                            ],
                        },
                        {
                            id: 'sub_4',
                            name: 'Product 1000',
                            description: 'A product named 1000.',
                            featureList: ['Feature 1'],
                            prices: [
                                {
                                    id: 'default',
                                    interval: 'month',
                                    intervalLength: 1,
                                    currency: 'usd',
                                    cost: 9999,
                                },
                            ],
                        },
                        {
                            id: 'sub_5',
                            name: 'Default Product',
                            description: 'A default product.',
                            featureList: ['Feature 1'],
                            prices: [],
                            defaultSubscription: true,
                        },
                    ],
                });
            });

            it('should be able list subscriptions when the user has a customer ID', async () => {
                await store.saveUser({
                    ...user,
                    stripeCustomerId: 'stripe_customer',
                });
                user = await store.findUserByAddress(
                    'test@example.com',
                    'email'
                );
                expect(user.stripeCustomerId).toBe('stripe_customer');

                stripeMock.listActiveSubscriptionsForCustomer.mockResolvedValueOnce(
                    {
                        subscriptions: [],
                    }
                );

                const result = await controller.getSubscriptionStatus({
                    sessionKey,
                    userId,
                });

                expect(result).toEqual({
                    success: true,
                    userId,
                    publishableKey: 'publishable_key',
                    subscriptions: [],
                    purchasableSubscriptions: [
                        {
                            id: 'sub_1',
                            name: 'Product 99',
                            description: 'A product named 99.',
                            featureList: [
                                'Feature 1',
                                'Feature 2',
                                'Feature 3',
                            ],
                            prices: [
                                {
                                    id: 'default',
                                    interval: 'month',
                                    intervalLength: 1,
                                    currency: 'usd',
                                    cost: 100,
                                },
                            ],
                        },
                    ],
                });
            });

            it('should be able to list subscriptions that the user has', async () => {
                await store.saveUser({
                    ...user,
                    stripeCustomerId: 'stripe_customer',
                });
                user = await store.findUserByAddress(
                    'test@example.com',
                    'email'
                );
                expect(user.stripeCustomerId).toBe('stripe_customer');

                stripeMock.listActiveSubscriptionsForCustomer.mockResolvedValueOnce(
                    {
                        subscriptions: [
                            {
                                id: 'subscription_id',
                                status: 'active',
                                start_date: 123,
                                ended_at: null,
                                cancel_at: null,
                                canceled_at: null,
                                current_period_start: 456,
                                current_period_end: 999,
                                items: [
                                    {
                                        id: 'item_id',
                                        price: {
                                            id: 'price_id',
                                            interval: 'month',
                                            interval_count: 1,
                                            currency: 'usd',
                                            unit_amount: 123,

                                            product: {
                                                id: 'product_id',
                                                name: 'Product Name',
                                            },
                                        },
                                    },
                                ],
                            },
                        ],
                    }
                );

                const result = await controller.getSubscriptionStatus({
                    sessionKey,
                    userId,
                });

                expect(result).toEqual({
                    success: true,
                    userId,
                    publishableKey: 'publishable_key',
                    subscriptions: [
                        {
                            active: true,
                            statusCode: 'active',
                            productName: 'Product Name',
                            startDate: 123,
                            endedDate: null,
                            cancelDate: null,
                            canceledDate: null,
                            currentPeriodStart: 456,
                            currentPeriodEnd: 999,
                            renewalInterval: 'month',
                            intervalLength: 1,
                            intervalCost: 123,
                            currency: 'usd',
                            creditExpiration: 'never-expire',
                        },
                    ],
                    purchasableSubscriptions: [],
                });
            });

            it('should include the feature list for the active subscription', async () => {
                await store.saveUser({
                    ...user,
                    stripeCustomerId: 'stripe_customer',
                });
                user = await store.findUserByAddress(
                    'test@example.com',
                    'email'
                );
                expect(user.stripeCustomerId).toBe('stripe_customer');

                stripeMock.listActiveSubscriptionsForCustomer.mockResolvedValueOnce(
                    {
                        subscriptions: [
                            {
                                id: 'subscription_id',
                                status: 'active',
                                start_date: 123,
                                ended_at: null,
                                cancel_at: null,
                                canceled_at: null,
                                current_period_start: 456,
                                current_period_end: 999,
                                items: [
                                    {
                                        id: 'item_id',
                                        price: {
                                            id: 'price_id',
                                            interval: 'month',
                                            interval_count: 1,
                                            currency: 'usd',
                                            unit_amount: 123,

                                            product: {
                                                id: 'product_1_id',
                                                name: 'Product Name',
                                            },
                                        },
                                    },
                                ],
                            },
                        ],
                    }
                );

                const result = await controller.getSubscriptionStatus({
                    sessionKey,
                    userId,
                });

                expect(result).toEqual({
                    success: true,
                    userId,
                    publishableKey: 'publishable_key',
                    subscriptions: [
                        {
                            active: true,
                            statusCode: 'active',
                            productName: 'Product Name',
                            startDate: 123,
                            endedDate: null,
                            cancelDate: null,
                            canceledDate: null,
                            currentPeriodStart: 456,
                            currentPeriodEnd: 999,
                            renewalInterval: 'month',
                            intervalLength: 1,
                            intervalCost: 123,
                            currency: 'usd',
                            featureList: [
                                'Feature 1',
                                'Feature 2',
                                'Feature 3',
                            ],
                            creditExpiration: 'never-expire',
                        },
                    ],
                    purchasableSubscriptions: [],
                });
            });

            it('should return a invalid_key result if given the wrong sessionKey', async () => {
                const result = await controller.getSubscriptionStatus({
                    sessionKey: formatV1SessionKey(
                        'wrong user id',
                        'wrong session id',
                        'wrong session secret',
                        123
                    ),
                    userId,
                });

                expect(result).toEqual({
                    success: false,
                    errorCode: 'invalid_key',
                    errorMessage: INVALID_KEY_ERROR_MESSAGE,
                });
            });

            it('should return a invalid_key result if given a sessionKey with a wrong secret', async () => {
                const [userId, sessionId, secret, expiry] =
                    parseSessionKey(sessionKey);

                const result = await controller.getSubscriptionStatus({
                    sessionKey: formatV1SessionKey(
                        userId,
                        sessionId,
                        'wrong session secret',
                        expiry
                    ),
                    userId,
                });

                expect(result).toEqual({
                    success: false,
                    errorCode: 'invalid_key',
                    errorMessage: INVALID_KEY_ERROR_MESSAGE,
                });
            });

            it('should return a unacceptable_session_key result if given an incorrectly formatted sessionKey', async () => {
                const result = await controller.getSubscriptionStatus({
                    sessionKey: 'wrong',
                    userId,
                });

                expect(result).toEqual({
                    success: false,
                    errorCode: 'unacceptable_session_key',
                    errorMessage:
                        'The given session key is invalid. It must be a correctly formatted string.',
                });
            });

            it('should return a unacceptable_request result if given an empty userId', async () => {
                const result = await controller.getSubscriptionStatus({
                    sessionKey,
                    userId: '',
                });

                expect(result).toEqual({
                    success: false,
                    errorCode: 'unacceptable_request',
                    errorMessage:
                        'The given request is invalid. It must have a valid user ID or studio ID.',
                });
            });

            it('should return a not_supported result if the controller has no stripe integration', async () => {
                (controller as any)._stripe = null;

                const result = await controller.getSubscriptionStatus({
                    sessionKey,
                    userId,
                });

                expect(result).toEqual({
                    success: false,
                    errorCode: 'not_supported',
                    errorMessage: 'This method is not supported.',
                });
            });

            it('should allow super users to get the subscription status of other users', async () => {
                const { sessionKey } = await createTestUser(
                    {
                        auth: auth,
                        authMessenger: authMessenger,
                    },
                    'su@example.com'
                );

                const user = await store.findUserByAddress(
                    'su@example.com',
                    'email'
                );
                await store.saveUser({
                    ...user,
                    role: 'superUser',
                });

                const result = await controller.getSubscriptionStatus({
                    sessionKey,
                    userId,
                });

                expect(result).toEqual({
                    success: true,
                    userId,
                    publishableKey: 'publishable_key',
                    subscriptions: [],
                    purchasableSubscriptions: [
                        {
                            id: 'sub_1',
                            name: 'Product 99',
                            description: 'A product named 99.',
                            featureList: [
                                'Feature 1',
                                'Feature 2',
                                'Feature 3',
                            ],
                            prices: [
                                {
                                    id: 'default',
                                    interval: 'month',
                                    intervalLength: 1,
                                    currency: 'usd',
                                    cost: 100,
                                },
                            ],
                        },
                    ],
                });
            });

            it('should return the balances of the accounts that the user has', async () => {
                const account1 = unwrap(
                    await financialController.getOrCreateFinancialAccount({
                        ledger: LEDGERS.usd,
                        userId,
                    })
                );
                const account2 = unwrap(
                    await financialController.getOrCreateFinancialAccount({
                        ledger: LEDGERS.credits,
                        userId,
                    })
                );

                await financialController.internalTransaction({
                    transfers: [
                        {
                            transferId: 201n,
                            debitAccountId: ACCOUNT_IDS.assets_cash,
                            creditAccountId: account1.account.id,
                            amount: 5000,
                            code: TransferCodes.admin_credit,
                            currency: CurrencyCodes.usd,
                        },
                        {
                            transferId: 202n,
                            debitAccountId: ACCOUNT_IDS.liquidity_credits,
                            creditAccountId: account2.account.id,
                            amount: 2000,
                            code: TransferCodes.admin_credit,
                            currency: CurrencyCodes.credits,
                        },
                    ],
                });

                const result = await controller.getSubscriptionStatus({
                    userId,
                    sessionKey,
                });

                expect(result).toEqual({
                    success: true,
                    userId,
                    publishableKey: 'publishable_key',
                    subscriptions: [],
                    accountBalances: {
                        usd: {
                            pendingCredits: 0n,
                            pendingDebits: 0n,
                            credits: 5000n,
                            debits: 0n,
                            displayFactor: 100n,
                            accountId: account1.account.id.toString(),
                            currency: 'usd',
                        },
                        credits: {
                            pendingCredits: 0n,
                            pendingDebits: 0n,
                            credits: 2000n,
                            debits: 0n,
                            displayFactor: CREDITS_DISPLAY_FACTOR,
                            accountId: account2.account.id.toString(),
                            currency: 'credits',
                        },
                    },
                    purchasableSubscriptions: [
                        {
                            id: 'sub_1',
                            name: 'Product 99',
                            description: 'A product named 99.',
                            featureList: [
                                'Feature 1',
                                'Feature 2',
                                'Feature 3',
                            ],
                            prices: [
                                {
                                    id: 'default',
                                    interval: 'month',
                                    intervalLength: 1,
                                    currency: 'usd',
                                    cost: 100,
                                },
                            ],
                        },
                    ],
                });
            });

            it('should include pending credits and debits in the account balances', async () => {
                const account1 = unwrap(
                    await financialController.getOrCreateFinancialAccount({
                        ledger: LEDGERS.usd,
                        userId,
                    })
                );
                const account2 = unwrap(
                    await financialController.getOrCreateFinancialAccount({
                        ledger: LEDGERS.credits,
                        userId,
                    })
                );

                unwrap(
                    await financialController.internalTransaction({
                        transfers: [
                            {
                                transferId: 201n,
                                debitAccountId: ACCOUNT_IDS.assets_cash,
                                creditAccountId: account1.account.id,
                                amount: 5000,
                                code: TransferCodes.admin_credit,
                                currency: CurrencyCodes.usd,
                            },
                            {
                                transferId: 202n,
                                debitAccountId: ACCOUNT_IDS.liquidity_credits,
                                creditAccountId: account2.account.id,
                                amount: 2000,
                                code: TransferCodes.admin_credit,
                                currency: CurrencyCodes.credits,
                            },
                        ],
                    })
                );

                unwrap(
                    await financialController.internalTransaction({
                        transfers: [
                            {
                                transferId: 203n,
                                debitAccountId: ACCOUNT_IDS.assets_cash,
                                creditAccountId: account1.account.id,
                                amount: 5000,
                                code: TransferCodes.admin_credit,
                                currency: CurrencyCodes.usd,
                                pending: true,
                                timeoutSeconds: 300,
                            },
                            {
                                transferId: 204n,
                                debitAccountId: ACCOUNT_IDS.liquidity_credits,
                                creditAccountId: account2.account.id,
                                amount: 2000,
                                code: TransferCodes.admin_credit,
                                currency: CurrencyCodes.credits,
                                pending: true,
                                timeoutSeconds: 300,
                            },
                        ],
                    })
                );

                unwrap(
                    await financialController.internalTransaction({
                        transfers: [
                            {
                                transferId: 205n,
                                debitAccountId: account1.account.id,
                                creditAccountId: ACCOUNT_IDS.assets_cash,
                                amount: 123,
                                code: TransferCodes.admin_debit,
                                currency: CurrencyCodes.usd,
                                pending: true,
                                timeoutSeconds: 300,
                            },
                            {
                                transferId: 206n,
                                debitAccountId: account2.account.id,
                                creditAccountId: ACCOUNT_IDS.liquidity_credits,
                                amount: 123,
                                code: TransferCodes.admin_debit,
                                currency: CurrencyCodes.credits,
                                pending: true,
                                timeoutSeconds: 300,
                            },
                        ],
                    })
                );

                const result = await controller.getSubscriptionStatus({
                    userId,
                    sessionKey,
                });

                expect(result).toEqual({
                    success: true,
                    userId,
                    publishableKey: 'publishable_key',
                    subscriptions: [],
                    accountBalances: {
                        usd: {
                            pendingCredits: 5000n,
                            pendingDebits: 123n,
                            credits: 5000n,
                            debits: 0n,
                            displayFactor: 100n,
                            accountId: account1.account.id.toString(),
                            currency: 'usd',
                        },
                        credits: {
                            pendingCredits: 2000n,
                            pendingDebits: 123n,
                            credits: 2000n,
                            debits: 0n,
                            displayFactor: CREDITS_DISPLAY_FACTOR,
                            accountId: account2.account.id.toString(),
                            currency: 'credits',
                        },
                    },
                    purchasableSubscriptions: [
                        {
                            id: 'sub_1',
                            name: 'Product 99',
                            description: 'A product named 99.',
                            featureList: [
                                'Feature 1',
                                'Feature 2',
                                'Feature 3',
                            ],
                            prices: [
                                {
                                    id: 'default',
                                    interval: 'month',
                                    intervalLength: 1,
                                    currency: 'usd',
                                    cost: 100,
                                },
                            ],
                        },
                    ],
                });
            });
        });

        describe('studio', () => {
            let studio: Studio;
            let studioId: string = 'studioId';

            beforeEach(async () => {
                studioId = 'studioId';
                studio = {
                    id: studioId,
                    displayName: 'studio name',
                };
                await store.addStudio(studio);
                await store.addStudioAssignment({
                    studioId: studioId,
                    userId: user.id,
                    isPrimaryContact: true,
                    role: 'admin',
                });
            });

            it('should be able list subscriptions when the studio has no customer ID', async () => {
                const result = await controller.getSubscriptionStatus({
                    sessionKey,
                    studioId,
                });

                expect(result).toEqual({
                    success: true,
                    userId,
                    studioId,
                    publishableKey: 'publishable_key',
                    subscriptions: [],
                    purchasableSubscriptions: [
                        {
                            id: 'sub_1',
                            name: 'Product 99',
                            description: 'A product named 99.',
                            featureList: [
                                'Feature 1',
                                'Feature 2',
                                'Feature 3',
                            ],
                            prices: [
                                {
                                    id: 'default',
                                    interval: 'month',
                                    intervalLength: 1,
                                    currency: 'usd',
                                    cost: 100,
                                },
                            ],
                        },
                    ],
                });
            });

            it('should work when there is no financial controller', async () => {
                controller = new SubscriptionController(
                    stripe,
                    auth,
                    store,
                    store,
                    store,
                    services.policies,
                    store,
                    purchasableItemsStore,
                    null,
                    store,
                    contractStore
                );

                const result = await controller.getSubscriptionStatus({
                    sessionKey,
                    studioId,
                });

                expect(result).toEqual({
                    success: true,
                    userId,
                    studioId,
                    publishableKey: 'publishable_key',
                    subscriptions: [],
                    purchasableSubscriptions: [
                        {
                            id: 'sub_1',
                            name: 'Product 99',
                            description: 'A product named 99.',
                            featureList: [
                                'Feature 1',
                                'Feature 2',
                                'Feature 3',
                            ],
                            prices: [
                                {
                                    id: 'default',
                                    interval: 'month',
                                    intervalLength: 1,
                                    currency: 'usd',
                                    cost: 100,
                                },
                            ],
                        },
                    ],
                });
            });

            it('should only list subscriptions purchasable by studios', async () => {
                store.subscriptionConfiguration.subscriptions = [
                    ...store.subscriptionConfiguration.subscriptions,
                    {
                        id: 'sub_3',
                        eligibleProducts: ['product_99_id'],
                        product: 'product_99_id',
                        studioOnly: true,
                        featureList: ['Feature 1'],
                        creditExpiration: 'never-expire',
                    },
                    {
                        id: 'sub_4',
                        eligibleProducts: ['product_1000_id'],
                        product: 'product_1000_id',
                        userOnly: true,
                        featureList: ['Feature 1'],
                        creditExpiration: 'never-expire',
                    },
                ];

                const result = await controller.getSubscriptionStatus({
                    sessionKey,
                    studioId,
                });

                expect(result).toEqual({
                    success: true,
                    userId,
                    studioId,
                    publishableKey: 'publishable_key',
                    subscriptions: [],
                    purchasableSubscriptions: [
                        {
                            id: 'sub_1',
                            name: 'Product 99',
                            description: 'A product named 99.',
                            featureList: [
                                'Feature 1',
                                'Feature 2',
                                'Feature 3',
                            ],
                            prices: [
                                {
                                    id: 'default',
                                    interval: 'month',
                                    intervalLength: 1,
                                    currency: 'usd',
                                    cost: 100,
                                },
                            ],
                        },
                        {
                            id: 'sub_3',
                            name: 'Product 99',
                            description: 'A product named 99.',
                            featureList: ['Feature 1'],
                            prices: [
                                {
                                    id: 'default',
                                    interval: 'month',
                                    intervalLength: 1,
                                    currency: 'usd',
                                    cost: 100,
                                },
                            ],
                        },
                    ],
                });
            });

            it('should be able list subscriptions when the studio has a customer ID', async () => {
                await store.updateStudio({
                    ...studio,
                    stripeCustomerId: 'stripe_customer',
                });
                studio = await store.getStudioById(studioId);
                expect(studio.stripeCustomerId).toBe('stripe_customer');

                stripeMock.listActiveSubscriptionsForCustomer.mockResolvedValueOnce(
                    {
                        subscriptions: [],
                    }
                );

                const result = await controller.getSubscriptionStatus({
                    sessionKey,
                    studioId,
                });

                expect(result).toEqual({
                    success: true,
                    userId,
                    studioId,
                    publishableKey: 'publishable_key',
                    subscriptions: [],
                    purchasableSubscriptions: [
                        {
                            id: 'sub_1',
                            name: 'Product 99',
                            description: 'A product named 99.',
                            featureList: [
                                'Feature 1',
                                'Feature 2',
                                'Feature 3',
                            ],
                            prices: [
                                {
                                    id: 'default',
                                    interval: 'month',
                                    intervalLength: 1,
                                    currency: 'usd',
                                    cost: 100,
                                },
                            ],
                        },
                    ],
                });
            });

            it('should be able to list subscriptions that the studio has', async () => {
                await store.updateStudio({
                    ...studio,
                    stripeCustomerId: 'stripe_customer',
                });
                studio = await store.getStudioById(studioId);
                expect(studio.stripeCustomerId).toBe('stripe_customer');

                stripeMock.listActiveSubscriptionsForCustomer.mockResolvedValueOnce(
                    {
                        subscriptions: [
                            {
                                id: 'subscription_id',
                                status: 'active',
                                start_date: 123,
                                ended_at: null,
                                cancel_at: null,
                                canceled_at: null,
                                current_period_start: 456,
                                current_period_end: 999,
                                items: [
                                    {
                                        id: 'item_id',
                                        price: {
                                            id: 'price_id',
                                            interval: 'month',
                                            interval_count: 1,
                                            currency: 'usd',
                                            unit_amount: 123,

                                            product: {
                                                id: 'product_id',
                                                name: 'Product Name',
                                            },
                                        },
                                    },
                                ],
                            },
                        ],
                    }
                );

                const result = await controller.getSubscriptionStatus({
                    sessionKey,
                    studioId,
                });

                expect(result).toEqual({
                    success: true,
                    userId,
                    studioId,
                    publishableKey: 'publishable_key',
                    subscriptions: [
                        {
                            active: true,
                            statusCode: 'active',
                            productName: 'Product Name',
                            startDate: 123,
                            endedDate: null,
                            cancelDate: null,
                            canceledDate: null,
                            currentPeriodStart: 456,
                            currentPeriodEnd: 999,
                            renewalInterval: 'month',
                            intervalLength: 1,
                            intervalCost: 123,
                            currency: 'usd',
                            creditExpiration: 'never-expire',
                        },
                    ],
                    purchasableSubscriptions: [],
                });
            });

            it('should include the feature list for the active subscription', async () => {
                await store.updateStudio({
                    ...studio,
                    stripeCustomerId: 'stripe_customer',
                });
                studio = await store.getStudioById(studioId);
                expect(studio.stripeCustomerId).toBe('stripe_customer');

                stripeMock.listActiveSubscriptionsForCustomer.mockResolvedValueOnce(
                    {
                        subscriptions: [
                            {
                                id: 'subscription_id',
                                status: 'active',
                                start_date: 123,
                                ended_at: null,
                                cancel_at: null,
                                canceled_at: null,
                                current_period_start: 456,
                                current_period_end: 999,
                                items: [
                                    {
                                        id: 'item_id',
                                        price: {
                                            id: 'price_id',
                                            interval: 'month',
                                            interval_count: 1,
                                            currency: 'usd',
                                            unit_amount: 123,

                                            product: {
                                                id: 'product_1_id',
                                                name: 'Product Name',
                                            },
                                        },
                                    },
                                ],
                            },
                        ],
                    }
                );

                const result = await controller.getSubscriptionStatus({
                    sessionKey,
                    studioId,
                });

                expect(result).toEqual({
                    success: true,
                    userId,
                    studioId,
                    publishableKey: 'publishable_key',
                    subscriptions: [
                        {
                            active: true,
                            statusCode: 'active',
                            productName: 'Product Name',
                            startDate: 123,
                            endedDate: null,
                            cancelDate: null,
                            canceledDate: null,
                            currentPeriodStart: 456,
                            currentPeriodEnd: 999,
                            renewalInterval: 'month',
                            intervalLength: 1,
                            intervalCost: 123,
                            currency: 'usd',
                            featureList: [
                                'Feature 1',
                                'Feature 2',
                                'Feature 3',
                            ],
                            creditExpiration: 'never-expire',
                        },
                    ],
                    purchasableSubscriptions: [],
                });
            });

            it('should return a invalid_key result if the user is not an admin', async () => {
                await store.removeStudioAssignment(studioId, user.id);
                await store.addStudioAssignment({
                    studioId: studioId,
                    userId: user.id,
                    isPrimaryContact: true,
                    role: 'member',
                });

                const result = await controller.getSubscriptionStatus({
                    sessionKey: sessionKey,
                    studioId,
                });

                expect(result).toEqual({
                    success: false,
                    errorCode: 'invalid_key',
                    errorMessage: INVALID_KEY_ERROR_MESSAGE,
                });
            });

            it('should return a invalid_key result if given the wrong sessionKey', async () => {
                const result = await controller.getSubscriptionStatus({
                    sessionKey: formatV1SessionKey(
                        'wrong user id',
                        'wrong session id',
                        'wrong session secret',
                        123
                    ),
                    studioId,
                });

                expect(result).toEqual({
                    success: false,
                    errorCode: 'invalid_key',
                    errorMessage: INVALID_KEY_ERROR_MESSAGE,
                });
            });

            it('should return a invalid_key result if given a sessionKey with a wrong secret', async () => {
                const [userId, sessionId, secret, expiry] =
                    parseSessionKey(sessionKey);

                const result = await controller.getSubscriptionStatus({
                    sessionKey: formatV1SessionKey(
                        userId,
                        sessionId,
                        'wrong session secret',
                        expiry
                    ),
                    studioId,
                });

                expect(result).toEqual({
                    success: false,
                    errorCode: 'invalid_key',
                    errorMessage: INVALID_KEY_ERROR_MESSAGE,
                });
            });

            it('should return a unacceptable_session_key result if given an incorrectly formatted sessionKey', async () => {
                const result = await controller.getSubscriptionStatus({
                    sessionKey: 'wrong',
                    studioId,
                });

                expect(result).toEqual({
                    success: false,
                    errorCode: 'unacceptable_session_key',
                    errorMessage:
                        'The given session key is invalid. It must be a correctly formatted string.',
                });
            });

            it('should return a unacceptable_request result if given an empty userId', async () => {
                const result = await controller.getSubscriptionStatus({
                    sessionKey,
                    studioId: '',
                });

                expect(result).toEqual({
                    success: false,
                    errorCode: 'unacceptable_request',
                    errorMessage:
                        'The given request is invalid. It must have a valid user ID or studio ID.',
                });
            });

            it('should return a not_supported result if the controller has no stripe integration', async () => {
                (controller as any)._stripe = null;

                const result = await controller.getSubscriptionStatus({
                    sessionKey,
                    studioId,
                });

                expect(result).toEqual({
                    success: false,
                    errorCode: 'not_supported',
                    errorMessage: 'This method is not supported.',
                });
            });

            it('should allow super users to get the subscription status of studios that they are not part of', async () => {
                const { sessionKey } = await createTestUser(
                    {
                        auth: auth,
                        authMessenger: authMessenger,
                    },
                    'su@example.com'
                );

                const user = await store.findUserByAddress(
                    'su@example.com',
                    'email'
                );
                await store.saveUser({
                    ...user,
                    role: 'superUser',
                });

                const result = await controller.getSubscriptionStatus({
                    sessionKey,
                    studioId,
                });

                expect(result).toEqual({
                    success: true,
                    userId: user.id,
                    studioId,
                    publishableKey: 'publishable_key',
                    subscriptions: [],
                    purchasableSubscriptions: [
                        {
                            id: 'sub_1',
                            name: 'Product 99',
                            description: 'A product named 99.',
                            featureList: [
                                'Feature 1',
                                'Feature 2',
                                'Feature 3',
                            ],
                            prices: [
                                {
                                    id: 'default',
                                    interval: 'month',
                                    intervalLength: 1,
                                    currency: 'usd',
                                    cost: 100,
                                },
                            ],
                        },
                    ],
                });
            });

            it('should return the balances of the accounts that the user has', async () => {
                const account1 = unwrap(
                    await financialController.getOrCreateFinancialAccount({
                        ledger: LEDGERS.usd,
                        studioId,
                    })
                );
                const account2 = unwrap(
                    await financialController.getOrCreateFinancialAccount({
                        ledger: LEDGERS.credits,
                        studioId,
                    })
                );

                await financialController.internalTransaction({
                    transfers: [
                        {
                            transferId: 201n,
                            debitAccountId: ACCOUNT_IDS.assets_cash,
                            creditAccountId: account1.account.id,
                            amount: 5000,
                            code: TransferCodes.admin_credit,
                            currency: CurrencyCodes.usd,
                        },
                        {
                            transferId: 202n,
                            debitAccountId: ACCOUNT_IDS.liquidity_credits,
                            creditAccountId: account2.account.id,
                            amount: 2000,
                            code: TransferCodes.admin_credit,
                            currency: CurrencyCodes.credits,
                        },
                    ],
                });

                const result = await controller.getSubscriptionStatus({
                    studioId,
                    sessionKey,
                });

                expect(result).toEqual({
                    success: true,
                    userId,
                    studioId,
                    publishableKey: 'publishable_key',
                    subscriptions: [],
                    accountBalances: {
                        usd: {
                            pendingCredits: 0n,
                            pendingDebits: 0n,
                            credits: 5000n,
                            debits: 0n,
                            displayFactor: 100n,
                            accountId: account1.account.id.toString(),
                            currency: 'usd',
                        },
                        credits: {
                            pendingCredits: 0n,
                            pendingDebits: 0n,
                            credits: 2000n,
                            debits: 0n,
                            displayFactor: CREDITS_DISPLAY_FACTOR,
                            accountId: account2.account.id.toString(),
                            currency: 'credits',
                        },
                    },
                    purchasableSubscriptions: [
                        {
                            id: 'sub_1',
                            name: 'Product 99',
                            description: 'A product named 99.',
                            featureList: [
                                'Feature 1',
                                'Feature 2',
                                'Feature 3',
                            ],
                            prices: [
                                {
                                    id: 'default',
                                    interval: 'month',
                                    intervalLength: 1,
                                    currency: 'usd',
                                    cost: 100,
                                },
                            ],
                        },
                    ],
                });
            });

            it('should include pending credits and debits in the account balances', async () => {
                const account1 = unwrap(
                    await financialController.getOrCreateFinancialAccount({
                        ledger: LEDGERS.usd,
                        studioId,
                    })
                );
                const account2 = unwrap(
                    await financialController.getOrCreateFinancialAccount({
                        ledger: LEDGERS.credits,
                        studioId,
                    })
                );

                unwrap(
                    await financialController.internalTransaction({
                        transfers: [
                            {
                                transferId: 201n,
                                debitAccountId: ACCOUNT_IDS.assets_cash,
                                creditAccountId: account1.account.id,
                                amount: 5000,
                                code: TransferCodes.admin_credit,
                                currency: CurrencyCodes.usd,
                            },
                            {
                                transferId: 202n,
                                debitAccountId: ACCOUNT_IDS.liquidity_credits,
                                creditAccountId: account2.account.id,
                                amount: 2000,
                                code: TransferCodes.admin_credit,
                                currency: CurrencyCodes.credits,
                            },
                        ],
                    })
                );

                unwrap(
                    await financialController.internalTransaction({
                        transfers: [
                            {
                                transferId: 203n,
                                debitAccountId: ACCOUNT_IDS.assets_cash,
                                creditAccountId: account1.account.id,
                                amount: 5000,
                                code: TransferCodes.admin_credit,
                                currency: CurrencyCodes.usd,
                                pending: true,
                                timeoutSeconds: 300,
                            },
                            {
                                transferId: 204n,
                                debitAccountId: ACCOUNT_IDS.liquidity_credits,
                                creditAccountId: account2.account.id,
                                amount: 2000,
                                code: TransferCodes.admin_credit,
                                currency: CurrencyCodes.credits,
                                pending: true,
                                timeoutSeconds: 300,
                            },
                        ],
                    })
                );

                unwrap(
                    await financialController.internalTransaction({
                        transfers: [
                            {
                                transferId: 205n,
                                debitAccountId: account1.account.id,
                                creditAccountId: ACCOUNT_IDS.assets_cash,
                                amount: 123,
                                code: TransferCodes.admin_debit,
                                currency: CurrencyCodes.usd,
                                pending: true,
                                timeoutSeconds: 300,
                            },
                            {
                                transferId: 206n,
                                debitAccountId: account2.account.id,
                                creditAccountId: ACCOUNT_IDS.liquidity_credits,
                                amount: 123,
                                code: TransferCodes.admin_debit,
                                currency: CurrencyCodes.credits,
                                pending: true,
                                timeoutSeconds: 300,
                            },
                        ],
                    })
                );

                const result = await controller.getSubscriptionStatus({
                    studioId,
                    sessionKey,
                });

                expect(result).toEqual({
                    success: true,
                    userId,
                    studioId,
                    publishableKey: 'publishable_key',
                    subscriptions: [],
                    accountBalances: {
                        usd: {
                            pendingCredits: 5000n,
                            pendingDebits: 123n,
                            credits: 5000n,
                            debits: 0n,
                            displayFactor: 100n,
                            accountId: account1.account.id.toString(),
                            currency: 'usd',
                        },
                        credits: {
                            pendingCredits: 2000n,
                            pendingDebits: 123n,
                            credits: 2000n,
                            debits: 0n,
                            displayFactor: CREDITS_DISPLAY_FACTOR,
                            accountId: account2.account.id.toString(),
                            currency: 'credits',
                        },
                    },
                    purchasableSubscriptions: [
                        {
                            id: 'sub_1',
                            name: 'Product 99',
                            description: 'A product named 99.',
                            featureList: [
                                'Feature 1',
                                'Feature 2',
                                'Feature 3',
                            ],
                            prices: [
                                {
                                    id: 'default',
                                    interval: 'month',
                                    intervalLength: 1,
                                    currency: 'usd',
                                    cost: 100,
                                },
                            ],
                        },
                    ],
                });
            });
        });
    });

    describe('getBalances()', () => {
        let user: AuthUser;

        beforeEach(async () => {
            user = await store.findUserByAddress('test@example.com', 'email');
            expect(user.stripeCustomerId).toBeFalsy();
        });

        describe('user', () => {
            let account: AccountWithDetails;

            beforeEach(async () => {
                account = unwrap(
                    await financialController.getOrCreateFinancialAccount({
                        userId,
                        ledger: LEDGERS.usd,
                    })
                );

                await financialController.internalTransaction({
                    transfers: [
                        {
                            amount: 5000,
                            debitAccountId: ACCOUNT_IDS.assets_stripe,
                            creditAccountId: account.account.id,
                            code: TransferCodes.admin_credit,
                            currency: CurrencyCodes.usd,
                        },
                        {
                            amount: 123,
                            debitAccountId: ACCOUNT_IDS.assets_stripe,
                            creditAccountId: account.account.id,
                            code: TransferCodes.admin_credit,
                            currency: CurrencyCodes.usd,
                        },
                    ],
                });

                await financialController.internalTransaction({
                    transfers: [
                        {
                            amount: 500,
                            debitAccountId: account.account.id,
                            creditAccountId: ACCOUNT_IDS.assets_stripe,
                            code: TransferCodes.admin_debit,
                            currency: CurrencyCodes.usd,
                        },
                    ],
                });

                await financialController.internalTransaction({
                    transfers: [
                        {
                            amount: 99,
                            debitAccountId: ACCOUNT_IDS.assets_stripe,
                            creditAccountId: account.account.id,
                            code: TransferCodes.admin_credit,
                            currency: CurrencyCodes.usd,
                            pending: true,
                            timeoutSeconds: 300,
                        },
                    ],
                });
            });

            it('should be able to list the transfers for the user', async () => {
                const result = await controller.getBalances({
                    userId,
                    filter: {
                        userId,
                    },
                });

                expect(result).toEqual(
                    success({
                        usd: new AccountBalance({
                            pendingCredits: 99n,
                            pendingDebits: 0n,
                            credits: 5123n,
                            debits: 500n,
                            displayFactor: 100n,
                            accountId: account.account.id.toString(),
                            currency: 'usd',
                        }),
                    })
                );
            });

            it('should allow super users to get the balance for any account', async () => {
                const result = await controller.getBalances({
                    userId: 'some_other_user',
                    userRole: 'superUser',
                    filter: {
                        userId,
                    },
                });

                expect(result).toEqual(
                    success({
                        usd: new AccountBalance({
                            pendingCredits: 99n,
                            pendingDebits: 0n,
                            credits: 5123n,
                            debits: 500n,
                            displayFactor: 100n,
                            accountId: account.account.id.toString(),
                            currency: 'usd',
                        }),
                    })
                );
            });

            it('should return not_authorized if the user doesnt own the account', async () => {
                const result = await controller.getBalances({
                    userId: 'other_user',
                    filter: {
                        userId,
                    },
                });

                expect(result).toEqual(
                    failure({
                        errorCode: 'not_authorized',
                        errorMessage:
                            'You are not authorized to perform this action.',
                    })
                );
            });

            describe('subscriptions', () => {
                it('should include subscription info when the user has a subscription', async () => {
                    nowMock.mockReturnValue(150);

                    await store.saveUser({
                        ...user,
                        subscriptionId: 'sub_1',
                        subscriptionStatus: 'active',
                        subscriptionPeriodStartMs: 100,
                        subscriptionPeriodEndMs: 200,
                    });

                    const result = await controller.getBalances({
                        userId,
                        filter: {
                            userId,
                        },
                    });

                    expect(result).toEqual(
                        success({
                            usd: new AccountBalance({
                                pendingCredits: 99n,
                                pendingDebits: 0n,
                                credits: 5123n,
                                debits: 500n,
                                displayFactor: 100n,
                                accountId: account.account.id.toString(),
                                currency: 'usd',
                            }),
                            subscription: {
                                subscriptionId: 'sub_1',
                                periodStartMs: 100,
                                periodEndMs: 200,
                                hasActiveSubscription: true,
                                subscriptionTier: undefined,
                                creditExpiration: 'never-expire',
                            },
                        })
                    );
                });

                it('should include subscription the tier and expiration info', async () => {
                    nowMock.mockReturnValue(150);

                    store.subscriptionConfiguration =
                        createTestSubConfiguration((config) =>
                            config.addSubscription('sub_1', (sub) =>
                                sub
                                    .withTier('tier_1')
                                    .withAllDefaultFeatures()
                                    .withCreditExpiration('expire-after-period')
                            )
                        );

                    await store.saveUser({
                        ...user,
                        subscriptionId: 'sub_1',
                        subscriptionStatus: 'active',
                        subscriptionPeriodStartMs: 100,
                        subscriptionPeriodEndMs: 200,
                    });

                    const result = await controller.getBalances({
                        userId,
                        filter: {
                            userId,
                        },
                    });

                    expect(result).toEqual(
                        success({
                            usd: new AccountBalance({
                                pendingCredits: 99n,
                                pendingDebits: 0n,
                                credits: 5123n,
                                debits: 500n,
                                displayFactor: 100n,
                                accountId: account.account.id.toString(),
                                currency: 'usd',
                            }),
                            subscription: {
                                subscriptionId: 'sub_1',
                                periodStartMs: 100,
                                periodEndMs: 200,
                                hasActiveSubscription: true,
                                subscriptionTier: 'tier_1',
                                creditExpiration: 'expire-after-period',
                            },
                        })
                    );
                });
            });
        });

        describe('studio', () => {
            let account: AccountWithDetails;
            let studioId: string = 'studioId';

            beforeEach(async () => {
                await store.createStudioForUser(
                    {
                        id: studioId,
                        displayName: 'Test Studio',
                    },
                    userId
                );

                account = unwrap(
                    await financialController.getOrCreateFinancialAccount({
                        studioId,
                        ledger: LEDGERS.usd,
                    })
                );

                await financialController.internalTransaction({
                    transfers: [
                        {
                            amount: 5000,
                            debitAccountId: ACCOUNT_IDS.assets_stripe,
                            creditAccountId: account.account.id,
                            code: TransferCodes.admin_credit,
                            currency: CurrencyCodes.usd,
                        },
                        {
                            amount: 123,
                            debitAccountId: ACCOUNT_IDS.assets_stripe,
                            creditAccountId: account.account.id,
                            code: TransferCodes.admin_credit,
                            currency: CurrencyCodes.usd,
                        },
                    ],
                });

                await financialController.internalTransaction({
                    transfers: [
                        {
                            amount: 500,
                            debitAccountId: account.account.id,
                            creditAccountId: ACCOUNT_IDS.assets_stripe,
                            code: TransferCodes.admin_debit,
                            currency: CurrencyCodes.usd,
                        },
                    ],
                });

                await financialController.internalTransaction({
                    transfers: [
                        {
                            amount: 99,
                            debitAccountId: ACCOUNT_IDS.assets_stripe,
                            creditAccountId: account.account.id,
                            code: TransferCodes.admin_credit,
                            currency: CurrencyCodes.usd,
                            pending: true,
                            timeoutSeconds: 300,
                        },
                    ],
                });
            });

            it('should be able to get the balances for the studio if the user is an admin in the studio', async () => {
                const result = await controller.getBalances({
                    userId,
                    filter: {
                        studioId,
                    },
                });

                expect(result).toEqual(
                    success({
                        usd: new AccountBalance({
                            pendingCredits: 99n,
                            pendingDebits: 0n,
                            credits: 5123n,
                            debits: 500n,
                            displayFactor: 100n,
                            accountId: account.account.id.toString(),
                            currency: 'usd',
                        }),
                    })
                );
            });

            it('should allow super users to get the balance for any studio account', async () => {
                const result = await controller.getBalances({
                    userId: 'some_other_user',
                    userRole: 'superUser',
                    filter: {
                        studioId,
                    },
                });

                expect(result).toEqual(
                    success({
                        usd: new AccountBalance({
                            pendingCredits: 99n,
                            pendingDebits: 0n,
                            credits: 5123n,
                            debits: 500n,
                            displayFactor: 100n,
                            accountId: account.account.id.toString(),
                            currency: 'usd',
                        }),
                    })
                );
            });

            it('should return not_authorized if the user doesnt own the account', async () => {
                const result = await controller.getBalances({
                    userId: 'other_user',
                    filter: {
                        studioId,
                    },
                });

                expect(result).toEqual(
                    failure({
                        errorCode: 'not_authorized',
                        errorMessage:
                            'You are not authorized to perform this action.',
                    })
                );
            });

            it('should return not_authorized if the user is not an admin of the studio', async () => {
                const otherUserId = 'other_user';
                await store.saveUser({
                    id: otherUserId,
                    allSessionRevokeTimeMs: null,
                    currentLoginRequestId: null,
                    email: 'other_user@example.com',
                    phoneNumber: null,
                });

                await store.addStudioAssignment({
                    userId: otherUserId,
                    studioId,
                    role: 'member',
                    isPrimaryContact: false,
                });

                const result = await controller.getBalances({
                    userId: otherUserId,
                    filter: {
                        studioId,
                    },
                });

                expect(result).toEqual(
                    failure({
                        errorCode: 'not_authorized',
                        errorMessage:
                            'You are not authorized to perform this action.',
                    })
                );
            });

            describe('subscriptions', () => {
                it('should include subscription info when the studio has a subscription', async () => {
                    nowMock.mockReturnValue(150);

                    const studio = await store.getStudioById(studioId);
                    await store.updateStudio({
                        ...studio,
                        subscriptionId: 'sub_1',
                        subscriptionStatus: 'active',
                        subscriptionPeriodStartMs: 100,
                        subscriptionPeriodEndMs: 200,
                    });

                    const result = await controller.getBalances({
                        userId,
                        filter: {
                            studioId,
                        },
                    });

                    expect(result).toEqual(
                        success({
                            usd: new AccountBalance({
                                pendingCredits: 99n,
                                pendingDebits: 0n,
                                credits: 5123n,
                                debits: 500n,
                                displayFactor: 100n,
                                accountId: account.account.id.toString(),
                                currency: 'usd',
                            }),
                            subscription: {
                                subscriptionId: 'sub_1',
                                periodStartMs: 100,
                                periodEndMs: 200,
                                hasActiveSubscription: true,
                                subscriptionTier: undefined,
                                creditExpiration: 'never-expire',
                            },
                        })
                    );
                });

                it('should include subscription the tier and expiration info', async () => {
                    nowMock.mockReturnValue(150);

                    store.subscriptionConfiguration =
                        createTestSubConfiguration((config) =>
                            config.addSubscription('sub_1', (sub) =>
                                sub
                                    .withTier('tier_1')
                                    .withAllDefaultFeatures()
                                    .withCreditExpiration('expire-after-period')
                            )
                        );

                    const studio = await store.getStudioById(studioId);
                    await store.updateStudio({
                        ...studio,
                        subscriptionId: 'sub_1',
                        subscriptionStatus: 'active',
                        subscriptionPeriodStartMs: 100,
                        subscriptionPeriodEndMs: 200,
                    });

                    const result = await controller.getBalances({
                        userId,
                        filter: {
                            studioId,
                        },
                    });

                    expect(result).toEqual(
                        success({
                            usd: new AccountBalance({
                                pendingCredits: 99n,
                                pendingDebits: 0n,
                                credits: 5123n,
                                debits: 500n,
                                displayFactor: 100n,
                                accountId: account.account.id.toString(),
                                currency: 'usd',
                            }),
                            subscription: {
                                subscriptionId: 'sub_1',
                                periodStartMs: 100,
                                periodEndMs: 200,
                                hasActiveSubscription: true,
                                subscriptionTier: 'tier_1',
                                creditExpiration: 'expire-after-period',
                            },
                        })
                    );
                });
            });
        });

        describe('contract', () => {
            let account: AccountWithDetails;
            let contractId: string = 'contractId';
            let recordName: string = 'testRecord';
            let xpUserId: string = 'xpUserId';

            beforeEach(async () => {
                nowMock.mockReturnValue(101);

                await store.addRecord({
                    name: recordName,
                    ownerId: userId,
                    studioId: null,
                    secretHashes: [],
                    secretSalt: '',
                });

                const user = await store.findUser(userId);
                await store.saveUser({
                    ...user,
                    subscriptionId: 'sub1',
                    subscriptionStatus: 'active',
                });

                await store.saveUser({
                    id: xpUserId,
                    email: 'xpUser@example.com',
                    phoneNumber: null,
                    allSessionRevokeTimeMs: null,
                    currentLoginRequestId: null,
                    stripeAccountId: 'accountId',
                    stripeAccountStatus: 'active',
                    stripeAccountRequirementsStatus: 'complete',
                });

                await contractStore.putItem(recordName, {
                    id: contractId,
                    address: 'item1',
                    initialValue: 100,
                    holdingUserId: xpUserId,
                    issuingUserId: userId,
                    issuedAtMs: 100,
                    rate: 1,
                    status: 'open',
                    markers: [PRIVATE_MARKER],
                });

                account = unwrap(
                    await financialController.getOrCreateFinancialAccount({
                        contractId,
                        ledger: LEDGERS.usd,
                    })
                );

                await financialController.internalTransaction({
                    transfers: [
                        {
                            amount: 5000,
                            debitAccountId: ACCOUNT_IDS.assets_stripe,
                            creditAccountId: account.account.id,
                            code: TransferCodes.admin_credit,
                            currency: CurrencyCodes.usd,
                        },
                        {
                            amount: 123,
                            debitAccountId: ACCOUNT_IDS.assets_stripe,
                            creditAccountId: account.account.id,
                            code: TransferCodes.admin_credit,
                            currency: CurrencyCodes.usd,
                        },
                    ],
                });

                await financialController.internalTransaction({
                    transfers: [
                        {
                            amount: 500,
                            debitAccountId: account.account.id,
                            creditAccountId: ACCOUNT_IDS.assets_stripe,
                            code: TransferCodes.admin_debit,
                            currency: CurrencyCodes.usd,
                        },
                    ],
                });

                await financialController.internalTransaction({
                    transfers: [
                        {
                            amount: 99,
                            debitAccountId: ACCOUNT_IDS.assets_stripe,
                            creditAccountId: account.account.id,
                            code: TransferCodes.admin_credit,
                            currency: CurrencyCodes.usd,
                            pending: true,
                            timeoutSeconds: 300,
                        },
                    ],
                });
            });

            it('should be able to get the balances for the contract if the user is the issuer of the contract', async () => {
                const result = await controller.getBalances({
                    userId,
                    filter: {
                        contractId,
                    },
                });

                expect(result).toEqual(
                    success({
                        usd: new AccountBalance({
                            pendingCredits: 99n,
                            pendingDebits: 0n,
                            credits: 5123n,
                            debits: 500n,
                            displayFactor: 100n,
                            accountId: account.account.id.toString(),
                            currency: 'usd',
                        }),
                    })
                );
            });

            it('should be able to get the balances for the contract if the user is the holder of the contract', async () => {
                const result = await controller.getBalances({
                    userId: xpUserId,
                    filter: {
                        contractId,
                    },
                });

                expect(result).toEqual(
                    success({
                        usd: new AccountBalance({
                            pendingCredits: 99n,
                            pendingDebits: 0n,
                            credits: 5123n,
                            debits: 500n,
                            displayFactor: 100n,
                            accountId: account.account.id.toString(),
                            currency: 'usd',
                        }),
                    })
                );
            });

            it('should allow super users to get the balance for any contract account', async () => {
                const result = await controller.getBalances({
                    userId: 'some_other_user',
                    userRole: 'superUser',
                    filter: {
                        contractId,
                    },
                });

                expect(result).toEqual(
                    success({
                        usd: new AccountBalance({
                            pendingCredits: 99n,
                            pendingDebits: 0n,
                            credits: 5123n,
                            debits: 500n,
                            displayFactor: 100n,
                            accountId: account.account.id.toString(),
                            currency: 'usd',
                        }),
                    })
                );
            });

            it('should return not_authorized if the user doesnt own the account', async () => {
                const result = await controller.getBalances({
                    userId: 'other_user',
                    filter: {
                        contractId,
                    },
                });

                expect(result).toEqual(
                    failure({
                        errorCode: 'not_authorized',
                        errorMessage:
                            'You are not authorized to perform this action.',
                        reason: {
                            type: 'missing_permission',
                            action: 'read',
                            recordName: 'testRecord',
                            resourceId: 'item1',
                            resourceKind: 'contract',
                            subjectId: 'other_user',
                            subjectType: 'user',
                        },
                    })
                );
            });
        });
    });

    describe('listAccountTransfers()', () => {
        let user: AuthUser;

        beforeEach(async () => {
            user = await store.findUserByAddress('test@example.com', 'email');
            expect(user.stripeCustomerId).toBeFalsy();
        });

        describe('user', () => {
            let account: AccountWithDetails;

            beforeEach(async () => {
                account = unwrap(
                    await financialController.getOrCreateFinancialAccount({
                        userId,
                        ledger: LEDGERS.usd,
                    })
                );

                await financialController.internalTransaction({
                    transfers: [
                        {
                            amount: 5000,
                            debitAccountId: ACCOUNT_IDS.assets_stripe,
                            creditAccountId: account.account.id,
                            code: TransferCodes.admin_credit,
                            currency: CurrencyCodes.usd,
                        },
                        {
                            amount: 123,
                            debitAccountId: ACCOUNT_IDS.assets_stripe,
                            creditAccountId: account.account.id,
                            code: TransferCodes.admin_credit,
                            currency: CurrencyCodes.usd,
                        },
                    ],
                });

                await financialController.internalTransaction({
                    transfers: [
                        {
                            amount: 500,
                            debitAccountId: account.account.id,
                            creditAccountId: ACCOUNT_IDS.assets_stripe,
                            code: TransferCodes.admin_debit,
                            currency: CurrencyCodes.usd,
                        },
                    ],
                });

                await financialController.internalTransaction({
                    transfers: [
                        {
                            amount: 99,
                            debitAccountId: ACCOUNT_IDS.assets_stripe,
                            creditAccountId: account.account.id,
                            code: TransferCodes.admin_credit,
                            currency: CurrencyCodes.usd,
                            pending: true,
                            timeoutSeconds: 300,
                        },
                    ],
                });
            });

            it('should be able to list the transfers for the user', async () => {
                const result = await controller.listAccountTransfers({
                    userId,
                    accountId: account.account.id,
                });

                expect(result).toEqual(
                    success({
                        accountDetails: {
                            userId,
                            id: account.account.id.toString(),
                            ledger: LEDGERS.usd,
                            currency: 'usd',
                        },
                        account: new AccountBalance({
                            accountId: account.account.id.toString(),
                            pendingCredits: 99n,
                            pendingDebits: 0n,
                            credits: 5123n,
                            debits: 500n,
                            displayFactor: 100n,
                            currency: 'usd',
                        }),
                        transfers: [
                            {
                                id: '3',
                                amount: 5000n,
                                creditAccountId: account.account.id.toString(),
                                debitAccountId:
                                    ACCOUNT_IDS.assets_stripe.toString(),
                                code: TransferCodes.admin_credit,
                                note: 'Admin credit from Stripe',
                                transactionId: '2',
                                timeMs: expect.any(Number),
                                pending: false,
                            },
                            {
                                id: '4',
                                amount: 123n,
                                creditAccountId: account.account.id.toString(),
                                debitAccountId:
                                    ACCOUNT_IDS.assets_stripe.toString(),
                                code: TransferCodes.admin_credit,
                                note: 'Admin credit from Stripe',
                                transactionId: '2',
                                timeMs: expect.any(Number),
                                pending: false,
                            },
                            {
                                id: '6',
                                amount: 500n,
                                creditAccountId:
                                    ACCOUNT_IDS.assets_stripe.toString(),
                                debitAccountId: account.account.id.toString(),
                                code: TransferCodes.admin_debit,
                                note: 'Admin debit to Stripe',
                                transactionId: '5',
                                timeMs: expect.any(Number),
                                pending: false,
                            },
                            {
                                id: '8',
                                amount: 99n,
                                creditAccountId: account.account.id.toString(),
                                debitAccountId:
                                    ACCOUNT_IDS.assets_stripe.toString(),
                                code: TransferCodes.admin_credit,
                                pending: true,
                                note: 'Admin credit from Stripe',
                                transactionId: '7',
                                timeMs: expect.any(Number),
                            },
                        ],
                    })
                );
            });

            it('should allow super users to list the transfers for any account', async () => {
                const result = await controller.listAccountTransfers({
                    userId: 'some_other_user',
                    userRole: 'superUser',
                    accountId: account.account.id,
                });

                expect(result).toEqual(
                    success({
                        accountDetails: {
                            userId,
                            id: account.account.id.toString(),
                            ledger: LEDGERS.usd,
                            currency: 'usd',
                        },
                        account: new AccountBalance({
                            pendingCredits: 99n,
                            pendingDebits: 0n,
                            credits: 5123n,
                            debits: 500n,
                            displayFactor: 100n,
                            accountId: account.account.id.toString(),
                            currency: 'usd',
                        }),
                        transfers: [
                            {
                                id: '3',
                                amount: 5000n,
                                creditAccountId: account.account.id.toString(),
                                debitAccountId:
                                    ACCOUNT_IDS.assets_stripe.toString(),
                                code: TransferCodes.admin_credit,
                                note: 'Admin credit from Stripe',
                                transactionId: '2',
                                timeMs: expect.any(Number),
                                pending: false,
                            },
                            {
                                id: '4',
                                amount: 123n,
                                creditAccountId: account.account.id.toString(),
                                debitAccountId:
                                    ACCOUNT_IDS.assets_stripe.toString(),
                                code: TransferCodes.admin_credit,
                                note: 'Admin credit from Stripe',
                                transactionId: '2',
                                timeMs: expect.any(Number),
                                pending: false,
                            },
                            {
                                id: '6',
                                amount: 500n,
                                creditAccountId:
                                    ACCOUNT_IDS.assets_stripe.toString(),
                                debitAccountId: account.account.id.toString(),
                                code: TransferCodes.admin_debit,
                                note: 'Admin debit to Stripe',
                                transactionId: '5',
                                timeMs: expect.any(Number),
                                pending: false,
                            },
                            {
                                id: '8',
                                amount: 99n,
                                creditAccountId: account.account.id.toString(),
                                debitAccountId:
                                    ACCOUNT_IDS.assets_stripe.toString(),
                                code: TransferCodes.admin_credit,
                                pending: true,
                                note: 'Admin credit from Stripe',
                                transactionId: '7',
                                timeMs: expect.any(Number),
                            },
                        ],
                    })
                );
            });

            it('should return not_authorized if the user doesnt own the account', async () => {
                const result = await controller.listAccountTransfers({
                    userId: 'other_user',
                    accountId: account.account.id,
                });

                expect(result).toEqual(
                    failure({
                        errorCode: 'not_authorized',
                        errorMessage:
                            'You are not authorized to perform this action.',
                    })
                );
            });
        });

        describe('studio', () => {
            let account: AccountWithDetails;
            let studioId: string = 'studioId';

            beforeEach(async () => {
                await store.createStudioForUser(
                    {
                        id: studioId,
                        displayName: 'Test Studio',
                    },
                    userId
                );

                account = unwrap(
                    await financialController.getOrCreateFinancialAccount({
                        studioId,
                        ledger: LEDGERS.usd,
                    })
                );

                await financialController.internalTransaction({
                    transfers: [
                        {
                            amount: 5000,
                            debitAccountId: ACCOUNT_IDS.assets_stripe,
                            creditAccountId: account.account.id,
                            code: TransferCodes.admin_credit,
                            currency: CurrencyCodes.usd,
                        },
                        {
                            amount: 123,
                            debitAccountId: ACCOUNT_IDS.assets_stripe,
                            creditAccountId: account.account.id,
                            code: TransferCodes.admin_credit,
                            currency: CurrencyCodes.usd,
                        },
                    ],
                });

                await financialController.internalTransaction({
                    transfers: [
                        {
                            amount: 500,
                            debitAccountId: account.account.id,
                            creditAccountId: ACCOUNT_IDS.assets_stripe,
                            code: TransferCodes.admin_debit,
                            currency: CurrencyCodes.usd,
                        },
                    ],
                });

                await financialController.internalTransaction({
                    transfers: [
                        {
                            amount: 99,
                            debitAccountId: ACCOUNT_IDS.assets_stripe,
                            creditAccountId: account.account.id,
                            code: TransferCodes.admin_credit,
                            currency: CurrencyCodes.usd,
                            pending: true,
                            timeoutSeconds: 300,
                        },
                    ],
                });
            });

            it('should be able to list the transfers for the studio if the user is an admin in the studio', async () => {
                const result = await controller.listAccountTransfers({
                    userId,
                    accountId: account.account.id,
                });

                expect(result).toEqual(
                    success({
                        accountDetails: {
                            studioId,
                            id: account.account.id.toString(),
                            ledger: LEDGERS.usd,
                            currency: 'usd',
                        },
                        account: new AccountBalance({
                            pendingCredits: 99n,
                            pendingDebits: 0n,
                            credits: 5123n,
                            debits: 500n,
                            displayFactor: 100n,
                            accountId: account.account.id.toString(),
                            currency: 'usd',
                        }),
                        transfers: [
                            {
                                id: '3',
                                amount: 5000n,
                                creditAccountId: account.account.id.toString(),
                                debitAccountId:
                                    ACCOUNT_IDS.assets_stripe.toString(),
                                code: TransferCodes.admin_credit,
                                note: 'Admin credit from Stripe',
                                transactionId: '2',
                                timeMs: expect.any(Number),
                                pending: false,
                            },
                            {
                                id: '4',
                                amount: 123n,
                                creditAccountId: account.account.id.toString(),
                                debitAccountId:
                                    ACCOUNT_IDS.assets_stripe.toString(),
                                code: TransferCodes.admin_credit,
                                note: 'Admin credit from Stripe',
                                transactionId: '2',
                                timeMs: expect.any(Number),
                                pending: false,
                            },
                            {
                                id: '6',
                                amount: 500n,
                                creditAccountId:
                                    ACCOUNT_IDS.assets_stripe.toString(),
                                debitAccountId: account.account.id.toString(),
                                code: TransferCodes.admin_debit,
                                note: 'Admin debit to Stripe',
                                transactionId: '5',
                                timeMs: expect.any(Number),
                                pending: false,
                            },
                            {
                                id: '8',
                                amount: 99n,
                                creditAccountId: account.account.id.toString(),
                                debitAccountId:
                                    ACCOUNT_IDS.assets_stripe.toString(),
                                code: TransferCodes.admin_credit,
                                pending: true,
                                note: 'Admin credit from Stripe',
                                transactionId: '7',
                                timeMs: expect.any(Number),
                            },
                        ],
                    })
                );
            });

            it('should allow super users to list the transfers for any account', async () => {
                const result = await controller.listAccountTransfers({
                    userId: 'some_other_user',
                    userRole: 'superUser',
                    accountId: account.account.id,
                });

                expect(result).toEqual(
                    success({
                        accountDetails: {
                            studioId,
                            id: account.account.id.toString(),
                            ledger: LEDGERS.usd,
                            currency: 'usd',
                        },
                        account: new AccountBalance({
                            pendingCredits: 99n,
                            pendingDebits: 0n,
                            credits: 5123n,
                            debits: 500n,
                            displayFactor: 100n,
                            accountId: account.account.id.toString(),
                            currency: 'usd',
                        }),
                        transfers: [
                            {
                                id: '3',
                                amount: 5000n,
                                creditAccountId: account.account.id.toString(),
                                debitAccountId:
                                    ACCOUNT_IDS.assets_stripe.toString(),
                                code: TransferCodes.admin_credit,
                                note: 'Admin credit from Stripe',
                                transactionId: '2',
                                timeMs: expect.any(Number),
                                pending: false,
                            },
                            {
                                id: '4',
                                amount: 123n,
                                creditAccountId: account.account.id.toString(),
                                debitAccountId:
                                    ACCOUNT_IDS.assets_stripe.toString(),
                                code: TransferCodes.admin_credit,
                                note: 'Admin credit from Stripe',
                                transactionId: '2',
                                timeMs: expect.any(Number),
                                pending: false,
                            },
                            {
                                id: '6',
                                amount: 500n,
                                creditAccountId:
                                    ACCOUNT_IDS.assets_stripe.toString(),
                                debitAccountId: account.account.id.toString(),
                                code: TransferCodes.admin_debit,
                                note: 'Admin debit to Stripe',
                                transactionId: '5',
                                timeMs: expect.any(Number),
                                pending: false,
                            },
                            {
                                id: '8',
                                amount: 99n,
                                creditAccountId: account.account.id.toString(),
                                debitAccountId:
                                    ACCOUNT_IDS.assets_stripe.toString(),
                                code: TransferCodes.admin_credit,
                                pending: true,
                                note: 'Admin credit from Stripe',
                                transactionId: '7',
                                timeMs: expect.any(Number),
                            },
                        ],
                    })
                );
            });

            it('should return not_authorized if the user doesnt own the account', async () => {
                const result = await controller.listAccountTransfers({
                    userId: 'other_user',
                    accountId: account.account.id,
                });

                expect(result).toEqual(
                    failure({
                        errorCode: 'not_authorized',
                        errorMessage:
                            'You are not authorized to perform this action.',
                    })
                );
            });

            it('should return not_authorized if the user is not an admin of the studio', async () => {
                const otherUserId = 'other_user';
                await store.saveUser({
                    id: otherUserId,
                    allSessionRevokeTimeMs: null,
                    currentLoginRequestId: null,
                    email: 'other_user@example.com',
                    phoneNumber: null,
                });

                await store.addStudioAssignment({
                    userId: otherUserId,
                    studioId,
                    role: 'member',
                    isPrimaryContact: false,
                });

                const result = await controller.listAccountTransfers({
                    userId: otherUserId,
                    accountId: account.account.id,
                });

                expect(result).toEqual(
                    failure({
                        errorCode: 'not_authorized',
                        errorMessage:
                            'You are not authorized to perform this action.',
                    })
                );
            });
        });

        describe('contract', () => {
            let account: AccountWithDetails;
            let contractId: string = 'contractId';
            let recordName: string = 'testRecord';
            let xpUserId: string = 'xpUserId';

            beforeEach(async () => {
                nowMock.mockReturnValue(101);

                await store.addRecord({
                    name: recordName,
                    ownerId: userId,
                    studioId: null,
                    secretHashes: [],
                    secretSalt: '',
                });

                const user = await store.findUser(userId);
                await store.saveUser({
                    ...user,
                    subscriptionId: 'sub1',
                    subscriptionStatus: 'active',
                });

                await store.saveUser({
                    id: xpUserId,
                    email: 'xpUser@example.com',
                    phoneNumber: null,
                    allSessionRevokeTimeMs: null,
                    currentLoginRequestId: null,
                    stripeAccountId: 'accountId',
                    stripeAccountStatus: 'active',
                    stripeAccountRequirementsStatus: 'complete',
                });

                await contractStore.putItem(recordName, {
                    id: contractId,
                    address: 'item1',
                    initialValue: 100,
                    holdingUserId: xpUserId,
                    issuingUserId: userId,
                    issuedAtMs: 100,
                    rate: 1,
                    status: 'open',
                    markers: [PRIVATE_MARKER],
                });

                account = unwrap(
                    await financialController.getOrCreateFinancialAccount({
                        contractId,
                        ledger: LEDGERS.usd,
                    })
                );

                await financialController.internalTransaction({
                    transfers: [
                        {
                            amount: 5000,
                            debitAccountId: ACCOUNT_IDS.assets_stripe,
                            creditAccountId: account.account.id,
                            code: TransferCodes.admin_credit,
                            currency: CurrencyCodes.usd,
                        },
                        {
                            amount: 123,
                            debitAccountId: ACCOUNT_IDS.assets_stripe,
                            creditAccountId: account.account.id,
                            code: TransferCodes.admin_credit,
                            currency: CurrencyCodes.usd,
                        },
                    ],
                });

                await financialController.internalTransaction({
                    transfers: [
                        {
                            amount: 500,
                            debitAccountId: account.account.id,
                            creditAccountId: ACCOUNT_IDS.assets_stripe,
                            code: TransferCodes.admin_debit,
                            currency: CurrencyCodes.usd,
                        },
                    ],
                });

                await financialController.internalTransaction({
                    transfers: [
                        {
                            amount: 99,
                            debitAccountId: ACCOUNT_IDS.assets_stripe,
                            creditAccountId: account.account.id,
                            code: TransferCodes.admin_credit,
                            currency: CurrencyCodes.usd,
                            pending: true,
                            timeoutSeconds: 300,
                        },
                    ],
                });
            });

            it('should be able to list the transfers for the contract if the user is the issuer of the contract', async () => {
                const result = await controller.listAccountTransfers({
                    userId,
                    accountId: account.account.id,
                });

                expect(result).toEqual(
                    success({
                        accountDetails: {
                            contractId,
                            id: account.account.id.toString(),
                            ledger: LEDGERS.usd,
                            currency: 'usd',
                        },
                        account: new AccountBalance({
                            pendingCredits: 99n,
                            pendingDebits: 0n,
                            credits: 5123n,
                            debits: 500n,
                            displayFactor: 100n,
                            accountId: account.account.id.toString(),
                            currency: 'usd',
                        }),
                        transfers: [
                            {
                                id: '3',
                                amount: 5000n,
                                creditAccountId: account.account.id.toString(),
                                debitAccountId:
                                    ACCOUNT_IDS.assets_stripe.toString(),
                                code: TransferCodes.admin_credit,
                                note: 'Admin credit from Stripe',
                                transactionId: '2',
                                timeMs: expect.any(Number),
                                pending: false,
                            },
                            {
                                id: '4',
                                amount: 123n,
                                creditAccountId: account.account.id.toString(),
                                debitAccountId:
                                    ACCOUNT_IDS.assets_stripe.toString(),
                                code: TransferCodes.admin_credit,
                                note: 'Admin credit from Stripe',
                                transactionId: '2',
                                timeMs: expect.any(Number),
                                pending: false,
                            },
                            {
                                id: '6',
                                amount: 500n,
                                creditAccountId:
                                    ACCOUNT_IDS.assets_stripe.toString(),
                                debitAccountId: account.account.id.toString(),
                                code: TransferCodes.admin_debit,
                                note: 'Admin debit to Stripe',
                                transactionId: '5',
                                timeMs: expect.any(Number),
                                pending: false,
                            },
                            {
                                id: '8',
                                amount: 99n,
                                creditAccountId: account.account.id.toString(),
                                debitAccountId:
                                    ACCOUNT_IDS.assets_stripe.toString(),
                                code: TransferCodes.admin_credit,
                                pending: true,
                                note: 'Admin credit from Stripe',
                                transactionId: '7',
                                timeMs: expect.any(Number),
                            },
                        ],
                    })
                );
            });

            it('should be able to list the transfers for the contract if the user is the holder of the contract', async () => {
                const result = await controller.listAccountTransfers({
                    userId: xpUserId,
                    accountId: account.account.id,
                });

                expect(result).toEqual(
                    success({
                        accountDetails: {
                            contractId,
                            id: account.account.id.toString(),
                            ledger: LEDGERS.usd,
                            currency: 'usd',
                        },
                        account: new AccountBalance({
                            pendingCredits: 99n,
                            pendingDebits: 0n,
                            credits: 5123n,
                            debits: 500n,
                            displayFactor: 100n,
                            accountId: account.account.id.toString(),
                            currency: 'usd',
                        }),
                        transfers: [
                            {
                                id: '3',
                                amount: 5000n,
                                creditAccountId: account.account.id.toString(),
                                debitAccountId:
                                    ACCOUNT_IDS.assets_stripe.toString(),
                                code: TransferCodes.admin_credit,
                                note: 'Admin credit from Stripe',
                                transactionId: '2',
                                timeMs: expect.any(Number),
                                pending: false,
                            },
                            {
                                id: '4',
                                amount: 123n,
                                creditAccountId: account.account.id.toString(),
                                debitAccountId:
                                    ACCOUNT_IDS.assets_stripe.toString(),
                                code: TransferCodes.admin_credit,
                                note: 'Admin credit from Stripe',
                                transactionId: '2',
                                timeMs: expect.any(Number),
                                pending: false,
                            },
                            {
                                id: '6',
                                amount: 500n,
                                creditAccountId:
                                    ACCOUNT_IDS.assets_stripe.toString(),
                                debitAccountId: account.account.id.toString(),
                                code: TransferCodes.admin_debit,
                                note: 'Admin debit to Stripe',
                                transactionId: '5',
                                timeMs: expect.any(Number),
                                pending: false,
                            },
                            {
                                id: '8',
                                amount: 99n,
                                creditAccountId: account.account.id.toString(),
                                debitAccountId:
                                    ACCOUNT_IDS.assets_stripe.toString(),
                                code: TransferCodes.admin_credit,
                                pending: true,
                                note: 'Admin credit from Stripe',
                                transactionId: '7',
                                timeMs: expect.any(Number),
                            },
                        ],
                    })
                );
            });

            it('should allow super users to list the transfers for any account', async () => {
                const result = await controller.listAccountTransfers({
                    userId: 'some_other_user',
                    userRole: 'superUser',
                    accountId: account.account.id,
                });

                expect(result).toEqual(
                    success({
                        accountDetails: {
                            contractId,
                            id: account.account.id.toString(),
                            ledger: LEDGERS.usd,
                            currency: 'usd',
                        },
                        account: new AccountBalance({
                            pendingCredits: 99n,
                            pendingDebits: 0n,
                            credits: 5123n,
                            debits: 500n,
                            displayFactor: 100n,
                            accountId: account.account.id.toString(),
                            currency: 'usd',
                        }),
                        transfers: [
                            {
                                id: '3',
                                amount: 5000n,
                                creditAccountId: account.account.id.toString(),
                                debitAccountId:
                                    ACCOUNT_IDS.assets_stripe.toString(),
                                code: TransferCodes.admin_credit,
                                note: 'Admin credit from Stripe',
                                transactionId: '2',
                                timeMs: expect.any(Number),
                                pending: false,
                            },
                            {
                                id: '4',
                                amount: 123n,
                                creditAccountId: account.account.id.toString(),
                                debitAccountId:
                                    ACCOUNT_IDS.assets_stripe.toString(),
                                code: TransferCodes.admin_credit,
                                note: 'Admin credit from Stripe',
                                transactionId: '2',
                                timeMs: expect.any(Number),
                                pending: false,
                            },
                            {
                                id: '6',
                                amount: 500n,
                                creditAccountId:
                                    ACCOUNT_IDS.assets_stripe.toString(),
                                debitAccountId: account.account.id.toString(),
                                code: TransferCodes.admin_debit,
                                note: 'Admin debit to Stripe',
                                transactionId: '5',
                                timeMs: expect.any(Number),
                                pending: false,
                            },
                            {
                                id: '8',
                                amount: 99n,
                                creditAccountId: account.account.id.toString(),
                                debitAccountId:
                                    ACCOUNT_IDS.assets_stripe.toString(),
                                code: TransferCodes.admin_credit,
                                pending: true,
                                note: 'Admin credit from Stripe',
                                transactionId: '7',
                                timeMs: expect.any(Number),
                            },
                        ],
                    })
                );
            });

            it('should return not_authorized if the user doesnt own the account', async () => {
                const result = await controller.listAccountTransfers({
                    userId: 'other_user',
                    accountId: account.account.id,
                });

                expect(result).toEqual(
                    failure({
                        errorCode: 'not_authorized',
                        errorMessage:
                            'You are not authorized to perform this action.',
                        reason: {
                            action: 'read',
                            recordName: 'testRecord',
                            resourceId: 'item1',
                            resourceKind: 'contract',
                            subjectId: 'other_user',
                            subjectType: 'user',
                            type: 'missing_permission',
                        },
                    })
                );
            });
        });
    });

    describe('listTransfers()', () => {
        let user: AuthUser;

        beforeEach(async () => {
            user = await store.findUserByAddress('test@example.com', 'email');
            expect(user.stripeCustomerId).toBeFalsy();
        });

        describe('filters', () => {
            let account: AccountWithDetails;

            beforeEach(async () => {
                account = unwrap(
                    await financialController.getOrCreateFinancialAccount({
                        userId,
                        ledger: LEDGERS.usd,
                    })
                );

                unwrap(
                    await financialController.internalTransaction({
                        transfers: [
                            {
                                amount: 100,
                                debitAccountId: ACCOUNT_IDS.assets_stripe,
                                creditAccountId: account.account.id,
                                code: TransferCodes.admin_credit,
                                currency: CurrencyCodes.usd,
                            },
                        ],
                    })
                );

                unwrap(
                    await financialController.internalTransaction({
                        transfers: [
                            {
                                amount: 200,
                                debitAccountId: ACCOUNT_IDS.assets_stripe,
                                creditAccountId: account.account.id,
                                code: TransferCodes.admin_credit,
                                currency: CurrencyCodes.usd,
                            },
                        ],
                    })
                );

                unwrap(
                    await financialController.internalTransaction({
                        transfers: [
                            {
                                amount: 300,
                                debitAccountId: ACCOUNT_IDS.assets_stripe,
                                creditAccountId: account.account.id,
                                code: TransferCodes.admin_credit,
                                currency: CurrencyCodes.usd,
                            },
                        ],
                    })
                );
            });

            it('should list transfers and apply minTimeMs/maxTimeMs and limit filters', async () => {
                const allResult = await controller.listTransfers({
                    userId,
                    accountId: account.account.id,
                    minTimeMs: 0,
                });

                expect(allResult.success).toBe(true);
                if (!allResult.success) {
                    return;
                }

                const allTransfers = allResult.value.transfers;

                expect(allTransfers.length).toBeGreaterThanOrEqual(3);
                expect(
                    allTransfers.every((transfer: ListedTransfer) => {
                        return transfer.balance !== null;
                    })
                ).toBe(true);

                const middleIndex = Math.floor(allTransfers.length / 2);
                const middleTimeMs = allTransfers[middleIndex].timeMs;

                const minFilteredResult = await controller.listTransfers({
                    userId,
                    accountId: account.account.id,
                    minTimeMs: middleTimeMs,
                });

                expect(minFilteredResult.success).toBe(true);
                if (!minFilteredResult.success) {
                    return;
                }

                const minFilteredTransfers = minFilteredResult.value.transfers;

                expect(
                    minFilteredTransfers.every(
                        (transfer: ListedTransfer) =>
                            transfer.timeMs >= middleTimeMs
                    )
                ).toBe(true);

                const maxFilteredResult = await controller.listTransfers({
                    userId,
                    accountId: account.account.id,
                    minTimeMs: 0,
                    maxTimeMs: middleTimeMs,
                });

                expect(maxFilteredResult.success).toBe(true);
                if (!maxFilteredResult.success) {
                    return;
                }

                const maxFilteredTransfers = maxFilteredResult.value.transfers;

                expect(
                    maxFilteredTransfers.every(
                        (transfer: ListedTransfer) =>
                            transfer.timeMs <= middleTimeMs
                    )
                ).toBe(true);

                const limitedResult = await controller.listTransfers({
                    userId,
                    accountId: account.account.id,
                    minTimeMs: 0,
                    limit: 1,
                });

                expect(limitedResult.success).toBe(true);
                if (!limitedResult.success) {
                    return;
                }

                expect(limitedResult.value.transfers).toHaveLength(1);
            });
        });

        describe('authorization', () => {
            it('should allow users to access their own user account transfers', async () => {
                const account = unwrap(
                    await financialController.getOrCreateFinancialAccount({
                        userId,
                        ledger: LEDGERS.usd,
                    })
                );

                const result = await controller.listTransfers({
                    userId,
                    accountId: account.account.id,
                    minTimeMs: 0,
                });

                expect(result.success).toBe(true);
            });

            it('should allow super users to access any user account transfers', async () => {
                const account = unwrap(
                    await financialController.getOrCreateFinancialAccount({
                        userId,
                        ledger: LEDGERS.usd,
                    })
                );

                const result = await controller.listTransfers({
                    userId: 'other_user',
                    userRole: 'superUser',
                    accountId: account.account.id,
                    minTimeMs: 0,
                });

                expect(result.success).toBe(true);
            });

            it('should reject users that do not own a user account', async () => {
                const account = unwrap(
                    await financialController.getOrCreateFinancialAccount({
                        userId,
                        ledger: LEDGERS.usd,
                    })
                );

                const result = await controller.listTransfers({
                    userId: 'other_user',
                    accountId: account.account.id,
                    minTimeMs: 0,
                });

                expect(result).toEqual(
                    failure({
                        errorCode: 'not_authorized',
                        errorMessage:
                            'You are not authorized to perform this action.',
                    })
                );
            });

            it('should allow studio admins to access studio account transfers', async () => {
                const studioId = 'studioId';
                await store.createStudioForUser(
                    {
                        id: studioId,
                        displayName: 'Test Studio',
                    },
                    userId
                );

                const account = unwrap(
                    await financialController.getOrCreateFinancialAccount({
                        studioId,
                        ledger: LEDGERS.usd,
                    })
                );

                const result = await controller.listTransfers({
                    userId,
                    accountId: account.account.id,
                    minTimeMs: 0,
                });

                expect(result.success).toBe(true);
            });

            it('should reject studio members that are not admins', async () => {
                const studioId = 'studioId';
                const otherUserId = 'other_user';
                await store.createStudioForUser(
                    {
                        id: studioId,
                        displayName: 'Test Studio',
                    },
                    userId
                );

                await store.saveUser({
                    id: otherUserId,
                    allSessionRevokeTimeMs: null,
                    currentLoginRequestId: null,
                    email: 'other_user@example.com',
                    phoneNumber: null,
                });

                await store.addStudioAssignment({
                    userId: otherUserId,
                    studioId,
                    role: 'member',
                    isPrimaryContact: false,
                });

                const account = unwrap(
                    await financialController.getOrCreateFinancialAccount({
                        studioId,
                        ledger: LEDGERS.usd,
                    })
                );

                const result = await controller.listTransfers({
                    userId: otherUserId,
                    accountId: account.account.id,
                    minTimeMs: 0,
                });

                expect(result).toEqual(
                    failure({
                        errorCode: 'not_authorized',
                        errorMessage:
                            'You are not authorized to perform this action.',
                    })
                );
            });

            it('should allow contract issuing users to access contract account transfers', async () => {
                const contractId = 'contractId';
                const recordName = 'testRecord';
                const xpUserId = 'xpUserId';
                nowMock.mockReturnValue(101);

                await store.addRecord({
                    name: recordName,
                    ownerId: userId,
                    studioId: null,
                    secretHashes: [],
                    secretSalt: '',
                });

                const user = await store.findUser(userId);
                await store.saveUser({
                    ...user,
                    subscriptionId: 'sub1',
                    subscriptionStatus: 'active',
                });

                await store.saveUser({
                    id: xpUserId,
                    email: 'xpUser@example.com',
                    phoneNumber: null,
                    allSessionRevokeTimeMs: null,
                    currentLoginRequestId: null,
                    stripeAccountId: 'accountId',
                    stripeAccountStatus: 'active',
                    stripeAccountRequirementsStatus: 'complete',
                });

                await contractStore.putItem(recordName, {
                    id: contractId,
                    address: 'item1',
                    initialValue: 100,
                    holdingUserId: xpUserId,
                    issuingUserId: userId,
                    issuedAtMs: 100,
                    rate: 1,
                    status: 'open',
                    markers: [PRIVATE_MARKER],
                });

                const account = unwrap(
                    await financialController.getOrCreateFinancialAccount({
                        contractId,
                        ledger: LEDGERS.usd,
                    })
                );

                const result = await controller.listTransfers({
                    userId,
                    accountId: account.account.id,
                    minTimeMs: 0,
                });

                expect(result.success).toBe(true);
            });

            it('should allow contract holding users to access contract account transfers', async () => {
                const contractId = 'contractId';
                const recordName = 'testRecord';
                const xpUserId = 'xpUserId';
                nowMock.mockReturnValue(101);

                await store.addRecord({
                    name: recordName,
                    ownerId: userId,
                    studioId: null,
                    secretHashes: [],
                    secretSalt: '',
                });

                const user = await store.findUser(userId);
                await store.saveUser({
                    ...user,
                    subscriptionId: 'sub1',
                    subscriptionStatus: 'active',
                });

                await store.saveUser({
                    id: xpUserId,
                    email: 'xpUser@example.com',
                    phoneNumber: null,
                    allSessionRevokeTimeMs: null,
                    currentLoginRequestId: null,
                    stripeAccountId: 'accountId',
                    stripeAccountStatus: 'active',
                    stripeAccountRequirementsStatus: 'complete',
                });

                await contractStore.putItem(recordName, {
                    id: contractId,
                    address: 'item1',
                    initialValue: 100,
                    holdingUserId: xpUserId,
                    issuingUserId: userId,
                    issuedAtMs: 100,
                    rate: 1,
                    status: 'open',
                    markers: [PRIVATE_MARKER],
                });

                const account = unwrap(
                    await financialController.getOrCreateFinancialAccount({
                        contractId,
                        ledger: LEDGERS.usd,
                    })
                );

                const result = await controller.listTransfers({
                    userId: xpUserId,
                    accountId: account.account.id,
                    minTimeMs: 0,
                });

                expect(result.success).toBe(true);
            });

            it('should reject users without contract access and allow super users', async () => {
                const contractId = 'contractId';
                const recordName = 'testRecord';
                const xpUserId = 'xpUserId';
                nowMock.mockReturnValue(101);

                await store.addRecord({
                    name: recordName,
                    ownerId: userId,
                    studioId: null,
                    secretHashes: [],
                    secretSalt: '',
                });

                const user = await store.findUser(userId);
                await store.saveUser({
                    ...user,
                    subscriptionId: 'sub1',
                    subscriptionStatus: 'active',
                });

                await store.saveUser({
                    id: xpUserId,
                    email: 'xpUser@example.com',
                    phoneNumber: null,
                    allSessionRevokeTimeMs: null,
                    currentLoginRequestId: null,
                    stripeAccountId: 'accountId',
                    stripeAccountStatus: 'active',
                    stripeAccountRequirementsStatus: 'complete',
                });

                await contractStore.putItem(recordName, {
                    id: contractId,
                    address: 'item1',
                    initialValue: 100,
                    holdingUserId: xpUserId,
                    issuingUserId: userId,
                    issuedAtMs: 100,
                    rate: 1,
                    status: 'open',
                    markers: [PRIVATE_MARKER],
                });

                const account = unwrap(
                    await financialController.getOrCreateFinancialAccount({
                        contractId,
                        ledger: LEDGERS.usd,
                    })
                );

                const unauthorized = await controller.listTransfers({
                    userId: 'other_user',
                    accountId: account.account.id,
                    minTimeMs: 0,
                });

                expect(unauthorized).toEqual(
                    failure({
                        errorCode: 'not_authorized',
                        errorMessage:
                            'You are not authorized to perform this action.',
                        reason: {
                            action: 'read',
                            recordName: 'testRecord',
                            resourceId: 'item1',
                            resourceKind: 'contract',
                            subjectId: 'other_user',
                            subjectType: 'user',
                            type: 'missing_permission',
                        },
                    })
                );

                const superUser = await controller.listTransfers({
                    userId: 'other_user',
                    userRole: 'superUser',
                    accountId: account.account.id,
                    minTimeMs: 0,
                });

                expect(superUser.success).toBe(true);
            });
        });
    });

    describe('getAccountDescription()', () => {
        it('should return the built-in name for a built-in account', async () => {
            await expect(
                controller.getAccountDescription(ACCOUNT_IDS.assets_stripe)
            ).resolves.toBe('Stripe');
        });

        it('should return the user description for a user financial account', async () => {
            const account = unwrap(
                await financialController.getOrCreateFinancialAccount({
                    userId,
                    ledger: LEDGERS.usd,
                })
            );

            await expect(
                controller.getAccountDescription(account.account.id)
            ).resolves.toBe(`User (${userId})`);
        });

        it('should return the studio description for a studio financial account', async () => {
            await store.createStudioForUser(
                {
                    id: 'studioId',
                    displayName: 'Test Studio',
                },
                userId
            );

            const account = unwrap(
                await financialController.getOrCreateFinancialAccount({
                    studioId: 'studioId',
                    ledger: LEDGERS.usd,
                })
            );

            await expect(
                controller.getAccountDescription(account.account.id)
            ).resolves.toBe('Studio (studioId)');
        });

        it('should return the contract description for a contract financial account', async () => {
            await store.addRecord({
                name: 'testRecord',
                ownerId: userId,
                studioId: null,
                secretHashes: [],
                secretSalt: '',
            });

            await contractStore.putItem('testRecord', {
                id: 'contractId',
                address: 'item1',
                initialValue: 100,
                holdingUserId: userId,
                issuingUserId: userId,
                issuedAtMs: 100,
                rate: 1,
                status: 'open',
                markers: [PRIVATE_MARKER],
            });

            const account = unwrap(
                await financialController.getOrCreateFinancialAccount({
                    contractId: 'contractId',
                    ledger: LEDGERS.usd,
                })
            );

            await expect(
                controller.getAccountDescription(account.account.id)
            ).resolves.toBe('Contract (contractId)');
        });

        it('should return Account for unknown accounts', async () => {
            await expect(
                controller.getAccountDescription(999999n)
            ).resolves.toBe('Account');
        });
    });

    describe('updateSubscription()', () => {
        describe('user', () => {
            let user: AuthUser;

            beforeEach(async () => {
                user = await store.findUserByAddress(
                    'test@example.com',
                    'email'
                );
                expect(user.stripeCustomerId).toBeFalsy();

                nowMock.mockReturnValue(101);
            });

            it('should return a not_authorized result if the user is not a super user', async () => {
                const result = await controller.updateSubscription({
                    currentUserId: user.id,
                    currentUserRole: user.role,
                    userId: user.id,
                    subscriptionId: 'sub_1',
                    subscriptionStatus: 'active',
                    subscriptionPeriodStartMs: 100,
                    subscriptionPeriodEndMs: 200,
                });

                expect(result).toEqual({
                    success: false,
                    errorCode: 'not_authorized',
                    errorMessage:
                        'You are not authorized to perform this action.',
                });

                expect(await store.findUser(user.id)).toEqual({
                    ...user,
                });
            });

            it('should be able to update the subscription of a user', async () => {
                const result = await controller.updateSubscription({
                    currentUserId: 'super_user_id',
                    currentUserRole: 'superUser',
                    userId: user.id,
                    subscriptionId: 'sub_1',
                    subscriptionStatus: 'active',
                    subscriptionPeriodStartMs: 100,
                    subscriptionPeriodEndMs: 200,
                });

                expect(result).toEqual({
                    success: true,
                });

                expect(await store.findUser(user.id)).toEqual({
                    ...user,
                    subscriptionId: 'sub_1',
                    subscriptionStatus: 'active',
                    subscriptionPeriodStartMs: 100,
                    subscriptionPeriodEndMs: 200,
                    subscriptionInfoId: null,
                });
            });

            it('should be able to save a subscription with no start or end dates', async () => {
                const result = await controller.updateSubscription({
                    currentUserId: 'super_user_id',
                    currentUserRole: 'superUser',
                    userId: user.id,
                    subscriptionId: 'sub_1',
                    subscriptionStatus: 'active',
                    subscriptionPeriodStartMs: null,
                    subscriptionPeriodEndMs: null,
                });

                expect(result).toEqual({
                    success: true,
                });

                expect(await store.findUser(user.id)).toEqual({
                    ...user,
                    subscriptionId: 'sub_1',
                    subscriptionStatus: 'active',
                    subscriptionPeriodStartMs: null,
                    subscriptionPeriodEndMs: null,
                    subscriptionInfoId: null,
                });
            });

            it('should be able to set a subscription to inactive', async () => {
                const result = await controller.updateSubscription({
                    currentUserId: 'super_user_id',
                    currentUserRole: 'superUser',
                    userId: user.id,
                    subscriptionId: 'sub_1',
                    subscriptionStatus: 'ended',
                    subscriptionPeriodStartMs: 100,
                    subscriptionPeriodEndMs: 200,
                });

                expect(result).toEqual({
                    success: true,
                });

                expect(await store.findUser(user.id)).toEqual({
                    ...user,
                    subscriptionId: 'sub_1',
                    subscriptionStatus: 'ended',
                    subscriptionPeriodStartMs: 100,
                    subscriptionPeriodEndMs: 200,
                    subscriptionInfoId: null,
                });
            });

            it('should be able to remove a subscription', async () => {
                const result = await controller.updateSubscription({
                    currentUserId: 'super_user_id',
                    currentUserRole: 'superUser',
                    userId: user.id,
                    subscriptionId: null,
                    subscriptionStatus: 'active',
                    subscriptionPeriodStartMs: null,
                    subscriptionPeriodEndMs: null,
                });

                expect(result).toEqual({
                    success: true,
                });

                expect(await store.findUser(user.id)).toEqual({
                    ...user,
                    subscriptionId: null,
                    subscriptionStatus: null,
                    subscriptionPeriodStartMs: null,
                    subscriptionPeriodEndMs: null,
                    subscriptionInfoId: null,
                });
            });

            it('should not update the stripe customer ID', async () => {
                await store.saveUser({
                    ...user,
                    stripeCustomerId: 'stripe_customer',
                });

                const result = await controller.updateSubscription({
                    currentUserId: 'super_user_id',
                    currentUserRole: 'superUser',
                    userId: user.id,
                    subscriptionId: 'sub_1',
                    subscriptionStatus: 'active',
                    subscriptionPeriodStartMs: null,
                    subscriptionPeriodEndMs: null,
                });

                expect(result).toEqual({
                    success: true,
                });

                expect(await store.findUser(user.id)).toEqual({
                    ...user,
                    stripeCustomerId: 'stripe_customer',
                    subscriptionId: 'sub_1',
                    subscriptionStatus: 'active',
                    subscriptionPeriodStartMs: null,
                    subscriptionPeriodEndMs: null,
                    subscriptionInfoId: null,
                });
            });

            it('should reject if the user already has an active stripe subscription', async () => {
                await store.saveUser({
                    ...user,
                    stripeCustomerId: 'stripe_customer',
                    subscriptionId: 'sub_2',
                    subscriptionStatus: 'active',
                    subscriptionPeriodStartMs: 100,
                    subscriptionPeriodEndMs: 200,
                    subscriptionInfoId: 'sub_info_1',
                });

                const result = await controller.updateSubscription({
                    currentUserId: 'super_user_id',
                    currentUserRole: 'superUser',
                    userId: user.id,
                    subscriptionId: 'sub_1',
                    subscriptionStatus: 'active',
                    subscriptionPeriodStartMs: null,
                    subscriptionPeriodEndMs: null,
                });

                expect(result).toEqual({
                    success: false,
                    errorCode: 'invalid_request',
                    errorMessage:
                        'The user already has an active stripe subscription. Currently, this operation only supports updating the subscription of a user who does not have an active stripe subscription.',
                });

                expect(await store.findUser(user.id)).toEqual({
                    ...user,
                    stripeCustomerId: 'stripe_customer',
                    subscriptionId: 'sub_2',
                    subscriptionStatus: 'active',
                    subscriptionPeriodStartMs: 100,
                    subscriptionPeriodEndMs: 200,
                    subscriptionInfoId: 'sub_info_1',
                });
            });

            it('should work if the user has an inactive stripe subscription', async () => {
                await store.saveUser({
                    ...user,
                    stripeCustomerId: 'stripe_customer',
                    subscriptionId: 'sub_2',
                    subscriptionStatus: 'cancelled',
                    subscriptionPeriodStartMs: 100,
                    subscriptionPeriodEndMs: 200,
                    subscriptionInfoId: 'sub_info_1',
                });

                const result = await controller.updateSubscription({
                    currentUserId: 'super_user_id',
                    currentUserRole: 'superUser',
                    userId: user.id,
                    subscriptionId: 'sub_1',
                    subscriptionStatus: 'active',
                    subscriptionPeriodStartMs: null,
                    subscriptionPeriodEndMs: null,
                });

                expect(result).toEqual({
                    success: true,
                });

                expect(await store.findUser(user.id)).toEqual({
                    ...user,
                    subscriptionId: 'sub_1',
                    subscriptionStatus: 'active',
                    subscriptionPeriodStartMs: null,
                    subscriptionPeriodEndMs: null,
                    subscriptionInfoId: null,
                    stripeCustomerId: 'stripe_customer',
                });
            });
        });

        describe('studio', () => {
            let studio: Studio;

            beforeEach(async () => {
                studio = {
                    id: 'studio_id',
                    displayName: 'Studio Name',
                };
                await store.addStudio(studio);
                nowMock.mockReturnValue(101);
            });

            it('should return a not_authorized result if the user is not a super user', async () => {
                const result = await controller.updateSubscription({
                    currentUserId: 'userId',
                    currentUserRole: 'none',
                    studioId: studio.id,
                    subscriptionId: 'sub_1',
                    subscriptionStatus: 'active',
                    subscriptionPeriodStartMs: 100,
                    subscriptionPeriodEndMs: 200,
                });

                expect(result).toEqual({
                    success: false,
                    errorCode: 'not_authorized',
                    errorMessage:
                        'You are not authorized to perform this action.',
                });

                expect(await store.getStudioById(studio.id)).toEqual({
                    ...studio,
                });
            });

            it('should be able to update the subscription of a user', async () => {
                const result = await controller.updateSubscription({
                    currentUserId: 'super_user_id',
                    currentUserRole: 'superUser',
                    studioId: studio.id,
                    subscriptionId: 'sub_1',
                    subscriptionStatus: 'active',
                    subscriptionPeriodStartMs: 100,
                    subscriptionPeriodEndMs: 200,
                });

                expect(result).toEqual({
                    success: true,
                });

                expect(await store.getStudioById(studio.id)).toEqual({
                    ...studio,
                    subscriptionId: 'sub_1',
                    subscriptionStatus: 'active',
                    subscriptionPeriodStartMs: 100,
                    subscriptionPeriodEndMs: 200,
                    subscriptionInfoId: null,
                });
            });

            it('should be able to save a subscription with no start or end dates', async () => {
                const result = await controller.updateSubscription({
                    currentUserId: 'super_user_id',
                    currentUserRole: 'superUser',
                    studioId: studio.id,
                    subscriptionId: 'sub_1',
                    subscriptionStatus: 'active',
                    subscriptionPeriodStartMs: null,
                    subscriptionPeriodEndMs: null,
                });

                expect(result).toEqual({
                    success: true,
                });

                expect(await store.getStudioById(studio.id)).toEqual({
                    ...studio,
                    subscriptionId: 'sub_1',
                    subscriptionStatus: 'active',
                    subscriptionPeriodStartMs: null,
                    subscriptionPeriodEndMs: null,
                    subscriptionInfoId: null,
                });
            });

            it('should be able to set a subscription to inactive', async () => {
                const result = await controller.updateSubscription({
                    currentUserId: 'super_user_id',
                    currentUserRole: 'superUser',
                    studioId: studio.id,
                    subscriptionId: 'sub_1',
                    subscriptionStatus: 'ended',
                    subscriptionPeriodStartMs: 100,
                    subscriptionPeriodEndMs: 200,
                });

                expect(result).toEqual({
                    success: true,
                });

                expect(await store.getStudioById(studio.id)).toEqual({
                    ...studio,
                    subscriptionId: 'sub_1',
                    subscriptionStatus: 'ended',
                    subscriptionPeriodStartMs: 100,
                    subscriptionPeriodEndMs: 200,
                    subscriptionInfoId: null,
                });
            });

            it('should be able to remove a subscription', async () => {
                const result = await controller.updateSubscription({
                    currentUserId: 'super_user_id',
                    currentUserRole: 'superUser',
                    studioId: studio.id,
                    subscriptionId: null,
                    subscriptionStatus: 'active',
                    subscriptionPeriodStartMs: null,
                    subscriptionPeriodEndMs: null,
                });

                expect(result).toEqual({
                    success: true,
                });

                expect(await store.getStudioById(studio.id)).toEqual({
                    ...studio,
                    subscriptionId: null,
                    subscriptionStatus: null,
                    subscriptionPeriodStartMs: null,
                    subscriptionPeriodEndMs: null,
                    subscriptionInfoId: null,
                });
            });

            it('should not update the stripe customer ID', async () => {
                await store.updateStudio({
                    ...studio,
                    stripeCustomerId: 'stripe_customer',
                });

                const result = await controller.updateSubscription({
                    currentUserId: 'super_user_id',
                    currentUserRole: 'superUser',
                    studioId: studio.id,
                    subscriptionId: 'sub_1',
                    subscriptionStatus: 'active',
                    subscriptionPeriodStartMs: null,
                    subscriptionPeriodEndMs: null,
                });

                expect(result).toEqual({
                    success: true,
                });

                expect(await store.getStudioById(studio.id)).toEqual({
                    ...studio,
                    stripeCustomerId: 'stripe_customer',
                    subscriptionId: 'sub_1',
                    subscriptionStatus: 'active',
                    subscriptionPeriodStartMs: null,
                    subscriptionPeriodEndMs: null,
                    subscriptionInfoId: null,
                });
            });

            it('should reject if the user already has an active stripe subscription', async () => {
                await store.updateStudio({
                    ...studio,
                    stripeCustomerId: 'stripe_customer',
                    subscriptionId: 'sub_2',
                    subscriptionStatus: 'active',
                    subscriptionPeriodStartMs: 100,
                    subscriptionPeriodEndMs: 200,
                    subscriptionInfoId: 'sub_info_1',
                });

                const result = await controller.updateSubscription({
                    currentUserId: 'super_user_id',
                    currentUserRole: 'superUser',
                    studioId: studio.id,
                    subscriptionId: 'sub_1',
                    subscriptionStatus: 'active',
                    subscriptionPeriodStartMs: null,
                    subscriptionPeriodEndMs: null,
                });

                expect(result).toEqual({
                    success: false,
                    errorCode: 'invalid_request',
                    errorMessage:
                        'The studio already has an active stripe subscription. Currently, this operation only supports updating the subscription of a studio which does not have an active stripe subscription.',
                });

                expect(await store.getStudioById(studio.id)).toEqual({
                    ...studio,
                    stripeCustomerId: 'stripe_customer',
                    subscriptionId: 'sub_2',
                    subscriptionStatus: 'active',
                    subscriptionPeriodStartMs: 100,
                    subscriptionPeriodEndMs: 200,
                    subscriptionInfoId: 'sub_info_1',
                });
            });

            it('should work if the user has an inactive stripe subscription', async () => {
                await store.updateStudio({
                    ...studio,
                    stripeCustomerId: 'stripe_customer',
                    subscriptionId: 'sub_2',
                    subscriptionStatus: 'cancelled',
                    subscriptionPeriodStartMs: 100,
                    subscriptionPeriodEndMs: 200,
                    subscriptionInfoId: 'sub_info_1',
                });

                const result = await controller.updateSubscription({
                    currentUserId: 'super_user_id',
                    currentUserRole: 'superUser',
                    studioId: studio.id,
                    subscriptionId: 'sub_1',
                    subscriptionStatus: 'active',
                    subscriptionPeriodStartMs: null,
                    subscriptionPeriodEndMs: null,
                });

                expect(result).toEqual({
                    success: true,
                });

                expect(await store.getStudioById(studio.id)).toEqual({
                    ...studio,
                    subscriptionId: 'sub_1',
                    subscriptionStatus: 'active',
                    subscriptionPeriodStartMs: null,
                    subscriptionPeriodEndMs: null,
                    subscriptionInfoId: null,
                    stripeCustomerId: 'stripe_customer',
                });
            });
        });
    });

    describe('createManageSubscriptionLink()', () => {
        describe('user', () => {
            let user: AuthUser;

            beforeEach(async () => {
                user = await store.findUserByAddress(
                    'test@example.com',
                    'email'
                );
                expect(user.stripeCustomerId).toBeFalsy();
            });

            it('should not allow service accounts to purchase subscriptions', async () => {
                await store.saveUser({
                    ...user,
                    isServiceAccount: true,
                    serviceAccountServiceId: 'service1',
                });

                const result = await controller.createManageSubscriptionLink({
                    sessionKey,
                    userId,
                    subscriptionId: 'sub_1',
                });

                expect(result).toEqual({
                    success: false,
                    errorCode: 'not_authorized',
                    errorMessage: expect.any(String),
                });
                expect(stripeMock.createCustomer).not.toHaveBeenCalled();
                expect(stripeMock.createCheckoutSession).not.toHaveBeenCalled();
            });

            it('should return a create subscription URL if the user has no stripe customer', async () => {
                stripeMock.createCustomer.mockResolvedValueOnce({
                    id: 'stripe_customer',
                });
                stripeMock.createPortalSession.mockRejectedValueOnce(
                    new Error('Should not be hit')
                );
                stripeMock.createCheckoutSession.mockResolvedValueOnce({
                    url: 'checkout_url',
                    id: 'session_id',
                    status: 'open',
                    payment_status: 'unpaid',
                });

                await store.saveUser({
                    ...user,
                    name: 'test name',
                });

                const result = await controller.createManageSubscriptionLink({
                    sessionKey,
                    userId,
                    subscriptionId: 'sub_1',
                });

                expect(result).toEqual({
                    success: true,
                    url: 'checkout_url',
                });
                expect(stripeMock.createCustomer).toHaveBeenCalledTimes(1);
                expect(stripeMock.createCustomer).toHaveBeenCalledWith({
                    name: 'test name',
                    email: 'test@example.com',
                    phone: null,
                    metadata: {
                        role: 'user',
                        userId: userId,
                    },
                });
                expect(stripeMock.createCheckoutSession).toHaveBeenCalledTimes(
                    1
                );
                expect(stripeMock.createCheckoutSession).toHaveBeenCalledWith({
                    mode: 'subscription',
                    customer: 'stripe_customer',
                    success_url: 'http://success_url/',
                    cancel_url: 'http://cancel_url/',
                    line_items: [
                        {
                            price: 'price_99',
                            quantity: 1,
                        },
                    ],
                    metadata: {
                        userId,
                        subjectId: userId,
                    },
                });
            });

            describe('checkout scenarios', () => {
                beforeEach(async () => {
                    stripeMock.getProductAndPriceInfo.mockImplementation(
                        async (id) => {
                            if (id === 'product_99_id') {
                                return {
                                    id,
                                    name: 'Product 99',
                                    description: 'A product named 99.',
                                    default_price: {
                                        id: 'price_99',
                                        currency: 'usd',
                                        recurring: {
                                            interval: 'month',
                                            interval_count: 1,
                                        },
                                        unit_amount: 100,
                                    },
                                };
                            } else if (id === 'product_100_id') {
                                return {
                                    id,
                                    name: 'Product 100',
                                    description: 'A product named 100.',
                                    default_price: {
                                        id: 'price_100',
                                        currency: 'usd',
                                        recurring: {
                                            interval: 'month',
                                            interval_count: 1,
                                        },
                                        unit_amount: 1000,
                                    },
                                };
                            }
                            return null;
                        }
                    );

                    store.subscriptionConfiguration = {
                        subscriptions: [
                            {
                                id: 'sub_1',
                                product: 'product_99_id',
                                eligibleProducts: [
                                    'product_99_id',
                                    'product_1_id',
                                    'product_2_id',
                                    'product_3_id',
                                ],
                                featureList: [
                                    'Feature 1',
                                    'Feature 2',
                                    'Feature 3',
                                ],
                                creditExpiration: 'never-expire',
                            },
                            {
                                id: 'sub_2',
                                product: 'product_100_id',
                                eligibleProducts: ['product_100_id'],
                                featureList: [
                                    'Feature 1',
                                    'Feature 2',
                                    'Feature 3',
                                ],
                                creditExpiration: 'never-expire',
                            },
                        ],
                        webhookSecret: 'webhook_secret',
                        cancelUrl: 'http://cancel_url/',
                        returnUrl: 'http://return_url/',
                        successUrl: 'http://success_url/',

                        tiers: {},
                        defaultFeatures: {
                            user: allowAllFeatures(),
                            studio: allowAllFeatures(),
                        },
                    };

                    stripeMock.createCustomer.mockResolvedValueOnce({
                        id: 'stripe_customer',
                    });
                    stripeMock.createPortalSession.mockRejectedValueOnce(
                        new Error('Should not be hit')
                    );
                    stripeMock.createCheckoutSession.mockResolvedValueOnce({
                        url: 'checkout_url',
                        id: 'session_id',
                        status: 'open',
                        payment_status: 'unpaid',
                    });

                    await store.saveUser({
                        ...user,
                        name: 'test name',
                    });
                });

                it('should return a create subscription URL for the given subscription ID', async () => {
                    const result =
                        await controller.createManageSubscriptionLink({
                            sessionKey,
                            userId,
                            subscriptionId: 'sub_2',
                        });

                    expect(result).toEqual({
                        success: true,
                        url: 'checkout_url',
                    });
                    expect(stripeMock.createCustomer).toHaveBeenCalledTimes(1);
                    expect(stripeMock.createCustomer).toHaveBeenCalledWith({
                        name: 'test name',
                        email: 'test@example.com',
                        phone: null,
                        metadata: {
                            role: 'user',
                            userId,
                        },
                    });
                    expect(
                        stripeMock.createCheckoutSession
                    ).toHaveBeenCalledTimes(1);
                    expect(
                        stripeMock.createCheckoutSession
                    ).toHaveBeenCalledWith({
                        mode: 'subscription',
                        customer: 'stripe_customer',
                        success_url: 'http://success_url/',
                        cancel_url: 'http://cancel_url/',
                        line_items: [
                            {
                                price: 'price_100',
                                quantity: 1,
                            },
                        ],
                        metadata: {
                            userId,
                            subjectId: userId,
                        },
                    });
                });

                it('should return a unacceptable_request if given a subscription that does not have a product', async () => {
                    store.subscriptionConfiguration.subscriptions[1].product =
                        null;
                    const result =
                        await controller.createManageSubscriptionLink({
                            sessionKey,
                            userId,
                            subscriptionId: 'sub_2',
                        });

                    expect(result).toEqual({
                        success: false,
                        errorCode: 'unacceptable_request',
                        errorMessage:
                            'The given subscription is not purchasable.',
                    });
                    expect(stripeMock.createCustomer).toHaveBeenCalledTimes(1);
                    expect(stripeMock.createCustomer).toHaveBeenCalledWith({
                        name: 'test name',
                        email: 'test@example.com',
                        phone: null,
                        metadata: {
                            role: 'user',
                            userId,
                        },
                    });
                    expect(
                        stripeMock.createCheckoutSession
                    ).not.toHaveBeenCalled();
                });

                it('should return a unacceptable_request if given a subscription that is not purchasable', async () => {
                    store.subscriptionConfiguration.subscriptions[1].purchasable =
                        false;
                    const result =
                        await controller.createManageSubscriptionLink({
                            sessionKey,
                            userId,
                            subscriptionId: 'sub_2',
                        });

                    expect(result).toEqual({
                        success: false,
                        errorCode: 'unacceptable_request',
                        errorMessage:
                            'The given subscription is not purchasable.',
                    });
                    expect(stripeMock.createCustomer).toHaveBeenCalledTimes(1);
                    expect(stripeMock.createCustomer).toHaveBeenCalledWith({
                        name: 'test name',
                        email: 'test@example.com',
                        phone: null,
                        metadata: {
                            role: 'user',
                            userId,
                        },
                    });
                    expect(
                        stripeMock.createCheckoutSession
                    ).not.toHaveBeenCalled();
                });

                it('should return a price_does_not_match if the expected price does not match the subscription', async () => {
                    const result =
                        await controller.createManageSubscriptionLink({
                            sessionKey,
                            userId,
                            expectedPrice: {
                                currency: 'usd',
                                cost: 9,
                                interval: 'month',
                                intervalLength: 1,
                            },
                            subscriptionId: 'sub_1',
                        });

                    expect(result).toEqual({
                        success: false,
                        errorCode: 'price_does_not_match',
                        errorMessage: expect.any(String),
                    });
                });
            });

            it('should return a portal session URL if the user has a subscription to one of the listed products', async () => {
                stripeMock.listActiveSubscriptionsForCustomer.mockResolvedValueOnce(
                    {
                        subscriptions: [
                            {
                                id: 'subscription_id',
                                status: 'active',
                                start_date: 123,
                                ended_at: null,
                                cancel_at: null,
                                canceled_at: null,
                                current_period_start: 123,
                                current_period_end: 456,
                                items: [
                                    {
                                        id: 'item_id',
                                        price: {
                                            id: 'price_id',
                                            interval: 'month',
                                            interval_count: 1,
                                            currency: 'usd',
                                            unit_amount: 100,
                                            product: {
                                                id: 'product_2_id',
                                                name: 'Product Name',
                                            },
                                        },
                                    },
                                ],
                            },
                        ],
                    }
                );
                stripeMock.createPortalSession.mockResolvedValueOnce({
                    url: 'portal_url',
                });
                stripeMock.createCheckoutSession.mockRejectedValueOnce(
                    new Error('Should not be hit')
                );

                await store.saveUser({
                    ...user,
                    name: 'test name',
                    stripeCustomerId: 'stripe_customer',
                });

                const result = await controller.createManageSubscriptionLink({
                    sessionKey,
                    userId,
                });

                expect(result).toEqual({
                    success: true,
                    url: 'portal_url',
                });
                expect(stripeMock.createCustomer).not.toHaveBeenCalled();
                expect(
                    stripeMock.listActiveSubscriptionsForCustomer
                ).toHaveBeenCalledTimes(1);
                expect(
                    stripeMock.listActiveSubscriptionsForCustomer
                ).toHaveBeenCalledWith('stripe_customer');
                expect(stripeMock.createPortalSession).toHaveBeenCalledTimes(1);
                expect(stripeMock.createPortalSession).toHaveBeenCalledWith({
                    customer: 'stripe_customer',
                    return_url: 'http://return_url/',
                });
            });

            it('should return a create subscription URL if the user has a canceled subscription', async () => {
                stripeMock.listActiveSubscriptionsForCustomer.mockResolvedValueOnce(
                    {
                        subscriptions: [
                            {
                                id: 'subscription_id',
                                status: 'canceled',
                                start_date: 123,
                                ended_at: 999,
                                cancel_at: null,
                                canceled_at: 999,
                                current_period_start: 123,
                                current_period_end: 456,
                                items: [
                                    {
                                        id: 'item_id',
                                        price: {
                                            id: 'price_id',
                                            interval: 'month',
                                            interval_count: 1,
                                            currency: 'usd',
                                            unit_amount: 100,
                                            product: {
                                                id: 'product_2_id',
                                                name: 'Product Name',
                                            },
                                        },
                                    },
                                ],
                            },
                        ],
                    }
                );
                stripeMock.createPortalSession.mockRejectedValueOnce(
                    new Error('Should not be hit')
                );
                stripeMock.createCheckoutSession.mockResolvedValueOnce({
                    url: 'checkout_url',
                    id: 'session_id',
                    status: 'open',
                    payment_status: 'unpaid',
                });

                await store.saveUser({
                    ...user,
                    name: 'test name',
                    stripeCustomerId: 'stripe_customer',
                });

                const result = await controller.createManageSubscriptionLink({
                    sessionKey,
                    userId,
                    subscriptionId: 'sub_1',
                });

                expect(result).toEqual({
                    success: true,
                    url: 'checkout_url',
                });
                expect(stripeMock.createCustomer).not.toHaveBeenCalled();
                expect(
                    stripeMock.listActiveSubscriptionsForCustomer
                ).toHaveBeenCalledTimes(1);
                expect(
                    stripeMock.listActiveSubscriptionsForCustomer
                ).toHaveBeenCalledWith('stripe_customer');
                expect(stripeMock.createCheckoutSession).toHaveBeenCalledTimes(
                    1
                );
                expect(stripeMock.createCheckoutSession).toHaveBeenCalledWith({
                    mode: 'subscription',
                    customer: 'stripe_customer',
                    success_url: 'http://success_url/',
                    cancel_url: 'http://cancel_url/',
                    line_items: [
                        {
                            price: 'price_99',
                            quantity: 1,
                        },
                    ],
                    metadata: {
                        userId,
                        subjectId: userId,
                    },
                });
            });

            it('should return a create subscription URL if the user has a incomplete_expired subscription', async () => {
                stripeMock.listActiveSubscriptionsForCustomer.mockResolvedValueOnce(
                    {
                        subscriptions: [
                            {
                                id: 'subscription_id',
                                status: 'incomplete_expired',
                                start_date: 123,
                                ended_at: 999,
                                cancel_at: null,
                                canceled_at: 999,
                                current_period_start: 123,
                                current_period_end: 456,
                                items: [
                                    {
                                        id: 'item_id',
                                        price: {
                                            id: 'price_id',
                                            interval: 'month',
                                            interval_count: 1,
                                            currency: 'usd',
                                            unit_amount: 100,
                                            product: {
                                                id: 'product_2_id',
                                                name: 'Product Name',
                                            },
                                        },
                                    },
                                ],
                            },
                        ],
                    }
                );
                stripeMock.createPortalSession.mockRejectedValueOnce(
                    new Error('Should not be hit')
                );
                stripeMock.createCheckoutSession.mockResolvedValueOnce({
                    url: 'checkout_url',
                    id: 'session_id',
                    status: 'open',
                    payment_status: 'unpaid',
                });

                await store.saveUser({
                    ...user,
                    name: 'test name',
                    stripeCustomerId: 'stripe_customer',
                });

                const result = await controller.createManageSubscriptionLink({
                    sessionKey,
                    userId,
                    subscriptionId: 'sub_1',
                });

                expect(result).toEqual({
                    success: true,
                    url: 'checkout_url',
                });
                expect(stripeMock.createCustomer).not.toHaveBeenCalled();
                expect(
                    stripeMock.listActiveSubscriptionsForCustomer
                ).toHaveBeenCalledTimes(1);
                expect(
                    stripeMock.listActiveSubscriptionsForCustomer
                ).toHaveBeenCalledWith('stripe_customer');
                expect(stripeMock.createCheckoutSession).toHaveBeenCalledTimes(
                    1
                );
                expect(stripeMock.createCheckoutSession).toHaveBeenCalledWith({
                    mode: 'subscription',
                    customer: 'stripe_customer',
                    success_url: 'http://success_url/',
                    cancel_url: 'http://cancel_url/',
                    line_items: [
                        {
                            price: 'price_99',
                            quantity: 1,
                        },
                    ],
                    metadata: {
                        userId,
                        subjectId: userId,
                    },
                });
            });

            it('should return a create subscription URL if the user has a ended subscription', async () => {
                stripeMock.listActiveSubscriptionsForCustomer.mockResolvedValueOnce(
                    {
                        subscriptions: [
                            {
                                id: 'subscription_id',
                                status: 'canceled',
                                start_date: 123,
                                ended_at: 999,
                                cancel_at: null,
                                canceled_at: 999,
                                current_period_start: 123,
                                current_period_end: 456,
                                items: [
                                    {
                                        id: 'item_id',
                                        price: {
                                            id: 'price_id',
                                            interval: 'month',
                                            interval_count: 1,
                                            currency: 'usd',
                                            unit_amount: 100,
                                            product: {
                                                id: 'product_2_id',
                                                name: 'Product Name',
                                            },
                                        },
                                    },
                                ],
                            },
                        ],
                    }
                );
                stripeMock.createPortalSession.mockRejectedValueOnce(
                    new Error('Should not be hit')
                );
                stripeMock.createCheckoutSession.mockResolvedValueOnce({
                    url: 'checkout_url',
                    id: 'session_id',
                    status: 'open',
                    payment_status: 'unpaid',
                });

                await store.saveUser({
                    ...user,
                    name: 'test name',
                    stripeCustomerId: 'stripe_customer',
                });

                const result = await controller.createManageSubscriptionLink({
                    sessionKey,
                    userId,
                    subscriptionId: 'sub_1',
                });

                expect(result).toEqual({
                    success: true,
                    url: 'checkout_url',
                });
                expect(stripeMock.createCustomer).not.toHaveBeenCalled();
                expect(
                    stripeMock.listActiveSubscriptionsForCustomer
                ).toHaveBeenCalledTimes(1);
                expect(
                    stripeMock.listActiveSubscriptionsForCustomer
                ).toHaveBeenCalledWith('stripe_customer');
                expect(stripeMock.createCheckoutSession).toHaveBeenCalledTimes(
                    1
                );
                expect(stripeMock.createCheckoutSession).toHaveBeenCalledWith({
                    mode: 'subscription',
                    customer: 'stripe_customer',
                    success_url: 'http://success_url/',
                    cancel_url: 'http://cancel_url/',
                    line_items: [
                        {
                            price: 'price_99',
                            quantity: 1,
                        },
                    ],
                    metadata: {
                        userId,
                        subjectId: userId,
                    },
                });
            });

            it('should return a create subscription URL if the user has an active subscription but not to the correct product', async () => {
                stripeMock.listActiveSubscriptionsForCustomer.mockResolvedValueOnce(
                    {
                        subscriptions: [
                            {
                                id: 'subscription_id',
                                status: 'active',
                                start_date: 123,
                                ended_at: null,
                                cancel_at: null,
                                canceled_at: null,
                                current_period_start: 123,
                                current_period_end: 456,
                                items: [
                                    {
                                        id: 'item_id',
                                        price: {
                                            id: 'price_id',
                                            interval: 'month',
                                            interval_count: 1,
                                            currency: 'usd',
                                            unit_amount: 100,
                                            product: {
                                                id: 'wrong_product_id',
                                                name: 'Product Name',
                                            },
                                        },
                                    },
                                ],
                            },
                        ],
                    }
                );
                stripeMock.createPortalSession.mockRejectedValueOnce(
                    new Error('Should not be hit')
                );
                stripeMock.createCheckoutSession.mockResolvedValueOnce({
                    url: 'checkout_url',
                    id: 'session_id',
                    status: 'open',
                    payment_status: 'unpaid',
                });

                await store.saveUser({
                    ...user,
                    name: 'test name',
                    stripeCustomerId: 'stripe_customer',
                });

                const result = await controller.createManageSubscriptionLink({
                    sessionKey,
                    userId,
                    subscriptionId: 'sub_1',
                });

                expect(result).toEqual({
                    success: true,
                    url: 'checkout_url',
                });
                expect(stripeMock.createCustomer).not.toHaveBeenCalled();
                expect(
                    stripeMock.listActiveSubscriptionsForCustomer
                ).toHaveBeenCalledTimes(1);
                expect(
                    stripeMock.listActiveSubscriptionsForCustomer
                ).toHaveBeenCalledWith('stripe_customer');
                expect(stripeMock.createCheckoutSession).toHaveBeenCalledTimes(
                    1
                );
                expect(stripeMock.createCheckoutSession).toHaveBeenCalledWith({
                    mode: 'subscription',
                    customer: 'stripe_customer',
                    success_url: 'http://success_url/',
                    cancel_url: 'http://cancel_url/',
                    line_items: [
                        {
                            price: 'price_99',
                            quantity: 1,
                        },
                    ],
                    metadata: {
                        userId,
                        subjectId: userId,
                    },
                });
            });

            it('should use the given config object when creating a checkout session', async () => {
                stripeMock.createCustomer.mockResolvedValueOnce({
                    id: 'stripe_customer',
                });
                stripeMock.createPortalSession.mockRejectedValueOnce(
                    new Error('Should not be hit')
                );
                stripeMock.createCheckoutSession.mockResolvedValueOnce({
                    url: 'checkout_url',
                    id: 'session_id',
                    status: 'open',
                    payment_status: 'unpaid',
                });

                await store.saveUser({
                    ...user,
                    name: 'test name',
                });

                store.subscriptionConfiguration = {
                    subscriptions: [
                        {
                            id: 'sub_1',
                            product: 'product_99_id',
                            eligibleProducts: [
                                'product_99_id',
                                'product_1_id',
                                'product_2_id',
                                'product_3_id',
                            ],
                            featureList: [
                                'Feature 1',
                                'Feature 2',
                                'Feature 3',
                            ],
                            creditExpiration: 'never-expire',
                        },
                    ],
                    checkoutConfig: {
                        mySpecialKey: 123,
                    },
                    webhookSecret: 'webhook_secret',
                    cancelUrl: 'http://cancel_url/',
                    returnUrl: 'http://return_url/',
                    successUrl: 'http://success_url/',

                    tiers: {},
                    defaultFeatures: {
                        user: allowAllFeatures(),
                        studio: allowAllFeatures(),
                    },
                };

                const result = await controller.createManageSubscriptionLink({
                    sessionKey,
                    userId,
                    subscriptionId: 'sub_1',
                });

                expect(result).toEqual({
                    success: true,
                    url: 'checkout_url',
                });
                expect(stripeMock.createCustomer).toHaveBeenCalledTimes(1);
                expect(stripeMock.createCustomer).toHaveBeenCalledWith({
                    name: 'test name',
                    email: 'test@example.com',
                    phone: null,
                    metadata: {
                        role: 'user',
                        userId,
                    },
                });
                expect(stripeMock.createCheckoutSession).toHaveBeenCalledTimes(
                    1
                );
                expect(stripeMock.createCheckoutSession).toHaveBeenCalledWith({
                    mySpecialKey: 123,
                    mode: 'subscription',
                    customer: 'stripe_customer',
                    success_url: 'http://success_url/',
                    cancel_url: 'http://cancel_url/',
                    line_items: [
                        {
                            price: 'price_99',
                            quantity: 1,
                        },
                    ],
                    metadata: {
                        userId,
                        subjectId: userId,
                    },
                });
            });

            it('should use the given config object when creating a portal session', async () => {
                stripeMock.listActiveSubscriptionsForCustomer.mockResolvedValueOnce(
                    {
                        subscriptions: [
                            {
                                id: 'subscription_id',
                                status: 'active',
                                start_date: 123,
                                ended_at: null,
                                cancel_at: null,
                                canceled_at: null,
                                current_period_start: 123,
                                current_period_end: 456,
                                items: [
                                    {
                                        id: 'item_id',
                                        price: {
                                            id: 'price_id',
                                            interval: 'month',
                                            interval_count: 1,
                                            currency: 'usd',
                                            unit_amount: 100,
                                            product: {
                                                id: 'product_2_id',
                                                name: 'Product Name',
                                            },
                                        },
                                    },
                                ],
                            },
                        ],
                    }
                );
                stripeMock.createPortalSession.mockResolvedValueOnce({
                    url: 'portal_url',
                });
                stripeMock.createCheckoutSession.mockRejectedValueOnce(
                    new Error('Should not be hit')
                );

                store.subscriptionConfiguration = {
                    subscriptions: [
                        {
                            id: 'sub_1',
                            product: 'product_99_id',
                            eligibleProducts: [
                                'product_99_id',
                                'product_1_id',
                                'product_2_id',
                                'product_3_id',
                            ],
                            featureList: [
                                'Feature 1',
                                'Feature 2',
                                'Feature 3',
                            ],
                            creditExpiration: 'never-expire',
                        },
                    ],
                    portalConfig: {
                        mySpecialKey: 123,
                    },
                    webhookSecret: 'webhook_secret',
                    cancelUrl: 'http://cancel_url/',
                    returnUrl: 'http://return_url/',
                    successUrl: 'http://success_url/',
                    tiers: {},
                    defaultFeatures: {
                        user: allowAllFeatures(),
                        studio: allowAllFeatures(),
                    },
                };

                await store.saveUser({
                    ...user,
                    name: 'test name',
                    stripeCustomerId: 'stripe_customer',
                });

                const result = await controller.createManageSubscriptionLink({
                    sessionKey,
                    userId,
                });

                expect(result).toEqual({
                    success: true,
                    url: 'portal_url',
                });
                expect(stripeMock.createCustomer).not.toHaveBeenCalled();
                expect(
                    stripeMock.listActiveSubscriptionsForCustomer
                ).toHaveBeenCalledTimes(1);
                expect(
                    stripeMock.listActiveSubscriptionsForCustomer
                ).toHaveBeenCalledWith('stripe_customer');
                expect(stripeMock.createPortalSession).toHaveBeenCalledTimes(1);
                expect(stripeMock.createPortalSession).toHaveBeenCalledWith({
                    mySpecialKey: 123,
                    customer: 'stripe_customer',
                    return_url: 'http://return_url/',
                });
            });

            it('should return a portal session URL if the user has a incomplete subscription', async () => {
                stripeMock.listActiveSubscriptionsForCustomer.mockResolvedValueOnce(
                    {
                        subscriptions: [
                            {
                                id: 'subscription_id',
                                status: 'incomplete',
                                start_date: 123,
                                ended_at: null,
                                cancel_at: null,
                                canceled_at: null,
                                current_period_start: 123,
                                current_period_end: 456,
                                items: [
                                    {
                                        id: 'item_id',
                                        price: {
                                            id: 'price_id',
                                            interval: 'month',
                                            interval_count: 1,
                                            currency: 'usd',
                                            unit_amount: 100,
                                            product: {
                                                id: 'product_2_id',
                                                name: 'Product Name',
                                            },
                                        },
                                    },
                                ],
                            },
                        ],
                    }
                );
                stripeMock.createPortalSession.mockResolvedValueOnce({
                    url: 'portal_url',
                });
                stripeMock.createCheckoutSession.mockRejectedValueOnce(
                    new Error('Should not be hit')
                );

                await store.saveUser({
                    ...user,
                    name: 'test name',
                    stripeCustomerId: 'stripe_customer',
                });

                const result = await controller.createManageSubscriptionLink({
                    sessionKey,
                    userId,
                });

                expect(result).toEqual({
                    success: true,
                    url: 'portal_url',
                });
                expect(stripeMock.createCustomer).not.toHaveBeenCalled();
                expect(
                    stripeMock.listActiveSubscriptionsForCustomer
                ).toHaveBeenCalledTimes(1);
                expect(
                    stripeMock.listActiveSubscriptionsForCustomer
                ).toHaveBeenCalledWith('stripe_customer');
                expect(stripeMock.createPortalSession).toHaveBeenCalledTimes(1);
                expect(stripeMock.createPortalSession).toHaveBeenCalledWith({
                    customer: 'stripe_customer',
                    return_url: 'http://return_url/',
                });
            });

            it('should return a portal session URL if the user has a unpaid subscription', async () => {
                stripeMock.listActiveSubscriptionsForCustomer.mockResolvedValueOnce(
                    {
                        subscriptions: [
                            {
                                id: 'subscription_id',
                                status: 'unpaid',
                                start_date: 123,
                                ended_at: null,
                                cancel_at: null,
                                canceled_at: null,
                                current_period_start: 123,
                                current_period_end: 456,
                                items: [
                                    {
                                        id: 'item_id',
                                        price: {
                                            id: 'price_id',
                                            interval: 'month',
                                            interval_count: 1,
                                            currency: 'usd',
                                            unit_amount: 100,
                                            product: {
                                                id: 'product_2_id',
                                                name: 'Product Name',
                                            },
                                        },
                                    },
                                ],
                            },
                        ],
                    }
                );
                stripeMock.createPortalSession.mockResolvedValueOnce({
                    url: 'portal_url',
                });
                stripeMock.createCheckoutSession.mockRejectedValueOnce(
                    new Error('Should not be hit')
                );

                await store.saveUser({
                    ...user,
                    name: 'test name',
                    stripeCustomerId: 'stripe_customer',
                });

                const result = await controller.createManageSubscriptionLink({
                    sessionKey,
                    userId,
                });

                expect(result).toEqual({
                    success: true,
                    url: 'portal_url',
                });
                expect(stripeMock.createCustomer).not.toHaveBeenCalled();
                expect(
                    stripeMock.listActiveSubscriptionsForCustomer
                ).toHaveBeenCalledTimes(1);
                expect(
                    stripeMock.listActiveSubscriptionsForCustomer
                ).toHaveBeenCalledWith('stripe_customer');
                expect(stripeMock.createPortalSession).toHaveBeenCalledTimes(1);
                expect(stripeMock.createPortalSession).toHaveBeenCalledWith({
                    customer: 'stripe_customer',
                    return_url: 'http://return_url/',
                });
            });

            it('should return a portal session URL if the user has a paused subscription', async () => {
                stripeMock.listActiveSubscriptionsForCustomer.mockResolvedValueOnce(
                    {
                        subscriptions: [
                            {
                                id: 'subscription_id',
                                status: 'paused',
                                start_date: 123,
                                ended_at: null,
                                cancel_at: null,
                                canceled_at: null,
                                current_period_start: 123,
                                current_period_end: 456,
                                items: [
                                    {
                                        id: 'item_id',
                                        price: {
                                            id: 'price_id',
                                            interval: 'month',
                                            interval_count: 1,
                                            currency: 'usd',
                                            unit_amount: 100,
                                            product: {
                                                id: 'product_2_id',
                                                name: 'Product Name',
                                            },
                                        },
                                    },
                                ],
                            },
                        ],
                    }
                );
                stripeMock.createPortalSession.mockResolvedValueOnce({
                    url: 'portal_url',
                });
                stripeMock.createCheckoutSession.mockRejectedValueOnce(
                    new Error('Should not be hit')
                );

                await store.saveUser({
                    ...user,
                    name: 'test name',
                    stripeCustomerId: 'stripe_customer',
                });

                const result = await controller.createManageSubscriptionLink({
                    sessionKey,
                    userId,
                });

                expect(result).toEqual({
                    success: true,
                    url: 'portal_url',
                });
                expect(stripeMock.createCustomer).not.toHaveBeenCalled();
                expect(
                    stripeMock.listActiveSubscriptionsForCustomer
                ).toHaveBeenCalledTimes(1);
                expect(
                    stripeMock.listActiveSubscriptionsForCustomer
                ).toHaveBeenCalledWith('stripe_customer');
                expect(stripeMock.createPortalSession).toHaveBeenCalledTimes(1);
                expect(stripeMock.createPortalSession).toHaveBeenCalledWith({
                    customer: 'stripe_customer',
                    return_url: 'http://return_url/',
                });
            });

            it('should return a portal session URL if the user has a trialing subscription', async () => {
                stripeMock.listActiveSubscriptionsForCustomer.mockResolvedValueOnce(
                    {
                        subscriptions: [
                            {
                                id: 'subscription_id',
                                status: 'trialing',
                                start_date: 123,
                                ended_at: null,
                                cancel_at: null,
                                canceled_at: null,
                                current_period_start: 123,
                                current_period_end: 456,
                                items: [
                                    {
                                        id: 'item_id',
                                        price: {
                                            id: 'price_id',
                                            interval: 'month',
                                            interval_count: 1,
                                            currency: 'usd',
                                            unit_amount: 100,
                                            product: {
                                                id: 'product_2_id',
                                                name: 'Product Name',
                                            },
                                        },
                                    },
                                ],
                            },
                        ],
                    }
                );
                stripeMock.createPortalSession.mockResolvedValueOnce({
                    url: 'portal_url',
                });
                stripeMock.createCheckoutSession.mockRejectedValueOnce(
                    new Error('Should not be hit')
                );

                await store.saveUser({
                    ...user,
                    name: 'test name',
                    stripeCustomerId: 'stripe_customer',
                });

                const result = await controller.createManageSubscriptionLink({
                    sessionKey,
                    userId,
                });

                expect(result).toEqual({
                    success: true,
                    url: 'portal_url',
                });
                expect(stripeMock.createCustomer).not.toHaveBeenCalled();
                expect(
                    stripeMock.listActiveSubscriptionsForCustomer
                ).toHaveBeenCalledTimes(1);
                expect(
                    stripeMock.listActiveSubscriptionsForCustomer
                ).toHaveBeenCalledWith('stripe_customer');
                expect(stripeMock.createPortalSession).toHaveBeenCalledTimes(1);
                expect(stripeMock.createPortalSession).toHaveBeenCalledWith({
                    customer: 'stripe_customer',
                    return_url: 'http://return_url/',
                });
            });

            it('should return a portal session URL if the user has a past_due subscription', async () => {
                stripeMock.listActiveSubscriptionsForCustomer.mockResolvedValueOnce(
                    {
                        subscriptions: [
                            {
                                id: 'subscription_id',
                                status: 'past_due',
                                start_date: 123,
                                ended_at: null,
                                cancel_at: null,
                                canceled_at: null,
                                current_period_start: 123,
                                current_period_end: 456,
                                items: [
                                    {
                                        id: 'item_id',
                                        price: {
                                            id: 'price_id',
                                            interval: 'month',
                                            interval_count: 1,
                                            currency: 'usd',
                                            unit_amount: 100,
                                            product: {
                                                id: 'product_2_id',
                                                name: 'Product Name',
                                            },
                                        },
                                    },
                                ],
                            },
                        ],
                    }
                );
                stripeMock.createPortalSession.mockResolvedValueOnce({
                    url: 'portal_url',
                });
                stripeMock.createCheckoutSession.mockRejectedValueOnce(
                    new Error('Should not be hit')
                );

                await store.saveUser({
                    ...user,
                    name: 'test name',
                    stripeCustomerId: 'stripe_customer',
                });

                const result = await controller.createManageSubscriptionLink({
                    sessionKey,
                    userId,
                });

                expect(result).toEqual({
                    success: true,
                    url: 'portal_url',
                });
                expect(stripeMock.createCustomer).not.toHaveBeenCalled();
                expect(
                    stripeMock.listActiveSubscriptionsForCustomer
                ).toHaveBeenCalledTimes(1);
                expect(
                    stripeMock.listActiveSubscriptionsForCustomer
                ).toHaveBeenCalledWith('stripe_customer');
                expect(stripeMock.createPortalSession).toHaveBeenCalledTimes(1);
                expect(stripeMock.createPortalSession).toHaveBeenCalledWith({
                    customer: 'stripe_customer',
                    return_url: 'http://return_url/',
                });
            });

            it('should return a unacceptable_session_key error if given an incorrectly formatted sessionKey', async () => {
                const result = await controller.createManageSubscriptionLink({
                    sessionKey: 'wrong',
                    userId,
                });

                expect(result).toEqual({
                    success: false,
                    errorCode: 'unacceptable_session_key',
                    errorMessage:
                        'The given session key is invalid. It must be a correctly formatted string.',
                });
            });

            it('should return a unacceptable_request error if given an empty user id', async () => {
                const result = await controller.createManageSubscriptionLink({
                    sessionKey,
                    userId: '',
                });

                expect(result).toEqual({
                    success: false,
                    errorCode: 'unacceptable_request',
                    errorMessage:
                        'The given request is invalid. It must have a valid user ID or studio ID.',
                });
            });

            it('should return an invalid_key error if given the wrong session key', async () => {
                const [sessionUserId, sessionId, sessionSecret, expireTime] =
                    parseSessionKey(sessionKey);
                const result = await controller.createManageSubscriptionLink({
                    sessionKey: formatV1SessionKey(
                        sessionUserId,
                        sessionId,
                        'wrong',
                        expireTime
                    ),
                    userId,
                });

                expect(result).toEqual({
                    success: false,
                    errorCode: 'invalid_key',
                    errorMessage: INVALID_KEY_ERROR_MESSAGE,
                });
            });

            it('should return a not_supported result if the controller has no stripe integration', async () => {
                (controller as any)._stripe = null;

                const result = await controller.createManageSubscriptionLink({
                    sessionKey,
                    userId,
                });

                expect(result).toEqual({
                    success: false,
                    errorCode: 'not_supported',
                    errorMessage: 'This method is not supported.',
                });
            });
        });

        describe('studio', () => {
            let studio: Studio;
            let studioId: string;

            beforeEach(async () => {
                studioId = 'studioId';
                studio = {
                    id: studioId,
                    displayName: 'my studio',
                };

                await store.addStudio(studio);
                await store.addStudioAssignment({
                    studioId,
                    userId,
                    role: 'admin',
                    isPrimaryContact: true,
                });
            });

            it('should return a create subscription URL if the user has no stripe customer', async () => {
                stripeMock.createCustomer.mockResolvedValueOnce({
                    id: 'stripe_customer',
                });
                stripeMock.createPortalSession.mockRejectedValueOnce(
                    new Error('Should not be hit')
                );
                stripeMock.createCheckoutSession.mockResolvedValueOnce({
                    url: 'checkout_url',
                    id: 'session_id',
                    status: 'open',
                    payment_status: 'unpaid',
                });

                const result = await controller.createManageSubscriptionLink({
                    sessionKey,
                    studioId,
                    subscriptionId: 'sub_1',
                });

                expect(result).toEqual({
                    success: true,
                    url: 'checkout_url',
                });
                expect(stripeMock.createCustomer).toHaveBeenCalledTimes(1);
                expect(stripeMock.createCustomer).toHaveBeenCalledWith({
                    name: 'my studio',
                    email: 'test@example.com',
                    phone: null,
                    metadata: {
                        role: 'studio',
                        studioId: studioId,
                        contactUserId: userId,
                    },
                });
                expect(stripeMock.createCheckoutSession).toHaveBeenCalledTimes(
                    1
                );
                expect(stripeMock.createCheckoutSession).toHaveBeenCalledWith({
                    mode: 'subscription',
                    customer: 'stripe_customer',
                    success_url: `http://success_url/studios/${studioId}/${encodeURIComponent(
                        'my studio'
                    )}`,
                    cancel_url: `http://cancel_url/studios/${studioId}/${encodeURIComponent(
                        'my studio'
                    )}`,
                    line_items: [
                        {
                            price: 'price_99',
                            quantity: 1,
                        },
                    ],
                    metadata: {
                        studioId,
                        contactUserId: userId,
                        subjectId: userId,
                    },
                });
            });

            describe('checkout scenarios', () => {
                beforeEach(async () => {
                    stripeMock.getProductAndPriceInfo.mockImplementation(
                        async (id) => {
                            if (id === 'product_99_id') {
                                return {
                                    id,
                                    name: 'Product 99',
                                    description: 'A product named 99.',
                                    default_price: {
                                        id: 'price_99',
                                        currency: 'usd',
                                        recurring: {
                                            interval: 'month',
                                            interval_count: 1,
                                        },
                                        unit_amount: 100,
                                    },
                                };
                            } else if (id === 'product_100_id') {
                                return {
                                    id,
                                    name: 'Product 100',
                                    description: 'A product named 100.',
                                    default_price: {
                                        id: 'price_100',
                                        currency: 'usd',
                                        recurring: {
                                            interval: 'month',
                                            interval_count: 1,
                                        },
                                        unit_amount: 1000,
                                    },
                                };
                            }
                            return null;
                        }
                    );

                    store.subscriptionConfiguration = {
                        subscriptions: [
                            {
                                id: 'sub_1',
                                product: 'product_99_id',
                                eligibleProducts: [
                                    'product_99_id',
                                    'product_1_id',
                                    'product_2_id',
                                    'product_3_id',
                                ],
                                featureList: [
                                    'Feature 1',
                                    'Feature 2',
                                    'Feature 3',
                                ],
                                creditExpiration: 'never-expire',
                            },
                            {
                                id: 'sub_2',
                                product: 'product_100_id',
                                eligibleProducts: ['product_100_id'],
                                featureList: [
                                    'Feature 1',
                                    'Feature 2',
                                    'Feature 3',
                                ],
                                creditExpiration: 'never-expire',
                            },
                        ],
                        webhookSecret: 'webhook_secret',
                        cancelUrl: `http://cancel_url/`,
                        returnUrl: `http://return_url/`,
                        successUrl: `http://success_url/`,

                        tiers: {},
                        defaultFeatures: {
                            user: allowAllFeatures(),
                            studio: allowAllFeatures(),
                        },
                    };

                    stripeMock.createCustomer.mockResolvedValueOnce({
                        id: 'stripe_customer',
                    });
                    stripeMock.createPortalSession.mockRejectedValueOnce(
                        new Error('Should not be hit')
                    );
                    stripeMock.createCheckoutSession.mockResolvedValueOnce({
                        url: 'checkout_url',
                        id: 'session_id',
                        status: 'open',
                        payment_status: 'unpaid',
                    });
                });

                it('should return a create subscription URL for the given subscription ID', async () => {
                    const result =
                        await controller.createManageSubscriptionLink({
                            sessionKey,
                            studioId,
                            subscriptionId: 'sub_2',
                        });

                    expect(result).toEqual({
                        success: true,
                        url: 'checkout_url',
                    });
                    expect(stripeMock.createCustomer).toHaveBeenCalledTimes(1);
                    expect(stripeMock.createCustomer).toHaveBeenCalledWith({
                        name: 'my studio',
                        email: 'test@example.com',
                        phone: null,
                        metadata: {
                            role: 'studio',
                            studioId,
                            contactUserId: userId,
                        },
                    });
                    expect(
                        stripeMock.createCheckoutSession
                    ).toHaveBeenCalledTimes(1);
                    expect(
                        stripeMock.createCheckoutSession
                    ).toHaveBeenCalledWith({
                        mode: 'subscription',
                        customer: 'stripe_customer',
                        success_url: `http://success_url/studios/${studioId}/${encodeURIComponent(
                            'my studio'
                        )}`,
                        cancel_url: `http://cancel_url/studios/${studioId}/${encodeURIComponent(
                            'my studio'
                        )}`,
                        line_items: [
                            {
                                price: 'price_100',
                                quantity: 1,
                            },
                        ],
                        metadata: {
                            contactUserId: userId,
                            subjectId: userId,
                            studioId: studioId,
                        },
                    });
                });

                it('should return a price_does_not_match if the expected price does not match the subscription', async () => {
                    const result =
                        await controller.createManageSubscriptionLink({
                            sessionKey,
                            userId,
                            expectedPrice: {
                                currency: 'usd',
                                cost: 9,
                                interval: 'month',
                                intervalLength: 1,
                            },
                            subscriptionId: 'sub_1',
                        });

                    expect(result).toEqual({
                        success: false,
                        errorCode: 'price_does_not_match',
                        errorMessage: expect.any(String),
                    });
                });
            });

            it('should return a portal session URL if the user has a subscription to one of the listed products', async () => {
                stripeMock.listActiveSubscriptionsForCustomer.mockResolvedValueOnce(
                    {
                        subscriptions: [
                            {
                                id: 'subscription_id',
                                status: 'active',
                                start_date: 123,
                                ended_at: null,
                                cancel_at: null,
                                canceled_at: null,
                                current_period_start: 123,
                                current_period_end: 456,
                                items: [
                                    {
                                        id: 'item_id',
                                        price: {
                                            id: 'price_id',
                                            interval: 'month',
                                            interval_count: 1,
                                            currency: 'usd',
                                            unit_amount: 100,
                                            product: {
                                                id: 'product_2_id',
                                                name: 'Product Name',
                                            },
                                        },
                                    },
                                ],
                            },
                        ],
                    }
                );
                stripeMock.createPortalSession.mockResolvedValueOnce({
                    url: 'portal_url',
                });
                stripeMock.createCheckoutSession.mockRejectedValueOnce(
                    new Error('Should not be hit')
                );

                await store.updateStudio({
                    ...studio,
                    stripeCustomerId: 'stripe_customer',
                });

                const result = await controller.createManageSubscriptionLink({
                    sessionKey,
                    studioId,
                });

                expect(result).toEqual({
                    success: true,
                    url: 'portal_url',
                });
                expect(stripeMock.createCustomer).not.toHaveBeenCalled();
                expect(
                    stripeMock.listActiveSubscriptionsForCustomer
                ).toHaveBeenCalledTimes(1);
                expect(
                    stripeMock.listActiveSubscriptionsForCustomer
                ).toHaveBeenCalledWith('stripe_customer');
                expect(stripeMock.createPortalSession).toHaveBeenCalledTimes(1);
                expect(stripeMock.createPortalSession).toHaveBeenCalledWith({
                    customer: 'stripe_customer',
                    return_url: `http://return_url/studios/${studioId}/${encodeURIComponent(
                        'my studio'
                    )}`,
                });
            });

            it('should return a create subscription URL if the user has a canceled subscription', async () => {
                stripeMock.listActiveSubscriptionsForCustomer.mockResolvedValueOnce(
                    {
                        subscriptions: [
                            {
                                id: 'subscription_id',
                                status: 'canceled',
                                start_date: 123,
                                ended_at: 999,
                                cancel_at: null,
                                canceled_at: 999,
                                current_period_start: 123,
                                current_period_end: 456,
                                items: [
                                    {
                                        id: 'item_id',
                                        price: {
                                            id: 'price_id',
                                            interval: 'month',
                                            interval_count: 1,
                                            currency: 'usd',
                                            unit_amount: 100,
                                            product: {
                                                id: 'product_2_id',
                                                name: 'Product Name',
                                            },
                                        },
                                    },
                                ],
                            },
                        ],
                    }
                );
                stripeMock.createPortalSession.mockRejectedValueOnce(
                    new Error('Should not be hit')
                );
                stripeMock.createCheckoutSession.mockResolvedValueOnce({
                    url: 'checkout_url',
                    id: 'session_id',
                    status: 'open',
                    payment_status: 'unpaid',
                });

                await store.updateStudio({
                    ...studio,
                    stripeCustomerId: 'stripe_customer',
                });

                const result = await controller.createManageSubscriptionLink({
                    sessionKey,
                    studioId,
                    subscriptionId: 'sub_1',
                });

                expect(result).toEqual({
                    success: true,
                    url: 'checkout_url',
                });
                expect(stripeMock.createCustomer).not.toHaveBeenCalled();
                expect(
                    stripeMock.listActiveSubscriptionsForCustomer
                ).toHaveBeenCalledTimes(1);
                expect(
                    stripeMock.listActiveSubscriptionsForCustomer
                ).toHaveBeenCalledWith('stripe_customer');
                expect(stripeMock.createCheckoutSession).toHaveBeenCalledTimes(
                    1
                );
                expect(stripeMock.createCheckoutSession).toHaveBeenCalledWith({
                    mode: 'subscription',
                    customer: 'stripe_customer',
                    success_url: `http://success_url/studios/${studioId}/${encodeURIComponent(
                        'my studio'
                    )}`,
                    cancel_url: `http://cancel_url/studios/${studioId}/${encodeURIComponent(
                        'my studio'
                    )}`,
                    line_items: [
                        {
                            price: 'price_99',
                            quantity: 1,
                        },
                    ],
                    metadata: {
                        contactUserId: userId,
                        subjectId: userId,
                        studioId: studioId,
                    },
                });
            });

            it('should return a create subscription URL if the user has a incomplete_expired subscription', async () => {
                stripeMock.listActiveSubscriptionsForCustomer.mockResolvedValueOnce(
                    {
                        subscriptions: [
                            {
                                id: 'subscription_id',
                                status: 'incomplete_expired',
                                start_date: 123,
                                ended_at: 999,
                                cancel_at: null,
                                canceled_at: 999,
                                current_period_start: 123,
                                current_period_end: 456,
                                items: [
                                    {
                                        id: 'item_id',
                                        price: {
                                            id: 'price_id',
                                            interval: 'month',
                                            interval_count: 1,
                                            currency: 'usd',
                                            unit_amount: 100,
                                            product: {
                                                id: 'product_2_id',
                                                name: 'Product Name',
                                            },
                                        },
                                    },
                                ],
                            },
                        ],
                    }
                );
                stripeMock.createPortalSession.mockRejectedValueOnce(
                    new Error('Should not be hit')
                );
                stripeMock.createCheckoutSession.mockResolvedValueOnce({
                    url: 'checkout_url',
                    id: 'session_id',
                    status: 'open',
                    payment_status: 'unpaid',
                });

                await store.updateStudio({
                    ...studio,
                    stripeCustomerId: 'stripe_customer',
                });

                const result = await controller.createManageSubscriptionLink({
                    sessionKey,
                    studioId,
                    subscriptionId: 'sub_1',
                });

                expect(result).toEqual({
                    success: true,
                    url: 'checkout_url',
                });
                expect(stripeMock.createCustomer).not.toHaveBeenCalled();
                expect(
                    stripeMock.listActiveSubscriptionsForCustomer
                ).toHaveBeenCalledTimes(1);
                expect(
                    stripeMock.listActiveSubscriptionsForCustomer
                ).toHaveBeenCalledWith('stripe_customer');
                expect(stripeMock.createCheckoutSession).toHaveBeenCalledTimes(
                    1
                );
                expect(stripeMock.createCheckoutSession).toHaveBeenCalledWith({
                    mode: 'subscription',
                    customer: 'stripe_customer',
                    success_url: `http://success_url/studios/${studioId}/${encodeURIComponent(
                        'my studio'
                    )}`,
                    cancel_url: `http://cancel_url/studios/${studioId}/${encodeURIComponent(
                        'my studio'
                    )}`,
                    line_items: [
                        {
                            price: 'price_99',
                            quantity: 1,
                        },
                    ],
                    metadata: {
                        contactUserId: userId,
                        subjectId: userId,
                        studioId: studioId,
                    },
                });
            });

            it('should return a create subscription URL if the user has a ended subscription', async () => {
                stripeMock.listActiveSubscriptionsForCustomer.mockResolvedValueOnce(
                    {
                        subscriptions: [
                            {
                                id: 'subscription_id',
                                status: 'canceled',
                                start_date: 123,
                                ended_at: 999,
                                cancel_at: null,
                                canceled_at: 999,
                                current_period_start: 123,
                                current_period_end: 456,
                                items: [
                                    {
                                        id: 'item_id',
                                        price: {
                                            id: 'price_id',
                                            interval: 'month',
                                            interval_count: 1,
                                            currency: 'usd',
                                            unit_amount: 100,
                                            product: {
                                                id: 'product_2_id',
                                                name: 'Product Name',
                                            },
                                        },
                                    },
                                ],
                            },
                        ],
                    }
                );
                stripeMock.createPortalSession.mockRejectedValueOnce(
                    new Error('Should not be hit')
                );
                stripeMock.createCheckoutSession.mockResolvedValueOnce({
                    url: 'checkout_url',
                    id: 'session_id',
                    status: 'open',
                    payment_status: 'unpaid',
                });

                await store.updateStudio({
                    ...studio,
                    stripeCustomerId: 'stripe_customer',
                });

                const result = await controller.createManageSubscriptionLink({
                    sessionKey,
                    studioId,
                    subscriptionId: 'sub_1',
                });

                expect(result).toEqual({
                    success: true,
                    url: 'checkout_url',
                });
                expect(stripeMock.createCustomer).not.toHaveBeenCalled();
                expect(
                    stripeMock.listActiveSubscriptionsForCustomer
                ).toHaveBeenCalledTimes(1);
                expect(
                    stripeMock.listActiveSubscriptionsForCustomer
                ).toHaveBeenCalledWith('stripe_customer');
                expect(stripeMock.createCheckoutSession).toHaveBeenCalledTimes(
                    1
                );
                expect(stripeMock.createCheckoutSession).toHaveBeenCalledWith({
                    mode: 'subscription',
                    customer: 'stripe_customer',
                    success_url: `http://success_url/studios/${studioId}/${encodeURIComponent(
                        'my studio'
                    )}`,
                    cancel_url: `http://cancel_url/studios/${studioId}/${encodeURIComponent(
                        'my studio'
                    )}`,
                    line_items: [
                        {
                            price: 'price_99',
                            quantity: 1,
                        },
                    ],
                    metadata: {
                        contactUserId: userId,
                        subjectId: userId,
                        studioId,
                    },
                });
            });

            it('should return a create subscription URL if the user has an active subscription but not to the correct product', async () => {
                stripeMock.listActiveSubscriptionsForCustomer.mockResolvedValueOnce(
                    {
                        subscriptions: [
                            {
                                id: 'subscription_id',
                                status: 'active',
                                start_date: 123,
                                ended_at: null,
                                cancel_at: null,
                                canceled_at: null,
                                current_period_start: 123,
                                current_period_end: 456,
                                items: [
                                    {
                                        id: 'item_id',
                                        price: {
                                            id: 'price_id',
                                            interval: 'month',
                                            interval_count: 1,
                                            currency: 'usd',
                                            unit_amount: 100,
                                            product: {
                                                id: 'wrong_product_id',
                                                name: 'Product Name',
                                            },
                                        },
                                    },
                                ],
                            },
                        ],
                    }
                );
                stripeMock.createPortalSession.mockRejectedValueOnce(
                    new Error('Should not be hit')
                );
                stripeMock.createCheckoutSession.mockResolvedValueOnce({
                    url: 'checkout_url',
                    id: 'session_id',
                    status: 'open',
                    payment_status: 'unpaid',
                });

                await store.updateStudio({
                    ...studio,
                    stripeCustomerId: 'stripe_customer',
                });

                const result = await controller.createManageSubscriptionLink({
                    sessionKey,
                    studioId,
                    subscriptionId: 'sub_1',
                });

                expect(result).toEqual({
                    success: true,
                    url: 'checkout_url',
                });
                expect(stripeMock.createCustomer).not.toHaveBeenCalled();
                expect(
                    stripeMock.listActiveSubscriptionsForCustomer
                ).toHaveBeenCalledTimes(1);
                expect(
                    stripeMock.listActiveSubscriptionsForCustomer
                ).toHaveBeenCalledWith('stripe_customer');
                expect(stripeMock.createCheckoutSession).toHaveBeenCalledTimes(
                    1
                );
                expect(stripeMock.createCheckoutSession).toHaveBeenCalledWith({
                    mode: 'subscription',
                    customer: 'stripe_customer',
                    success_url: `http://success_url/studios/${studioId}/${encodeURIComponent(
                        'my studio'
                    )}`,
                    cancel_url: `http://cancel_url/studios/${studioId}/${encodeURIComponent(
                        'my studio'
                    )}`,
                    line_items: [
                        {
                            price: 'price_99',
                            quantity: 1,
                        },
                    ],
                    metadata: {
                        contactUserId: userId,
                        subjectId: userId,
                        studioId,
                    },
                });
            });

            it('should use the given config object when creating a checkout session', async () => {
                stripeMock.createCustomer.mockResolvedValueOnce({
                    id: 'stripe_customer',
                });
                stripeMock.createPortalSession.mockRejectedValueOnce(
                    new Error('Should not be hit')
                );
                stripeMock.createCheckoutSession.mockResolvedValueOnce({
                    url: 'checkout_url',
                    id: 'session_id',
                    status: 'open',
                    payment_status: 'unpaid',
                });

                store.subscriptionConfiguration = {
                    subscriptions: [
                        {
                            id: 'sub_1',
                            product: 'product_99_id',
                            eligibleProducts: [
                                'product_99_id',
                                'product_1_id',
                                'product_2_id',
                                'product_3_id',
                            ],
                            featureList: [
                                'Feature 1',
                                'Feature 2',
                                'Feature 3',
                            ],
                            creditExpiration: 'never-expire',
                        },
                    ],
                    checkoutConfig: {
                        mySpecialKey: 123,
                    },
                    webhookSecret: 'webhook_secret',
                    cancelUrl: 'http://cancel_url/',
                    returnUrl: 'http://return_url/',
                    successUrl: 'http://success_url/',

                    tiers: {},
                    defaultFeatures: {
                        user: allowAllFeatures(),
                        studio: allowAllFeatures(),
                    },
                };

                const result = await controller.createManageSubscriptionLink({
                    sessionKey,
                    studioId,
                    subscriptionId: 'sub_1',
                });

                expect(result).toEqual({
                    success: true,
                    url: 'checkout_url',
                });
                expect(stripeMock.createCustomer).toHaveBeenCalledTimes(1);
                expect(stripeMock.createCustomer).toHaveBeenCalledWith({
                    name: 'my studio',
                    email: 'test@example.com',
                    phone: null,
                    metadata: {
                        role: 'studio',
                        studioId,
                        contactUserId: userId,
                    },
                });
                expect(stripeMock.createCheckoutSession).toHaveBeenCalledTimes(
                    1
                );
                expect(stripeMock.createCheckoutSession).toHaveBeenCalledWith({
                    mySpecialKey: 123,
                    mode: 'subscription',
                    customer: 'stripe_customer',
                    success_url: `http://success_url/studios/${studioId}/${encodeURIComponent(
                        'my studio'
                    )}`,
                    cancel_url: `http://cancel_url/studios/${studioId}/${encodeURIComponent(
                        'my studio'
                    )}`,
                    line_items: [
                        {
                            price: 'price_99',
                            quantity: 1,
                        },
                    ],
                    metadata: {
                        contactUserId: userId,
                        subjectId: userId,
                        studioId,
                    },
                });
            });

            it('should use the given config object when creating a portal session', async () => {
                stripeMock.listActiveSubscriptionsForCustomer.mockResolvedValueOnce(
                    {
                        subscriptions: [
                            {
                                id: 'subscription_id',
                                status: 'active',
                                start_date: 123,
                                ended_at: null,
                                cancel_at: null,
                                canceled_at: null,
                                current_period_start: 123,
                                current_period_end: 456,
                                items: [
                                    {
                                        id: 'item_id',
                                        price: {
                                            id: 'price_id',
                                            interval: 'month',
                                            interval_count: 1,
                                            currency: 'usd',
                                            unit_amount: 100,
                                            product: {
                                                id: 'product_2_id',
                                                name: 'Product Name',
                                            },
                                        },
                                    },
                                ],
                            },
                        ],
                    }
                );
                stripeMock.createPortalSession.mockResolvedValueOnce({
                    url: 'portal_url',
                });
                stripeMock.createCheckoutSession.mockRejectedValueOnce(
                    new Error('Should not be hit')
                );

                store.subscriptionConfiguration = {
                    subscriptions: [
                        {
                            id: 'sub_1',
                            product: 'product_99_id',
                            eligibleProducts: [
                                'product_99_id',
                                'product_1_id',
                                'product_2_id',
                                'product_3_id',
                            ],
                            featureList: [
                                'Feature 1',
                                'Feature 2',
                                'Feature 3',
                            ],
                            creditExpiration: 'never-expire',
                        },
                    ],
                    portalConfig: {
                        mySpecialKey: 123,
                    },
                    webhookSecret: 'webhook_secret',
                    cancelUrl: 'http://cancel_url/',
                    returnUrl: 'http://return_url/',
                    successUrl: 'http://success_url/',

                    tiers: {},
                    defaultFeatures: {
                        user: allowAllFeatures(),
                        studio: allowAllFeatures(),
                    },
                };

                await store.updateStudio({
                    ...studio,
                    stripeCustomerId: 'stripe_customer',
                });

                const result = await controller.createManageSubscriptionLink({
                    sessionKey,
                    studioId,
                });

                expect(result).toEqual({
                    success: true,
                    url: 'portal_url',
                });
                expect(stripeMock.createCustomer).not.toHaveBeenCalled();
                expect(
                    stripeMock.listActiveSubscriptionsForCustomer
                ).toHaveBeenCalledTimes(1);
                expect(
                    stripeMock.listActiveSubscriptionsForCustomer
                ).toHaveBeenCalledWith('stripe_customer');
                expect(stripeMock.createPortalSession).toHaveBeenCalledTimes(1);
                expect(stripeMock.createPortalSession).toHaveBeenCalledWith({
                    mySpecialKey: 123,
                    customer: 'stripe_customer',
                    return_url: `http://return_url/studios/${studioId}/${encodeURIComponent(
                        'my studio'
                    )}`,
                });
            });

            it('should return a portal session URL if the user has a incomplete subscription', async () => {
                stripeMock.listActiveSubscriptionsForCustomer.mockResolvedValueOnce(
                    {
                        subscriptions: [
                            {
                                id: 'subscription_id',
                                status: 'incomplete',
                                start_date: 123,
                                ended_at: null,
                                cancel_at: null,
                                canceled_at: null,
                                current_period_start: 123,
                                current_period_end: 456,
                                items: [
                                    {
                                        id: 'item_id',
                                        price: {
                                            id: 'price_id',
                                            interval: 'month',
                                            interval_count: 1,
                                            currency: 'usd',
                                            unit_amount: 100,
                                            product: {
                                                id: 'product_2_id',
                                                name: 'Product Name',
                                            },
                                        },
                                    },
                                ],
                            },
                        ],
                    }
                );
                stripeMock.createPortalSession.mockResolvedValueOnce({
                    url: 'portal_url',
                });
                stripeMock.createCheckoutSession.mockRejectedValueOnce(
                    new Error('Should not be hit')
                );

                await store.updateStudio({
                    ...studio,
                    stripeCustomerId: 'stripe_customer',
                });

                const result = await controller.createManageSubscriptionLink({
                    sessionKey,
                    studioId,
                });

                expect(result).toEqual({
                    success: true,
                    url: 'portal_url',
                });
                expect(stripeMock.createCustomer).not.toHaveBeenCalled();
                expect(
                    stripeMock.listActiveSubscriptionsForCustomer
                ).toHaveBeenCalledTimes(1);
                expect(
                    stripeMock.listActiveSubscriptionsForCustomer
                ).toHaveBeenCalledWith('stripe_customer');
                expect(stripeMock.createPortalSession).toHaveBeenCalledTimes(1);
                expect(stripeMock.createPortalSession).toHaveBeenCalledWith({
                    customer: 'stripe_customer',
                    return_url: `http://return_url/studios/${studioId}/${encodeURIComponent(
                        'my studio'
                    )}`,
                });
            });

            it('should return a portal session URL if the user has a unpaid subscription', async () => {
                stripeMock.listActiveSubscriptionsForCustomer.mockResolvedValueOnce(
                    {
                        subscriptions: [
                            {
                                id: 'subscription_id',
                                status: 'unpaid',
                                start_date: 123,
                                ended_at: null,
                                cancel_at: null,
                                canceled_at: null,
                                current_period_start: 123,
                                current_period_end: 456,
                                items: [
                                    {
                                        id: 'item_id',
                                        price: {
                                            id: 'price_id',
                                            interval: 'month',
                                            interval_count: 1,
                                            currency: 'usd',
                                            unit_amount: 100,
                                            product: {
                                                id: 'product_2_id',
                                                name: 'Product Name',
                                            },
                                        },
                                    },
                                ],
                            },
                        ],
                    }
                );
                stripeMock.createPortalSession.mockResolvedValueOnce({
                    url: 'portal_url',
                });
                stripeMock.createCheckoutSession.mockRejectedValueOnce(
                    new Error('Should not be hit')
                );

                await store.updateStudio({
                    ...studio,
                    stripeCustomerId: 'stripe_customer',
                });

                const result = await controller.createManageSubscriptionLink({
                    sessionKey,
                    studioId,
                });

                expect(result).toEqual({
                    success: true,
                    url: 'portal_url',
                });
                expect(stripeMock.createCustomer).not.toHaveBeenCalled();
                expect(
                    stripeMock.listActiveSubscriptionsForCustomer
                ).toHaveBeenCalledTimes(1);
                expect(
                    stripeMock.listActiveSubscriptionsForCustomer
                ).toHaveBeenCalledWith('stripe_customer');
                expect(stripeMock.createPortalSession).toHaveBeenCalledTimes(1);
                expect(stripeMock.createPortalSession).toHaveBeenCalledWith({
                    customer: 'stripe_customer',
                    return_url: `http://return_url/studios/${studioId}/${encodeURIComponent(
                        'my studio'
                    )}`,
                });
            });

            it('should return a portal session URL if the user has a paused subscription', async () => {
                stripeMock.listActiveSubscriptionsForCustomer.mockResolvedValueOnce(
                    {
                        subscriptions: [
                            {
                                id: 'subscription_id',
                                status: 'paused',
                                start_date: 123,
                                ended_at: null,
                                cancel_at: null,
                                canceled_at: null,
                                current_period_start: 123,
                                current_period_end: 456,
                                items: [
                                    {
                                        id: 'item_id',
                                        price: {
                                            id: 'price_id',
                                            interval: 'month',
                                            interval_count: 1,
                                            currency: 'usd',
                                            unit_amount: 100,
                                            product: {
                                                id: 'product_2_id',
                                                name: 'Product Name',
                                            },
                                        },
                                    },
                                ],
                            },
                        ],
                    }
                );
                stripeMock.createPortalSession.mockResolvedValueOnce({
                    url: 'portal_url',
                });
                stripeMock.createCheckoutSession.mockRejectedValueOnce(
                    new Error('Should not be hit')
                );

                await store.updateStudio({
                    ...studio,
                    stripeCustomerId: 'stripe_customer',
                });

                const result = await controller.createManageSubscriptionLink({
                    sessionKey,
                    studioId,
                });

                expect(result).toEqual({
                    success: true,
                    url: 'portal_url',
                });
                expect(stripeMock.createCustomer).not.toHaveBeenCalled();
                expect(
                    stripeMock.listActiveSubscriptionsForCustomer
                ).toHaveBeenCalledTimes(1);
                expect(
                    stripeMock.listActiveSubscriptionsForCustomer
                ).toHaveBeenCalledWith('stripe_customer');
                expect(stripeMock.createPortalSession).toHaveBeenCalledTimes(1);
                expect(stripeMock.createPortalSession).toHaveBeenCalledWith({
                    customer: 'stripe_customer',
                    return_url: `http://return_url/studios/${studioId}/${encodeURIComponent(
                        'my studio'
                    )}`,
                });
            });

            it('should return a portal session URL if the user has a trialing subscription', async () => {
                stripeMock.listActiveSubscriptionsForCustomer.mockResolvedValueOnce(
                    {
                        subscriptions: [
                            {
                                id: 'subscription_id',
                                status: 'trialing',
                                start_date: 123,
                                ended_at: null,
                                cancel_at: null,
                                canceled_at: null,
                                current_period_start: 123,
                                current_period_end: 456,
                                items: [
                                    {
                                        id: 'item_id',
                                        price: {
                                            id: 'price_id',
                                            interval: 'month',
                                            interval_count: 1,
                                            currency: 'usd',
                                            unit_amount: 100,
                                            product: {
                                                id: 'product_2_id',
                                                name: 'Product Name',
                                            },
                                        },
                                    },
                                ],
                            },
                        ],
                    }
                );
                stripeMock.createPortalSession.mockResolvedValueOnce({
                    url: 'portal_url',
                });
                stripeMock.createCheckoutSession.mockRejectedValueOnce(
                    new Error('Should not be hit')
                );

                await store.updateStudio({
                    ...studio,
                    stripeCustomerId: 'stripe_customer',
                });

                const result = await controller.createManageSubscriptionLink({
                    sessionKey,
                    studioId,
                });

                expect(result).toEqual({
                    success: true,
                    url: 'portal_url',
                });
                expect(stripeMock.createCustomer).not.toHaveBeenCalled();
                expect(
                    stripeMock.listActiveSubscriptionsForCustomer
                ).toHaveBeenCalledTimes(1);
                expect(
                    stripeMock.listActiveSubscriptionsForCustomer
                ).toHaveBeenCalledWith('stripe_customer');
                expect(stripeMock.createPortalSession).toHaveBeenCalledTimes(1);
                expect(stripeMock.createPortalSession).toHaveBeenCalledWith({
                    customer: 'stripe_customer',
                    return_url: `http://return_url/studios/${studioId}/${encodeURIComponent(
                        'my studio'
                    )}`,
                });
            });

            it('should return a portal session URL if the user has a past_due subscription', async () => {
                stripeMock.listActiveSubscriptionsForCustomer.mockResolvedValueOnce(
                    {
                        subscriptions: [
                            {
                                id: 'subscription_id',
                                status: 'past_due',
                                start_date: 123,
                                ended_at: null,
                                cancel_at: null,
                                canceled_at: null,
                                current_period_start: 123,
                                current_period_end: 456,
                                items: [
                                    {
                                        id: 'item_id',
                                        price: {
                                            id: 'price_id',
                                            interval: 'month',
                                            interval_count: 1,
                                            currency: 'usd',
                                            unit_amount: 100,
                                            product: {
                                                id: 'product_2_id',
                                                name: 'Product Name',
                                            },
                                        },
                                    },
                                ],
                            },
                        ],
                    }
                );
                stripeMock.createPortalSession.mockResolvedValueOnce({
                    url: 'portal_url',
                });
                stripeMock.createCheckoutSession.mockRejectedValueOnce(
                    new Error('Should not be hit')
                );

                await store.updateStudio({
                    ...studio,
                    stripeCustomerId: 'stripe_customer',
                });

                const result = await controller.createManageSubscriptionLink({
                    sessionKey,
                    studioId,
                });

                expect(result).toEqual({
                    success: true,
                    url: 'portal_url',
                });
                expect(stripeMock.createCustomer).not.toHaveBeenCalled();
                expect(
                    stripeMock.listActiveSubscriptionsForCustomer
                ).toHaveBeenCalledTimes(1);
                expect(
                    stripeMock.listActiveSubscriptionsForCustomer
                ).toHaveBeenCalledWith('stripe_customer');
                expect(stripeMock.createPortalSession).toHaveBeenCalledTimes(1);
                expect(stripeMock.createPortalSession).toHaveBeenCalledWith({
                    customer: 'stripe_customer',
                    return_url: `http://return_url/studios/${studioId}/${encodeURIComponent(
                        'my studio'
                    )}`,
                });
            });

            it('should return a unacceptable_session_key error if given an incorrectly formatted sessionKey', async () => {
                const result = await controller.createManageSubscriptionLink({
                    sessionKey: 'wrong',
                    studioId,
                });

                expect(result).toEqual({
                    success: false,
                    errorCode: 'unacceptable_session_key',
                    errorMessage:
                        'The given session key is invalid. It must be a correctly formatted string.',
                });
            });

            it('should return a unacceptable_request error if given an empty user id', async () => {
                const result = await controller.createManageSubscriptionLink({
                    sessionKey,
                    studioId: '',
                });

                expect(result).toEqual({
                    success: false,
                    errorCode: 'unacceptable_request',
                    errorMessage:
                        'The given request is invalid. It must have a valid user ID or studio ID.',
                });
            });

            it('should return an invalid_key error if given the wrong session key', async () => {
                const [sessionUserId, sessionId, sessionSecret, expireTime] =
                    parseSessionKey(sessionKey);
                const result = await controller.createManageSubscriptionLink({
                    sessionKey: formatV1SessionKey(
                        sessionUserId,
                        sessionId,
                        'wrong',
                        expireTime
                    ),
                    studioId,
                });

                expect(result).toEqual({
                    success: false,
                    errorCode: 'invalid_key',
                    errorMessage: INVALID_KEY_ERROR_MESSAGE,
                });
            });

            it('should return a not_supported result if the controller has no stripe integration', async () => {
                (controller as any)._stripe = null;

                const result = await controller.createManageSubscriptionLink({
                    sessionKey,
                    studioId,
                });

                expect(result).toEqual({
                    success: false,
                    errorCode: 'not_supported',
                    errorMessage: 'This method is not supported.',
                });
            });
        });
    });

    describe('createManageStoreAccountLink()', () => {
        beforeEach(async () => {
            store.subscriptionConfiguration = merge(
                createTestSubConfiguration(),
                {
                    subscriptions: [
                        {
                            id: 'sub1',
                            eligibleProducts: [],
                            product: '',
                            featureList: [],
                            tier: 'tier1',
                            creditExpiration: 'never-expire',
                        },
                    ],
                    tiers: {
                        tier1: {
                            features: merge(allowAllFeatures(), {
                                store: {
                                    allowed: true,
                                    currencyLimits: {
                                        usd: {
                                            maxCost: 10000,
                                            minCost: 10,
                                        },
                                    },
                                },
                            } as Partial<FeaturesConfiguration>),
                        },
                    },
                } as Partial<SubscriptionConfiguration>
            );

            nowMock.mockReturnValue(101);

            await store.addStudio({
                id: 'studioId',
                comId: 'comId1',
                displayName: 'studio',
                logoUrl: 'https://example.com/logo.png',
                playerConfig: {
                    ab1BootstrapURL: 'https://example.com/ab1',
                },
                subscriptionId: 'sub1',
                subscriptionStatus: 'active',
                subscriptionPeriodStartMs: 100,
                subscriptionPeriodEndMs: 1000,
                stripeAccountId: 'accountId',
                stripeAccountStatus: 'active',
                stripeAccountRequirementsStatus: 'complete',
            });

            await store.addStudioAssignment({
                studioId: 'studioId',
                userId: userId,
                isPrimaryContact: true,
                role: 'admin',
            });
        });

        it('should create a link to manage the studio account and return it', async () => {
            stripeMock.createAccountLink.mockResolvedValueOnce({
                url: 'account_link',
            });

            const result = await controller.createManageStoreAccountLink({
                studioId: 'studioId',
                userId: userId,
            });

            expect(result).toEqual(
                success({
                    url: 'account_link',
                })
            );

            expect(stripeMock.createAccountLink).toHaveBeenCalledWith({
                account: 'accountId',
                refresh_url: 'https://return-url/',
                return_url: 'https://return-url/',
                type: 'account_update',
            });
        });

        it('should create a link to onboard the studio if the requirements are incomplete', async () => {
            stripeMock.createAccountLink.mockResolvedValueOnce({
                url: 'account_link',
            });

            await store.updateStudio({
                id: 'studioId',
                comId: 'comId1',
                displayName: 'studio',
                logoUrl: 'https://example.com/logo.png',
                playerConfig: {
                    ab1BootstrapURL: 'https://example.com/ab1',
                },
                subscriptionId: 'sub1',
                subscriptionStatus: 'active',
                subscriptionPeriodStartMs: 100,
                subscriptionPeriodEndMs: 1000,
                stripeAccountId: 'accountId',
                stripeAccountStatus: 'active',
                stripeAccountRequirementsStatus: 'incomplete',
            });

            const result = await controller.createManageStoreAccountLink({
                studioId: 'studioId',
                userId: userId,
            });

            expect(result).toEqual(
                success({
                    url: 'account_link',
                })
            );

            expect(stripeMock.createAccountLink).toHaveBeenCalledWith({
                account: 'accountId',
                refresh_url: 'https://return-url/',
                return_url: 'https://return-url/',
                type: 'account_onboarding',
            });
        });

        it('should create a new account for the studio if it doesnt have one', async () => {
            stripeMock.createAccount.mockResolvedValueOnce({
                id: 'accountId',
                requirements: {
                    currently_due: ['requirement1'],
                    current_deadline: null,
                    disabled_reason: null,
                    errors: [],
                    eventually_due: [],
                    past_due: [],
                    pending_verification: [],
                },
                charges_enabled: false,
            });

            stripeMock.createAccountLink.mockResolvedValueOnce({
                url: 'account_link',
            });

            await store.updateStudio({
                id: 'studioId',
                comId: 'comId1',
                displayName: 'studio',
                logoUrl: 'https://example.com/logo.png',
                playerConfig: {
                    ab1BootstrapURL: 'https://example.com/ab1',
                },
                subscriptionId: 'sub1',
                subscriptionStatus: 'active',
                subscriptionPeriodStartMs: 100,
                subscriptionPeriodEndMs: 1000,
                stripeAccountId: null,
                stripeAccountStatus: null,
                stripeAccountRequirementsStatus: null,
            });

            const result = await controller.createManageStoreAccountLink({
                studioId: 'studioId',
                userId: userId,
            });

            expect(result).toEqual(
                success({
                    url: 'account_link',
                })
            );

            await expect(store.getStudioById('studioId')).resolves.toEqual({
                id: 'studioId',
                comId: 'comId1',
                displayName: 'studio',
                logoUrl: 'https://example.com/logo.png',
                playerConfig: {
                    ab1BootstrapURL: 'https://example.com/ab1',
                },
                subscriptionId: 'sub1',
                subscriptionStatus: 'active',
                subscriptionPeriodStartMs: 100,
                subscriptionPeriodEndMs: 1000,
                stripeAccountId: 'accountId',
                stripeAccountStatus: 'pending',
                stripeAccountRequirementsStatus: 'incomplete',
            });

            expect(stripeMock.createAccount).toHaveBeenCalledWith({
                controller: {
                    fees: {
                        payer: 'account',
                    },
                    losses: {
                        payments: 'stripe',
                    },
                    requirement_collection: 'stripe',
                    stripe_dashboard: {
                        type: 'full',
                    },
                },
                metadata: {
                    studioId: 'studioId',
                },
            });
            expect(stripeMock.createAccountLink).toHaveBeenCalledWith({
                account: 'accountId',
                refresh_url: 'https://return-url/',
                return_url: 'https://return-url/',
                type: 'account_onboarding',
            });
        });

        it('should return not_authorized if store features are not allowed', async () => {
            store.subscriptionConfiguration = merge(
                createTestSubConfiguration(),
                {
                    subscriptions: [
                        {
                            id: 'sub1',
                            eligibleProducts: [],
                            product: '',
                            featureList: [],
                            tier: 'tier1',
                            creditExpiration: 'never-expire',
                        },
                    ],
                    tiers: {
                        tier1: {
                            features: merge(allowAllFeatures(), {
                                store: {
                                    allowed: false,
                                },
                            } as Partial<FeaturesConfiguration>),
                        },
                    },
                } as Partial<SubscriptionConfiguration>
            );

            stripeMock.createAccountLink.mockResolvedValueOnce({
                url: 'account_link',
            });

            const result = await controller.createManageStoreAccountLink({
                studioId: 'studioId',
                userId: userId,
            });

            expect(result).toEqual(
                failure({
                    errorCode: 'not_authorized',
                    errorMessage:
                        'You are not authorized to perform this action.',
                })
            );

            expect(stripeMock.createAccountLink).not.toHaveBeenCalled();
        });

        it('should return not_authorized if the user is not a member of the studio', async () => {
            stripeMock.createAccountLink.mockResolvedValueOnce({
                url: 'account_link',
            });

            const result = await controller.createManageStoreAccountLink({
                studioId: 'studioId',
                userId: 'wrongUserId',
            });

            expect(result).toEqual(
                failure({
                    errorCode: 'not_authorized',
                    errorMessage:
                        'You are not authorized to perform this action.',
                })
            );

            expect(stripeMock.createAccountLink).not.toHaveBeenCalled();
        });

        it('should return not_authorized if the user is not an admin in the studio', async () => {
            stripeMock.createAccountLink.mockResolvedValueOnce({
                url: 'account_link',
            });

            await store.saveNewUser({
                id: 'wrongUserId',
                email: 'test2@example.com',
                phoneNumber: null,
                allSessionRevokeTimeMs: null,
                currentLoginRequestId: null,
            });

            await store.addStudioAssignment({
                studioId: 'studioId',
                userId: 'wrongUserId',
                isPrimaryContact: false,
                role: 'member',
            });

            const result = await controller.createManageStoreAccountLink({
                studioId: 'studioId',
                userId: 'wrongUserId',
            });

            expect(result).toEqual(
                failure({
                    errorCode: 'not_authorized',
                    errorMessage:
                        'You are not authorized to perform this action.',
                })
            );

            expect(stripeMock.createAccountLink).not.toHaveBeenCalled();
        });

        it('should return studio_not_found if the studio does not exist', async () => {
            stripeMock.createAccountLink.mockResolvedValueOnce({
                url: 'account_link',
            });

            const result = await controller.createManageStoreAccountLink({
                studioId: 'missingStudio',
                userId: userId,
            });

            expect(result).toEqual(
                failure({
                    errorCode: 'studio_not_found',
                    errorMessage: 'The given studio was not found.',
                })
            );

            expect(stripeMock.createAccountLink).not.toHaveBeenCalled();
        });
    });

    describe('createManageXpAccountLink()', () => {
        beforeEach(async () => {
            store.subscriptionConfiguration = createTestSubConfiguration();
            nowMock.mockReturnValue(101);

            const user = await store.findUser(userId);
            await store.saveUser({
                ...user,
                stripeAccountId: 'accountId',
                stripeAccountStatus: 'active',
                stripeAccountRequirementsStatus: 'complete',
            });
        });

        it('should create a link to manage the stripe account and return it', async () => {
            stripeMock.createAccountLink.mockResolvedValueOnce({
                url: 'account_link',
            });

            const result = await controller.createManageXpAccountLink({
                userId: userId,
            });

            expect(result).toEqual(
                success({
                    url: 'account_link',
                })
            );

            expect(stripeMock.createAccountLink).toHaveBeenCalledWith({
                account: 'accountId',
                refresh_url: 'https://return-url/',
                return_url: 'https://return-url/',
                type: 'account_onboarding',
            });

            const user = await store.findUser(userId);
            expect(user.stripeAccountId).toBe('accountId');
            expect(user.stripeAccountRequirementsStatus).toBe('complete');
            expect(user.stripeAccountStatus).toBe('active');
        });

        it('should create a link to onboard the user if the requirements are incomplete', async () => {
            stripeMock.createAccountLink.mockResolvedValueOnce({
                url: 'account_link',
            });

            const user = await store.findUser(userId);
            await store.saveUser({
                ...user,
                stripeAccountId: 'accountId',
                stripeAccountStatus: 'active',
                stripeAccountRequirementsStatus: 'incomplete',
            });

            const result = await controller.createManageXpAccountLink({
                userId: userId,
            });

            expect(result).toEqual(
                success({
                    url: 'account_link',
                })
            );

            expect(stripeMock.createAccountLink).toHaveBeenCalledWith({
                account: 'accountId',
                refresh_url: 'https://return-url/',
                return_url: 'https://return-url/',
                type: 'account_onboarding',
            });
        });

        it('should create a new stripe account for the studio if it doesnt have one', async () => {
            stripeMock.createAccount.mockResolvedValueOnce({
                id: 'accountId',
                requirements: {
                    currently_due: ['requirement1'],
                    current_deadline: null,
                    disabled_reason: null,
                    errors: [],
                    eventually_due: [],
                    past_due: [],
                    pending_verification: [],
                },
                charges_enabled: false,
            });

            stripeMock.createAccountLink.mockResolvedValueOnce({
                url: 'account_link',
            });

            const user = await store.findUser(userId);
            await store.saveUser({
                ...user,
                stripeAccountId: null,
                stripeAccountStatus: null,
                stripeAccountRequirementsStatus: null,
            });

            const result = await controller.createManageXpAccountLink({
                userId: userId,
            });

            expect(result).toEqual(
                success({
                    url: 'account_link',
                })
            );

            await expect(store.findUser(userId)).resolves.toEqual({
                ...user,
                stripeAccountId: 'accountId',
                stripeAccountStatus: 'pending',
                stripeAccountRequirementsStatus: 'incomplete',
            });

            expect(stripeMock.createAccount).toHaveBeenCalledWith({
                controller: {
                    fees: {
                        payer: 'application',
                    },
                    losses: {
                        payments: 'application',
                    },
                    requirement_collection: 'stripe',
                    stripe_dashboard: {
                        type: 'express',
                    },
                },
                metadata: {
                    userId: userId,
                },
            });
            expect(stripeMock.createAccountLink).toHaveBeenCalledWith({
                account: 'accountId',
                refresh_url: 'https://return-url/',
                return_url: 'https://return-url/',
                type: 'account_onboarding',
            });
        });

        it('should create a new financial account for the studio if it doesnt have one', async () => {
            stripeMock.createAccountLink.mockResolvedValueOnce({
                url: 'account_link',
            });

            const user = await store.findUser(userId);
            await store.saveUser({
                ...user,
            });

            const result = await controller.createManageXpAccountLink({
                userId: userId,
            });

            expect(result).toEqual(
                success({
                    url: 'account_link',
                })
            );

            expect(store.financialAccounts).toEqual([
                {
                    id: '1',
                    userId: userId,
                    ledger: LEDGERS.usd,
                    currency: 'usd',
                },
            ]);

            await checkAccounts(financialInterface, [
                {
                    id: 1n,
                    debits_pending: 0n,
                    debits_posted: 0n,
                    credits_pending: 0n,
                    credits_posted: 0n,
                    user_data_128: 0n,
                    user_data_64: 0n,
                    user_data_32: 0,
                    reserved: 0,
                    ledger: 1,
                    flags:
                        AccountFlags.debits_must_not_exceed_credits |
                        AccountFlags.history,
                    code: AccountCodes.liabilities_user,
                },
            ]);
        });

        it('should return user_not_found if the user does not exist', async () => {
            stripeMock.createAccountLink.mockResolvedValueOnce({
                url: 'account_link',
            });

            const result = await controller.createManageXpAccountLink({
                userId: 'missing_user_id',
            });

            expect(result).toEqual(
                failure({
                    errorCode: 'user_not_found',
                    errorMessage: 'The user was not found.',
                })
            );

            expect(stripeMock.createAccountLink).not.toHaveBeenCalled();
        });
    });

    describe('createPurchaseItemLink()', () => {
        beforeEach(async () => {
            store.subscriptionConfiguration = merge(
                createTestSubConfiguration(),
                {
                    subscriptions: [
                        {
                            id: 'sub1',
                            eligibleProducts: [],
                            product: '',
                            featureList: [],
                            tier: 'tier1',
                            creditExpiration: 'never-expire',
                        },
                    ],
                    tiers: {
                        tier1: {
                            features: merge(allowAllFeatures(), {
                                store: {
                                    allowed: true,
                                    currencyLimits: {
                                        usd: {
                                            maxCost: 10000,
                                            minCost: 10,
                                            fee: {
                                                type: 'fixed',
                                                amount: 10,
                                            },
                                        },
                                    },
                                },
                            } as Partial<FeaturesConfiguration>),
                        },
                    },
                } as Partial<SubscriptionConfiguration>
            );

            nowMock.mockReturnValue(101);

            await store.addStudio({
                id: 'studioId',
                comId: 'comId1',
                displayName: 'studio',
                logoUrl: 'https://example.com/logo.png',
                playerConfig: {
                    ab1BootstrapURL: 'https://example.com/ab1',
                },
                subscriptionId: 'sub1',
                subscriptionStatus: 'active',
                subscriptionPeriodStartMs: 100,
                subscriptionPeriodEndMs: 1000,
                stripeAccountId: 'accountId',
                stripeAccountStatus: 'active',
                stripeAccountRequirementsStatus: 'complete',
            });

            await store.addRecord({
                name: 'studioId',
                studioId: 'studioId',
                ownerId: null,
                secretHashes: [],
                secretSalt: 'secret',
            });

            await purchasableItemsStore.putItem('studioId', {
                address: 'item1',
                name: 'Item 1',
                description: 'Description 1',
                imageUrls: [],
                currency: 'usd',
                cost: 100,
                roleName: 'myRole',
                taxCode: null,
                roleGrantTimeMs: null,
                markers: [PUBLIC_READ_MARKER],
            });
        });

        it('should create a new checkout session', async () => {
            stripeMock.createCheckoutSession.mockResolvedValueOnce({
                url: 'checkout_url',
                id: 'checkout_id',
                payment_status: 'unpaid',
                status: 'open',
            });

            const user = await store.findUser(userId);

            const result = await controller.createPurchaseItemLink({
                userId: userId,
                item: {
                    recordName: 'studioId',
                    address: 'item1',
                    expectedCost: 100,
                    currency: 'usd',
                },
                returnUrl: 'return-url',
                successUrl: 'success-url',
                instances: [],
            });

            expect(result).toEqual({
                success: true,
                url: 'checkout_url',
                sessionId: expect.any(String),
            });

            expect(stripeMock.createCheckoutSession).toHaveBeenCalledWith({
                mode: 'payment',
                line_items: [
                    {
                        price_data: {
                            currency: 'usd',
                            unit_amount: 100,
                            product_data: {
                                name: 'Item 1',
                                description: 'Description 1',
                                images: [],
                                metadata: {
                                    recordName: 'studioId',
                                    address: 'item1',
                                },
                            },
                        },
                        quantity: 1,
                    },
                ],
                expires_at: 3600,
                success_url: expect.stringMatching(
                    /^https:\/\/return-url\/store\/fulfillment\//
                ),
                cancel_url: 'return-url',
                customer_email: 'test@example.com',
                metadata: {
                    userId: userId,
                    checkoutSessionId: expect.any(String),
                },
                client_reference_id: expect.any(String),
                payment_intent_data: {
                    application_fee_amount: 10,
                },
                connect: {
                    stripeAccount: 'accountId',
                },
            });

            expect(store.checkoutSessions).toEqual([
                {
                    id: expect.any(String),
                    stripeStatus: 'open',
                    stripePaymentStatus: 'unpaid',
                    paid: false,
                    stripeCheckoutSessionId: 'checkout_id',
                    invoiceId: null,
                    userId: userId,
                    fulfilledAtMs: null,
                    items: [
                        {
                            type: 'role',
                            recordName: 'studioId',
                            purchasableItemAddress: 'item1',
                            role: 'myRole',
                            roleGrantTimeMs: null,
                        },
                    ],
                },
            ]);

            await expect(store.findUser(userId)).resolves.toEqual({
                ...user,
            });
        });

        it('should support users that are not logged in', async () => {
            stripeMock.createCheckoutSession.mockResolvedValueOnce({
                url: 'checkout_url',
                id: 'checkout_id',
                payment_status: 'unpaid',
                status: 'open',
            });

            const result = await controller.createPurchaseItemLink({
                userId: null,
                item: {
                    recordName: 'studioId',
                    address: 'item1',
                    expectedCost: 100,
                    currency: 'usd',
                },
                returnUrl: 'return-url',
                successUrl: 'success-url',
                instances: [],
            });

            expect(result).toEqual({
                success: true,
                url: 'checkout_url',
                sessionId: expect.any(String),
            });

            expect(stripeMock.createCheckoutSession).toHaveBeenCalledWith({
                mode: 'payment',
                line_items: [
                    {
                        price_data: {
                            currency: 'usd',
                            unit_amount: 100,
                            product_data: {
                                name: 'Item 1',
                                description: 'Description 1',
                                images: [],
                                metadata: {
                                    recordName: 'studioId',
                                    address: 'item1',
                                },
                            },
                        },
                        quantity: 1,
                    },
                ],
                expires_at: 3600,
                success_url: expect.stringMatching(
                    /^https:\/\/return-url\/store\/fulfillment\//
                ),
                cancel_url: 'return-url',
                customer_email: null,
                metadata: {
                    userId: null,
                    checkoutSessionId: expect.any(String),
                },
                client_reference_id: expect.any(String),
                payment_intent_data: {
                    application_fee_amount: 10,
                },
                connect: {
                    stripeAccount: 'accountId',
                },
            });

            expect(store.checkoutSessions).toEqual([
                {
                    id: expect.any(String),
                    stripeStatus: 'open',
                    stripePaymentStatus: 'unpaid',
                    paid: false,
                    stripeCheckoutSessionId: 'checkout_id',
                    invoiceId: null,
                    userId: null,
                    fulfilledAtMs: null,
                    items: [
                        {
                            type: 'role',
                            recordName: 'studioId',
                            purchasableItemAddress: 'item1',
                            role: 'myRole',
                            roleGrantTimeMs: null,
                        },
                    ],
                },
            ]);
        });

        it('should be able to charge fixed application fees', async () => {
            store.subscriptionConfiguration = merge(
                createTestSubConfiguration(),
                {
                    subscriptions: [
                        {
                            id: 'sub1',
                            eligibleProducts: [],
                            product: '',
                            featureList: [],
                            tier: 'tier1',
                            creditExpiration: 'never-expire',
                        },
                    ],
                    tiers: {
                        tier1: {
                            features: merge(allowAllFeatures(), {
                                store: {
                                    allowed: true,
                                    currencyLimits: {
                                        usd: {
                                            maxCost: 10000,
                                            minCost: 10,
                                            fee: {
                                                type: 'fixed',
                                                amount: 10,
                                            },
                                        },
                                    },
                                },
                            } as Partial<FeaturesConfiguration>),
                        },
                    },
                } as Partial<SubscriptionConfiguration>
            );

            stripeMock.createCheckoutSession.mockResolvedValueOnce({
                url: 'checkout_url',
                id: 'checkout_id',
                payment_status: 'unpaid',
                status: 'open',
            });

            const user = await store.findUser(userId);
            await store.saveUser({
                ...user,
                stripeCustomerId: 'customer_id',
            });

            const result = await controller.createPurchaseItemLink({
                userId: userId,
                item: {
                    recordName: 'studioId',
                    address: 'item1',
                    expectedCost: 100,
                    currency: 'usd',
                },
                returnUrl: 'return-url',
                successUrl: 'success-url',
                instances: [],
            });

            expect(result).toEqual({
                success: true,
                url: 'checkout_url',
                sessionId: expect.any(String),
            });

            expect(stripeMock.createCheckoutSession).toHaveBeenCalledWith({
                mode: 'payment',
                line_items: [
                    {
                        price_data: {
                            currency: 'usd',
                            unit_amount: 100,
                            product_data: {
                                name: 'Item 1',
                                description: 'Description 1',
                                images: [],
                                metadata: {
                                    recordName: 'studioId',
                                    address: 'item1',
                                },
                            },
                        },
                        quantity: 1,
                    },
                ],
                expires_at: 3600,
                success_url: expect.stringMatching(
                    /^https:\/\/return-url\/store\/fulfillment\//
                ),
                cancel_url: 'return-url',
                customer_email: 'test@example.com',
                metadata: {
                    userId: userId,
                    checkoutSessionId: expect.any(String),
                },
                client_reference_id: expect.any(String),
                payment_intent_data: {
                    application_fee_amount: 10,
                },
                connect: {
                    stripeAccount: 'accountId',
                },
            });

            expect(store.checkoutSessions).toEqual([
                {
                    id: expect.any(String),
                    stripeStatus: 'open',
                    stripePaymentStatus: 'unpaid',
                    paid: false,
                    stripeCheckoutSessionId: 'checkout_id',
                    invoiceId: null,
                    userId: userId,
                    fulfilledAtMs: null,
                    items: [
                        {
                            type: 'role',
                            recordName: 'studioId',
                            purchasableItemAddress: 'item1',
                            role: 'myRole',
                            roleGrantTimeMs: null,
                        },
                    ],
                },
            ]);
        });

        it('should be able to charge percentage application fees', async () => {
            store.subscriptionConfiguration = merge(
                createTestSubConfiguration(),
                {
                    subscriptions: [
                        {
                            id: 'sub1',
                            eligibleProducts: [],
                            product: '',
                            featureList: [],
                            tier: 'tier1',
                            creditExpiration: 'never-expire',
                        },
                    ],
                    tiers: {
                        tier1: {
                            features: merge(allowAllFeatures(), {
                                store: {
                                    allowed: true,
                                    currencyLimits: {
                                        usd: {
                                            maxCost: 10000,
                                            minCost: 10,
                                            fee: {
                                                type: 'percent',
                                                percent: 15,
                                            },
                                        },
                                    },
                                },
                            } as Partial<FeaturesConfiguration>),
                        },
                    },
                } as Partial<SubscriptionConfiguration>
            );

            stripeMock.createCheckoutSession.mockResolvedValueOnce({
                url: 'checkout_url',
                id: 'checkout_id',
                payment_status: 'unpaid',
                status: 'open',
            });

            const user = await store.findUser(userId);
            await store.saveUser({
                ...user,
                stripeCustomerId: 'customer_id',
            });

            const result = await controller.createPurchaseItemLink({
                userId: userId,
                item: {
                    recordName: 'studioId',
                    address: 'item1',
                    expectedCost: 100,
                    currency: 'usd',
                },
                returnUrl: 'return-url',
                successUrl: 'success-url',
                instances: [],
            });

            expect(result).toEqual({
                success: true,
                url: 'checkout_url',
                sessionId: expect.any(String),
            });

            expect(stripeMock.createCheckoutSession).toHaveBeenCalledWith({
                mode: 'payment',
                line_items: [
                    {
                        price_data: {
                            currency: 'usd',
                            unit_amount: 100,
                            product_data: {
                                name: 'Item 1',
                                description: 'Description 1',
                                images: [],
                                metadata: {
                                    recordName: 'studioId',
                                    address: 'item1',
                                },
                            },
                        },
                        quantity: 1,
                    },
                ],
                expires_at: 3600,
                success_url: expect.stringMatching(
                    /^https:\/\/return-url\/store\/fulfillment\//
                ),
                cancel_url: 'return-url',
                customer_email: 'test@example.com',
                metadata: {
                    userId: userId,
                    checkoutSessionId: expect.any(String),
                },
                client_reference_id: expect.any(String),
                payment_intent_data: {
                    application_fee_amount: 15,
                },
                connect: {
                    stripeAccount: 'accountId',
                },
            });

            expect(store.checkoutSessions).toEqual([
                {
                    id: expect.any(String),
                    stripeStatus: 'open',
                    stripePaymentStatus: 'unpaid',
                    paid: false,
                    stripeCheckoutSessionId: 'checkout_id',
                    invoiceId: null,
                    userId: userId,
                    fulfilledAtMs: null,
                    items: [
                        {
                            type: 'role',
                            recordName: 'studioId',
                            purchasableItemAddress: 'item1',
                            role: 'myRole',
                            roleGrantTimeMs: null,
                        },
                    ],
                },
            ]);
        });

        it('should round partial cents from the application fee up', async () => {
            store.subscriptionConfiguration = merge(
                createTestSubConfiguration(),
                {
                    subscriptions: [
                        {
                            id: 'sub1',
                            eligibleProducts: [],
                            product: '',
                            featureList: [],
                            tier: 'tier1',
                            creditExpiration: 'never-expire',
                        },
                    ],
                    tiers: {
                        tier1: {
                            features: merge(allowAllFeatures(), {
                                store: {
                                    allowed: true,
                                    currencyLimits: {
                                        usd: {
                                            maxCost: 10000,
                                            minCost: 10,
                                            fee: {
                                                type: 'percent',
                                                percent: 15,
                                            },
                                        },
                                    },
                                },
                            } as Partial<FeaturesConfiguration>),
                        },
                    },
                } as Partial<SubscriptionConfiguration>
            );

            stripeMock.createCheckoutSession.mockResolvedValueOnce({
                url: 'checkout_url',
                id: 'checkout_id',
                payment_status: 'unpaid',
                status: 'open',
            });

            await purchasableItemsStore.putItem('studioId', {
                address: 'item1',
                cost: 49,
            });

            const result = await controller.createPurchaseItemLink({
                userId: userId,
                item: {
                    recordName: 'studioId',
                    address: 'item1',
                    expectedCost: 49,
                    currency: 'usd',
                },
                returnUrl: 'return-url',
                successUrl: 'success-url',
                instances: [],
            });

            expect(result).toEqual({
                success: true,
                url: 'checkout_url',
                sessionId: expect.any(String),
            });

            expect(stripeMock.createCheckoutSession).toHaveBeenCalledWith({
                mode: 'payment',
                line_items: [
                    {
                        price_data: {
                            currency: 'usd',
                            unit_amount: 49,
                            product_data: {
                                name: 'Item 1',
                                description: 'Description 1',
                                images: [],
                                metadata: {
                                    recordName: 'studioId',
                                    address: 'item1',
                                },
                            },
                        },
                        quantity: 1,
                    },
                ],
                expires_at: 3600,
                success_url: expect.stringMatching(
                    /^https:\/\/return-url\/store\/fulfillment\//
                ),
                cancel_url: 'return-url',
                customer_email: 'test@example.com',
                metadata: {
                    userId: userId,
                    checkoutSessionId: expect.any(String),
                },
                client_reference_id: expect.any(String),
                payment_intent_data: {
                    // 49 * 0.15 = 7.35 rounds up 8
                    application_fee_amount: 8,
                },
                connect: {
                    stripeAccount: 'accountId',
                },
            });

            expect(store.checkoutSessions).toEqual([
                {
                    id: expect.any(String),
                    stripeStatus: 'open',
                    stripePaymentStatus: 'unpaid',
                    paid: false,
                    stripeCheckoutSessionId: 'checkout_id',
                    invoiceId: null,
                    userId: userId,
                    fulfilledAtMs: null,
                    items: [
                        {
                            type: 'role',
                            recordName: 'studioId',
                            purchasableItemAddress: 'item1',
                            role: 'myRole',
                            roleGrantTimeMs: null,
                        },
                    ],
                },
            ]);
        });

        it('should return price_does_not_match if the expected cost doesnt match the item cost', async () => {
            stripeMock.createCheckoutSession.mockResolvedValueOnce({
                url: 'checkout_url',
                id: 'checkout_id',
                payment_status: 'unpaid',
                status: 'open',
            });

            const user = await store.findUser(userId);
            await store.saveUser({
                ...user,
                stripeCustomerId: 'customer_id',
            });

            const result = await controller.createPurchaseItemLink({
                userId: userId,
                item: {
                    recordName: 'studioId',
                    address: 'item1',
                    expectedCost: 999,
                    currency: 'usd',
                },
                returnUrl: 'return-url',
                successUrl: 'success-url',
                instances: [],
            });

            expect(result).toEqual({
                success: false,
                errorCode: 'price_does_not_match',
                errorMessage:
                    'The expected price does not match the actual price of the item.',
            });

            expect(stripeMock.createCheckoutSession).not.toHaveBeenCalled();
            expect(store.checkoutSessions).toEqual([]);
        });

        it('should return price_does_not_match if the currency doesnt match the item currency', async () => {
            stripeMock.createCheckoutSession.mockResolvedValueOnce({
                url: 'checkout_url',
                id: 'checkout_id',
                payment_status: 'unpaid',
                status: 'open',
            });

            const user = await store.findUser(userId);
            await store.saveUser({
                ...user,
                stripeCustomerId: 'customer_id',
            });

            const result = await controller.createPurchaseItemLink({
                userId: userId,
                item: {
                    recordName: 'studioId',
                    address: 'item1',
                    expectedCost: 100,
                    currency: 'wrong',
                },
                returnUrl: 'return-url',
                successUrl: 'success-url',
                instances: [],
            });

            expect(result).toEqual({
                success: false,
                errorCode: 'price_does_not_match',
                errorMessage:
                    'The expected price does not match the actual price of the item.',
            });

            expect(stripeMock.createCheckoutSession).not.toHaveBeenCalled();
            expect(store.checkoutSessions).toEqual([]);
        });

        it('should return store_disabled if store subscription doesnt allow store features', async () => {
            store.subscriptionConfiguration = merge(
                createTestSubConfiguration(),
                {
                    subscriptions: [
                        {
                            id: 'sub1',
                            eligibleProducts: [],
                            product: '',
                            featureList: [],
                            tier: 'tier1',
                            creditExpiration: 'never-expire',
                        },
                    ],
                    tiers: {
                        tier1: {
                            features: merge(allowAllFeatures(), {
                                store: {
                                    allowed: false,
                                },
                            } as Partial<FeaturesConfiguration>),
                        },
                    },
                } as Partial<SubscriptionConfiguration>
            );

            stripeMock.createCheckoutSession.mockResolvedValueOnce({
                url: 'checkout_url',
                id: 'checkout_id',
                payment_status: 'unpaid',
                status: 'open',
            });

            const user = await store.findUser(userId);
            await store.saveUser({
                ...user,
                stripeCustomerId: 'customer_id',
            });

            const result = await controller.createPurchaseItemLink({
                userId: userId,
                item: {
                    recordName: 'studioId',
                    address: 'item1',
                    expectedCost: 100,
                    currency: 'usd',
                },
                returnUrl: 'return-url',
                successUrl: 'success-url',
                instances: [],
            });

            expect(result).toEqual({
                success: false,
                errorCode: 'store_disabled',
                errorMessage:
                    'The store you are trying to purchase from is disabled.',
            });

            expect(stripeMock.createCheckoutSession).not.toHaveBeenCalled();
            expect(store.checkoutSessions).toEqual([]);
        });

        it('should return store_disabled if the store doesnt have a stripe account', async () => {
            stripeMock.createCheckoutSession.mockResolvedValueOnce({
                url: 'checkout_url',
                id: 'checkout_id',
                payment_status: 'unpaid',
                status: 'open',
            });

            const user = await store.findUser(userId);
            await store.saveUser({
                ...user,
                stripeCustomerId: 'customer_id',
            });

            const studio = await store.getStudioById('studioId');
            await store.updateStudio({
                ...studio,
                stripeAccountId: null,
                stripeAccountStatus: null,
                stripeAccountRequirementsStatus: null,
            });

            const result = await controller.createPurchaseItemLink({
                userId: userId,
                item: {
                    recordName: 'studioId',
                    address: 'item1',
                    expectedCost: 100,
                    currency: 'usd',
                },
                returnUrl: 'return-url',
                successUrl: 'success-url',
                instances: [],
            });

            expect(result).toEqual({
                success: false,
                errorCode: 'store_disabled',
                errorMessage:
                    'The store you are trying to purchase from is disabled.',
            });

            expect(stripeMock.createCheckoutSession).not.toHaveBeenCalled();
            expect(store.checkoutSessions).toEqual([]);
        });

        it('should return store_disabled if the store doesnt have an active status', async () => {
            stripeMock.createCheckoutSession.mockResolvedValueOnce({
                url: 'checkout_url',
                id: 'checkout_id',
                payment_status: 'unpaid',
                status: 'open',
            });

            const user = await store.findUser(userId);
            await store.saveUser({
                ...user,
                stripeCustomerId: 'customer_id',
            });

            const studio = await store.getStudioById('studioId');
            await store.updateStudio({
                ...studio,
                stripeAccountId: 'account_id',
                stripeAccountStatus: 'pending',
                stripeAccountRequirementsStatus: 'complete',
            });

            const result = await controller.createPurchaseItemLink({
                userId: userId,
                item: {
                    recordName: 'studioId',
                    address: 'item1',
                    expectedCost: 100,
                    currency: 'usd',
                },
                returnUrl: 'return-url',
                successUrl: 'success-url',
                instances: [],
            });

            expect(result).toEqual({
                success: false,
                errorCode: 'store_disabled',
                errorMessage:
                    'The store you are trying to purchase from is disabled.',
            });

            expect(stripeMock.createCheckoutSession).not.toHaveBeenCalled();
            expect(store.checkoutSessions).toEqual([]);
        });

        it('should return currency_not_supported if the subscription doesnt have limits for it', async () => {
            store.subscriptionConfiguration = merge(
                createTestSubConfiguration(),
                {
                    subscriptions: [
                        {
                            id: 'sub1',
                            eligibleProducts: [],
                            product: '',
                            featureList: [],
                            tier: 'tier1',
                            creditExpiration: 'never-expire',
                        },
                    ],
                    tiers: {
                        tier1: {
                            features: merge(allowAllFeatures(), {
                                store: {
                                    allowed: true,
                                    currencyLimits: {
                                        usd: {
                                            maxCost: 10000,
                                            minCost: 10,
                                        },
                                    },
                                },
                            } as Partial<FeaturesConfiguration>),
                        },
                    },
                } as Partial<SubscriptionConfiguration>
            );

            await purchasableItemsStore.putItem('studioId', {
                address: 'item1',
                currency: 'eur',
            });

            stripeMock.createCheckoutSession.mockResolvedValueOnce({
                url: 'checkout_url',
                id: 'checkout_id',
                payment_status: 'unpaid',
                status: 'open',
            });

            const user = await store.findUser(userId);
            await store.saveUser({
                ...user,
                stripeCustomerId: 'customer_id',
            });

            const result = await controller.createPurchaseItemLink({
                userId: userId,
                item: {
                    recordName: 'studioId',
                    address: 'item1',
                    expectedCost: 100,
                    currency: 'eur',
                },
                returnUrl: 'return-url',
                successUrl: 'success-url',
                instances: [],
            });

            expect(result).toEqual({
                success: false,
                errorCode: 'currency_not_supported',
                errorMessage: 'The currency is not supported.',
            });

            expect(stripeMock.createCheckoutSession).not.toHaveBeenCalled();
            expect(store.checkoutSessions).toEqual([]);
        });

        it('should return subscription_limit_reached if the item cost is greater than the max cost for the subscription', async () => {
            store.subscriptionConfiguration = merge(
                createTestSubConfiguration(),
                {
                    subscriptions: [
                        {
                            id: 'sub1',
                            eligibleProducts: [],
                            product: '',
                            featureList: [],
                            tier: 'tier1',
                            creditExpiration: 'never-expire',
                        },
                    ],
                    tiers: {
                        tier1: {
                            features: merge(allowAllFeatures(), {
                                store: {
                                    allowed: true,
                                    currencyLimits: {
                                        usd: {
                                            maxCost: 10000,
                                            minCost: 10,
                                        },
                                    },
                                },
                            } as Partial<FeaturesConfiguration>),
                        },
                    },
                } as Partial<SubscriptionConfiguration>
            );

            await purchasableItemsStore.putItem('studioId', {
                address: 'item1',
                cost: 10001,
            });

            stripeMock.createCheckoutSession.mockResolvedValueOnce({
                url: 'checkout_url',
                id: 'checkout_id',
                payment_status: 'unpaid',
                status: 'open',
            });

            const user = await store.findUser(userId);
            await store.saveUser({
                ...user,
                stripeCustomerId: 'customer_id',
            });

            const result = await controller.createPurchaseItemLink({
                userId: userId,
                item: {
                    recordName: 'studioId',
                    address: 'item1',
                    expectedCost: 10001,
                    currency: 'usd',
                },
                returnUrl: 'return-url',
                successUrl: 'success-url',
                instances: [],
            });

            expect(result).toEqual({
                success: false,
                errorCode: 'subscription_limit_reached',
                errorMessage:
                    'The item you are trying to purchase has a price that is not allowed.',
            });

            expect(stripeMock.createCheckoutSession).not.toHaveBeenCalled();
            expect(store.checkoutSessions).toEqual([]);
        });

        it('should return server_error if the application fee is greater than the item cost', async () => {
            store.subscriptionConfiguration = merge(
                createTestSubConfiguration(),
                {
                    subscriptions: [
                        {
                            id: 'sub1',
                            eligibleProducts: [],
                            product: '',
                            featureList: [],
                            tier: 'tier1',
                            creditExpiration: 'never-expire',
                        },
                    ],
                    tiers: {
                        tier1: {
                            features: merge(allowAllFeatures(), {
                                store: {
                                    allowed: true,
                                    currencyLimits: {
                                        usd: {
                                            maxCost: 10000,
                                            minCost: 10,
                                            fee: {
                                                type: 'fixed',
                                                amount: 100,
                                            },
                                        },
                                    },
                                },
                            } as Partial<FeaturesConfiguration>),
                        },
                    },
                } as Partial<SubscriptionConfiguration>
            );

            await purchasableItemsStore.putItem('studioId', {
                address: 'item1',
                cost: 10,
            });

            stripeMock.createCheckoutSession.mockResolvedValueOnce({
                url: 'checkout_url',
                id: 'checkout_id',
                payment_status: 'unpaid',
                status: 'open',
            });

            const user = await store.findUser(userId);
            await store.saveUser({
                ...user,
                stripeCustomerId: 'customer_id',
            });

            const result = await controller.createPurchaseItemLink({
                userId: userId,
                item: {
                    recordName: 'studioId',
                    address: 'item1',
                    expectedCost: 10,
                    currency: 'usd',
                },
                returnUrl: 'return-url',
                successUrl: 'success-url',
                instances: [],
            });

            expect(result).toEqual({
                success: false,
                errorCode: 'server_error',
                errorMessage:
                    'The application fee is greater than the cost of the item.',
            });

            expect(stripeMock.createCheckoutSession).not.toHaveBeenCalled();
            expect(store.checkoutSessions).toEqual([]);
        });

        it('should return not_authorized if the user does not have the purchase permission for the item', async () => {
            await purchasableItemsStore.putItem('studioId', {
                address: 'item1',
                name: 'Item 1',
                description: 'Description 1',
                imageUrls: [],
                currency: 'usd',
                cost: 100,
                roleName: 'myRole',
                taxCode: null,
                roleGrantTimeMs: null,
                markers: [PRIVATE_MARKER],
            });

            stripeMock.createCheckoutSession.mockResolvedValueOnce({
                url: 'checkout_url',
                id: 'checkout_id',
                payment_status: 'unpaid',
                status: 'open',
            });

            stripeMock.createCustomer.mockResolvedValueOnce({
                id: 'customer_id',
            });

            const result = await controller.createPurchaseItemLink({
                userId: userId,
                item: {
                    recordName: 'studioId',
                    address: 'item1',
                    expectedCost: 100,
                    currency: 'usd',
                },
                returnUrl: 'return-url',
                successUrl: 'success-url',
                instances: [],
            });

            expect(result).toEqual({
                success: false,
                errorCode: 'not_authorized',
                errorMessage: 'You are not authorized to perform this action.',
                reason: {
                    type: 'missing_permission',
                    recordName: 'studioId',
                    resourceKind: 'purchasableItem',
                    resourceId: 'item1',
                    action: 'purchase',
                    subjectType: 'user',
                    subjectId: userId,
                },
            });

            expect(stripeMock.createCheckoutSession).not.toHaveBeenCalled();
            expect(stripeMock.createCustomer).not.toHaveBeenCalled();
            expect(store.checkoutSessions).toEqual([]);
        });

        it('should return not_authorized if the inst does not have the purchase permission for the item', async () => {
            await store.addStudioAssignment({
                studioId: 'studioId',
                userId: userId,
                isPrimaryContact: true,
                role: 'admin',
            });
            await purchasableItemsStore.putItem('studioId', {
                address: 'item1',
                name: 'Item 1',
                description: 'Description 1',
                imageUrls: [],
                currency: 'usd',
                cost: 100,
                roleName: 'myRole',
                taxCode: null,
                roleGrantTimeMs: null,
                markers: [PRIVATE_MARKER],
            });

            stripeMock.createCheckoutSession.mockResolvedValueOnce({
                url: 'checkout_url',
                id: 'checkout_id',
                payment_status: 'unpaid',
                status: 'open',
            });

            stripeMock.createCustomer.mockResolvedValueOnce({
                id: 'customer_id',
            });

            const result = await controller.createPurchaseItemLink({
                userId: userId,
                item: {
                    recordName: 'studioId',
                    address: 'item1',
                    expectedCost: 100,
                    currency: 'usd',
                },
                returnUrl: 'return-url',
                successUrl: 'success-url',
                instances: ['myInst'],
            });

            expect(result).toEqual({
                success: false,
                errorCode: 'not_authorized',
                errorMessage: 'You are not authorized to perform this action.',
                reason: {
                    type: 'missing_permission',
                    recordName: 'studioId',
                    resourceKind: 'purchasableItem',
                    resourceId: 'item1',
                    action: 'purchase',
                    subjectType: 'inst',
                    subjectId: '/myInst',
                },
            });

            expect(stripeMock.createCheckoutSession).not.toHaveBeenCalled();
            expect(stripeMock.createCustomer).not.toHaveBeenCalled();
            expect(store.checkoutSessions).toEqual([]);
        });

        it('should return item_already_purchased if the user already has the role', async () => {
            await store.assignSubjectRole('studioId', userId, 'user', {
                role: 'myRole',
                expireTimeMs: null,
            });

            stripeMock.createCheckoutSession.mockResolvedValueOnce({
                url: 'checkout_url',
                id: 'checkout_id',
                payment_status: 'unpaid',
                status: 'open',
            });

            stripeMock.createCustomer.mockResolvedValueOnce({
                id: 'customer_id',
            });

            const result = await controller.createPurchaseItemLink({
                userId: userId,
                item: {
                    recordName: 'studioId',
                    address: 'item1',
                    expectedCost: 100,
                    currency: 'usd',
                },
                returnUrl: 'return-url',
                successUrl: 'success-url',
                instances: ['myInst'],
            });

            expect(result).toEqual({
                success: false,
                errorCode: 'item_already_purchased',
                errorMessage:
                    'You already have the role that the item would grant.',
            });

            expect(stripeMock.createCheckoutSession).not.toHaveBeenCalled();
            expect(stripeMock.createCustomer).not.toHaveBeenCalled();
            expect(store.checkoutSessions).toEqual([]);
        });
    });

    describe('getContractPricing()', () => {
        const recordName = 'recordName';

        beforeEach(async () => {
            store.subscriptionConfiguration = createTestSubConfiguration(
                (config) =>
                    config.addSubscription('sub1', (sub) =>
                        sub
                            .withTier('tier1')
                            .withAllDefaultFeatures()
                            .withContracts()
                            .withContractsCurrencyLimit('usd', {
                                maxCost: 10000,
                                minCost: 10,
                                fee: {
                                    type: 'fixed',
                                    amount: 10,
                                },
                            })
                    )
            );

            nowMock.mockReturnValue(101);

            await store.addRecord({
                name: recordName,
                ownerId: userId,
                studioId: null,
                secretHashes: [],
                secretSalt: '',
            });

            const user = await store.findUser(userId);
            await store.saveUser({
                ...user,
                subscriptionId: 'sub1',
                subscriptionStatus: 'active',
            });

            await store.saveUser({
                id: 'xpUserId',
                email: 'xpUser@example.com',
                phoneNumber: null,
                allSessionRevokeTimeMs: null,
                currentLoginRequestId: null,
                stripeAccountId: 'accountId',
                stripeAccountStatus: 'active',
                stripeAccountRequirementsStatus: 'complete',
            });

            await contractStore.putItem(recordName, {
                id: 'contract1',
                address: 'item1',
                initialValue: 100,
                holdingUserId: 'xpUserId',
                issuingUserId: userId,
                issuedAtMs: 100,
                rate: 1,
                status: 'pending',
                markers: [PRIVATE_MARKER],
            });
        });

        it('should return the pricing details for the contract', async () => {
            const result = await controller.getContractPricing({
                userId: userId,
                contract: {
                    recordName: recordName,
                    address: 'item1',
                },
                instances: [],
            });

            expect(result).toEqual(
                success({
                    currency: 'usd',
                    total: 110,
                    lineItems: [
                        {
                            name: 'Contract',
                            amount: 100,
                        },
                        {
                            name: 'Application Fee',
                            amount: 10,
                        },
                    ],
                    contract: {
                        id: 'contract1',
                        address: 'item1',
                        holdingUserId: 'xpUserId',
                        initialValue: 100,
                        issuedAtMs: 100,
                        issuingUserId: userId,
                        markers: [PRIVATE_MARKER],
                        rate: 1,
                        status: 'pending',
                    },
                })
            );
        });

        it('should support users that are not logged in for publicWrite contracts', async () => {
            await contractStore.putItem(recordName, {
                id: 'contract1',
                address: 'item1',
                initialValue: 100,
                holdingUserId: 'xpUserId',
                issuingUserId: userId,
                issuedAtMs: 100,
                rate: 1,
                status: 'pending',
                markers: [PUBLIC_WRITE_MARKER],
            });

            const result = await controller.getContractPricing({
                userId: null,
                contract: {
                    recordName: recordName,
                    address: 'item1',
                },
                instances: [],
            });

            expect(result).toEqual(
                success({
                    currency: 'usd',
                    total: 110,
                    lineItems: [
                        {
                            name: 'Contract',
                            amount: 100,
                        },
                        {
                            name: 'Application Fee',
                            amount: 10,
                        },
                    ],
                    contract: {
                        id: 'contract1',
                        address: 'item1',
                        holdingUserId: 'xpUserId',
                        initialValue: 100,
                        issuedAtMs: 100,
                        issuingUserId: userId,
                        markers: [PUBLIC_WRITE_MARKER],
                        rate: 1,
                        status: 'pending',
                    },
                })
            );
        });

        it('should return store_disabled if store subscription doesnt allow contract features', async () => {
            store.subscriptionConfiguration = createTestSubConfiguration(
                (config) =>
                    config.addSubscription('sub1', (sub) =>
                        sub.withTier('tier1').withAllDefaultFeatures()
                    )
            );

            const user = await store.findUser(userId);
            await store.saveUser({
                ...user,
                stripeCustomerId: 'customer_id',
            });

            const result = await controller.getContractPricing({
                userId: userId,
                contract: {
                    recordName: recordName,
                    address: 'item1',
                },
                instances: [],
            });

            expect(result).toEqual(
                failure({
                    errorCode: 'store_disabled',
                    errorMessage:
                        "The account you are trying to purchase the contract for doesn't have access to contracting features.",
                })
            );
        });

        it('should return subscription_limit_reached if the item cost is greater than the max cost for the subscription', async () => {
            store.subscriptionConfiguration = createTestSubConfiguration(
                (config) =>
                    config.addSubscription('sub1', (sub) =>
                        sub
                            .withTier('tier1')
                            .withAllDefaultFeatures()
                            .withContracts()
                            .withContractsCurrencyLimit('usd', {
                                maxCost: 10000,
                                minCost: 10,
                            })
                    )
            );

            await contractStore.putItem(recordName, {
                id: 'contract1',
                address: 'item1',
                initialValue: 10001,
                holdingUserId: 'xpUserId',
                issuingUserId: userId,
                issuedAtMs: 100,
                rate: 1,
                status: 'pending',
                markers: [PRIVATE_MARKER],
            });

            const user = await store.findUser(userId);
            await store.saveUser({
                ...user,
                stripeCustomerId: 'customer_id',
            });

            const result = await controller.getContractPricing({
                userId: userId,
                contract: {
                    recordName: recordName,
                    address: 'item1',
                },
                instances: [],
            });

            expect(result).toEqual(
                failure({
                    errorCode: 'subscription_limit_reached',
                    errorMessage:
                        'The contract you are trying to purchase has a price that is not allowed.',
                })
            );
        });

        it('should return not_authorized if the user does not have the purchase permission for the item', async () => {
            await contractStore.putItem(recordName, {
                id: 'contract1',
                address: 'item1',
                initialValue: 100,
                holdingUserId: 'xpUserId',
                issuingUserId: userId,
                issuedAtMs: 100,
                rate: 1,
                status: 'pending',
                markers: [PRIVATE_MARKER],
            });

            const result = await controller.getContractPricing({
                userId: 'xpUserId',
                contract: {
                    recordName: recordName,
                    address: 'item1',
                },
                instances: [],
            });

            expect(result).toEqual(
                failure({
                    success: false,
                    errorCode: 'not_authorized',
                    errorMessage:
                        'You are not authorized to perform this action.',
                    reason: {
                        type: 'missing_permission',
                        recordName: recordName,
                        resourceKind: 'contract',
                        resourceId: 'item1',
                        action: 'purchase',
                        subjectType: 'user',
                        subjectId: 'xpUserId',
                    },
                })
            );
        });

        it('should return not_authorized if the inst does not have the purchase permission for the item', async () => {
            await contractStore.putItem(recordName, {
                id: 'contract1',
                address: 'item1',
                initialValue: 100,
                holdingUserId: 'xpUserId',
                issuingUserId: userId,
                issuedAtMs: 100,
                rate: 1,
                status: 'pending',
                markers: [PRIVATE_MARKER],
            });

            const result = await controller.getContractPricing({
                userId: userId,
                contract: {
                    recordName: recordName,
                    address: 'item1',
                },
                instances: ['myInst'],
            });

            expect(result).toEqual(
                failure({
                    success: false,
                    errorCode: 'not_authorized',
                    errorMessage:
                        'You are not authorized to perform this action.',
                    reason: {
                        type: 'missing_permission',
                        recordName: recordName,
                        resourceKind: 'contract',
                        resourceId: 'item1',
                        action: 'purchase',
                        subjectType: 'inst',
                        subjectId: '/myInst',
                    },
                })
            );
        });

        it('should return item_already_purchased if the contract has a status other than pending', async () => {
            await contractStore.putItem(recordName, {
                id: 'contract1',
                address: 'item1',
                initialValue: 100,
                holdingUserId: 'xpUserId',
                issuingUserId: userId,
                issuedAtMs: 100,
                rate: 1,
                status: 'open',
                markers: [PRIVATE_MARKER],
            });

            const result = await controller.getContractPricing({
                userId: userId,
                contract: {
                    recordName: recordName,
                    address: 'item1',
                },
                instances: ['myInst'],
            });

            expect(result).toEqual(
                failure({
                    errorCode: 'item_already_purchased',
                    errorMessage: 'The contract has already been purchased.',
                })
            );
        });
    });

    describe('purchaseContract()', () => {
        const recordName = 'recordName';

        beforeEach(async () => {
            store.subscriptionConfiguration = createTestSubConfiguration(
                (config) =>
                    config.addSubscription('sub1', (sub) =>
                        sub
                            .withTier('tier1')
                            .withAllDefaultFeatures()
                            .withContracts()
                            .withContractsCurrencyLimit('usd', {
                                maxCost: 10000,
                                minCost: 10,
                                fee: {
                                    type: 'fixed',
                                    amount: 10,
                                },
                            })
                    )
            );

            nowMock.mockReturnValue(101);

            await store.addRecord({
                name: recordName,
                ownerId: userId,
                studioId: null,
                secretHashes: [],
                secretSalt: '',
            });

            const user = await store.findUser(userId);
            await store.saveUser({
                ...user,
                subscriptionId: 'sub1',
                subscriptionStatus: 'active',
            });

            await store.saveUser({
                id: 'xpUserId',
                email: 'xpUser@example.com',
                phoneNumber: null,
                allSessionRevokeTimeMs: null,
                currentLoginRequestId: null,
                stripeAccountId: 'accountId',
                stripeAccountStatus: 'active',
                stripeAccountRequirementsStatus: 'complete',
            });

            await contractStore.putItem(recordName, {
                id: 'contract1',
                address: 'item1',
                initialValue: 100,
                holdingUserId: 'xpUserId',
                issuingUserId: userId,
                issuedAtMs: 100,
                rate: 1,
                status: 'pending',
                markers: [PRIVATE_MARKER],
            });
        });

        it('should create a new checkout session', async () => {
            stripeMock.createCheckoutSession.mockResolvedValueOnce({
                url: 'checkout_url',
                id: 'checkout_id',
                payment_status: 'unpaid',
                status: 'open',
            });

            const result = await controller.purchaseContract({
                userId: userId,
                contract: {
                    recordName: recordName,
                    address: 'item1',
                    expectedCost: 110,
                    currency: 'usd',
                },
                returnUrl: 'return-url',
                successUrl: 'success-url',
                instances: [],
            });

            expect(result).toEqual(
                success({
                    url: 'checkout_url',
                    sessionId: expect.any(String),
                })
            );

            expect(stripeMock.createCheckoutSession).toHaveBeenCalledWith({
                mode: 'payment',
                line_items: [
                    // contract value
                    {
                        price_data: {
                            currency: 'usd',
                            unit_amount: 100,
                            product_data: {
                                name: 'Contract',
                                images: [],
                                metadata: {
                                    resourceKind: 'contract',
                                    recordName: recordName,
                                    address: 'item1',
                                },
                            },
                        },
                        quantity: 1,
                    },
                    // platform fee
                    {
                        price_data: {
                            currency: 'usd',
                            unit_amount: 10,
                            product_data: {
                                name: 'Application Fee',
                                images: [],
                                metadata: {
                                    fee: true,
                                    resourceKind: 'contract',
                                    recordName: recordName,
                                    address: 'item1',
                                },
                            },
                        },
                        quantity: 1,
                    },
                ],
                expires_at: 3600,
                // should redirect the user to the success URL because it is automatically fulfilled
                success_url: 'success-url',
                cancel_url: 'return-url',
                customer_email: 'test@example.com',
                metadata: {
                    userId: userId,
                    checkoutSessionId: expect.any(String),
                    transactionId: '2',
                },
                client_reference_id: expect.any(String),
                payment_intent_data: {
                    // application_fee_amount: 10,
                    transfer_group: 'contract1',
                },
                // connect: {
                //     stripeAccount: 'accountId',
                // },
            });

            expect(store.checkoutSessions).toEqual([
                {
                    id: expect.any(String),
                    stripeStatus: 'open',
                    stripePaymentStatus: 'unpaid',
                    paid: false,
                    stripeCheckoutSessionId: 'checkout_id',
                    invoiceId: null,
                    userId: userId,
                    fulfilledAtMs: null,
                    items: [
                        {
                            type: 'contract',
                            recordName: recordName,
                            contractAddress: 'item1',
                            contractId: 'contract1',
                            value: 100,
                        },
                    ],
                    transferIds: ['3', '4'],
                    transfersPending: true,
                    transactionId: '2',
                    shouldBeAutomaticallyFulfilled: true,
                },
            ]);

            checkTransfers(await financialInterface.lookupTransfers([3n, 4n]), [
                {
                    id: 3n,
                    amount: 100n,
                    code: TransferCodes.contract_payment,
                    // contract account
                    credit_account_id: 1n,
                    // Stripe account
                    debit_account_id: ACCOUNT_IDS.assets_stripe,
                    flags: TransferFlags.linked | TransferFlags.pending,
                    ledger: LEDGERS.usd,

                    user_data_128: 2n,
                },
                {
                    id: 4n,
                    amount: 10n,
                    code: TransferCodes.xp_platform_fee,
                    // contract account
                    credit_account_id: ACCOUNT_IDS.revenue_xp_platform_fees,
                    // Stripe account
                    debit_account_id: ACCOUNT_IDS.assets_stripe,
                    flags: TransferFlags.pending,
                    ledger: LEDGERS.usd,

                    user_data_128: 2n,
                },
            ]);

            await checkAccounts(financialInterface, [
                {
                    id: ACCOUNT_IDS.assets_stripe,
                    credits_posted: 0n,
                    debits_posted: 0n,
                    credits_pending: 0n,
                    debits_pending: 110n,
                },
                {
                    id: ACCOUNT_IDS.revenue_xp_platform_fees,
                    credits_posted: 0n,
                    debits_posted: 0n,
                    credits_pending: 10n,
                    debits_pending: 0n,
                },
                {
                    id: 1n,
                    credits_posted: 0n,
                    debits_posted: 0n,
                    credits_pending: 100n,
                    debits_pending: 0n,
                },
            ]);
        });

        it('should allow using the users USD account for the purchase', async () => {
            const userAccount = unwrap(
                await financialController.getOrCreateFinancialAccount({
                    userId: userId,
                    ledger: LEDGERS.usd,
                })
            );

            // Give the user 1000 USD
            unwrap(
                await financialController.internalTransaction({
                    transfers: [
                        {
                            debitAccountId: ACCOUNT_IDS.assets_cash,
                            creditAccountId: userAccount!.account.id,
                            amount: 1000n,
                            code: TransferCodes.admin_credit,
                            currency: CurrencyCodes.usd,
                        },
                    ],
                })
            );

            stripeMock.createCheckoutSession.mockResolvedValueOnce({
                url: 'checkout_url',
                id: 'checkout_id',
                payment_status: 'unpaid',
                status: 'open',
            });

            const result = await controller.purchaseContract({
                userId: userId,
                contract: {
                    recordName: recordName,
                    address: 'item1',
                    expectedCost: 110,
                    currency: 'usd',
                },
                returnUrl: 'return-url',
                successUrl: 'success-url',
                instances: [],
            });

            expect(result).toEqual(
                success({
                    sessionId: expect.any(String),
                })
            );

            expect(stripeMock.createCheckoutSession).not.toHaveBeenCalled();

            expect(store.checkoutSessions).toEqual([
                {
                    id: expect.any(String),
                    stripeStatus: 'complete',
                    stripePaymentStatus: 'no_payment_required',
                    paid: true,
                    stripeCheckoutSessionId: null,
                    invoiceId: null,
                    userId: userId,
                    fulfilledAtMs: Date.now(),
                    items: [
                        {
                            type: 'contract',
                            recordName: recordName,
                            contractAddress: 'item1',
                            contractId: 'contract1',
                            value: 100,
                        },
                    ],
                    transferIds: ['6', '7'],
                    transactionId: '5',
                    shouldBeAutomaticallyFulfilled: true,
                    transfersPending: false,
                },
            ]);

            checkTransfers(await financialInterface.lookupTransfers([6n, 7n]), [
                {
                    id: 6n,
                    amount: 100n,
                    code: TransferCodes.contract_payment,
                    // contract account
                    credit_account_id: 4n,
                    // User account
                    debit_account_id: userAccount!.account.id,
                    flags: TransferFlags.linked,
                    ledger: LEDGERS.usd,

                    user_data_128: 5n,
                },
                {
                    id: 7n,
                    amount: 10n,
                    code: TransferCodes.xp_platform_fee,
                    // revenue account
                    credit_account_id: ACCOUNT_IDS.revenue_xp_platform_fees,
                    // User account
                    debit_account_id: userAccount!.account.id,
                    flags: TransferFlags.none,
                    ledger: LEDGERS.usd,

                    user_data_128: 5n,
                },
            ]);

            await checkAccounts(financialInterface, [
                {
                    id: ACCOUNT_IDS.assets_stripe,
                    credits_posted: 0n,
                    debits_posted: 0n,
                    credits_pending: 0n,
                    debits_pending: 0n,
                },
                {
                    id: ACCOUNT_IDS.assets_cash,
                    credits_posted: 0n,
                    debits_posted: 1000n,
                    credits_pending: 0n,
                    debits_pending: 0n,
                },
                {
                    id: userAccount!.account.id,
                    credits_posted: 1000n,
                    debits_posted: 110n,
                    credits_pending: 0n,
                    debits_pending: 0n,
                },
                {
                    id: ACCOUNT_IDS.revenue_xp_platform_fees,
                    credits_posted: 10n,
                    debits_posted: 0n,
                    credits_pending: 0n,
                    debits_pending: 0n,
                },
                {
                    id: 4n,
                    code: AccountCodes.liabilities_contract,
                    credits_posted: 100n,
                    debits_posted: 0n,
                    credits_pending: 0n,
                    debits_pending: 0n,
                },
            ]);
        });

        it('should allow using the users Credits account for the purchase', async () => {
            const userAccount = unwrap(
                await financialController.getOrCreateFinancialAccount({
                    userId: userId,
                    ledger: LEDGERS.credits,
                })
            );

            // Give the user 1000 USD
            unwrap(
                await financialController.internalTransaction({
                    transfers: [
                        {
                            debitAccountId: ACCOUNT_IDS.assets_cash,
                            creditAccountId: ACCOUNT_IDS.liquidity_usd,
                            amount: 1000n,
                            code: TransferCodes.exchange,
                            currency: CurrencyCodes.usd,
                        },
                        {
                            debitAccountId: ACCOUNT_IDS.liquidity_credits,
                            creditAccountId: userAccount!.account.id,
                            amount: 1000n * USD_TO_CREDITS,
                            code: TransferCodes.admin_credit,
                            currency: CurrencyCodes.credits,
                        },
                    ],
                })
            );

            stripeMock.createCheckoutSession.mockResolvedValueOnce({
                url: 'checkout_url',
                id: 'checkout_id',
                payment_status: 'unpaid',
                status: 'open',
            });

            const result = await controller.purchaseContract({
                userId: userId,
                contract: {
                    recordName: recordName,
                    address: 'item1',
                    expectedCost: 110,
                    currency: 'usd',
                },
                returnUrl: 'return-url',
                successUrl: 'success-url',
                instances: [],
            });

            expect(result).toEqual(
                success({
                    sessionId: expect.any(String),
                })
            );

            expect(stripeMock.createCheckoutSession).not.toHaveBeenCalled();

            expect(store.checkoutSessions).toEqual([
                {
                    id: expect.any(String),
                    stripeStatus: 'complete',
                    stripePaymentStatus: 'no_payment_required',
                    paid: true,
                    stripeCheckoutSessionId: null,
                    invoiceId: null,
                    userId: userId,
                    fulfilledAtMs: expect.any(Number),
                    items: [
                        {
                            type: 'contract',
                            recordName: recordName,
                            contractAddress: 'item1',
                            contractId: 'contract1',
                            value: 100,
                        },
                    ],
                    transferIds: ['7', '8', '9'],
                    transactionId: '6',
                    shouldBeAutomaticallyFulfilled: true,
                    transfersPending: false,
                },
            ]);

            checkTransfers(
                await financialInterface.lookupTransfers([7n, 8n, 9n]),
                [
                    {
                        id: 7n,
                        amount: 110n * USD_TO_CREDITS,
                        code: TransferCodes.exchange,
                        credit_account_id: ACCOUNT_IDS.liquidity_credits,
                        debit_account_id: userAccount!.account.id,
                        flags: TransferFlags.linked,
                        ledger: LEDGERS.credits,

                        user_data_128: 6n,
                    },
                    {
                        id: 8n,
                        amount: 100n,
                        code: TransferCodes.contract_payment,
                        // contract account
                        credit_account_id: 5n,
                        // User account
                        debit_account_id: ACCOUNT_IDS.liquidity_usd,
                        flags: TransferFlags.linked,
                        ledger: LEDGERS.usd,

                        user_data_128: 6n,
                    },
                    {
                        id: 9n,
                        amount: 10n,
                        code: TransferCodes.xp_platform_fee,
                        // contract account
                        credit_account_id: ACCOUNT_IDS.revenue_xp_platform_fees,
                        // User account
                        debit_account_id: ACCOUNT_IDS.liquidity_usd,
                        flags: TransferFlags.none,
                        ledger: LEDGERS.usd,

                        user_data_128: 6n,
                    },
                ]
            );

            await checkAccounts(financialInterface, [
                {
                    id: ACCOUNT_IDS.assets_stripe,
                    credits_posted: 0n,
                    debits_posted: 0n,
                    credits_pending: 0n,
                    debits_pending: 0n,
                },
                {
                    id: ACCOUNT_IDS.assets_cash,
                    credits_posted: 0n,
                    debits_posted: 1000n,
                    credits_pending: 0n,
                    debits_pending: 0n,
                },
                {
                    id: userAccount!.account.id,
                    credits_posted: 1000n * USD_TO_CREDITS,
                    debits_posted: 110n * USD_TO_CREDITS,
                    credits_pending: 0n,
                    debits_pending: 0n,
                },
                {
                    id: ACCOUNT_IDS.revenue_xp_platform_fees,
                    credits_posted: 10n,
                    debits_posted: 0n,
                    credits_pending: 0n,
                    debits_pending: 0n,
                },
                {
                    id: 5n,
                    code: AccountCodes.liabilities_contract,
                    credits_posted: 100n,
                    debits_posted: 0n,
                    credits_pending: 0n,
                    debits_pending: 0n,
                },
                {
                    id: ACCOUNT_IDS.liquidity_credits,
                    credits_posted: 110n * USD_TO_CREDITS,
                    debits_posted: 1000n * USD_TO_CREDITS,
                    credits_pending: 0n,
                    debits_pending: 0n,
                },
                {
                    id: ACCOUNT_IDS.liquidity_usd,
                    credits_posted: 1000n,
                    debits_posted: 110n,
                    credits_pending: 0n,
                    debits_pending: 0n,
                },
            ]);
        });

        it('should support users that are not logged in for publicWrite contracts', async () => {
            await contractStore.putItem(recordName, {
                id: 'contract1',
                address: 'item1',
                initialValue: 100,
                holdingUserId: 'xpUserId',
                issuingUserId: userId,
                issuedAtMs: 100,
                rate: 1,
                status: 'pending',
                markers: [PUBLIC_WRITE_MARKER],
            });

            stripeMock.createCheckoutSession.mockResolvedValueOnce({
                url: 'checkout_url',
                id: 'checkout_id',
                payment_status: 'unpaid',
                status: 'open',
            });

            const result = await controller.purchaseContract({
                userId: null,
                contract: {
                    recordName: recordName,
                    address: 'item1',
                    expectedCost: 110,
                    currency: 'usd',
                },
                returnUrl: 'return-url',
                successUrl: 'success-url',
                instances: [],
            });

            expect(result).toEqual(
                success({
                    url: 'checkout_url',
                    sessionId: expect.any(String),
                })
            );

            expect(stripeMock.createCheckoutSession).toHaveBeenCalledWith({
                mode: 'payment',
                line_items: [
                    {
                        price_data: {
                            currency: 'usd',
                            unit_amount: 100,
                            product_data: {
                                name: 'Contract',
                                images: [],
                                metadata: {
                                    resourceKind: 'contract',
                                    recordName: recordName,
                                    address: 'item1',
                                },
                            },
                        },
                        quantity: 1,
                    },
                    {
                        price_data: {
                            currency: 'usd',
                            unit_amount: 10,
                            product_data: {
                                name: 'Application Fee',
                                images: [],
                                metadata: {
                                    fee: true,
                                    resourceKind: 'contract',
                                    recordName: recordName,
                                    address: 'item1',
                                },
                            },
                        },
                        quantity: 1,
                    },
                ],
                expires_at: 3600,
                success_url: 'success-url',
                cancel_url: 'return-url',
                customer_email: null,
                metadata: {
                    userId: null,
                    checkoutSessionId: expect.any(String),
                    transactionId: '2',
                },
                client_reference_id: expect.any(String),
                payment_intent_data: {
                    transfer_group: 'contract1',
                    // application_fee_amount: 10,
                },
                // connect: {
                //     stripeAccount: 'accountId',
                // },
            });

            expect(store.checkoutSessions).toEqual([
                {
                    id: expect.any(String),
                    stripeStatus: 'open',
                    stripePaymentStatus: 'unpaid',
                    paid: false,
                    stripeCheckoutSessionId: 'checkout_id',
                    invoiceId: null,
                    userId: null,
                    fulfilledAtMs: null,
                    items: [
                        {
                            type: 'contract',
                            recordName: recordName,
                            contractAddress: 'item1',
                            contractId: 'contract1',
                            value: 100,
                        },
                    ],
                    transferIds: ['3', '4'],
                    transfersPending: true,
                    transactionId: '2',
                    shouldBeAutomaticallyFulfilled: true,
                },
            ]);

            checkTransfers(await financialInterface.lookupTransfers([3n, 4n]), [
                {
                    id: 3n,
                    amount: 100n,
                    code: TransferCodes.contract_payment,
                    // contract account
                    credit_account_id: 1n,
                    // Stripe account
                    debit_account_id: ACCOUNT_IDS.assets_stripe,
                    flags: TransferFlags.linked | TransferFlags.pending,
                    ledger: LEDGERS.usd,

                    user_data_128: 2n,
                },
                {
                    id: 4n,
                    amount: 10n,
                    code: TransferCodes.xp_platform_fee,
                    // contract account
                    credit_account_id: ACCOUNT_IDS.revenue_xp_platform_fees,
                    // Stripe account
                    debit_account_id: ACCOUNT_IDS.assets_stripe,
                    flags: TransferFlags.pending,
                    ledger: LEDGERS.usd,

                    user_data_128: 2n,
                },
            ]);

            await checkAccounts(financialInterface, [
                {
                    id: ACCOUNT_IDS.assets_stripe,
                    credits_posted: 0n,
                    debits_posted: 0n,
                    credits_pending: 0n,
                    debits_pending: 110n,
                },
                {
                    id: ACCOUNT_IDS.revenue_xp_platform_fees,
                    credits_posted: 0n,
                    debits_posted: 0n,
                    credits_pending: 10n,
                    debits_pending: 0n,
                },
                {
                    id: 1n,
                    credits_posted: 0n,
                    debits_posted: 0n,
                    credits_pending: 100n,
                    debits_pending: 0n,
                },
            ]);
        });

        it('should automatically void the transfers when stripe fails to create a checkout session', async () => {
            store.subscriptionConfiguration = createTestSubConfiguration(
                (config) =>
                    config.addSubscription('sub1', (sub) =>
                        sub
                            .withTier('tier1')
                            .withAllDefaultFeatures()
                            .withContracts()
                            .withContractsCurrencyLimit('usd', {
                                maxCost: 10000,
                                minCost: 10,
                            })
                    )
            );

            stripeMock.createCheckoutSession.mockRejectedValueOnce(
                new Error('Stripe error')
            );

            const user = await store.findUser(userId);
            await store.saveUser({
                ...user,
                stripeCustomerId: 'customer_id',
            });

            const result = await controller.purchaseContract({
                userId: userId,
                contract: {
                    recordName: recordName,
                    address: 'item1',
                    expectedCost: 100,
                    currency: 'usd',
                },
                returnUrl: 'return-url',
                successUrl: 'success-url',
                instances: [],
            });

            expect(result).toEqual(
                failure({
                    errorCode: 'server_error',
                    errorMessage:
                        'Failed to create checkout session for contract.',
                })
            );

            expect(stripeMock.createCheckoutSession).toHaveBeenCalled();

            expect(store.checkoutSessions).toEqual([]);

            checkTransfers(await financialInterface.lookupTransfers([3n, 4n]), [
                {
                    id: 3n,
                    amount: 100n,
                    code: TransferCodes.contract_payment,
                    // contract account
                    credit_account_id: 1n,
                    // Stripe account
                    debit_account_id: ACCOUNT_IDS.assets_stripe,
                    flags: TransferFlags.pending,
                    ledger: LEDGERS.usd,

                    user_data_128: 2n,
                },
                {
                    id: 4n,
                    amount: 100n,
                    code: TransferCodes.contract_payment,
                    // contract account
                    credit_account_id: 1n,
                    // Stripe account
                    debit_account_id: ACCOUNT_IDS.assets_stripe,
                    flags: TransferFlags.void_pending_transfer,
                    ledger: LEDGERS.usd,

                    pending_id: 3n,
                    user_data_128: 2n,
                },
            ]);

            await checkAccounts(financialInterface, [
                {
                    id: ACCOUNT_IDS.assets_stripe,
                    credits_posted: 0n,
                    debits_posted: 0n,
                    credits_pending: 0n,
                    debits_pending: 0n,
                },
                {
                    id: ACCOUNT_IDS.revenue_xp_platform_fees,
                    credits_posted: 0n,
                    debits_posted: 0n,
                    credits_pending: 0n,
                    debits_pending: 0n,
                },
                {
                    id: 1n,
                    credits_posted: 0n,
                    debits_posted: 0n,
                    credits_pending: 0n,
                    debits_pending: 0n,
                },
            ]);
        });

        it('should be able to charge no fee', async () => {
            store.subscriptionConfiguration = createTestSubConfiguration(
                (config) =>
                    config.addSubscription('sub1', (sub) =>
                        sub
                            .withTier('tier1')
                            .withAllDefaultFeatures()
                            .withContracts()
                            .withContractsCurrencyLimit('usd', {
                                maxCost: 10000,
                                minCost: 10,
                            })
                    )
            );

            stripeMock.createCheckoutSession.mockResolvedValueOnce({
                url: 'checkout_url',
                id: 'checkout_id',
                payment_status: 'unpaid',
                status: 'open',
            });

            const user = await store.findUser(userId);
            await store.saveUser({
                ...user,
                stripeCustomerId: 'customer_id',
            });

            const result = await controller.purchaseContract({
                userId: userId,
                contract: {
                    recordName: recordName,
                    address: 'item1',
                    expectedCost: 100,
                    currency: 'usd',
                },
                returnUrl: 'return-url',
                successUrl: 'success-url',
                instances: [],
            });

            expect(result).toEqual(
                success({
                    url: 'checkout_url',
                    sessionId: expect.any(String),
                })
            );

            expect(stripeMock.createCheckoutSession).toHaveBeenCalledWith({
                mode: 'payment',
                line_items: [
                    {
                        price_data: {
                            currency: 'usd',
                            unit_amount: 100,
                            product_data: {
                                name: 'Contract',
                                images: [],
                                metadata: {
                                    resourceKind: 'contract',
                                    recordName: recordName,
                                    address: 'item1',
                                },
                            },
                        },
                        quantity: 1,
                    },
                ],
                expires_at: 3600,
                success_url: 'success-url',
                cancel_url: 'return-url',
                customer_email: 'test@example.com',
                metadata: {
                    userId: userId,
                    checkoutSessionId: expect.any(String),
                    transactionId: '2',
                },
                client_reference_id: expect.any(String),
                payment_intent_data: {
                    // application_fee_amount: 10,
                    transfer_group: 'contract1',
                },
                // connect: {
                //     stripeAccount: 'accountId',
                // },
            });

            expect(store.checkoutSessions).toEqual([
                {
                    id: expect.any(String),
                    stripeStatus: 'open',
                    stripePaymentStatus: 'unpaid',
                    paid: false,
                    stripeCheckoutSessionId: 'checkout_id',
                    invoiceId: null,
                    userId: userId,
                    fulfilledAtMs: null,
                    items: [
                        {
                            type: 'contract',
                            recordName: recordName,
                            contractAddress: 'item1',
                            contractId: 'contract1',
                            value: 100,
                        },
                    ],
                    transferIds: ['3'],
                    transfersPending: true,
                    transactionId: '2',
                    shouldBeAutomaticallyFulfilled: true,
                },
            ]);

            checkTransfers(await financialInterface.lookupTransfers([3n]), [
                {
                    id: 3n,
                    amount: 100n,
                    code: TransferCodes.contract_payment,
                    // contract account
                    credit_account_id: 1n,
                    // Stripe account
                    debit_account_id: ACCOUNT_IDS.assets_stripe,
                    flags: TransferFlags.pending,
                    ledger: LEDGERS.usd,

                    user_data_128: 2n,
                },
            ]);

            await checkAccounts(financialInterface, [
                {
                    id: ACCOUNT_IDS.assets_stripe,
                    credits_posted: 0n,
                    debits_posted: 0n,
                    credits_pending: 0n,
                    debits_pending: 100n,
                },
                {
                    id: ACCOUNT_IDS.revenue_xp_platform_fees,
                    credits_posted: 0n,
                    debits_posted: 0n,
                    credits_pending: 0n,
                    debits_pending: 0n,
                },
                {
                    id: 1n,
                    credits_posted: 0n,
                    debits_posted: 0n,
                    credits_pending: 100n,
                    debits_pending: 0n,
                },
            ]);
        });

        it('should be able to charge fixed application fees', async () => {
            store.subscriptionConfiguration = createTestSubConfiguration(
                (config) =>
                    config.addSubscription('sub1', (sub) =>
                        sub
                            .withTier('tier1')
                            .withAllDefaultFeatures()
                            .withContracts()
                            .withContractsCurrencyLimit('usd', {
                                maxCost: 10000,
                                minCost: 10,
                                fee: {
                                    type: 'fixed',
                                    amount: 20,
                                },
                            })
                    )
            );

            stripeMock.createCheckoutSession.mockResolvedValueOnce({
                url: 'checkout_url',
                id: 'checkout_id',
                payment_status: 'unpaid',
                status: 'open',
            });

            const user = await store.findUser(userId);
            await store.saveUser({
                ...user,
                stripeCustomerId: 'customer_id',
            });

            const result = await controller.purchaseContract({
                userId: userId,
                contract: {
                    recordName: recordName,
                    address: 'item1',
                    expectedCost: 120,
                    currency: 'usd',
                },
                returnUrl: 'return-url',
                successUrl: 'success-url',
                instances: [],
            });

            expect(result).toEqual(
                success({
                    url: 'checkout_url',
                    sessionId: expect.any(String),
                })
            );

            expect(stripeMock.createCheckoutSession).toHaveBeenCalledWith({
                mode: 'payment',
                line_items: [
                    {
                        price_data: {
                            currency: 'usd',
                            unit_amount: 100,
                            product_data: {
                                name: 'Contract',
                                images: [],
                                metadata: {
                                    resourceKind: 'contract',
                                    recordName: recordName,
                                    address: 'item1',
                                },
                            },
                        },
                        quantity: 1,
                    },
                    {
                        price_data: {
                            currency: 'usd',
                            unit_amount: 20,
                            product_data: {
                                name: 'Application Fee',
                                images: [],
                                metadata: {
                                    fee: true,
                                    resourceKind: 'contract',
                                    recordName: recordName,
                                    address: 'item1',
                                },
                            },
                        },
                        quantity: 1,
                    },
                ],
                expires_at: 3600,
                success_url: 'success-url',
                cancel_url: 'return-url',
                customer_email: 'test@example.com',
                metadata: {
                    userId: userId,
                    checkoutSessionId: expect.any(String),
                    transactionId: '2',
                },
                client_reference_id: expect.any(String),
                payment_intent_data: {
                    // application_fee_amount: 10,
                    transfer_group: 'contract1',
                },
                // connect: {
                //     stripeAccount: 'accountId',
                // },
            });

            expect(store.checkoutSessions).toEqual([
                {
                    id: expect.any(String),
                    stripeStatus: 'open',
                    stripePaymentStatus: 'unpaid',
                    paid: false,
                    stripeCheckoutSessionId: 'checkout_id',
                    invoiceId: null,
                    userId: userId,
                    fulfilledAtMs: null,
                    items: [
                        {
                            type: 'contract',
                            recordName: recordName,
                            contractAddress: 'item1',
                            contractId: 'contract1',
                            value: 100,
                        },
                    ],
                    transferIds: ['3', '4'],
                    transfersPending: true,
                    transactionId: '2',
                    shouldBeAutomaticallyFulfilled: true,
                },
            ]);

            checkTransfers(await financialInterface.lookupTransfers([3n, 4n]), [
                {
                    id: 3n,
                    amount: 100n,
                    code: TransferCodes.contract_payment,
                    // contract account
                    credit_account_id: 1n,
                    // Stripe account
                    debit_account_id: ACCOUNT_IDS.assets_stripe,
                    flags: TransferFlags.linked | TransferFlags.pending,
                    ledger: LEDGERS.usd,

                    user_data_128: 2n,
                },
                {
                    id: 4n,
                    amount: 20n,
                    code: TransferCodes.xp_platform_fee,
                    // contract account
                    credit_account_id: ACCOUNT_IDS.revenue_xp_platform_fees,
                    // Stripe account
                    debit_account_id: ACCOUNT_IDS.assets_stripe,
                    flags: TransferFlags.pending,
                    ledger: LEDGERS.usd,

                    user_data_128: 2n,
                },
            ]);

            await checkAccounts(financialInterface, [
                {
                    id: ACCOUNT_IDS.assets_stripe,
                    credits_posted: 0n,
                    debits_posted: 0n,
                    credits_pending: 0n,
                    debits_pending: 120n,
                },
                {
                    id: ACCOUNT_IDS.revenue_xp_platform_fees,
                    credits_posted: 0n,
                    debits_posted: 0n,
                    credits_pending: 20n,
                    debits_pending: 0n,
                },
                {
                    id: 1n,
                    credits_posted: 0n,
                    debits_posted: 0n,
                    credits_pending: 100n,
                    debits_pending: 0n,
                },
            ]);
        });

        it('should be able to charge a percentage application fee', async () => {
            store.subscriptionConfiguration = createTestSubConfiguration(
                (config) =>
                    config.addSubscription('sub1', (sub) =>
                        sub
                            .withTier('tier1')
                            .withAllDefaultFeatures()
                            .withContracts()
                            .withContractsCurrencyLimit('usd', {
                                maxCost: 10000,
                                minCost: 10,
                                fee: {
                                    type: 'percent',
                                    percent: 35,
                                },
                            })
                    )
            );

            stripeMock.createCheckoutSession.mockResolvedValueOnce({
                url: 'checkout_url',
                id: 'checkout_id',
                payment_status: 'unpaid',
                status: 'open',
            });

            const user = await store.findUser(userId);
            await store.saveUser({
                ...user,
                stripeCustomerId: 'customer_id',
            });

            const result = await controller.purchaseContract({
                userId: userId,
                contract: {
                    recordName: recordName,
                    address: 'item1',
                    expectedCost: 135,
                    currency: 'usd',
                },
                returnUrl: 'return-url',
                successUrl: 'success-url',
                instances: [],
            });

            expect(result).toEqual(
                success({
                    url: 'checkout_url',
                    sessionId: expect.any(String),
                })
            );

            expect(stripeMock.createCheckoutSession).toHaveBeenCalledWith({
                mode: 'payment',
                line_items: [
                    {
                        price_data: {
                            currency: 'usd',
                            unit_amount: 100,
                            product_data: {
                                name: 'Contract',
                                images: [],
                                metadata: {
                                    resourceKind: 'contract',
                                    recordName: recordName,
                                    address: 'item1',
                                },
                            },
                        },
                        quantity: 1,
                    },
                    {
                        price_data: {
                            currency: 'usd',
                            unit_amount: 35,
                            product_data: {
                                name: 'Application Fee',
                                images: [],
                                metadata: {
                                    fee: true,
                                    resourceKind: 'contract',
                                    recordName: recordName,
                                    address: 'item1',
                                },
                            },
                        },
                        quantity: 1,
                    },
                ],
                expires_at: 3600,
                success_url: 'success-url',
                cancel_url: 'return-url',
                customer_email: 'test@example.com',
                metadata: {
                    userId: userId,
                    checkoutSessionId: expect.any(String),
                    transactionId: '2',
                },
                client_reference_id: expect.any(String),
                payment_intent_data: {
                    // application_fee_amount: 10,
                    transfer_group: 'contract1',
                },
                // connect: {
                //     stripeAccount: 'accountId',
                // },
            });

            expect(store.checkoutSessions).toEqual([
                {
                    id: expect.any(String),
                    stripeStatus: 'open',
                    stripePaymentStatus: 'unpaid',
                    paid: false,
                    stripeCheckoutSessionId: 'checkout_id',
                    invoiceId: null,
                    userId: userId,
                    fulfilledAtMs: null,
                    items: [
                        {
                            type: 'contract',
                            recordName: recordName,
                            contractAddress: 'item1',
                            contractId: 'contract1',
                            value: 100,
                        },
                    ],
                    transferIds: ['3', '4'],
                    transfersPending: true,
                    transactionId: '2',
                    shouldBeAutomaticallyFulfilled: true,
                },
            ]);

            checkTransfers(await financialInterface.lookupTransfers([3n, 4n]), [
                {
                    id: 3n,
                    amount: 100n,
                    code: TransferCodes.contract_payment,
                    // contract account
                    credit_account_id: 1n,
                    // Stripe account
                    debit_account_id: ACCOUNT_IDS.assets_stripe,
                    flags: TransferFlags.linked | TransferFlags.pending,
                    ledger: LEDGERS.usd,

                    user_data_128: 2n,
                },
                {
                    id: 4n,
                    amount: 35n,
                    code: TransferCodes.xp_platform_fee,
                    // contract account
                    credit_account_id: ACCOUNT_IDS.revenue_xp_platform_fees,
                    // Stripe account
                    debit_account_id: ACCOUNT_IDS.assets_stripe,
                    flags: TransferFlags.pending,
                    ledger: LEDGERS.usd,

                    user_data_128: 2n,
                },
            ]);

            await checkAccounts(financialInterface, [
                {
                    id: ACCOUNT_IDS.assets_stripe,
                    credits_posted: 0n,
                    debits_posted: 0n,
                    credits_pending: 0n,
                    debits_pending: 135n,
                },
                {
                    id: ACCOUNT_IDS.revenue_xp_platform_fees,
                    credits_posted: 0n,
                    debits_posted: 0n,
                    credits_pending: 35n,
                    debits_pending: 0n,
                },
                {
                    id: 1n,
                    credits_posted: 0n,
                    debits_posted: 0n,
                    credits_pending: 100n,
                    debits_pending: 0n,
                },
            ]);
        });

        it('should round partial cents from the application fee up', async () => {
            store.subscriptionConfiguration = createTestSubConfiguration(
                (config) =>
                    config.addSubscription('sub1', (sub) =>
                        sub
                            .withTier('tier1')
                            .withAllDefaultFeatures()
                            .withContracts()
                            .withContractsCurrencyLimit('usd', {
                                maxCost: 10000,
                                minCost: 10,
                                fee: {
                                    type: 'percent',
                                    percent: 15,
                                },
                            })
                    )
            );

            stripeMock.createCheckoutSession.mockResolvedValueOnce({
                url: 'checkout_url',
                id: 'checkout_id',
                payment_status: 'unpaid',
                status: 'open',
            });

            await contractStore.putItem(recordName, {
                id: 'contract1',
                address: 'item1',
                initialValue: 49,
                holdingUserId: 'xpUserId',
                issuingUserId: userId,
                issuedAtMs: 100,
                rate: 1,
                status: 'pending',
                markers: [PRIVATE_MARKER],
            });

            const user = await store.findUser(userId);
            await store.saveUser({
                ...user,
                stripeCustomerId: 'customer_id',
            });

            const result = await controller.purchaseContract({
                userId: userId,
                contract: {
                    recordName: recordName,
                    address: 'item1',
                    expectedCost: 49 + 8,
                    currency: 'usd',
                },
                returnUrl: 'return-url',
                successUrl: 'success-url',
                instances: [],
            });

            expect(result).toEqual(
                success({
                    url: 'checkout_url',
                    sessionId: expect.any(String),
                })
            );

            expect(stripeMock.createCheckoutSession).toHaveBeenCalledWith({
                mode: 'payment',
                line_items: [
                    {
                        price_data: {
                            currency: 'usd',
                            unit_amount: 49,
                            product_data: {
                                name: 'Contract',
                                images: [],
                                metadata: {
                                    resourceKind: 'contract',
                                    recordName: recordName,
                                    address: 'item1',
                                },
                            },
                        },
                        quantity: 1,
                    },
                    {
                        price_data: {
                            currency: 'usd',
                            unit_amount: 8,
                            product_data: {
                                name: 'Application Fee',
                                images: [],
                                metadata: {
                                    fee: true,
                                    resourceKind: 'contract',
                                    recordName: recordName,
                                    address: 'item1',
                                },
                            },
                        },
                        quantity: 1,
                    },
                ],
                expires_at: 3600,
                success_url: 'success-url',
                cancel_url: 'return-url',
                customer_email: 'test@example.com',
                metadata: {
                    userId: userId,
                    checkoutSessionId: expect.any(String),
                    transactionId: '2',
                },
                client_reference_id: expect.any(String),
                payment_intent_data: {
                    // application_fee_amount: 10,
                    transfer_group: 'contract1',
                },
                // connect: {
                //     stripeAccount: 'accountId',
                // },
            });

            expect(store.checkoutSessions).toEqual([
                {
                    id: expect.any(String),
                    stripeStatus: 'open',
                    stripePaymentStatus: 'unpaid',
                    paid: false,
                    stripeCheckoutSessionId: 'checkout_id',
                    invoiceId: null,
                    userId: userId,
                    fulfilledAtMs: null,
                    items: [
                        {
                            type: 'contract',
                            recordName: recordName,
                            contractAddress: 'item1',
                            contractId: 'contract1',
                            value: 49,
                        },
                    ],
                    transferIds: ['3', '4'],
                    transfersPending: true,
                    transactionId: '2',
                    shouldBeAutomaticallyFulfilled: true,
                },
            ]);

            checkTransfers(await financialInterface.lookupTransfers([3n, 4n]), [
                {
                    id: 3n,
                    amount: 49n,
                    code: TransferCodes.contract_payment,
                    // contract account
                    credit_account_id: 1n,
                    // Stripe account
                    debit_account_id: ACCOUNT_IDS.assets_stripe,
                    flags: TransferFlags.linked | TransferFlags.pending,
                    ledger: LEDGERS.usd,

                    user_data_128: 2n,
                },
                {
                    id: 4n,
                    amount: 8n,
                    code: TransferCodes.xp_platform_fee,
                    // contract account
                    credit_account_id: ACCOUNT_IDS.revenue_xp_platform_fees,
                    // Stripe account
                    debit_account_id: ACCOUNT_IDS.assets_stripe,
                    flags: TransferFlags.pending,
                    ledger: LEDGERS.usd,

                    user_data_128: 2n,
                },
            ]);

            await checkAccounts(financialInterface, [
                {
                    id: ACCOUNT_IDS.assets_stripe,
                    credits_posted: 0n,
                    debits_posted: 0n,
                    credits_pending: 0n,
                    debits_pending: 49n + 8n,
                },
                {
                    id: ACCOUNT_IDS.revenue_xp_platform_fees,
                    credits_posted: 0n,
                    debits_posted: 0n,
                    credits_pending: 8n,
                    debits_pending: 0n,
                },
                {
                    id: 1n,
                    credits_posted: 0n,
                    debits_posted: 0n,
                    credits_pending: 49n,
                    debits_pending: 0n,
                },
            ]);
        });

        it('should return price_does_not_match if the expected cost doesnt match the item cost', async () => {
            stripeMock.createCheckoutSession.mockResolvedValueOnce({
                url: 'checkout_url',
                id: 'checkout_id',
                payment_status: 'unpaid',
                status: 'open',
            });

            const user = await store.findUser(userId);
            await store.saveUser({
                ...user,
                stripeCustomerId: 'customer_id',
            });

            const result = await controller.purchaseContract({
                userId: userId,
                contract: {
                    recordName: recordName,
                    address: 'item1',
                    expectedCost: 999,
                    currency: 'usd',
                },
                returnUrl: 'return-url',
                successUrl: 'success-url',
                instances: [],
            });

            expect(result).toEqual(
                failure({
                    errorCode: 'price_does_not_match',
                    errorMessage:
                        'The expected price does not match the actual price of the contract.',
                })
            );

            expect(stripeMock.createCheckoutSession).not.toHaveBeenCalled();
            expect(store.checkoutSessions).toEqual([]);
        });

        it('should return price_does_not_match if the currency doesnt match the item currency', async () => {
            stripeMock.createCheckoutSession.mockResolvedValueOnce({
                url: 'checkout_url',
                id: 'checkout_id',
                payment_status: 'unpaid',
                status: 'open',
            });

            const user = await store.findUser(userId);
            await store.saveUser({
                ...user,
                stripeCustomerId: 'customer_id',
            });

            const result = await controller.purchaseContract({
                userId: userId,
                contract: {
                    recordName: recordName,
                    address: 'item1',
                    expectedCost: 100,
                    currency: 'wrong',
                },
                returnUrl: 'return-url',
                successUrl: 'success-url',
                instances: [],
            });

            expect(result).toEqual(
                failure({
                    errorCode: 'price_does_not_match',
                    errorMessage:
                        'The expected price does not match the actual price of the contract.',
                })
            );

            expect(stripeMock.createCheckoutSession).not.toHaveBeenCalled();
            expect(store.checkoutSessions).toEqual([]);
        });

        it('should return store_disabled if store subscription doesnt allow contract features', async () => {
            store.subscriptionConfiguration = createTestSubConfiguration(
                (config) =>
                    config.addSubscription('sub1', (sub) =>
                        sub.withTier('tier1').withAllDefaultFeatures()
                    )
            );

            stripeMock.createCheckoutSession.mockResolvedValueOnce({
                url: 'checkout_url',
                id: 'checkout_id',
                payment_status: 'unpaid',
                status: 'open',
            });

            const user = await store.findUser(userId);
            await store.saveUser({
                ...user,
                stripeCustomerId: 'customer_id',
            });

            const result = await controller.purchaseContract({
                userId: userId,
                contract: {
                    recordName: recordName,
                    address: 'item1',
                    expectedCost: 100,
                    currency: 'usd',
                },
                returnUrl: 'return-url',
                successUrl: 'success-url',
                instances: [],
            });

            expect(result).toEqual(
                failure({
                    errorCode: 'store_disabled',
                    errorMessage:
                        "The account you are trying to purchase the contract for doesn't have access to contracting features.",
                })
            );

            expect(stripeMock.createCheckoutSession).not.toHaveBeenCalled();
            expect(store.checkoutSessions).toEqual([]);
        });

        it.skip('should return currency_not_supported if the subscription doesnt have limits for it', async () => {
            store.subscriptionConfiguration = createTestSubConfiguration(
                (config) =>
                    config.addSubscription('sub1', (sub) =>
                        sub
                            .withTier('tier1')
                            .withAllDefaultFeatures()
                            .withContracts()
                    )
            );
            store.subscriptionConfiguration = merge(
                createTestSubConfiguration(),
                {
                    subscriptions: [
                        {
                            id: 'sub1',
                            eligibleProducts: [],
                            product: '',
                            featureList: [],
                            tier: 'tier1',
                            creditExpiration: 'never-expire',
                        },
                    ],
                    tiers: {
                        tier1: {
                            features: merge(allowAllFeatures(), {
                                store: {
                                    allowed: true,
                                    currencyLimits: {
                                        usd: {
                                            maxCost: 10000,
                                            minCost: 10,
                                        },
                                    },
                                },
                            } as Partial<FeaturesConfiguration>),
                        },
                    },
                } as Partial<SubscriptionConfiguration>
            );

            await purchasableItemsStore.putItem('studioId', {
                address: 'item1',
                currency: 'eur',
            });

            stripeMock.createCheckoutSession.mockResolvedValueOnce({
                url: 'checkout_url',
                id: 'checkout_id',
                payment_status: 'unpaid',
                status: 'open',
            });

            const user = await store.findUser(userId);
            await store.saveUser({
                ...user,
                stripeCustomerId: 'customer_id',
            });

            const result = await controller.createPurchaseItemLink({
                userId: userId,
                item: {
                    recordName: 'studioId',
                    address: 'item1',
                    expectedCost: 100,
                    currency: 'eur',
                },
                returnUrl: 'return-url',
                successUrl: 'success-url',
                instances: [],
            });

            expect(result).toEqual({
                success: false,
                errorCode: 'currency_not_supported',
                errorMessage: 'The currency is not supported.',
            });

            expect(stripeMock.createCheckoutSession).not.toHaveBeenCalled();
            expect(store.checkoutSessions).toEqual([]);
        });

        it('should return subscription_limit_reached if the item cost is greater than the max cost for the subscription', async () => {
            store.subscriptionConfiguration = createTestSubConfiguration(
                (config) =>
                    config.addSubscription('sub1', (sub) =>
                        sub
                            .withTier('tier1')
                            .withAllDefaultFeatures()
                            .withContracts()
                            .withContractsCurrencyLimit('usd', {
                                maxCost: 10000,
                                minCost: 10,
                            })
                    )
            );

            await contractStore.putItem(recordName, {
                id: 'contract1',
                address: 'item1',
                initialValue: 10001,
                holdingUserId: 'xpUserId',
                issuingUserId: userId,
                issuedAtMs: 100,
                rate: 1,
                status: 'pending',
                markers: [PRIVATE_MARKER],
            });

            stripeMock.createCheckoutSession.mockResolvedValueOnce({
                url: 'checkout_url',
                id: 'checkout_id',
                payment_status: 'unpaid',
                status: 'open',
            });

            const user = await store.findUser(userId);
            await store.saveUser({
                ...user,
                stripeCustomerId: 'customer_id',
            });

            const result = await controller.purchaseContract({
                userId: userId,
                contract: {
                    recordName: recordName,
                    address: 'item1',
                    expectedCost: 10001,
                    currency: 'usd',
                },
                returnUrl: 'return-url',
                successUrl: 'success-url',
                instances: [],
            });

            expect(result).toEqual(
                failure({
                    errorCode: 'subscription_limit_reached',
                    errorMessage:
                        'The contract you are trying to purchase has a price that is not allowed.',
                })
            );

            expect(stripeMock.createCheckoutSession).not.toHaveBeenCalled();
            expect(store.checkoutSessions).toEqual([]);
        });

        it('should return not_authorized if the user does not have the purchase permission for the item', async () => {
            await contractStore.putItem(recordName, {
                id: 'contract1',
                address: 'item1',
                initialValue: 100,
                holdingUserId: 'xpUserId',
                issuingUserId: userId,
                issuedAtMs: 100,
                rate: 1,
                status: 'pending',
                markers: [PRIVATE_MARKER],
            });

            stripeMock.createCheckoutSession.mockResolvedValueOnce({
                url: 'checkout_url',
                id: 'checkout_id',
                payment_status: 'unpaid',
                status: 'open',
            });

            stripeMock.createCustomer.mockResolvedValueOnce({
                id: 'customer_id',
            });

            const result = await controller.purchaseContract({
                userId: 'xpUserId',
                contract: {
                    recordName: recordName,
                    address: 'item1',
                    expectedCost: 100,
                    currency: 'usd',
                },
                returnUrl: 'return-url',
                successUrl: 'success-url',
                instances: [],
            });

            expect(result).toEqual(
                failure({
                    success: false,
                    errorCode: 'not_authorized',
                    errorMessage:
                        'You are not authorized to perform this action.',
                    reason: {
                        type: 'missing_permission',
                        recordName: recordName,
                        resourceKind: 'contract',
                        resourceId: 'item1',
                        action: 'purchase',
                        subjectType: 'user',
                        subjectId: 'xpUserId',
                    },
                })
            );

            expect(stripeMock.createCheckoutSession).not.toHaveBeenCalled();
            expect(stripeMock.createCustomer).not.toHaveBeenCalled();
            expect(store.checkoutSessions).toEqual([]);
        });

        it('should return not_authorized if the inst does not have the purchase permission for the item', async () => {
            await contractStore.putItem(recordName, {
                id: 'contract1',
                address: 'item1',
                initialValue: 100,
                holdingUserId: 'xpUserId',
                issuingUserId: userId,
                issuedAtMs: 100,
                rate: 1,
                status: 'pending',
                markers: [PRIVATE_MARKER],
            });

            stripeMock.createCheckoutSession.mockResolvedValueOnce({
                url: 'checkout_url',
                id: 'checkout_id',
                payment_status: 'unpaid',
                status: 'open',
            });

            stripeMock.createCustomer.mockResolvedValueOnce({
                id: 'customer_id',
            });

            const result = await controller.purchaseContract({
                userId: userId,
                contract: {
                    recordName: recordName,
                    address: 'item1',
                    expectedCost: 100,
                    currency: 'usd',
                },
                returnUrl: 'return-url',
                successUrl: 'success-url',
                instances: ['myInst'],
            });

            expect(result).toEqual(
                failure({
                    success: false,
                    errorCode: 'not_authorized',
                    errorMessage:
                        'You are not authorized to perform this action.',
                    reason: {
                        type: 'missing_permission',
                        recordName: recordName,
                        resourceKind: 'contract',
                        resourceId: 'item1',
                        action: 'purchase',
                        subjectType: 'inst',
                        subjectId: '/myInst',
                    },
                })
            );

            expect(stripeMock.createCheckoutSession).not.toHaveBeenCalled();
            expect(stripeMock.createCustomer).not.toHaveBeenCalled();
            expect(store.checkoutSessions).toEqual([]);
        });

        it('should return item_already_purchased if the contract has a status other than pending', async () => {
            stripeMock.createCheckoutSession.mockResolvedValueOnce({
                url: 'checkout_url',
                id: 'checkout_id',
                payment_status: 'unpaid',
                status: 'open',
            });

            stripeMock.createCustomer.mockResolvedValueOnce({
                id: 'customer_id',
            });

            await contractStore.putItem(recordName, {
                id: 'contract1',
                address: 'item1',
                initialValue: 100,
                holdingUserId: 'xpUserId',
                issuingUserId: userId,
                issuedAtMs: 100,
                rate: 1,
                status: 'open',
                markers: [PRIVATE_MARKER],
            });

            const result = await controller.purchaseContract({
                userId: userId,
                contract: {
                    recordName: recordName,
                    address: 'item1',
                    expectedCost: 100,
                    currency: 'usd',
                },
                returnUrl: 'return-url',
                successUrl: 'success-url',
                instances: ['myInst'],
            });

            expect(result).toEqual(
                failure({
                    errorCode: 'item_already_purchased',
                    errorMessage: 'The contract has already been purchased.',
                })
            );

            expect(stripeMock.createCheckoutSession).not.toHaveBeenCalled();
            expect(stripeMock.createCustomer).not.toHaveBeenCalled();
            expect(store.checkoutSessions).toEqual([]);
        });
    });

    describe('setRecordBudget()', () => {
        const recordName = 'recordName';
        const studioId = 'studioId';

        beforeEach(async () => {
            await store.addRecord({
                name: recordName,
                ownerId: userId,
                studioId: null,
                secretHashes: [],
                secretSalt: '',
            });
        });

        it('should return record_not_found if the record does not exist', async () => {
            const result = await controller.setRecordBudget({
                recordName: 'missingRecord',
                budget: { type: 'fixed', amount: 100 },
                userId,
                userRole: null,
            });

            expect(result).toEqual({
                success: false,
                errorCode: 'record_not_found',
                errorMessage: 'The given record was not found.',
            });
        });

        it('should return not_authorized if the caller is the owner of a personal record', async () => {
            const result = await controller.setRecordBudget({
                recordName,
                budget: { type: 'fixed', amount: 100 },
                userId,
                userRole: null,
            });

            expect(result).toEqual({
                success: false,
                errorCode: 'not_authorized',
                errorMessage: 'You are not authorized to perform this action.',
            });

            const record = await store.getRecordByName(recordName);
            expect(record.creditBudgetType).toBeFalsy();
        });

        it('should return not_authorized if the caller is unrelated to the record', async () => {
            const result = await controller.setRecordBudget({
                recordName,
                budget: { type: 'fixed', amount: 100 },
                userId: 'otherUserId',
                userRole: null,
            });

            expect(result).toEqual({
                success: false,
                errorCode: 'not_authorized',
                errorMessage: 'You are not authorized to perform this action.',
            });
        });

        it('should allow superUsers to set a budget for a personal record', async () => {
            const result = await controller.setRecordBudget({
                recordName,
                budget: { type: 'fixed', amount: 100 },
                userId: 'someOtherUser',
                userRole: 'superUser',
            });

            expect(result).toEqual({
                success: true,
            });

            const record = await store.getRecordByName(recordName);
            expect(record.creditBillingEnabled).toBe(true);
            expect(record.creditBudgetType).toBe('fixed');
            expect(record.creditBudgetAmount).toBe('100');
            expect(record.creditAccountId).toBeTruthy();
        });

        describe('studio owned record', () => {
            const studioRecordName = 'studioRecord';

            beforeEach(async () => {
                await store.addStudio({
                    id: studioId,
                    displayName: 'studio name',
                });
                await store.addStudioAssignment({
                    studioId,
                    userId,
                    isPrimaryContact: true,
                    role: 'admin',
                });
                await store.addRecord({
                    name: studioRecordName,
                    ownerId: null,
                    studioId,
                    secretHashes: [],
                    secretSalt: '',
                });
            });

            it('should allow studio admins to set a fixed budget', async () => {
                const result = await controller.setRecordBudget({
                    recordName: studioRecordName,
                    budget: { type: 'fixed', amount: 100 },
                    userId,
                    userRole: null,
                });

                expect(result).toEqual({
                    success: true,
                });

                const record = await store.getRecordByName(studioRecordName);
                expect(record.creditBillingEnabled).toBe(true);
                expect(record.creditBudgetType).toBe('fixed');
                expect(record.creditBudgetAmount).toBe('100');
                expect(record.creditAccountId).toBeTruthy();
            });

            it('should allow studio admins to set a percent budget', async () => {
                const result = await controller.setRecordBudget({
                    recordName: studioRecordName,
                    budget: { type: 'percent', amount: 10 },
                    userId,
                    userRole: null,
                });

                expect(result).toEqual({
                    success: true,
                });

                const record = await store.getRecordByName(studioRecordName);
                expect(record.creditBillingEnabled).toBe(true);
                expect(record.creditBudgetType).toBe('percent');
                expect(record.creditBudgetAmount).toBe('10');
            });

            it('should reuse an existing credit account when one is already configured', async () => {
                const first = await controller.setRecordBudget({
                    recordName: studioRecordName,
                    budget: { type: 'fixed', amount: 100 },
                    userId,
                    userRole: null,
                });
                expect(first).toEqual({ success: true });

                const firstRecord = await store.getRecordByName(
                    studioRecordName
                );

                const second = await controller.setRecordBudget({
                    recordName: studioRecordName,
                    budget: { type: 'fixed', amount: 200 },
                    userId,
                    userRole: null,
                });
                expect(second).toEqual({ success: true });

                const secondRecord = await store.getRecordByName(
                    studioRecordName
                );
                expect(secondRecord.creditAccountId).toBe(
                    firstRecord.creditAccountId
                );
                expect(secondRecord.creditBudgetAmount).toBe('200');
            });

            it('should return unacceptable_request for an invalid budget type', async () => {
                const result = await controller.setRecordBudget({
                    recordName: studioRecordName,
                    budget: { type: 'other' as any, amount: 100 },
                    userId,
                    userRole: null,
                });

                expect(result).toEqual({
                    success: false,
                    errorCode: 'unacceptable_request',
                    errorMessage:
                        'The budget type must be either "fixed" or "percent".',
                });
            });

            it('should return unacceptable_request for a non-integer amount', async () => {
                const result = await controller.setRecordBudget({
                    recordName: studioRecordName,
                    budget: { type: 'fixed', amount: 'not a number' },
                    userId,
                    userRole: null,
                });

                expect(result).toEqual({
                    success: false,
                    errorCode: 'unacceptable_request',
                    errorMessage:
                        'The budget amount must be an integer number or a string containing an integer.',
                });
            });

            it('should return unacceptable_request for a negative amount', async () => {
                const result = await controller.setRecordBudget({
                    recordName: studioRecordName,
                    budget: { type: 'fixed', amount: -10 },
                    userId,
                    userRole: null,
                });

                expect(result).toEqual({
                    success: false,
                    errorCode: 'unacceptable_request',
                    errorMessage: 'The budget amount must not be negative.',
                });
            });

            it('should return unacceptable_request for a percent amount over 100', async () => {
                const result = await controller.setRecordBudget({
                    recordName: studioRecordName,
                    budget: { type: 'percent', amount: 101 },
                    userId,
                    userRole: null,
                });

                expect(result).toEqual({
                    success: false,
                    errorCode: 'unacceptable_request',
                    errorMessage:
                        'The budget amount must be between 0 and 100 when the budget type is "percent".',
                });
            });

            it('should allow clearing the budget with null', async () => {
                await controller.setRecordBudget({
                    recordName: studioRecordName,
                    budget: { type: 'fixed', amount: 100 },
                    userId,
                    userRole: null,
                });

                const beforeClear = await store.getRecordByName(
                    studioRecordName
                );
                expect(beforeClear.creditAccountId).toBeTruthy();

                const result = await controller.setRecordBudget({
                    recordName: studioRecordName,
                    budget: null,
                    userId,
                    userRole: null,
                });

                expect(result).toEqual({
                    success: true,
                });

                const record = await store.getRecordByName(studioRecordName);
                expect(record.creditBillingEnabled).toBe(false);
                expect(record.creditBudgetType).toBeFalsy();
                expect(record.creditBudgetAmount).toBeFalsy();
                // The credit account is preserved so that any remaining balance/history is not lost.
                expect(record.creditAccountId).toBe(
                    beforeClear.creditAccountId
                );
            });

            it('should return not_authorized if the caller is not a studio admin', async () => {
                await store.addStudioAssignment({
                    studioId,
                    userId: 'memberUserId',
                    isPrimaryContact: false,
                    role: 'member',
                });

                const result = await controller.setRecordBudget({
                    recordName: studioRecordName,
                    budget: { type: 'fixed', amount: 100 },
                    userId: 'memberUserId',
                    userRole: null,
                });

                expect(result).toEqual({
                    success: false,
                    errorCode: 'not_authorized',
                    errorMessage:
                        'You are not authorized to perform this action.',
                });
            });
        });
    });

    describe('getRecordBudget()', () => {
        const recordName = 'recordName';
        const studioId = 'studioId';

        beforeEach(async () => {
            await store.addRecord({
                name: recordName,
                ownerId: userId,
                studioId: null,
                secretHashes: [],
                secretSalt: '',
            });
        });

        it('should return record_not_found if the record does not exist', async () => {
            const result = await controller.getRecordBudget({
                recordName: 'missingRecord',
                userId,
                userRole: null,
            });

            expect(result).toEqual({
                success: false,
                errorCode: 'record_not_found',
                errorMessage: 'The given record was not found.',
            });
        });

        it('should return null when no budget has been configured', async () => {
            const result = await controller.getRecordBudget({
                recordName,
                userId,
                userRole: null,
            });

            expect(result).toEqual({
                success: true,
                budget: null,
            });
        });

        it('should allow the personal record owner to read the budget', async () => {
            await store.updateRecord({
                ...(await store.getRecordByName(recordName)),
                creditBudgetType: 'fixed',
                creditBudgetAmount: '100',
            } as any);

            const result = await controller.getRecordBudget({
                recordName,
                userId,
                userRole: null,
            });

            expect(result).toEqual({
                success: true,
                budget: {
                    type: 'fixed',
                    amount: '100',
                },
            });
        });

        it('should return not_authorized if the caller is unrelated to the record', async () => {
            const result = await controller.getRecordBudget({
                recordName,
                userId: 'otherUserId',
                userRole: null,
            });

            expect(result).toEqual({
                success: false,
                errorCode: 'not_authorized',
                errorMessage: 'You are not authorized to perform this action.',
            });
        });

        it('should allow superUsers to read any record budget', async () => {
            const result = await controller.getRecordBudget({
                recordName,
                userId: 'someOtherUser',
                userRole: 'superUser',
            });

            expect(result).toEqual({
                success: true,
                budget: null,
            });
        });

        it('should allow studio admins to read the budget for a studio record', async () => {
            await store.addStudio({
                id: studioId,
                displayName: 'studio name',
            });
            await store.addStudioAssignment({
                studioId,
                userId,
                isPrimaryContact: true,
                role: 'admin',
            });
            const studioRecordName = 'studioRecord';
            await store.addRecord({
                name: studioRecordName,
                ownerId: null,
                studioId,
                secretHashes: [],
                secretSalt: '',
            });

            const result = await controller.getRecordBudget({
                recordName: studioRecordName,
                userId,
                userRole: null,
            });

            expect(result).toEqual({
                success: true,
                budget: null,
            });
        });
    });

    describe('purchaseCredits()', () => {
        const recordName = 'recordName';

        beforeEach(async () => {
            store.subscriptionConfiguration = createTestSubConfiguration(
                (config) =>
                    config.addSubscription('sub1', (sub) =>
                        sub
                            .withTier('tier1')
                            .withAllDefaultFeatures()
                            .withContracts()
                            .withContractsCurrencyLimit('usd', {
                                maxCost: 10000,
                                minCost: 10,
                                fee: {
                                    type: 'fixed',
                                    amount: 10,
                                },
                            })
                    )
            );

            nowMock.mockReturnValue(101);

            await store.addRecord({
                name: recordName,
                ownerId: userId,
                studioId: null,
                secretHashes: [],
                secretSalt: '',
            });

            const user = await store.findUser(userId);
            await store.saveUser({
                ...user,
                stripeCustomerId: 'customer_id',
                subscriptionId: 'sub1',
                subscriptionStatus: 'active',
            });
        });

        it('should create a new checkout session', async () => {
            stripeMock.createCheckoutSession.mockResolvedValueOnce({
                url: 'checkout_url',
                id: 'checkout_id',
                payment_status: 'unpaid',
                status: 'open',
            });

            stripeMock.getProductAndPriceInfo.mockResolvedValueOnce({
                id: 'prod_123',
                name: 'Credits',
                description: '100 credits',
                default_price: {
                    id: 'price_123',
                    currency: 'usd',
                    recurring: null,
                    unit_amount: 100,
                    metadata: {
                        'casualos.credits': '500',
                    },
                },
            });

            const result = await controller.purchaseCredits({
                userId: userId,
                targetUserId: userId,
                targetStudioId: null,
                returnUrl: 'return-url',
                successUrl: 'success-url',
                instances: [],
            });

            expect(result).toEqual(
                success({
                    url: 'checkout_url',
                })
            );

            expect(stripeMock.createCheckoutSession).toHaveBeenCalledWith({
                mode: 'payment',
                allow_promotion_codes: true,
                line_items: [
                    {
                        adjustable_quantity: {
                            enabled: true,
                            maximum: 999_999,
                            minimum: 0,
                        },
                        price: 'price_123',
                        quantity: 1,
                        metadata: {
                            targetUserId: userId,
                        },
                    },
                ],
                // should redirect the user to the success URL because it is automatically fulfilled
                success_url: 'success-url',
                cancel_url: 'return-url',
                customer: 'customer_id',
                metadata: {
                    userId: userId,
                },
            });

            expect(store.checkoutSessions).toEqual([]);
        });

        it('should use the configured default quantity', async () => {
            store.subscriptionConfiguration = createTestSubConfiguration(
                (config) =>
                    config.withCreditPurchaseConfig({
                        product: 'prod_123',
                        adjustableQuantity: true,
                        defaultQuantity: 5,
                    })
            );

            stripeMock.createCheckoutSession.mockResolvedValueOnce({
                url: 'checkout_url',
                id: 'checkout_id',
                payment_status: 'unpaid',
                status: 'open',
            });

            stripeMock.getProductAndPriceInfo.mockResolvedValueOnce({
                id: 'prod_123',
                name: 'Credits',
                description: '100 credits',
                default_price: {
                    id: 'price_123',
                    currency: 'usd',
                    recurring: null,
                    unit_amount: 100,
                    metadata: {
                        'casualos.credits': '500',
                    },
                },
            });

            const result = await controller.purchaseCredits({
                userId: userId,
                targetUserId: userId,
                targetStudioId: null,
                returnUrl: 'return-url',
                successUrl: 'success-url',
                instances: [],
            });

            expect(result).toEqual(
                success({
                    url: 'checkout_url',
                })
            );

            expect(stripeMock.createCheckoutSession).toHaveBeenCalledWith({
                mode: 'payment',
                allow_promotion_codes: true,
                line_items: [
                    {
                        adjustable_quantity: {
                            enabled: true,
                            maximum: 999_999,
                            minimum: 0,
                        },
                        price: 'price_123',
                        quantity: 5,
                        metadata: {
                            targetUserId: userId,
                        },
                    },
                ],
                // should redirect the user to the success URL because it is automatically fulfilled
                success_url: 'success-url',
                cancel_url: 'return-url',
                customer: 'customer_id',
                metadata: {
                    userId: userId,
                },
            });

            expect(store.checkoutSessions).toEqual([]);
        });

        it('should disallow adjusting quantity if configured', async () => {
            store.subscriptionConfiguration = createTestSubConfiguration(
                (config) =>
                    config.withCreditPurchaseConfig({
                        product: 'prod_123',
                        adjustableQuantity: false,
                        defaultQuantity: 1,
                    })
            );

            stripeMock.createCheckoutSession.mockResolvedValueOnce({
                url: 'checkout_url',
                id: 'checkout_id',
                payment_status: 'unpaid',
                status: 'open',
            });

            stripeMock.getProductAndPriceInfo.mockResolvedValueOnce({
                id: 'prod_123',
                name: 'Credits',
                description: '100 credits',
                default_price: {
                    id: 'price_123',
                    currency: 'usd',
                    recurring: null,
                    unit_amount: 100,
                    metadata: {
                        'casualos.credits': '500',
                    },
                },
            });

            const result = await controller.purchaseCredits({
                userId: userId,
                targetUserId: userId,
                targetStudioId: null,
                returnUrl: 'return-url',
                successUrl: 'success-url',
                instances: [],
            });

            expect(result).toEqual(
                success({
                    url: 'checkout_url',
                })
            );

            expect(stripeMock.createCheckoutSession).toHaveBeenCalledWith({
                mode: 'payment',
                allow_promotion_codes: true,
                line_items: [
                    {
                        adjustable_quantity: {
                            enabled: false,
                            maximum: 999_999,
                            minimum: 0,
                        },
                        price: 'price_123',
                        quantity: 1,
                        metadata: {
                            targetUserId: userId,
                        },
                    },
                ],
                // should redirect the user to the success URL because it is automatically fulfilled
                success_url: 'success-url',
                cancel_url: 'return-url',
                customer: 'customer_id',
                metadata: {
                    userId: userId,
                },
            });

            expect(store.checkoutSessions).toEqual([]);
        });

        it('should use the configured maximum and minimum quantities', async () => {
            store.subscriptionConfiguration = createTestSubConfiguration(
                (config) =>
                    config.withCreditPurchaseConfig({
                        product: 'prod_123',
                        adjustableQuantity: true,
                        defaultQuantity: 5,
                        maxQuantity: 100,
                        minQuantity: 2,
                    })
            );

            stripeMock.createCheckoutSession.mockResolvedValueOnce({
                url: 'checkout_url',
                id: 'checkout_id',
                payment_status: 'unpaid',
                status: 'open',
            });

            stripeMock.getProductAndPriceInfo.mockResolvedValueOnce({
                id: 'prod_123',
                name: 'Credits',
                description: '100 credits',
                default_price: {
                    id: 'price_123',
                    currency: 'usd',
                    recurring: null,
                    unit_amount: 100,
                    metadata: {
                        'casualos.credits': '500',
                    },
                },
            });

            const result = await controller.purchaseCredits({
                userId: userId,
                targetUserId: userId,
                targetStudioId: null,
                returnUrl: 'return-url',
                successUrl: 'success-url',
                instances: [],
            });

            expect(result).toEqual(
                success({
                    url: 'checkout_url',
                })
            );

            expect(stripeMock.createCheckoutSession).toHaveBeenCalledWith({
                mode: 'payment',
                allow_promotion_codes: true,
                line_items: [
                    {
                        adjustable_quantity: {
                            enabled: true,
                            maximum: 100,
                            minimum: 2,
                        },
                        price: 'price_123',
                        quantity: 5,
                        metadata: {
                            targetUserId: userId,
                        },
                    },
                ],
                // should redirect the user to the success URL because it is automatically fulfilled
                success_url: 'success-url',
                cancel_url: 'return-url',
                customer: 'customer_id',
                metadata: {
                    userId: userId,
                },
            });

            expect(store.checkoutSessions).toEqual([]);
        });
    });

    describe('cancelContract()', () => {
        const recordName = 'recordName';

        beforeEach(async () => {
            store.subscriptionConfiguration = createTestSubConfiguration(
                (config) =>
                    config.addSubscription('sub1', (sub) =>
                        sub
                            .withTier('tier1')
                            .withAllDefaultFeatures()
                            .withContracts()
                            .withContractsCurrencyLimit('usd', {
                                maxCost: 10000,
                                minCost: 10,
                                fee: {
                                    type: 'fixed',
                                    amount: 10,
                                },
                            })
                    )
            );

            nowMock.mockReturnValue(101);

            await store.addRecord({
                name: recordName,
                ownerId: userId,
                studioId: null,
                secretHashes: [],
                secretSalt: '',
            });

            const user = await store.findUser(userId);
            await store.saveUser({
                ...user,
                subscriptionId: 'sub1',
                subscriptionStatus: 'active',
            });

            await store.saveUser({
                id: 'xpUserId',
                email: 'xpUser@example.com',
                phoneNumber: null,
                allSessionRevokeTimeMs: null,
                currentLoginRequestId: null,
                stripeAccountId: 'accountId',
                stripeAccountStatus: 'active',
                stripeAccountRequirementsStatus: 'complete',
            });

            await contractStore.putItem(recordName, {
                id: 'contract1',
                address: 'item1',
                initialValue: 100,
                holdingUserId: 'xpUserId',
                issuingUserId: userId,
                issuedAtMs: 100,
                rate: 1,
                status: 'open',
                markers: [PRIVATE_MARKER],
            });
        });

        it('should return not_found if the contract does not exist', async () => {
            const result = await controller.cancelContract({
                recordName: recordName,
                address: 'missing',
                userId: userId,
                instances: [],
            });

            expect(result).toEqual(
                failure({
                    errorCode: 'not_found',
                    errorMessage: 'The contract could not be found.',
                })
            );
        });

        describe('USD', () => {
            let contractAccount: AccountWithDetails | null;
            let userAccount: AccountWithDetails | null;
            beforeEach(async () => {
                userAccount = unwrap(
                    await financialController.getOrCreateFinancialAccount({
                        userId: userId,
                        ledger: LEDGERS.usd,
                    })
                );

                contractAccount = unwrap(
                    await financialController.getOrCreateFinancialAccount({
                        contractId: 'contract1',
                        ledger: LEDGERS.usd,
                    })
                );

                unwrap(
                    await financialController.internalTransaction({
                        transfers: [
                            {
                                transferId: '200',
                                amount: 200,
                                code: TransferCodes.contract_payment,
                                debitAccountId: ACCOUNT_IDS.assets_stripe,
                                creditAccountId: userAccount!.account.id,
                                currency: CurrencyCodes.usd,
                            },
                            {
                                transferId: '201',
                                amount: 100,
                                code: TransferCodes.contract_payment,
                                debitAccountId: userAccount!.account.id,
                                creditAccountId: contractAccount!.account.id,
                                currency: CurrencyCodes.usd,
                            },
                            {
                                transferId: '202',
                                amount: 10,
                                code: TransferCodes.xp_platform_fee,
                                debitAccountId: userAccount!.account.id,
                                creditAccountId:
                                    ACCOUNT_IDS.revenue_xp_platform_fees,
                                currency: CurrencyCodes.usd,
                            },
                        ],
                    })
                );
            });

            it('should cancel the contract and refund the payment to the USD account', async () => {
                const result = await controller.cancelContract({
                    recordName: recordName,
                    address: 'item1',
                    userId,
                    instances: [],
                });

                expect(result).toEqual(
                    success({
                        refundedAmount: 100,
                        refundCurrency: 'usd',
                    })
                );

                const contract = await contractStore.getItemByAddress(
                    recordName,
                    'item1'
                );

                expect(contract).toMatchObject({
                    status: 'closed',
                    closedAtMs: 101,
                });

                checkTransfers(
                    await financialInterface.lookupTransfers([4n, 5n]),
                    [
                        {
                            id: 4n,
                            amount: 100n,
                            code: TransferCodes.contract_refund,
                            credit_account_id: userAccount!.account.id,
                            debit_account_id: contractAccount!.account.id,
                            flags:
                                TransferFlags.linked |
                                TransferFlags.balancing_debit,
                            ledger: LEDGERS.usd,
                            user_data_128: 6n,
                        },
                        {
                            id: 5n,
                            amount: 0n,
                            code: TransferCodes.account_closing,
                            credit_account_id: userAccount!.account.id,
                            debit_account_id: contractAccount!.account.id,
                            flags:
                                TransferFlags.closing_debit |
                                TransferFlags.pending,
                            ledger: LEDGERS.usd,
                            user_data_128: 6n,
                        },
                    ]
                );

                checkAccounts(financialInterface, [
                    {
                        id: userAccount!.account.id,
                        credits_posted: 300n,
                        credits_pending: 0n,
                        debits_posted: 110n,
                        debits_pending: 0n,
                    },
                    {
                        id: contractAccount!.account.id,
                        credits_posted: 100n,
                        credits_pending: 0n,
                        debits_posted: 100n,
                        debits_pending: 0n,
                        flags:
                            AccountFlags.history |
                            AccountFlags.debits_must_not_exceed_credits |
                            AccountFlags.closed,
                    },
                    {
                        id: ACCOUNT_IDS.revenue_xp_platform_fees,
                        credits_posted: 10n,
                        credits_pending: 0n,
                        debits_posted: 0n,
                        debits_pending: 0n,
                    },
                ]);
            });

            it('should cancel all open invoices', async () => {
                // Create an invoice
                const invoiceResult = await controller.invoiceContract({
                    contractId: 'contract1',
                    amount: 100,
                    payoutDestination: 'stripe',
                    note: 'Test invoice',
                    userId: null,
                    userRole: 'system',
                });

                const invoiceId = unwrap(invoiceResult).invoiceId;

                const result = await controller.cancelContract({
                    recordName: recordName,
                    address: 'item1',
                    userId,
                    instances: [],
                });

                expect(result).toEqual(
                    success({
                        refundedAmount: 100,
                        refundCurrency: 'usd',
                    })
                );

                const invoice = await contractStore.getInvoiceById(invoiceId);

                expect(invoice?.invoice).toMatchObject({
                    status: 'void',
                    voidedAtMs: 101,
                });

                checkTransfers(
                    await financialInterface.lookupTransfers([4n, 5n]),
                    [
                        {
                            id: 4n,
                            amount: 100n,
                            code: TransferCodes.contract_refund,
                            credit_account_id: userAccount!.account.id,
                            debit_account_id: contractAccount!.account.id,
                            flags:
                                TransferFlags.linked |
                                TransferFlags.balancing_debit,
                            ledger: LEDGERS.usd,
                            user_data_128: 6n,
                        },
                        {
                            id: 5n,
                            amount: 0n,
                            code: TransferCodes.account_closing,
                            credit_account_id: userAccount!.account.id,
                            debit_account_id: contractAccount!.account.id,
                            flags:
                                TransferFlags.closing_debit |
                                TransferFlags.pending,
                            ledger: LEDGERS.usd,
                            user_data_128: 6n,
                        },
                    ]
                );

                checkAccounts(financialInterface, [
                    {
                        id: userAccount!.account.id,
                        credits_posted: 300n,
                        credits_pending: 0n,
                        debits_posted: 110n,
                        debits_pending: 0n,
                    },
                    {
                        id: contractAccount!.account.id,
                        credits_posted: 100n,
                        credits_pending: 0n,
                        debits_posted: 100n,
                        debits_pending: 0n,
                        flags:
                            AccountFlags.history |
                            AccountFlags.debits_must_not_exceed_credits |
                            AccountFlags.closed,
                    },
                    {
                        id: ACCOUNT_IDS.revenue_xp_platform_fees,
                        credits_posted: 10n,
                        credits_pending: 0n,
                        debits_posted: 0n,
                        debits_pending: 0n,
                    },
                ]);
            });

            it('should be able to cancel pending contracts', async () => {
                await contractStore.updateItem(recordName, {
                    id: 'differentContractId',
                    address: 'item1',
                    status: 'pending',
                });

                const result = await controller.cancelContract({
                    recordName: recordName,
                    address: 'item1',
                    userId,
                    instances: [],
                });

                expect(result).toEqual(
                    success({
                        refundedAmount: 0,
                        refundCurrency: 'usd',
                    })
                );

                const contract = await contractStore.getItemByAddress(
                    recordName,
                    'item1'
                );

                expect(contract).toMatchObject({
                    status: 'closed',
                    closedAtMs: 101,
                });

                // checkTransfers(await financialInterface.transfers.slice(3), []);

                checkAccounts(financialInterface, [
                    {
                        id: userAccount!.account.id,
                        credits_posted: 200n,
                        credits_pending: 0n,
                        debits_posted: 110n,
                        debits_pending: 0n,
                    },
                    {
                        id: ACCOUNT_IDS.revenue_xp_platform_fees,
                        credits_posted: 10n,
                        credits_pending: 0n,
                        debits_posted: 0n,
                        debits_pending: 0n,
                    },
                ]);
            });

            it('should do nothing if the contract is already closed', async () => {
                await contractStore.updateItem(recordName, {
                    address: 'item1',
                    status: 'closed',
                    closedAtMs: 99,
                });

                const result = await controller.cancelContract({
                    recordName: recordName,
                    address: 'item1',
                    userId,
                    instances: [],
                });

                expect(result).toEqual(
                    success({
                        refundedAmount: 0,
                        refundCurrency: 'usd',
                    })
                );

                const contract = await contractStore.getItemByAddress(
                    recordName,
                    'item1'
                );

                expect(contract).toMatchObject({
                    status: 'closed',
                    closedAtMs: 99,
                });

                // checkTransfers(financialInterface.transfers.slice(3), []);

                checkAccounts(financialInterface, [
                    {
                        id: userAccount!.account.id,
                        credits_posted: 200n,
                        credits_pending: 0n,
                        debits_posted: 110n,
                        debits_pending: 0n,
                    },
                    {
                        id: contractAccount!.account.id,
                        credits_posted: 100n,
                        credits_pending: 0n,
                        debits_posted: 0n,
                        debits_pending: 0n,
                        flags:
                            AccountFlags.history |
                            AccountFlags.debits_must_not_exceed_credits,
                    },
                    {
                        id: ACCOUNT_IDS.revenue_xp_platform_fees,
                        credits_posted: 10n,
                        credits_pending: 0n,
                        debits_posted: 0n,
                        debits_pending: 0n,
                    },
                ]);
            });
        });
    });

    describe('invoiceContract()', () => {
        const recordName = 'recordName';
        let contractId: string;
        let holdingUserId: string;
        let issuingUserId: string;

        beforeEach(async () => {
            store.subscriptionConfiguration = createTestSubConfiguration(
                (config) =>
                    config.addSubscription('sub1', (sub) =>
                        sub
                            .withTier('tier1')
                            .withAllDefaultFeatures()
                            .withContracts()
                            .withContractsCurrencyLimit('usd', {
                                maxCost: 10000,
                                minCost: 10,
                            })
                    )
            );

            await store.addRecord({
                name: recordName,
                ownerId: userId,
                studioId: null,
                secretHashes: [],
                secretSalt: '',
            });

            const user = await store.findUser(userId);
            await store.saveUser({
                ...user,
                subscriptionId: 'sub1',
                subscriptionStatus: 'active',
            });

            holdingUserId = 'holdingUser';
            issuingUserId = userId;

            await store.saveUser({
                id: holdingUserId,
                email: 'holding@example.com',
                phoneNumber: null,
                allSessionRevokeTimeMs: null,
                currentLoginRequestId: null,
                stripeAccountId: 'accountId',
                stripeAccountStatus: 'active',
                stripeAccountRequirementsStatus: 'complete',
            });

            // Create a contract
            contractId = 'contract1';
            await contractStore.putItem(recordName, {
                id: contractId,
                address: 'item1',
                initialValue: 1000,
                holdingUserId: holdingUserId,
                issuingUserId: issuingUserId,
                issuedAtMs: Date.now(),
                rate: 100,
                status: 'open',
                markers: [PRIVATE_MARKER],
            });

            // Create contract financial account and fund it
            const account = unwrap(
                await financialController.getOrCreateFinancialAccount({
                    contractId,
                    ledger: LEDGERS.usd,
                })
            );

            await financialController.internalTransaction({
                transfers: [
                    {
                        amount: 5000,
                        debitAccountId: ACCOUNT_IDS.assets_stripe,
                        creditAccountId: account.account.id,
                        code: TransferCodes.admin_credit,
                        currency: CurrencyCodes.usd,
                    },
                ],
            });
        });

        it('should create an invoice for a contract', async () => {
            const result = await controller.invoiceContract({
                contractId,
                amount: 100,
                payoutDestination: 'stripe',
                note: 'Test invoice',
                userId: holdingUserId,
                userRole: null,
            });

            expect(result).toEqual(
                success({
                    invoiceId: expect.any(String),
                })
            );
        });

        it('should create multiple invoices for a contract', async () => {
            const result1 = await controller.invoiceContract({
                contractId,
                amount: 100,
                payoutDestination: 'stripe',
                note: 'Invoice 1',
                userId: holdingUserId,
                userRole: null,
            });

            const result2 = await controller.invoiceContract({
                contractId,
                amount: 200,
                payoutDestination: 'stripe',
                note: 'Invoice 2',
                userId: holdingUserId,
                userRole: null,
            });

            expect(result1).toEqual(
                success({
                    invoiceId: expect.any(String),
                })
            );

            expect(result2).toEqual(
                success({
                    invoiceId: expect.any(String),
                })
            );

            // Verify invoices have different IDs
            if (result1.success && result2.success) {
                expect(result1.value.invoiceId).not.toEqual(
                    result2.value.invoiceId
                );
            }
        });

        it('should return an error for negative amounts', async () => {
            const result = await controller.invoiceContract({
                contractId,
                amount: -100,
                payoutDestination: 'stripe',
                note: 'Invalid invoice',
                userId: holdingUserId,
                userRole: null,
            });

            expect(result).toEqual(
                failure({
                    errorCode: 'invalid_request',
                    errorMessage:
                        'The invoice amount must be greater than zero.',
                })
            );
        });

        it('should return an error for zero amounts', async () => {
            const result = await controller.invoiceContract({
                contractId,
                amount: 0,
                payoutDestination: 'stripe',
                note: 'Invalid invoice',
                userId: holdingUserId,
                userRole: null,
            });

            expect(result).toEqual(
                failure({
                    errorCode: 'invalid_request',
                    errorMessage:
                        'The invoice amount must be greater than zero.',
                })
            );
        });

        it('should return an error if the contract does not exist', async () => {
            const result = await controller.invoiceContract({
                contractId: 'nonexistent',
                amount: 100,
                payoutDestination: 'stripe',
                note: 'Test invoice',
                userId: holdingUserId,
                userRole: null,
            });

            expect(result).toEqual(
                failure({
                    errorCode: 'not_found',
                    errorMessage: 'The contract could not be found.',
                })
            );
        });

        it('should return an error if the amount is greater than the contract amount', async () => {
            const result = await controller.invoiceContract({
                contractId,
                amount: 10000,
                payoutDestination: 'stripe',
                note: 'Too much',
                userId: holdingUserId,
                userRole: null,
            });

            expect(result).toEqual(
                failure({
                    errorCode: 'insufficient_funds',
                    errorMessage:
                        'The contract does not have sufficient funds to cover the invoice amount.',
                })
            );
        });

        it('should return an error if the user is not the holding user or a super user', async () => {
            const otherUserId = 'otherUser';
            await store.saveUser({
                id: otherUserId,
                email: 'other@example.com',
                phoneNumber: null,
                allSessionRevokeTimeMs: null,
                currentLoginRequestId: null,
            });

            const result = await controller.invoiceContract({
                contractId,
                amount: 100,
                payoutDestination: 'stripe',
                note: 'Unauthorized invoice',
                userId: otherUserId,
                userRole: null,
            });

            expect(result).toEqual(
                failure({
                    errorCode: 'not_authorized',
                    errorMessage:
                        'You are not authorized to invoice for the contract.',
                })
            );
        });

        it('should allow super users to create invoices', async () => {
            const result = await controller.invoiceContract({
                contractId,
                amount: 100,
                payoutDestination: 'stripe',
                note: 'Super user invoice',
                userId: 'someOtherUser',
                userRole: 'superUser',
            });

            expect(result).toEqual(
                success({
                    invoiceId: expect.any(String),
                })
            );
        });

        it('should return an error if the contract status is not open', async () => {
            // Mark contract as closed
            await contractStore.putItem(recordName, {
                id: contractId,
                address: 'item1',
                initialValue: 1000,
                holdingUserId: holdingUserId,
                issuingUserId: issuingUserId,
                issuedAtMs: Date.now(),
                rate: 100,
                status: 'closed',
                markers: [PRIVATE_MARKER],
                closedAtMs: Date.now(),
            });

            const result = await controller.invoiceContract({
                contractId,
                amount: 100,
                payoutDestination: 'stripe',
                note: 'Invoice for closed contract',
                userId: holdingUserId,
                userRole: null,
            });

            // The implementation doesn't explicitly check contract status in invoiceContract,
            // but we should still be able to invoice it. Let's verify it succeeds.
            expect(result).toEqual(
                failure({
                    errorCode: 'invalid_request',
                    errorMessage: 'The contract is not open for invoicing.',
                })
            );
        });
    });

    describe('payContractInvoice()', () => {
        const recordName = 'recordName';
        let contractId: string;
        let holdingUserId: string;
        let issuingUserId: string;
        let invoiceId: string;
        let contractAccount: AccountWithDetails;

        beforeEach(async () => {
            store.subscriptionConfiguration = createTestSubConfiguration(
                (config) =>
                    config.addSubscription('sub1', (sub) =>
                        sub
                            .withTier('tier1')
                            .withAllDefaultFeatures()
                            .withContracts()
                            .withContractsCurrencyLimit('usd', {
                                maxCost: 10000,
                                minCost: 10,
                            })
                    )
            );

            await store.addRecord({
                name: recordName,
                ownerId: userId,
                studioId: null,
                secretHashes: [],
                secretSalt: '',
            });

            const user = await store.findUser(userId);
            await store.saveUser({
                ...user,
                subscriptionId: 'sub1',
                subscriptionStatus: 'active',
            });

            holdingUserId = 'holdingUser';
            issuingUserId = userId;

            await store.saveUser({
                id: holdingUserId,
                email: 'holding@example.com',
                phoneNumber: null,
                allSessionRevokeTimeMs: null,
                currentLoginRequestId: null,
                stripeAccountId: 'accountId',
                stripeAccountStatus: 'active',
                stripeAccountRequirementsStatus: 'complete',
            });

            // Create a contract
            contractId = 'contract1';
            await contractStore.putItem(recordName, {
                id: contractId,
                address: 'item1',
                initialValue: 1000,
                holdingUserId: holdingUserId,
                issuingUserId: issuingUserId,
                issuedAtMs: Date.now(),
                rate: 100,
                status: 'open',
                markers: [PRIVATE_MARKER],
            });

            // Create contract financial account and fund it
            contractAccount = unwrap(
                await financialController.getOrCreateFinancialAccount({
                    contractId,
                    ledger: LEDGERS.usd,
                })
            );

            await financialController.internalTransaction({
                transfers: [
                    {
                        amount: 5000,
                        debitAccountId: ACCOUNT_IDS.assets_stripe,
                        creditAccountId: contractAccount.account.id,
                        code: TransferCodes.admin_credit,
                        currency: CurrencyCodes.usd,
                    },
                ],
            });

            // Create an invoice
            const invoiceResult = await controller.invoiceContract({
                contractId,
                amount: 100,
                payoutDestination: 'stripe',
                note: 'Test invoice',
                userId: holdingUserId,
                userRole: null,
            });

            invoiceId = unwrap(invoiceResult).invoiceId;
        });

        it('should pay an invoice for a contract', async () => {
            stripeMock.createTransfer.mockResolvedValueOnce({
                id: 'transfer_id',
            });

            const result = await controller.payContractInvoice({
                invoiceId: invoiceId,
                userId: issuingUserId,
                userRole: null,
            });

            expect(result).toEqual(success());

            // Verify stripe transfer was created
            expect(stripeMock.createTransfer).toHaveBeenCalled();
        });

        it('should mark the invoice as paid', async () => {
            stripeMock.createTransfer.mockResolvedValueOnce({
                id: 'transfer_id',
            });

            const result = await controller.payContractInvoice({
                invoiceId: invoiceId,
                userId: issuingUserId,
                userRole: null,
            });

            expect(result).toEqual(success());

            const invoice = await contractStore.getInvoiceById(invoiceId);

            expect(invoice?.invoice.status).toBe('paid');
        });

        it('should return an error if the invoice does not exist', async () => {
            const result = await controller.payContractInvoice({
                invoiceId: 'nonexistent',
                userId: issuingUserId,
                userRole: null,
            });

            expect(result).toEqual(
                failure({
                    errorCode: 'not_found',
                    errorMessage: 'The invoice could not be found.',
                })
            );
        });

        it('should return an error if the contract account does not have enough funds', async () => {
            // Create another invoice with a large amount
            const largeInvoiceResult = await controller.invoiceContract({
                contractId,
                amount: 4000,
                payoutDestination: 'stripe',
                note: 'Large invoice',
                userId: holdingUserId,
                userRole: null,
            });

            const largeInvoiceId = unwrap(largeInvoiceResult).invoiceId;

            unwrap(
                await financialController.internalTransaction({
                    transfers: [
                        {
                            amount: 5000,
                            creditAccountId: ACCOUNT_IDS.assets_stripe,
                            debitAccountId: contractAccount.account.id,
                            code: TransferCodes.admin_debit,
                            currency: CurrencyCodes.usd,
                        },
                    ],
                })
            );

            const result = await controller.payContractInvoice({
                invoiceId: largeInvoiceId,
                userId: issuingUserId,
                userRole: null,
            });

            expect(result).toEqual(
                failure({
                    errorCode: 'insufficient_funds',
                    errorMessage:
                        'The contract does not have sufficient funds to pay the invoice.',
                })
            );
        });

        it('should return an error if the user is not the issuing user or a super user', async () => {
            const otherUserId = 'otherUser';
            await store.saveUser({
                id: otherUserId,
                email: 'other@example.com',
                phoneNumber: null,
                allSessionRevokeTimeMs: null,
                currentLoginRequestId: null,
            });

            const result = await controller.payContractInvoice({
                invoiceId: invoiceId,
                userId: otherUserId,
                userRole: null,
            });

            expect(result).toEqual(
                failure({
                    errorCode: 'not_authorized',
                    errorMessage:
                        'You are not authorized to pay invoices for the contract.',
                })
            );
        });

        it('should allow super users to pay invoices', async () => {
            stripeMock.createTransfer.mockResolvedValueOnce({
                id: 'transfer_id',
            });

            const result = await controller.payContractInvoice({
                invoiceId: invoiceId,
                userId: 'someOtherUser',
                userRole: 'superUser',
            });

            expect(result).toEqual(success());
        });

        it('should return an error if the invoice status is not open', async () => {
            stripeMock.createTransfer.mockResolvedValueOnce({
                id: 'transfer_id',
            });

            // Pay the invoice once
            await controller.payContractInvoice({
                invoiceId: invoiceId,
                userId: issuingUserId,
                userRole: null,
            });

            // Try to pay it again
            const result = await controller.payContractInvoice({
                invoiceId: invoiceId,
                userId: issuingUserId,
                userRole: null,
            });

            expect(result).toEqual(
                failure({
                    errorCode: 'invalid_request',
                    errorMessage: 'The invoice is not open and cannot be paid.',
                })
            );
        });
    });

    describe('payoutAccount()', () => {
        let payoutUserId: string;
        let userAccount: AccountWithDetails;

        beforeEach(async () => {
            nowMock.mockReturnValue(555);

            store.subscriptionConfiguration = createTestSubConfiguration(
                (config) =>
                    config.addSubscription('sub1', (sub) =>
                        sub.withTier('tier1').withAllDefaultFeatures()
                    )
            );

            payoutUserId = 'payoutUser';
            await store.saveUser({
                id: payoutUserId,
                email: 'payout@example.com',
                phoneNumber: null,
                allSessionRevokeTimeMs: null,
                currentLoginRequestId: null,
                stripeAccountId: 'acct_test123',
                stripeAccountStatus: 'active',
                stripeAccountRequirementsStatus: 'complete',
            });

            // Create and fund a user financial account
            userAccount = unwrap(
                await financialController.getOrCreateFinancialAccount({
                    userId: payoutUserId,
                    ledger: LEDGERS.usd,
                })
            );

            // Fund the user account with 1000 USD
            unwrap(
                await financialController.internalTransaction({
                    transfers: [
                        {
                            amount: 1000,
                            debitAccountId: ACCOUNT_IDS.assets_stripe,
                            creditAccountId: userAccount.account.id,
                            code: TransferCodes.admin_credit,
                            currency: CurrencyCodes.usd,
                        },
                    ],
                })
            );
        });

        describe('stripe payouts', () => {
            it('should payout to stripe with a specified amount', async () => {
                stripeMock.createTransfer.mockResolvedValueOnce({
                    id: 'transfer_id',
                });

                const result = await controller.payoutAccount({
                    userId: null,
                    userRole: 'system',
                    payoutUserId,
                    payoutDestination: 'stripe',
                    payoutAmount: 500,
                });

                expect(result).toEqual(
                    success({
                        payoutId: expect.any(String),
                    })
                );

                // Verify stripe transfer was created
                expect(stripeMock.createTransfer).toHaveBeenCalledWith(
                    expect.objectContaining({
                        currency: 'usd',
                        destination: 'acct_test123',
                        amount: 500,
                    })
                );

                await checkAccounts(financialInterface, [
                    {
                        id: userAccount.account.id,
                        credits_posted: 1000n,
                        credits_pending: 0n,
                        debits_posted: 500n,
                        debits_pending: 0n,
                    },
                    {
                        id: ACCOUNT_IDS.assets_stripe,
                        credits_posted: 500n,
                        credits_pending: 0n,
                        debits_posted: 1000n,
                        debits_pending: 0n,
                    },
                ]);

                expect(store.externalPayouts).toEqual([
                    {
                        id: expect.any(String),
                        userId: payoutUserId,
                        externalDestination: 'stripe',
                        destinationStripeAccountId: 'acct_test123',
                        amount: 500,
                        initatedAtMs: 555,
                        postedTransferId: expect.any(String),
                        postedAtMs: 555,
                        stripeTransferId: 'transfer_id',
                        transferId: expect.any(String),
                        transactionId: expect.any(String),
                    },
                ]);
            });

            it('should payout to stripe without a specified amount using balancing debit', async () => {
                stripeMock.createTransfer.mockResolvedValueOnce({
                    id: 'transfer_id',
                });

                const result = await controller.payoutAccount({
                    userId: null,
                    userRole: 'system',
                    payoutUserId,
                    payoutDestination: 'stripe',
                });

                expect(result).toEqual(
                    success({
                        payoutId: expect.any(String),
                    })
                );

                // Verify stripe transfer was created for the full balance (1000)
                expect(stripeMock.createTransfer).toHaveBeenCalledWith(
                    expect.objectContaining({
                        currency: 'usd',
                        destination: 'acct_test123',
                        amount: 1000,
                    })
                );

                await checkAccounts(financialInterface, [
                    {
                        id: userAccount.account.id,
                        credits_posted: 1000n,
                        credits_pending: 0n,
                        debits_posted: 1000n,
                        debits_pending: 0n,
                    },
                    {
                        id: ACCOUNT_IDS.assets_stripe,
                        credits_posted: 1000n,
                        credits_pending: 0n,
                        debits_posted: 1000n,
                        debits_pending: 0n,
                    },
                ]);
            });

            it('should return an error if the user does not have a stripe account', async () => {
                const userWithoutStripe = 'userWithoutStripe';
                await store.saveUser({
                    id: userWithoutStripe,
                    email: 'no-stripe@example.com',
                    phoneNumber: null,
                    allSessionRevokeTimeMs: null,
                    currentLoginRequestId: null,
                });

                // Create and fund account
                const account = unwrap(
                    await financialController.getOrCreateFinancialAccount({
                        userId: userWithoutStripe,
                        ledger: LEDGERS.usd,
                    })
                );

                unwrap(
                    await financialController.internalTransaction({
                        transfers: [
                            {
                                amount: 500,
                                debitAccountId: ACCOUNT_IDS.assets_stripe,
                                creditAccountId: account.account.id,
                                code: TransferCodes.admin_credit,
                                currency: CurrencyCodes.usd,
                            },
                        ],
                    })
                );

                const result = await controller.payoutAccount({
                    userId: null,
                    userRole: 'system',
                    payoutUserId: userWithoutStripe,
                    payoutDestination: 'stripe',
                    payoutAmount: 500,
                });

                expect(result).toEqual(
                    failure({
                        errorCode: 'invalid_request',
                        errorMessage:
                            'The user does not have a Stripe account connected.',
                    })
                );

                await checkAccounts(financialInterface, [
                    {
                        id: account.account.id,
                        credits_posted: 500n,
                        credits_pending: 0n,
                        debits_posted: 0n,
                        debits_pending: 0n,
                    },
                    {
                        id: ACCOUNT_IDS.assets_stripe,
                        credits_posted: 0n,
                        credits_pending: 0n,
                        debits_posted: 1500n,
                        debits_pending: 0n,
                    },
                ]);
            });

            it('should return an error if the user stripe account is not active', async () => {
                await store.saveUser({
                    id: payoutUserId,
                    email: 'payout@example.com',
                    phoneNumber: null,
                    allSessionRevokeTimeMs: null,
                    currentLoginRequestId: null,
                    stripeAccountId: 'acct_test123',
                    stripeAccountStatus: 'pending',
                    stripeAccountRequirementsStatus: 'incomplete',
                });

                const result = await controller.payoutAccount({
                    userId: null,
                    userRole: 'system',
                    payoutUserId,
                    payoutDestination: 'stripe',
                    payoutAmount: 500,
                });

                expect(result).toEqual(
                    failure({
                        errorCode: 'invalid_request',
                        errorMessage:
                            'The user does not have an active Stripe account.',
                    })
                );
            });

            it('should return an error if assets stripe account does not have sufficient funds', async () => {
                stripeMock.createTransfer.mockResolvedValueOnce({
                    id: 'transfer_id',
                });

                // Try to payout more than available in user account
                const result = await controller.payoutAccount({
                    userId: null,
                    userRole: 'system',
                    payoutUserId,
                    payoutDestination: 'stripe',
                    payoutAmount: 2000,
                });

                expect(result).toEqual(
                    failure({
                        errorCode: 'insufficient_funds',
                        errorMessage:
                            'The account does not have sufficient funds to complete the payout.',
                    })
                );

                // Verify stripe transfer was NOT created
                expect(stripeMock.createTransfer).not.toHaveBeenCalled();
            });

            it('should return an error and void pending transfers when stripe transfer fails', async () => {
                stripeMock.createTransfer.mockRejectedValueOnce(
                    new Error('Stripe API error')
                );

                const result = await controller.payoutAccount({
                    userId: null,
                    userRole: 'system',
                    payoutUserId,
                    payoutDestination: 'stripe',
                    payoutAmount: 500,
                });

                expect(result).toEqual(
                    failure({
                        errorCode: 'server_error',
                        errorMessage: 'The server encountered an error.',
                    })
                );

                await checkAccounts(financialInterface, [
                    {
                        id: userAccount.account.id,
                        credits_posted: 1000n,
                        credits_pending: 0n,
                        debits_posted: 0n,
                        debits_pending: 0n,
                    },
                    {
                        id: ACCOUNT_IDS.assets_stripe,
                        credits_posted: 0n,
                        credits_pending: 0n,
                        debits_posted: 1000n,
                        debits_pending: 0n,
                    },
                ]);

                // Verify stripe transfer was attempted
                expect(stripeMock.createTransfer).toHaveBeenCalled();
            });
        });

        describe('cash payouts', () => {
            it('should return an error if requesting user is not a super user', async () => {
                const result = await controller.payoutAccount({
                    userId: payoutUserId,
                    userRole: null,
                    payoutUserId,
                    payoutDestination: 'cash',
                    payoutAmount: 500,
                });

                expect(result).toEqual(
                    failure({
                        errorCode: 'not_authorized',
                        errorMessage:
                            'You are not authorized to payout to cash.',
                    })
                );
            });

            it('should allow cash payouts for super users', async () => {
                unwrap(
                    await financialController.internalTransaction({
                        transfers: [
                            {
                                debitAccountId: ACCOUNT_IDS.assets_cash,
                                creditAccountId: ACCOUNT_IDS.liquidity_usd,
                                amount: 1000,
                                currency: CurrencyCodes.usd,
                                code: TransferCodes.admin_credit,
                            },
                        ],
                    })
                );

                const result = await controller.payoutAccount({
                    userId: null,
                    userRole: 'superUser',
                    payoutUserId,
                    payoutDestination: 'cash',
                    payoutAmount: 500,
                });

                expect(result).toEqual(
                    success({
                        payoutId: expect.any(String),
                    })
                );

                expect(store.externalPayouts).toEqual([
                    {
                        id: expect.any(String),
                        userId: payoutUserId,
                        externalDestination: 'cash',
                        amount: 500,
                        initatedAtMs: 555,
                        postedTransferId: expect.any(String),
                        postedAtMs: 555,
                        transferId: expect.any(String),
                        transactionId: expect.any(String),
                    },
                ]);
            });
        });

        describe('validation', () => {
            it('should return an error if amount is 0', async () => {
                const result = await controller.payoutAccount({
                    userId: null,
                    userRole: 'system',
                    payoutUserId,
                    payoutDestination: 'stripe',
                    payoutAmount: 0,
                });

                expect(result).toEqual(
                    failure({
                        errorCode: 'invalid_request',
                        errorMessage:
                            'The payout amount must be greater than zero.',
                    })
                );
            });

            it('should return an error if both payoutUserId and payoutStudioId are provided', async () => {
                const result = await controller.payoutAccount({
                    userId: null,
                    userRole: 'system',
                    payoutUserId,
                    payoutStudioId: 'studioId',
                    payoutDestination: 'stripe',
                    payoutAmount: 500,
                });

                expect(result).toEqual(
                    failure({
                        errorCode: 'invalid_request',
                        errorMessage:
                            'Cannot payout to both a user and a studio at the same time.',
                    })
                );
            });
        });
    });

    describe('listContractInvoices()', () => {
        const recordName = 'recordName';
        let contractId: string;
        let holdingUserId: string;
        let issuingUserId: string;
        let invoiceId1: string;
        let invoiceId2: string;

        beforeEach(async () => {
            store.subscriptionConfiguration = createTestSubConfiguration(
                (config) =>
                    config.addSubscription('sub1', (sub) =>
                        sub
                            .withTier('tier1')
                            .withAllDefaultFeatures()
                            .withContracts()
                            .withContractsCurrencyLimit('usd', {
                                maxCost: 10000,
                                minCost: 10,
                            })
                    )
            );

            await store.addRecord({
                name: recordName,
                ownerId: userId,
                studioId: null,
                secretHashes: [],
                secretSalt: '',
            });

            const user = await store.findUser(userId);
            await store.saveUser({
                ...user,
                subscriptionId: 'sub1',
                subscriptionStatus: 'active',
            });

            holdingUserId = 'holdingUser';
            issuingUserId = userId;

            await store.saveUser({
                id: holdingUserId,
                email: 'holding@example.com',
                phoneNumber: null,
                allSessionRevokeTimeMs: null,
                currentLoginRequestId: null,
                stripeAccountId: 'accountId',
                stripeAccountStatus: 'active',
                stripeAccountRequirementsStatus: 'complete',
            });

            // Create a contract
            contractId = 'contract1';
            await contractStore.putItem(recordName, {
                id: contractId,
                address: 'item1',
                initialValue: 1000,
                holdingUserId: holdingUserId,
                issuingUserId: issuingUserId,
                issuedAtMs: Date.now(),
                rate: 100,
                status: 'open',
                markers: [PRIVATE_MARKER],
            });

            // Create contract financial account and fund it
            const account = unwrap(
                await financialController.getOrCreateFinancialAccount({
                    contractId,
                    ledger: LEDGERS.usd,
                })
            );

            await financialController.internalTransaction({
                transfers: [
                    {
                        amount: 5000,
                        debitAccountId: ACCOUNT_IDS.assets_stripe,
                        creditAccountId: account.account.id,
                        code: TransferCodes.admin_credit,
                        currency: CurrencyCodes.usd,
                    },
                ],
            });

            // Create first invoice
            const invoiceResult1 = await controller.invoiceContract({
                contractId,
                amount: 100,
                payoutDestination: 'stripe',
                note: 'First invoice',
                userId: holdingUserId,
                userRole: null,
            });

            invoiceId1 = unwrap(invoiceResult1).invoiceId;

            // Create second invoice
            const invoiceResult2 = await controller.invoiceContract({
                contractId,
                amount: 200,
                payoutDestination: 'stripe',
                note: 'Second invoice',
                userId: holdingUserId,
                userRole: null,
            });

            invoiceId2 = unwrap(invoiceResult2).invoiceId;
        });

        it('should return all invoices for the contract', async () => {
            const result = await controller.listContractInvoices({
                contractId,
                userId: holdingUserId,
                userRole: null,
            });

            expect(result).toEqual(
                success([
                    {
                        id: invoiceId1,
                        contractId: contractId,
                        amount: 100,
                        status: 'open',
                        payoutDestination: 'stripe',
                        note: 'First invoice',
                    },
                    {
                        id: invoiceId2,
                        contractId: contractId,
                        amount: 200,
                        status: 'open',
                        payoutDestination: 'stripe',
                        note: 'Second invoice',
                    },
                ])
            );
        });

        it('should allow issuing user to view invoices', async () => {
            const result = await controller.listContractInvoices({
                contractId,
                userId: issuingUserId,
                userRole: null,
            });

            expect(result).toEqual(
                success([
                    {
                        id: invoiceId1,
                        contractId: contractId,
                        amount: 100,
                        status: 'open',
                        payoutDestination: 'stripe',
                        note: 'First invoice',
                    },
                    {
                        id: invoiceId2,
                        contractId: contractId,
                        amount: 200,
                        status: 'open',
                        payoutDestination: 'stripe',
                        note: 'Second invoice',
                    },
                ])
            );
        });

        it('should return not_authorized if user cannot access the contract', async () => {
            const otherUserId = 'otherUser';
            await store.saveUser({
                id: otherUserId,
                email: 'other@example.com',
                phoneNumber: null,
                allSessionRevokeTimeMs: null,
                currentLoginRequestId: null,
            });

            const result = await controller.listContractInvoices({
                contractId,
                userId: otherUserId,
                userRole: null,
            });

            expect(result).toEqual(
                failure({
                    errorCode: 'not_authorized',
                    errorMessage:
                        'You are not authorized to view invoices for the contract.',
                })
            );
        });

        it('should allow super users to view invoices for any contract', async () => {
            const result = await controller.listContractInvoices({
                contractId,
                userId: 'someOtherUser',
                userRole: 'superUser',
            });

            expect(result).toEqual(
                success([
                    {
                        id: invoiceId1,
                        contractId: contractId,
                        amount: 100,
                        status: 'open',
                        payoutDestination: 'stripe',
                        note: 'First invoice',
                    },
                    {
                        id: invoiceId2,
                        contractId: contractId,
                        amount: 200,
                        status: 'open',
                        payoutDestination: 'stripe',
                        note: 'Second invoice',
                    },
                ])
            );
        });
    });

    describe('cancelInvoice()', () => {
        const recordName = 'recordName';
        let contractId: string;
        let holdingUserId: string;
        let issuingUserId: string;
        let invoiceId: string;

        beforeEach(async () => {
            store.subscriptionConfiguration = createTestSubConfiguration(
                (config) =>
                    config.addSubscription('sub1', (sub) =>
                        sub
                            .withTier('tier1')
                            .withAllDefaultFeatures()
                            .withContracts()
                            .withContractsCurrencyLimit('usd', {
                                maxCost: 10000,
                                minCost: 10,
                            })
                    )
            );

            await store.addRecord({
                name: recordName,
                ownerId: userId,
                studioId: null,
                secretHashes: [],
                secretSalt: '',
            });

            const user = await store.findUser(userId);
            await store.saveUser({
                ...user,
                subscriptionId: 'sub1',
                subscriptionStatus: 'active',
            });

            holdingUserId = 'holdingUser';
            issuingUserId = userId;

            await store.saveUser({
                id: holdingUserId,
                email: 'holding@example.com',
                phoneNumber: null,
                allSessionRevokeTimeMs: null,
                currentLoginRequestId: null,
                stripeAccountId: 'accountId',
                stripeAccountStatus: 'active',
                stripeAccountRequirementsStatus: 'complete',
            });

            // Create a contract
            contractId = 'contract1';
            await contractStore.putItem(recordName, {
                id: contractId,
                address: 'item1',
                initialValue: 1000,
                holdingUserId: holdingUserId,
                issuingUserId: issuingUserId,
                issuedAtMs: Date.now(),
                rate: 100,
                status: 'open',
                markers: [PRIVATE_MARKER],
            });

            // Create contract financial account and fund it
            const account = unwrap(
                await financialController.getOrCreateFinancialAccount({
                    contractId,
                    ledger: LEDGERS.usd,
                })
            );

            await financialController.internalTransaction({
                transfers: [
                    {
                        amount: 5000,
                        debitAccountId: ACCOUNT_IDS.assets_stripe,
                        creditAccountId: account.account.id,
                        code: TransferCodes.admin_credit,
                        currency: CurrencyCodes.usd,
                    },
                ],
            });

            // Create an invoice
            const invoiceResult = await controller.invoiceContract({
                contractId,
                amount: 100,
                payoutDestination: 'stripe',
                note: 'Test invoice',
                userId: holdingUserId,
                userRole: null,
            });

            invoiceId = unwrap(invoiceResult).invoiceId;
        });

        it('should mark the invoice as void', async () => {
            const result = await controller.cancelInvoice({
                invoiceId,
                userId: holdingUserId,
                userRole: null,
            });

            expect(result).toEqual(success());

            // Verify the invoice is now void
            const invoice = await contractStore.getInvoiceById(invoiceId);
            expect(invoice?.invoice?.status).toBe('void');
        });

        it('should allow issuing user to cancel invoices', async () => {
            const result = await controller.cancelInvoice({
                invoiceId,
                userId: issuingUserId,
                userRole: null,
            });

            expect(result).toEqual(success());

            // Verify the invoice is now void
            const invoice = await contractStore.getInvoiceById(invoiceId);
            expect(invoice?.invoice?.status).toBe('void');
        });

        it('should return not_found if invoice does not exist', async () => {
            const result = await controller.cancelInvoice({
                invoiceId: 'nonexistent',
                userId: holdingUserId,
                userRole: null,
            });

            expect(result).toEqual(
                failure({
                    errorCode: 'not_found',
                    errorMessage: 'The invoice could not be found.',
                })
            );
        });

        it('should return not_authorized if user cannot access the contract', async () => {
            const otherUserId = 'otherUser';
            await store.saveUser({
                id: otherUserId,
                email: 'other@example.com',
                phoneNumber: null,
                allSessionRevokeTimeMs: null,
                currentLoginRequestId: null,
            });

            const result = await controller.cancelInvoice({
                invoiceId,
                userId: otherUserId,
                userRole: null,
            });

            expect(result).toEqual(
                failure({
                    errorCode: 'not_authorized',
                    errorMessage:
                        'You are not authorized to perform this operation.',
                })
            );
        });

        it('should allow super users to cancel any invoice', async () => {
            const result = await controller.cancelInvoice({
                invoiceId,
                userId: 'someOtherUser',
                userRole: 'superUser',
            });

            expect(result).toEqual(success());

            // Verify the invoice is now void
            const invoice = await contractStore.getInvoiceById(invoiceId);
            expect(invoice?.invoice?.status).toBe('void');
        });

        it('should return invalid_request if invoice is already void', async () => {
            // First cancellation should succeed
            await controller.cancelInvoice({
                invoiceId,
                userId: holdingUserId,
                userRole: null,
            });

            // Second cancellation should fail
            const result = await controller.cancelInvoice({
                invoiceId,
                userId: holdingUserId,
                userRole: null,
            });

            expect(result).toEqual(
                failure({
                    errorCode: 'invalid_request',
                    errorMessage: 'Only open invoices can be cancelled.',
                })
            );
        });
    });

    describe('createStripeLoginLink()', () => {
        beforeEach(async () => {
            const user = await store.findUser(userId);
            await store.saveUser({
                ...user,
                stripeAccountId: 'acct_user123',
                stripeAccountStatus: 'active',
                stripeAccountRequirementsStatus: 'complete',
            });

            stripeMock.createLoginLink.mockResolvedValueOnce({
                url: 'https://stripe.com/login/test123',
            });
        });

        it('should return a stripe login link for user', async () => {
            const result = await controller.createStripeLoginLink({
                userId,
            });

            expect(result).toEqual(
                success({
                    url: 'https://stripe.com/login/test123',
                })
            );

            // Verify stripe was called with the correct account
            expect(stripeMock.createLoginLink).toHaveBeenCalledWith({
                account: 'acct_user123',
            });
        });

        it('should return a stripe login link for studio', async () => {
            const studioId = 'testStudio';
            await store.addStudio({
                id: studioId,
                comId: 'comId1',
                displayName: 'Test Studio',
                logoUrl: 'https://example.com/logo.png',
                playerConfig: {
                    ab1BootstrapURL: 'https://example.com/ab1',
                },
                subscriptionId: 'sub_id',
                subscriptionStatus: 'active',
                subscriptionPeriodStartMs: 0,
                subscriptionPeriodEndMs: 1000000000,
                stripeAccountId: 'acct_studio123',
                stripeAccountStatus: 'active',
                stripeAccountRequirementsStatus: 'complete',
            });

            // Set up admin role for user on studio
            await store.addStudioAssignment({
                studioId,
                userId,
                role: 'admin',
                isPrimaryContact: true,
            });

            store.subscriptionConfiguration = createTestSubConfiguration(
                (config) =>
                    config.addSubscription('sub_id', (sub) =>
                        sub
                            .withTier('tier1')
                            .withAllDefaultFeatures()
                            .withStore()
                    )
            );

            const result = await controller.createStripeLoginLink({
                userId,
                studioId,
            });

            expect(result).toEqual(
                success({
                    url: 'https://stripe.com/login/test123',
                })
            );

            // Verify stripe was called with the studio account
            expect(stripeMock.createLoginLink).toHaveBeenCalledWith({
                account: 'acct_studio123',
            });
        });

        it('should return not_found if user does not have stripe account', async () => {
            const userWithoutStripe = await createTestUser(
                {
                    auth: auth,
                    authMessenger: authMessenger,
                },
                'nostripe@example.com'
            );

            const result = await controller.createStripeLoginLink({
                userId: userWithoutStripe.userId,
            });

            expect(result).toEqual(
                failure({
                    errorCode: 'not_found',
                    errorMessage: 'No Stripe account found.',
                })
            );
        });

        it('should return not_authorized if user is not admin of studio', async () => {
            const studioId = 'testStudio';
            await store.addStudio({
                id: studioId,
                comId: 'comId1',
                displayName: 'Test Studio',
                logoUrl: 'https://example.com/logo.png',
                playerConfig: {
                    ab1BootstrapURL: 'https://example.com/ab1',
                },
                subscriptionId: 'sub_id',
                subscriptionStatus: 'active',
                subscriptionPeriodStartMs: 0,
                subscriptionPeriodEndMs: 1000000000,
                stripeAccountId: 'acct_studio123',
                stripeAccountStatus: 'active',
                stripeAccountRequirementsStatus: 'complete',
            });

            // Don't set up any roles - user has no access

            const result = await controller.createStripeLoginLink({
                userId,
                studioId,
            });

            expect(result).toEqual(
                failure({
                    errorCode: 'not_authorized',
                    errorMessage:
                        'You are not authorized to perform this action.',
                })
            );
        });

        it('should return not_authorized if studio subscription features are not allowed', async () => {
            const studioId = 'testStudio';
            await store.addStudio({
                id: studioId,
                comId: 'comId1',
                displayName: 'Test Studio',
                logoUrl: 'https://example.com/logo.png',
                playerConfig: {
                    ab1BootstrapURL: 'https://example.com/ab1',
                },
                subscriptionId: 'sub_id',
                subscriptionStatus: 'expired',
                subscriptionPeriodStartMs: 0,
                subscriptionPeriodEndMs: 100, // Expired
                stripeAccountId: 'acct_studio123',
                stripeAccountStatus: 'active',
                stripeAccountRequirementsStatus: 'complete',
            });

            // Set up admin role for user on studio
            await store.addStudioAssignment({
                studioId,
                userId,
                role: 'admin',
                isPrimaryContact: true,
            });

            store.subscriptionConfiguration = createTestSubConfiguration(
                (config) =>
                    config
                        .addSubscription('sub_id', (sub) =>
                            sub.withTier('tier1').withAllDefaultFeatures()
                        )
                        .withStudioDefaultFeatures((features) =>
                            features.withAllDefaultFeatures().withStore({
                                allowed: false,
                            })
                        )
            );

            const result = await controller.createStripeLoginLink({
                userId,
                studioId,
            });

            expect(result).toEqual(
                failure({
                    errorCode: 'not_authorized',
                    errorMessage:
                        'You are not authorized to perform this action.',
                })
            );
        });

        it('should return studio_not_found if studio does not exist', async () => {
            const result = await controller.createStripeLoginLink({
                userId,
                studioId: 'nonexistent',
            });

            expect(result).toEqual(
                failure({
                    errorCode: 'studio_not_found',
                    errorMessage: 'The given studio was not found.',
                })
            );
        });
    });

    describe('fulfillCheckoutSession()', () => {
        beforeEach(async () => {
            store.subscriptionConfiguration = merge(
                createTestSubConfiguration(),
                {
                    subscriptions: [
                        {
                            id: 'sub1',
                            eligibleProducts: [],
                            product: '',
                            featureList: [],
                            tier: 'tier1',
                            creditExpiration: 'never-expire',
                        },
                    ],
                    tiers: {
                        tier1: {
                            features: merge(allowAllFeatures(), {
                                store: {
                                    allowed: true,
                                    currencyLimits: {
                                        usd: {
                                            maxCost: 10000,
                                            minCost: 10,
                                            fee: {
                                                type: 'fixed',
                                                amount: 10,
                                            },
                                        },
                                    },
                                },
                            } as Partial<FeaturesConfiguration>),
                        },
                    },
                } as Partial<SubscriptionConfiguration>
            );

            nowMock.mockReturnValue(101);

            await store.addStudio({
                id: 'studioId',
                comId: 'comId1',
                displayName: 'studio',
                logoUrl: 'https://example.com/logo.png',
                playerConfig: {
                    ab1BootstrapURL: 'https://example.com/ab1',
                },
                subscriptionId: 'sub1',
                subscriptionStatus: 'active',
                subscriptionPeriodStartMs: 100,
                subscriptionPeriodEndMs: 1000,
                stripeAccountId: 'accountId',
                stripeAccountStatus: 'active',
                stripeAccountRequirementsStatus: 'complete',
            });

            await store.addRecord({
                name: 'studioId',
                studioId: 'studioId',
                ownerId: null,
                secretHashes: [],
                secretSalt: 'secret',
            });

            await purchasableItemsStore.putItem('studioId', {
                address: 'item1',
                name: 'Item 1',
                description: 'Description 1',
                imageUrls: [],
                currency: 'usd',
                cost: 100,
                roleName: 'myRole',
                taxCode: null,
                roleGrantTimeMs: null,
                markers: [PUBLIC_READ_MARKER],
            });

            await store.updateCheckoutSessionInfo({
                id: 'session1',
                status: 'open',
                paymentStatus: 'unpaid',
                paid: false,
                stripeCheckoutSessionId: 'checkout1',
                userId: userId,
                invoice: {
                    currency: 'usd',
                    paid: false,
                    status: 'open',
                    description: 'description',
                    stripeInvoiceId: 'invoice1',
                    tax: 0,
                    subtotal: 100,
                    total: 100,
                    stripeHostedInvoiceUrl: 'hosted-url',
                    stripeInvoicePdfUrl: 'pdf-url',
                },
                fulfilledAtMs: null,
                items: [
                    {
                        type: 'role',
                        recordName: 'studioId',
                        purchasableItemAddress: 'item1',
                        role: 'myRole',
                        roleGrantTimeMs: null,
                    },
                ],
            });
        });

        it('should return not_found if the checkout session does not exist', async () => {
            const result = await controller.fulfillCheckoutSession({
                userId: userId,
                sessionId: 'missing',
                activation: 'now',
            });

            expect(result).toEqual({
                success: false,
                errorCode: 'not_found',
                errorMessage: 'The checkout session does not exist.',
            });
        });

        it('should return not_authorized if the user ID doesnt match the session', async () => {
            const result = await controller.fulfillCheckoutSession({
                userId: 'different',
                sessionId: 'session1',
                activation: 'now',
            });

            expect(result).toEqual({
                success: false,
                errorCode: 'not_authorized',
                errorMessage:
                    'You are not authorized to accept fulfillment of this checkout session.',
            });
        });

        it('should return invalid_request if the session has expired', async () => {
            await store.updateCheckoutSessionInfo({
                id: 'session1',
                status: 'expired',
                paymentStatus: 'unpaid',
                paid: false,
                stripeCheckoutSessionId: 'checkout1',
                userId: userId,
                invoice: null,
                fulfilledAtMs: null,
                items: [
                    {
                        type: 'role',
                        recordName: 'studioId',
                        purchasableItemAddress: 'item1',
                        role: 'myRole',
                        roleGrantTimeMs: null,
                    },
                ],
            });

            const result = await controller.fulfillCheckoutSession({
                userId: userId,
                sessionId: 'session1',
                activation: 'now',
            });

            expect(result).toEqual({
                success: false,
                errorCode: 'invalid_request',
                errorMessage: 'The checkout session has expired.',
            });
        });

        it('should return invalid_request if the session is still open', async () => {
            await store.updateCheckoutSessionInfo({
                id: 'session1',
                status: 'open',
                paymentStatus: 'paid',
                paid: false,
                stripeCheckoutSessionId: 'checkout1',
                userId: userId,
                invoice: null,
                fulfilledAtMs: null,
                items: [
                    {
                        type: 'role',
                        recordName: 'studioId',
                        purchasableItemAddress: 'item1',
                        role: 'myRole',
                        roleGrantTimeMs: null,
                    },
                ],
            });

            const result = await controller.fulfillCheckoutSession({
                userId: userId,
                sessionId: 'session1',
                activation: 'now',
            });

            expect(result).toEqual({
                success: false,
                errorCode: 'invalid_request',
                errorMessage: 'The checkout session has not been completed.',
            });
        });

        it('should return invalid_request if the session is complete but not paid', async () => {
            await store.updateCheckoutSessionInfo({
                id: 'session1',
                status: 'complete',
                paymentStatus: 'unpaid',
                paid: false,
                stripeCheckoutSessionId: 'checkout1',
                userId: userId,
                invoice: null,
                fulfilledAtMs: null,
                items: [
                    {
                        type: 'role',
                        recordName: 'studioId',
                        purchasableItemAddress: 'item1',
                        role: 'myRole',
                        roleGrantTimeMs: null,
                    },
                ],
            });

            const result = await controller.fulfillCheckoutSession({
                userId: userId,
                sessionId: 'session1',
                activation: 'now',
            });

            expect(result).toEqual({
                success: false,
                errorCode: 'invalid_request',
                errorMessage: 'The checkout session has not been paid for.',
            });
        });

        it('should return success if the session has already been fulfilled', async () => {
            await store.updateCheckoutSessionInfo({
                id: 'session1',
                status: 'complete',
                paymentStatus: 'paid',
                paid: true,
                stripeCheckoutSessionId: 'checkout1',
                userId: userId,
                invoice: null,
                fulfilledAtMs: 199,
                items: [
                    {
                        type: 'role',
                        recordName: 'studioId',
                        purchasableItemAddress: 'item1',
                        role: 'myRole',
                        roleGrantTimeMs: null,
                    },
                ],
            });

            const result = await controller.fulfillCheckoutSession({
                userId: userId,
                sessionId: 'session1',
                activation: 'now',
            });

            expect(result).toEqual({
                success: true,
            });

            const roles = await store.listRolesForUser('studioId', userId);

            expect(roles).toEqual([]);
            expect(store.purchasedItems).toEqual([]);
        });

        it('should grant the purchased items if personally accepting fulfillment', async () => {
            await store.updateCheckoutSessionInfo({
                id: 'session1',
                status: 'complete',
                paymentStatus: 'paid',
                paid: true,
                stripeCheckoutSessionId: 'checkout1',
                userId: userId,
                invoice: null,
                fulfilledAtMs: null,
                items: [
                    {
                        type: 'role',
                        recordName: 'studioId',
                        purchasableItemAddress: 'item1',
                        role: 'myRole',
                        roleGrantTimeMs: null,
                    },
                ],
            });

            nowMock.mockReturnValue(200);

            const result = await controller.fulfillCheckoutSession({
                userId: userId,
                sessionId: 'session1',
                activation: 'now',
            });

            expect(result).toEqual({
                success: true,
            });

            const roles = await store.listRolesForUser('studioId', userId);

            expect(roles).toEqual([
                {
                    role: 'myRole',
                    expireTimeMs: null,
                },
            ]);

            expect(store.purchasedItems).toEqual([
                {
                    id: expect.any(String),
                    recordName: 'studioId',
                    userId: userId,
                    purchasableItemAddress: 'item1',
                    checkoutSessionId: 'session1',
                    roleName: 'myRole',
                    roleGrantTimeMs: null,
                    activatedTimeMs: 200,
                    activationKeyId: null,
                },
            ]);
            expect(store.checkoutSessions).toEqual([
                {
                    id: 'session1',
                    stripeStatus: 'complete',
                    stripePaymentStatus: 'paid',
                    paid: true,
                    stripeCheckoutSessionId: 'checkout1',
                    userId: userId,
                    invoiceId: expect.any(String),
                    fulfilledAtMs: 200,
                    items: [
                        {
                            type: 'role',
                            recordName: 'studioId',
                            purchasableItemAddress: 'item1',
                            role: 'myRole',
                            roleGrantTimeMs: null,
                        },
                    ],
                    transfersPending: false,
                },
            ]);
        });

        describe('contract', () => {
            beforeEach(async () => {
                await contractStore.createItem('studioId', {
                    id: 'contractId',
                    address: 'item1',
                    holdingUserId: userId,
                    issuingUserId: userId,
                    initialValue: 100,
                    rate: 1,
                    issuedAtMs: 100,
                    markers: [PUBLIC_READ_MARKER],
                    status: 'pending',
                });
            });

            it('should open the contract and complete the pending transfers', async () => {
                const contractAccount = unwrap(
                    await financialController.getOrCreateFinancialAccount({
                        contractId: 'contractId',
                        ledger: LEDGERS.usd,
                    })
                );

                unwrap(
                    await financialController.internalTransaction({
                        transfers: [
                            {
                                transferId: '10',
                                amount: 100,
                                code: TransferCodes.contract_payment,
                                debitAccountId: ACCOUNT_IDS.assets_stripe,
                                creditAccountId: contractAccount!.account.id,
                                currency: CurrencyCodes.usd,
                                pending: true,
                                timeoutSeconds: 300,
                            },
                            {
                                transferId: '11',
                                amount: 10,
                                code: TransferCodes.contract_payment,
                                debitAccountId: ACCOUNT_IDS.assets_stripe,
                                creditAccountId:
                                    ACCOUNT_IDS.revenue_xp_platform_fees,
                                currency: CurrencyCodes.usd,
                                pending: true,
                                timeoutSeconds: 300,
                            },
                        ],
                        transactionId: '9',
                    })
                );

                await store.updateCheckoutSessionInfo({
                    id: 'session1',
                    status: 'complete',
                    paymentStatus: 'paid',
                    paid: true,
                    stripeCheckoutSessionId: 'checkout1',
                    userId: userId,
                    invoice: null,
                    fulfilledAtMs: null,
                    items: [
                        {
                            type: 'contract',
                            recordName: 'studioId',
                            contractAddress: 'item1',
                            contractId: 'contractId',
                            value: 100,
                        },
                    ],
                    transferIds: ['10', '11'],
                    transfersPending: true,
                    transactionId: '9',
                });

                nowMock.mockReturnValue(200);

                const result = await controller.fulfillCheckoutSession({
                    userId: userId,
                    sessionId: 'session1',
                    activation: 'now',
                });

                expect(result).toEqual({
                    success: true,
                });

                expect(store.checkoutSessions).toEqual([
                    {
                        id: 'session1',
                        stripeStatus: 'complete',
                        stripePaymentStatus: 'paid',
                        paid: true,
                        stripeCheckoutSessionId: 'checkout1',
                        userId: userId,
                        invoiceId: expect.any(String),
                        fulfilledAtMs: 200,
                        items: [
                            {
                                type: 'contract',
                                recordName: 'studioId',
                                contractAddress: 'item1',
                                contractId: 'contractId',
                                value: 100,
                            },
                        ],
                        transferIds: ['10', '11'],
                        transfersPending: false,
                        transactionId: '9',
                    },
                ]);

                const contract = await contractStore.getItemByAddress(
                    'studioId',
                    'item1'
                );
                expect(contract).toEqual({
                    id: 'contractId',
                    address: 'item1',
                    holdingUserId: userId,
                    issuingUserId: userId,
                    initialValue: 100,
                    rate: 1,
                    issuedAtMs: 100,
                    markers: [PUBLIC_READ_MARKER],
                    status: 'open',
                });

                // Check that the pending transfers have been posted
                checkTransfers(
                    await financialInterface.lookupTransfers([
                        10n,
                        11n,
                        2n,
                        3n,
                    ]),
                    [
                        {
                            id: 10n,
                            amount: 100n,
                            code: TransferCodes.contract_payment,
                            credit_account_id: contractAccount!.account.id,
                            debit_account_id: ACCOUNT_IDS.assets_stripe,
                            flags: TransferFlags.linked | TransferFlags.pending,
                            ledger: LEDGERS.usd,
                            user_data_128: 9n,
                        },
                        {
                            id: 11n,
                            amount: 10n,
                            code: TransferCodes.contract_payment,
                            credit_account_id:
                                ACCOUNT_IDS.revenue_xp_platform_fees,
                            debit_account_id: ACCOUNT_IDS.assets_stripe,
                            flags: TransferFlags.pending,
                            ledger: LEDGERS.usd,
                            user_data_128: 9n,
                        },
                        {
                            id: 2n,
                            pending_id: 10n,
                            flags:
                                TransferFlags.linked |
                                TransferFlags.post_pending_transfer,
                            user_data_128: 9n,
                        },
                        {
                            id: 3n,
                            pending_id: 11n,
                            flags: TransferFlags.post_pending_transfer,
                            user_data_128: 9n,
                        },
                    ]
                );

                await checkAccounts(financialInterface, [
                    {
                        id: ACCOUNT_IDS.assets_stripe,
                        credits_posted: 0n,
                        debits_posted: 110n,
                        credits_pending: 0n,
                        debits_pending: 0n,
                    },
                    {
                        id: ACCOUNT_IDS.revenue_xp_platform_fees,
                        credits_posted: 10n,
                        debits_posted: 0n,
                        credits_pending: 0n,
                        debits_pending: 0n,
                    },
                    {
                        id: contractAccount!.account.id,
                        credits_posted: 100n,
                        debits_posted: 0n,
                        credits_pending: 0n,
                        debits_pending: 0n,
                    },
                ]);
            });
        });

        it('should return invalid_request if trying to personally accept fulfillment as a guest', async () => {
            await store.updateCheckoutSessionInfo({
                id: 'session1',
                status: 'complete',
                paymentStatus: 'paid',
                paid: true,
                stripeCheckoutSessionId: 'checkout1',
                userId: null,
                invoice: null,
                fulfilledAtMs: null,
                items: [
                    {
                        type: 'role',
                        recordName: 'studioId',
                        purchasableItemAddress: 'item1',
                        role: 'myRole',
                        roleGrantTimeMs: null,
                    },
                ],
            });

            nowMock.mockReturnValue(200);

            const result = await controller.fulfillCheckoutSession({
                userId: null,
                sessionId: 'session1',
                activation: 'now',
            });

            expect(result).toEqual({
                success: false,
                errorCode: 'invalid_request',
                errorMessage:
                    'Guests cannot accept immediate fulfillment of a checkout session.',
            });

            const roles = await store.listRolesForUser('studioId', userId);

            expect(roles).toEqual([]);

            expect(store.purchasedItems).toEqual([]);
            expect(store.checkoutSessions).toEqual([
                {
                    id: 'session1',
                    stripeStatus: 'complete',
                    stripePaymentStatus: 'paid',
                    paid: true,
                    stripeCheckoutSessionId: 'checkout1',
                    userId: null,
                    invoiceId: expect.any(String),
                    fulfilledAtMs: null,
                    items: [
                        {
                            type: 'role',
                            recordName: 'studioId',
                            purchasableItemAddress: 'item1',
                            role: 'myRole',
                            roleGrantTimeMs: null,
                        },
                    ],
                },
            ]);
        });

        it('should return an access key if not personally accepting fulfillment', async () => {
            await store.updateCheckoutSessionInfo({
                id: 'session1',
                status: 'complete',
                paymentStatus: 'paid',
                paid: true,
                stripeCheckoutSessionId: 'checkout1',
                userId: userId,
                invoice: null,
                fulfilledAtMs: null,
                items: [
                    {
                        type: 'role',
                        recordName: 'studioId',
                        purchasableItemAddress: 'item1',
                        role: 'myRole',
                        roleGrantTimeMs: null,
                    },
                ],
                transfersPending: false,
            });

            nowMock.mockReturnValue(200);

            const result = await controller.fulfillCheckoutSession({
                userId: userId,
                sessionId: 'session1',
                activation: 'later',
            });

            expect(result).toEqual({
                success: true,
                activationKey: expect.any(String),
                activationUrl: expect.stringMatching(
                    /^https:\/\/return-url\/store\/activate\?key=/
                ),
            });

            const roles = await store.listRolesForUser('studioId', userId);

            expect(roles).toEqual([]);

            expect(store.purchasedItems).toEqual([
                {
                    id: expect.any(String),
                    recordName: 'studioId',
                    userId: null,
                    purchasableItemAddress: 'item1',
                    checkoutSessionId: 'session1',
                    roleName: 'myRole',
                    roleGrantTimeMs: null,
                    activatedTimeMs: null,
                    activationKeyId: expect.any(String),
                },
            ]);
            expect(store.checkoutSessions).toEqual([
                {
                    id: 'session1',
                    stripeStatus: 'complete',
                    stripePaymentStatus: 'paid',
                    paid: true,
                    stripeCheckoutSessionId: 'checkout1',
                    userId: userId,
                    invoiceId: expect.any(String),
                    fulfilledAtMs: 200,
                    items: [
                        {
                            type: 'role',
                            recordName: 'studioId',
                            purchasableItemAddress: 'item1',
                            role: 'myRole',
                            roleGrantTimeMs: null,
                        },
                    ],
                    transfersPending: false,
                },
            ]);
        });
    });

    describe('claimActivationKey()', () => {
        let activationKey: string;

        beforeEach(async () => {
            store.subscriptionConfiguration = merge(
                createTestSubConfiguration(),
                {
                    subscriptions: [
                        {
                            id: 'sub1',
                            eligibleProducts: [],
                            product: '',
                            featureList: [],
                            tier: 'tier1',
                            creditExpiration: 'never-expire',
                        },
                    ],
                    tiers: {
                        tier1: {
                            features: merge(allowAllFeatures(), {
                                store: {
                                    allowed: true,
                                    currencyLimits: {
                                        usd: {
                                            maxCost: 10000,
                                            minCost: 10,
                                            fee: {
                                                type: 'fixed',
                                                amount: 10,
                                            },
                                        },
                                    },
                                },
                            } as Partial<FeaturesConfiguration>),
                        },
                    },
                } as Partial<SubscriptionConfiguration>
            );

            nowMock.mockReturnValue(101);

            await store.addStudio({
                id: 'studioId',
                comId: 'comId1',
                displayName: 'studio',
                logoUrl: 'https://example.com/logo.png',
                playerConfig: {
                    ab1BootstrapURL: 'https://example.com/ab1',
                },
                subscriptionId: 'sub1',
                subscriptionStatus: 'active',
                subscriptionPeriodStartMs: 100,
                subscriptionPeriodEndMs: 1000,
                stripeAccountId: 'accountId',
                stripeAccountStatus: 'active',
                stripeAccountRequirementsStatus: 'complete',
            });

            await store.addRecord({
                name: 'studioId',
                studioId: 'studioId',
                ownerId: null,
                secretHashes: [],
                secretSalt: 'secret',
            });

            await purchasableItemsStore.putItem('studioId', {
                address: 'item1',
                name: 'Item 1',
                description: 'Description 1',
                imageUrls: [],
                currency: 'usd',
                cost: 100,
                roleName: 'myRole',
                taxCode: null,
                roleGrantTimeMs: null,
                markers: [PUBLIC_READ_MARKER],
            });

            await store.updateCheckoutSessionInfo({
                id: 'session1',
                status: 'complete',
                paymentStatus: 'paid',
                paid: true,
                stripeCheckoutSessionId: 'checkout1',
                userId: userId,
                invoice: {
                    currency: 'usd',
                    paid: false,
                    status: 'open',
                    description: 'description',
                    stripeInvoiceId: 'invoice1',
                    tax: 0,
                    subtotal: 100,
                    total: 100,
                    stripeHostedInvoiceUrl: 'hosted-url',
                    stripeInvoicePdfUrl: 'pdf-url',
                },
                fulfilledAtMs: null,
                items: [
                    {
                        type: 'role',
                        recordName: 'studioId',
                        purchasableItemAddress: 'item1',
                        role: 'myRole',
                        roleGrantTimeMs: null,
                    },
                ],
            });

            nowMock.mockReturnValue(200);

            const result = (await controller.fulfillCheckoutSession({
                userId: userId,
                sessionId: 'session1',
                activation: 'later',
            })) as FulfillCheckoutSessionSuccess;

            expect(result).toEqual({
                success: true,
                activationKey: expect.any(String),
                activationUrl: expect.any(String),
            });

            activationKey = result.activationKey;

            nowMock.mockReturnValue(300);
        });

        it('should grant the purchased items to the user if the activation key is valid', async () => {
            const result = await controller.claimActivationKey({
                userId,
                activationKey,
                target: 'self',
                ipAddress: '127.0.0.1',
            });

            expect(result).toEqual({
                success: true,
                userId,
            });

            const roles = await store.listRolesForUser('studioId', userId);

            expect(roles).toEqual([
                {
                    role: 'myRole',
                    expireTimeMs: null,
                },
            ]);
            expect(store.purchasedItems).toEqual([
                {
                    id: expect.any(String),
                    recordName: 'studioId',
                    userId: userId,
                    purchasableItemAddress: 'item1',
                    checkoutSessionId: 'session1',
                    roleName: 'myRole',
                    roleGrantTimeMs: null,
                    activatedTimeMs: 300,
                    activationKeyId: expect.any(String),
                },
            ]);
            expect(store.checkoutSessions).toEqual([
                {
                    id: 'session1',
                    stripeStatus: 'complete',
                    stripePaymentStatus: 'paid',
                    paid: true,
                    stripeCheckoutSessionId: 'checkout1',
                    userId: userId,
                    invoiceId: expect.any(String),
                    fulfilledAtMs: 200,
                    items: [
                        {
                            type: 'role',
                            recordName: 'studioId',
                            purchasableItemAddress: 'item1',
                            role: 'myRole',
                            roleGrantTimeMs: null,
                        },
                    ],
                    transfersPending: false,
                },
            ]);
        });

        it('should create a new user account when the target is a guest', async () => {
            const result = (await controller.claimActivationKey({
                userId,
                activationKey,
                target: 'guest',
                ipAddress: '127.0.0.1',
            })) as ClaimActivationKeySuccess;

            expect(result).toEqual({
                success: true,
                userId: expect.any(String),
                sessionKey: expect.any(String),
                connectionKey: expect.any(String),
                expireTimeMs: null,
            });

            const roles = await store.listRolesForUser(
                'studioId',
                result.userId
            );

            expect(roles).toEqual([
                {
                    role: 'myRole',
                    expireTimeMs: null,
                },
            ]);
            expect(store.purchasedItems).toEqual([
                {
                    id: expect.any(String),
                    recordName: 'studioId',
                    userId: result.userId,
                    purchasableItemAddress: 'item1',
                    checkoutSessionId: 'session1',
                    roleName: 'myRole',
                    roleGrantTimeMs: null,
                    activatedTimeMs: 300,
                    activationKeyId: expect.any(String),
                },
            ]);
            expect(store.checkoutSessions).toEqual([
                {
                    id: 'session1',
                    stripeStatus: 'complete',
                    stripePaymentStatus: 'paid',
                    paid: true,
                    stripeCheckoutSessionId: 'checkout1',
                    userId: userId,
                    invoiceId: expect.any(String),
                    fulfilledAtMs: 200,
                    items: [
                        {
                            type: 'role',
                            recordName: 'studioId',
                            purchasableItemAddress: 'item1',
                            role: 'myRole',
                            roleGrantTimeMs: null,
                        },
                    ],
                    transfersPending: false,
                },
            ]);

            const validation = await auth.validateSessionKey(result.sessionKey);
            expect(validation).toMatchObject({
                success: true,
                userId: result.userId,
                sessionId: expect.any(String),
            });

            const token = generateV1ConnectionToken(
                result.connectionKey,
                'connectionId',
                'recordName',
                'inst'
            );

            const validation2 = await auth.validateConnectionToken(token);
            expect(validation2).toMatchObject({
                success: true,
                userId: result.userId,
                sessionId: expect.any(String),
                connectionId: 'connectionId',
                recordName: 'recordName',
                inst: 'inst',
            });
        });

        it('should return invalid_request if given an invalid activation key', async () => {
            const result = await controller.claimActivationKey({
                userId,
                activationKey: 'invalid',
                target: 'self',
                ipAddress: '127.0.0.1',
            });

            expect(result).toEqual({
                success: false,
                errorCode: 'invalid_request',
                errorMessage: 'The activation key is invalid.',
            });
        });

        it('should return not_logged_in if given a null user when self activating', async () => {
            const result = await controller.claimActivationKey({
                userId: null,
                activationKey: activationKey,
                target: 'self',
                ipAddress: '127.0.0.1',
            });

            expect(result).toEqual({
                success: false,
                errorCode: 'not_logged_in',
                errorMessage: 'You need to be logged in to use target = self.',
            });
        });

        it('should do nothing if the items have already been activated', async () => {
            const item = store.purchasedItems[0];
            await store.savePurchasedItem({
                ...item,
                activatedTimeMs: 100,
            });

            const result = await controller.claimActivationKey({
                userId,
                activationKey,
                target: 'self',
                ipAddress: '127.0.0.1',
            });

            expect(result).toEqual({
                success: true,
                userId,
            });

            const roles = await store.listRolesForUser('studioId', userId);

            expect(roles).toEqual([]);
            expect(store.purchasedItems).toEqual([
                {
                    id: expect.any(String),
                    recordName: 'studioId',
                    userId: null,
                    purchasableItemAddress: 'item1',
                    checkoutSessionId: 'session1',
                    roleName: 'myRole',
                    roleGrantTimeMs: null,
                    activatedTimeMs: 100,
                    activationKeyId: expect.any(String),
                },
            ]);
            expect(store.checkoutSessions).toEqual([
                {
                    id: 'session1',
                    stripeStatus: 'complete',
                    stripePaymentStatus: 'paid',
                    paid: true,
                    stripeCheckoutSessionId: 'checkout1',
                    userId: userId,
                    invoiceId: expect.any(String),
                    fulfilledAtMs: 200,
                    items: [
                        {
                            type: 'role',
                            recordName: 'studioId',
                            purchasableItemAddress: 'item1',
                            role: 'myRole',
                            roleGrantTimeMs: null,
                        },
                    ],
                    transfersPending: false,
                },
            ]);
        });
    });

    describe('handleStripeWebhook()', () => {
        const subscriptionEventTypes = [
            ['customer.subscription.created'],
            ['customer.subscription.updated'],
            ['customer.subscription.deleted'],
        ] as const;

        const subscriptionStatusTypes = [
            ['active', true] as const,
            ['trialing', true] as const,
            ['canceled', false] as const,
            ['ended', false] as const,
            ['past_due', false] as const,
            ['unpaid', false] as const,
            ['incomplete', false] as const,
            ['incomplete_expired', false] as const,
            ['paused', false] as const,
        ];

        describe('user', () => {
            let user: AuthUser;

            beforeEach(async () => {
                user = await store.findUserByAddress(
                    'test@example.com',
                    'email'
                );
                await store.saveUser({
                    ...user,
                    stripeCustomerId: 'customer_id',
                });
                user = await store.findUserByAddress(
                    'test@example.com',
                    'email'
                );
                expect(user.stripeCustomerId).toBe('customer_id');
                expect(user.subscriptionStatus).toBeFalsy();
            });

            describe.each(subscriptionEventTypes)(
                'should handle %s events',
                (type) => {
                    describe.each(subscriptionStatusTypes)(
                        '%s',
                        (status, active) => {
                            beforeEach(async () => {
                                await store.saveUser({
                                    ...user,
                                    subscriptionStatus: 'anything',
                                });
                            });

                            it('should handle subscriptions', async () => {
                                stripeMock.constructWebhookEvent.mockReturnValueOnce(
                                    {
                                        id: 'event_id',
                                        object: 'event',
                                        account: 'account_id',
                                        api_version: 'api_version',
                                        created: 123,
                                        data: {
                                            object: {
                                                id: 'subscription',
                                                status: status,
                                                customer: 'customer_id',
                                                items: {
                                                    object: 'list',
                                                    data: [
                                                        {
                                                            price: {
                                                                id: 'price_1',
                                                                product:
                                                                    'product_1_id',
                                                            },
                                                        },
                                                    ],
                                                },
                                                current_period_start: 123,
                                                current_period_end: 456,
                                            },
                                        },
                                        livemode: true,
                                        pending_webhooks: 1,
                                        request: {} as any,
                                        type: type,
                                    }
                                );

                                const result =
                                    await controller.handleStripeWebhook({
                                        requestBody: 'request_body',
                                        signature: 'request_signature',
                                    });

                                expect(result).toEqual({
                                    success: true,
                                });
                                expect(
                                    stripeMock.constructWebhookEvent
                                ).toHaveBeenCalledTimes(1);
                                expect(
                                    stripeMock.constructWebhookEvent
                                ).toHaveBeenCalledWith(
                                    'request_body',
                                    'request_signature',
                                    'webhook_secret'
                                );

                                const user = await store.findUser(userId);
                                expect(user?.subscriptionStatus).toBe(status);
                                expect(user?.subscriptionId).toBe('sub_1');
                                expect(user?.subscriptionInfoId).toBeTruthy();
                                expect(user?.subscriptionPeriodStartMs).toBe(
                                    123000
                                );
                                expect(user?.subscriptionPeriodEndMs).toBe(
                                    456000
                                );

                                // Should create/update subscription info
                                const sub = await store.getSubscriptionById(
                                    user?.subscriptionInfoId
                                );
                                expect(sub).toEqual({
                                    id: expect.any(String),
                                    stripeCustomerId: 'customer_id',
                                    stripeSubscriptionId: 'subscription',
                                    subscriptionStatus: status,
                                    subscriptionId: 'sub_1',
                                    userId: user?.id,
                                    studioId: null,
                                    currentPeriodStartMs: 123000,
                                    currentPeriodEndMs: 456000,
                                });
                            });

                            it('should do nothing for products that are not configured', async () => {
                                stripeMock.constructWebhookEvent.mockReturnValueOnce(
                                    {
                                        id: 'event_id',
                                        object: 'event',
                                        account: 'account_id',
                                        api_version: 'api_version',
                                        created: 123,
                                        data: {
                                            object: {
                                                id: 'subscription',
                                                status: status,
                                                customer: 'customer_id',
                                                items: {
                                                    object: 'list',
                                                    data: [
                                                        {
                                                            price: {
                                                                id: 'price_1',
                                                                product:
                                                                    'wrong_product_id',
                                                            },
                                                        },
                                                    ],
                                                },
                                            },
                                        },
                                        livemode: true,
                                        pending_webhooks: 1,
                                        request: {} as any,
                                        type: type,
                                    }
                                );

                                const result =
                                    await controller.handleStripeWebhook({
                                        requestBody: 'request_body',
                                        signature: 'request_signature',
                                    });

                                expect(result).toEqual({
                                    success: true,
                                });
                                expect(
                                    stripeMock.constructWebhookEvent
                                ).toHaveBeenCalledTimes(1);
                                expect(
                                    stripeMock.constructWebhookEvent
                                ).toHaveBeenCalledWith(
                                    'request_body',
                                    'request_signature',
                                    'webhook_secret'
                                );

                                const user = await store.findUser(userId);

                                // Do nothing
                                expect(user.subscriptionStatus).toBe(
                                    'anything'
                                );
                            });
                        }
                    );
                }
            );

            describe('should handle invoice.paid events', () => {
                it('should update subscription periods', async () => {
                    stripeMock.constructWebhookEvent.mockReturnValueOnce({
                        id: 'event_id',
                        type: 'invoice.paid',
                        object: 'event',
                        account: 'account_id',
                        api_version: 'api_version',
                        created: 123,
                        data: {
                            object: {
                                id: 'invoiceId',
                                customer: 'customer_id',
                                currency: 'usd',
                                total: 1000,
                                subtotal: 1000,
                                tax: 0,
                                description: 'description',
                                status: 'paid',
                                paid: true,
                                hosted_invoice_url: 'invoiceUrl',
                                invoice_pdf: 'pdfUrl',
                                lines: {
                                    object: 'list',
                                    data: [
                                        {
                                            id: 'line_item_1_id',
                                            price: {
                                                id: 'price_1',
                                                product: 'product_1_id',
                                            },
                                        },
                                    ],
                                },
                                subscription: 'sub',
                            },
                        },
                        livemode: true,
                        pending_webhooks: 1,
                        request: {} as any,
                    });
                    stripeMock.getSubscriptionById.mockResolvedValueOnce({
                        id: 'sub',
                        status: 'active',
                        current_period_start: 456,
                        current_period_end: 999,
                        cancel_at: 7777,
                        canceled_at: null,
                        ended_at: null,
                        start_date: 123,
                    });

                    const result = await controller.handleStripeWebhook({
                        requestBody: 'request_body',
                        signature: 'request_signature',
                    });

                    expect(result).toEqual({
                        success: true,
                    });
                    expect(
                        stripeMock.constructWebhookEvent
                    ).toHaveBeenCalledTimes(1);
                    expect(
                        stripeMock.constructWebhookEvent
                    ).toHaveBeenCalledWith(
                        'request_body',
                        'request_signature',
                        'webhook_secret'
                    );
                    expect(stripeMock.getSubscriptionById).toHaveBeenCalledWith(
                        'sub'
                    );

                    const user = await store.findUser(userId);
                    expect(user?.subscriptionPeriodStartMs).toBe(456000);
                    expect(user?.subscriptionPeriodEndMs).toBe(999000);

                    // Should create subscription info
                    const sub = await store.getSubscriptionById(
                        user?.subscriptionInfoId
                    );
                    expect(sub).toEqual({
                        id: expect.any(String),
                        stripeCustomerId: 'customer_id',
                        stripeSubscriptionId: 'sub',
                        subscriptionStatus: 'active',
                        subscriptionId: 'sub_1',
                        userId: user?.id,
                        studioId: null,
                        currentPeriodStartMs: 456000,
                        currentPeriodEndMs: 999000,
                    });

                    const subPeriods =
                        await store.listSubscriptionPeriodsBySubscriptionId(
                            sub.id
                        );
                    expect(subPeriods).toEqual([
                        {
                            id: expect.any(String),
                            subscriptionId: sub.id,
                            periodStartMs: 456000,
                            periodEndMs: 999000,
                            invoiceId: expect.any(String),
                        },
                    ]);

                    const invoice = await store.getInvoiceById(
                        subPeriods[0].invoiceId
                    );
                    expect(invoice).toEqual({
                        id: expect.any(String),
                        stripeInvoiceId: 'invoiceId',
                        stripeHostedInvoiceUrl: 'invoiceUrl',
                        stripeInvoicePdfUrl: 'pdfUrl',
                        periodId: subPeriods[0].id,
                        subscriptionId: sub.id,
                        description: 'description',
                        status: 'paid',
                        paid: true,
                        currency: 'usd',
                        total: 1000,
                        subtotal: 1000,
                        tax: 0,
                        checkoutSessionId: null,
                    });
                });

                it('should support matching subscriptions based on product', async () => {
                    store.subscriptionConfiguration =
                        createTestSubConfiguration((config) =>
                            config.addSubscription('expectedSub', (sub) =>
                                sub
                                    .withTier('tier1')
                                    .withProduct('product_1_id')
                                    .withEligibleProducts([
                                        'other_product1',
                                        'other_product2',
                                    ])
                                    .withAllDefaultFeatures()
                            )
                        );

                    stripeMock.constructWebhookEvent.mockReturnValueOnce({
                        id: 'event_id',
                        type: 'invoice.paid',
                        object: 'event',
                        account: 'account_id',
                        api_version: 'api_version',
                        created: 123,
                        data: {
                            object: {
                                id: 'invoiceId',
                                customer: 'customer_id',
                                currency: 'usd',
                                total: 1000,
                                subtotal: 1000,
                                tax: 0,
                                description: 'description',
                                status: 'paid',
                                paid: true,
                                hosted_invoice_url: 'invoiceUrl',
                                invoice_pdf: 'pdfUrl',
                                lines: {
                                    object: 'list',
                                    data: [
                                        {
                                            id: 'line_item_1_id',
                                            price: {
                                                id: 'price_1',
                                                product: 'product_1_id',
                                            },
                                        },
                                    ],
                                },
                                subscription: 'sub',
                            },
                        },
                        livemode: true,
                        pending_webhooks: 1,
                        request: {} as any,
                    });
                    stripeMock.getSubscriptionById.mockResolvedValueOnce({
                        id: 'sub',
                        status: 'active',
                        current_period_start: 456,
                        current_period_end: 999,
                        cancel_at: 7777,
                        canceled_at: null,
                        ended_at: null,
                        start_date: 123,
                    });

                    const result = await controller.handleStripeWebhook({
                        requestBody: 'request_body',
                        signature: 'request_signature',
                    });

                    expect(result).toEqual({
                        success: true,
                    });
                    expect(
                        stripeMock.constructWebhookEvent
                    ).toHaveBeenCalledTimes(1);
                    expect(
                        stripeMock.constructWebhookEvent
                    ).toHaveBeenCalledWith(
                        'request_body',
                        'request_signature',
                        'webhook-secret'
                    );
                    expect(stripeMock.getSubscriptionById).toHaveBeenCalledWith(
                        'sub'
                    );

                    const user = await store.findUser(userId);
                    expect(user?.subscriptionPeriodStartMs).toBe(456000);
                    expect(user?.subscriptionPeriodEndMs).toBe(999000);

                    // Should create subscription info
                    const sub = await store.getSubscriptionById(
                        user?.subscriptionInfoId
                    );
                    expect(sub).toEqual({
                        id: expect.any(String),
                        stripeCustomerId: 'customer_id',
                        stripeSubscriptionId: 'sub',
                        subscriptionStatus: 'active',
                        subscriptionId: 'expectedSub',
                        userId: user?.id,
                        studioId: null,
                        currentPeriodStartMs: 456000,
                        currentPeriodEndMs: 999000,
                    });

                    const subPeriods =
                        await store.listSubscriptionPeriodsBySubscriptionId(
                            sub.id
                        );
                    expect(subPeriods).toEqual([
                        {
                            id: expect.any(String),
                            subscriptionId: sub.id,
                            periodStartMs: 456000,
                            periodEndMs: 999000,
                            invoiceId: expect.any(String),
                        },
                    ]);

                    const invoice = await store.getInvoiceById(
                        subPeriods[0].invoiceId
                    );
                    expect(invoice).toEqual({
                        id: expect.any(String),
                        stripeInvoiceId: 'invoiceId',
                        stripeHostedInvoiceUrl: 'invoiceUrl',
                        stripeInvoicePdfUrl: 'pdfUrl',
                        periodId: subPeriods[0].id,
                        subscriptionId: sub.id,
                        description: 'description',
                        status: 'paid',
                        paid: true,
                        currency: 'usd',
                        total: 1000,
                        subtotal: 1000,
                        tax: 0,
                        checkoutSessionId: null,
                    });
                });
            });

            describe('creditGrant', () => {
                it('should support match-invoice', async () => {
                    for (let sub of store.subscriptionConfiguration
                        .subscriptions) {
                        sub.creditGrant = 'match-invoice';
                    }
                    stripeMock.constructWebhookEvent.mockReturnValueOnce({
                        id: 'event_id',
                        type: 'invoice.paid',
                        object: 'event',
                        account: 'account_id',
                        api_version: 'api_version',
                        created: 123,
                        data: {
                            object: {
                                id: 'invoiceId',
                                customer: 'customer_id',
                                currency: 'usd',
                                total: 1000,
                                subtotal: 1000,
                                tax: 0,
                                description: 'description',
                                status: 'paid',
                                paid: true,
                                hosted_invoice_url: 'invoiceUrl',
                                invoice_pdf: 'pdfUrl',
                                lines: {
                                    object: 'list',
                                    data: [
                                        {
                                            id: 'line_item_1_id',
                                            price: {
                                                id: 'price_1',
                                                product: 'product_1_id',
                                            },
                                        },
                                    ],
                                },
                                subscription: 'sub',
                            },
                        },
                        livemode: true,
                        pending_webhooks: 1,
                        request: {} as any,
                    });
                    stripeMock.getSubscriptionById.mockResolvedValueOnce({
                        id: 'sub',
                        status: 'active',
                        current_period_start: 456,
                        current_period_end: 999,
                        cancel_at: 7777,
                        canceled_at: null,
                        ended_at: null,
                        start_date: 123,
                    });

                    const result = await controller.handleStripeWebhook({
                        requestBody: 'request_body',
                        signature: 'request_signature',
                    });

                    expect(result).toEqual({
                        success: true,
                    });
                    expect(
                        stripeMock.constructWebhookEvent
                    ).toHaveBeenCalledTimes(1);
                    expect(
                        stripeMock.constructWebhookEvent
                    ).toHaveBeenCalledWith(
                        'request_body',
                        'request_signature',
                        'webhook_secret'
                    );

                    const userAccount = unwrap(
                        await financialController.getFinancialAccount({
                            userId: userId,
                            ledger: LEDGERS.credits,
                        })
                    );

                    checkAccounts(financialInterface, [
                        {
                            id: userAccount.account.id,
                            credits_pending: 0n,
                            credits_posted: 1000n * USD_TO_CREDITS,
                            debits_pending: 0n,
                            debits_posted: 0n,
                        },
                    ]);

                    checkTransfers(
                        await financialInterface.lookupTransfers([3n, 4n]),
                        [
                            {
                                id: 3n,
                                amount: 1000n,
                                code: TransferCodes.purchase_credits,
                                debit_account_id: ACCOUNT_IDS.assets_stripe,
                                credit_account_id: ACCOUNT_IDS.liquidity_usd,
                            },
                            {
                                id: 4n,
                                amount: 1000n * USD_TO_CREDITS,
                                code: TransferCodes.purchase_credits,
                                debit_account_id: ACCOUNT_IDS.liquidity_credits,
                                credit_account_id: userAccount.account.id,
                            },
                        ]
                    );
                });

                it('should support a fixed number', async () => {
                    for (let sub of store.subscriptionConfiguration
                        .subscriptions) {
                        sub.creditGrant = 500;
                    }

                    stripeMock.constructWebhookEvent.mockReturnValueOnce({
                        id: 'event_id',
                        type: 'invoice.paid',
                        object: 'event',
                        account: 'account_id',
                        api_version: 'api_version',
                        created: 123,
                        data: {
                            object: {
                                id: 'invoiceId',
                                customer: 'customer_id',
                                currency: 'usd',
                                total: 1000,
                                subtotal: 1000,
                                tax: 0,
                                description: 'description',
                                status: 'paid',
                                paid: true,
                                hosted_invoice_url: 'invoiceUrl',
                                invoice_pdf: 'pdfUrl',
                                lines: {
                                    object: 'list',
                                    data: [
                                        {
                                            id: 'line_item_1_id',
                                            price: {
                                                id: 'price_1',
                                                product: 'product_1_id',
                                            },
                                        },
                                    ],
                                },
                                subscription: 'sub',
                            },
                        },
                        livemode: true,
                        pending_webhooks: 1,
                        request: {} as any,
                    });
                    stripeMock.getSubscriptionById.mockResolvedValueOnce({
                        id: 'sub',
                        status: 'active',
                        current_period_start: 456,
                        current_period_end: 999,
                        cancel_at: 7777,
                        canceled_at: null,
                        ended_at: null,
                        start_date: 123,
                    });

                    const result = await controller.handleStripeWebhook({
                        requestBody: 'request_body',
                        signature: 'request_signature',
                    });

                    expect(result).toEqual({
                        success: true,
                    });
                    expect(
                        stripeMock.constructWebhookEvent
                    ).toHaveBeenCalledTimes(1);
                    expect(
                        stripeMock.constructWebhookEvent
                    ).toHaveBeenCalledWith(
                        'request_body',
                        'request_signature',
                        'webhook_secret'
                    );

                    const userAccount = unwrap(
                        await financialController.getFinancialAccount({
                            userId: userId,
                            ledger: LEDGERS.credits,
                        })
                    );

                    checkAccounts(financialInterface, [
                        {
                            id: userAccount.account.id,
                            credits_pending: 0n,
                            credits_posted: 500n,
                            debits_pending: 0n,
                            debits_posted: 0n,
                        },
                    ]);

                    checkTransfers(
                        await financialInterface.lookupTransfers([3n, 4n]),
                        [
                            {
                                id: 3n,
                                amount: 1000n,
                                code: TransferCodes.purchase_credits,
                                debit_account_id: ACCOUNT_IDS.assets_stripe,
                                credit_account_id: ACCOUNT_IDS.liquidity_usd,
                            },
                            {
                                id: 4n,
                                amount: 500n,
                                code: TransferCodes.purchase_credits,
                                debit_account_id: ACCOUNT_IDS.liquidity_credits,
                                credit_account_id: userAccount.account.id,
                            },
                        ]
                    );
                });

                describe('record budget', () => {
                    const recordName = 'budgetedRecord';

                    beforeEach(async () => {
                        await store.addRecord({
                            name: recordName,
                            ownerId: userId,
                            studioId: null,
                            secretHashes: [],
                            secretSalt: '',
                        });
                    });

                    function stripeInvoicePaidEvent() {
                        stripeMock.constructWebhookEvent.mockReturnValueOnce({
                            id: 'event_id',
                            type: 'invoice.paid',
                            object: 'event',
                            account: 'account_id',
                            api_version: 'api_version',
                            created: 123,
                            data: {
                                object: {
                                    id: 'invoiceId',
                                    customer: 'customer_id',
                                    currency: 'usd',
                                    total: 1000,
                                    subtotal: 1000,
                                    tax: 0,
                                    description: 'description',
                                    status: 'paid',
                                    paid: true,
                                    hosted_invoice_url: 'invoiceUrl',
                                    invoice_pdf: 'pdfUrl',
                                    lines: {
                                        object: 'list',
                                        data: [
                                            {
                                                id: 'line_item_1_id',
                                                price: {
                                                    id: 'price_1',
                                                    product: 'product_1_id',
                                                },
                                            },
                                        ],
                                    },
                                    subscription: 'sub',
                                },
                            },
                            livemode: true,
                            pending_webhooks: 1,
                            request: {} as any,
                        });
                        stripeMock.getSubscriptionById.mockResolvedValueOnce({
                            id: 'sub',
                            status: 'active',
                            current_period_start: 456,
                            current_period_end: 999,
                            cancel_at: 7777,
                            canceled_at: null,
                            ended_at: null,
                            start_date: 123,
                        });
                    }

                    it('should transfer a fixed budget from the owner to the record on grant', async () => {
                        for (let sub of store.subscriptionConfiguration
                            .subscriptions) {
                            sub.creditGrant = 500;
                        }

                        const setResult = await controller.setRecordBudget({
                            recordName,
                            budget: { type: 'fixed', amount: 50 },
                            userId: 'someSuperUser',
                            userRole: 'superUser',
                        });
                        expect(setResult).toEqual({ success: true });

                        const record = await store.getRecordByName(recordName);

                        stripeInvoicePaidEvent();

                        const result = await controller.handleStripeWebhook({
                            requestBody: 'request_body',
                            signature: 'request_signature',
                        });

                        expect(result).toEqual({ success: true });

                        const ownerAccount = unwrap(
                            await financialController.getFinancialAccount({
                                userId: userId,
                                ledger: LEDGERS.credits,
                            })
                        );

                        checkAccounts(financialInterface, [
                            {
                                id: ownerAccount.account.id,
                                credits_pending: 0n,
                                credits_posted: 500n,
                                debits_pending: 0n,
                                debits_posted: 50n,
                            },
                            {
                                id: BigInt(record.creditAccountId),
                                credits_pending: 0n,
                                credits_posted: 50n,
                                debits_pending: 0n,
                                debits_posted: 0n,
                            },
                        ]);
                    });

                    it('should transfer a percentage of the granted credits from the owner to the record on grant', async () => {
                        for (let sub of store.subscriptionConfiguration
                            .subscriptions) {
                            sub.creditGrant = 500;
                        }

                        const setResult = await controller.setRecordBudget({
                            recordName,
                            budget: { type: 'percent', amount: 10 },
                            userId: 'someSuperUser',
                            userRole: 'superUser',
                        });
                        expect(setResult).toEqual({ success: true });

                        const record = await store.getRecordByName(recordName);

                        stripeInvoicePaidEvent();

                        const result = await controller.handleStripeWebhook({
                            requestBody: 'request_body',
                            signature: 'request_signature',
                        });

                        expect(result).toEqual({ success: true });

                        const ownerAccount = unwrap(
                            await financialController.getFinancialAccount({
                                userId: userId,
                                ledger: LEDGERS.credits,
                            })
                        );

                        checkAccounts(financialInterface, [
                            {
                                id: ownerAccount.account.id,
                                credits_pending: 0n,
                                credits_posted: 500n,
                                debits_pending: 0n,
                                debits_posted: 50n,
                            },
                            {
                                id: BigInt(record.creditAccountId),
                                credits_pending: 0n,
                                credits_posted: 50n,
                                debits_pending: 0n,
                                debits_posted: 0n,
                            },
                        ]);
                    });

                    it('should not fail the owner grant if the record budget transfer would exceed the owner balance', async () => {
                        for (let sub of store.subscriptionConfiguration
                            .subscriptions) {
                            sub.creditGrant = 500;
                        }

                        const setResult = await controller.setRecordBudget({
                            recordName,
                            budget: { type: 'fixed', amount: 100000 },
                            userId: 'someSuperUser',
                            userRole: 'superUser',
                        });
                        expect(setResult).toEqual({ success: true });

                        stripeInvoicePaidEvent();

                        const result = await controller.handleStripeWebhook({
                            requestBody: 'request_body',
                            signature: 'request_signature',
                        });

                        expect(result).toEqual({ success: true });

                        const ownerAccount = unwrap(
                            await financialController.getFinancialAccount({
                                userId: userId,
                                ledger: LEDGERS.credits,
                            })
                        );

                        // The owner should still have received the full grant, since the
                        // over-budgeted record transfer is performed as its own transaction
                        // and should not roll back the owner's grant.
                        checkAccounts(financialInterface, [
                            {
                                id: ownerAccount.account.id,
                                credits_pending: 0n,
                                credits_posted: 500n,
                                debits_pending: 0n,
                                debits_posted: 0n,
                            },
                        ]);
                    });

                    it('should not transfer credits when the budget has been cleared', async () => {
                        for (let sub of store.subscriptionConfiguration
                            .subscriptions) {
                            sub.creditGrant = 500;
                        }

                        await controller.setRecordBudget({
                            recordName,
                            budget: { type: 'fixed', amount: 50 },
                            userId: 'someSuperUser',
                            userRole: 'superUser',
                        });
                        await controller.setRecordBudget({
                            recordName,
                            budget: null,
                            userId: 'someSuperUser',
                            userRole: 'superUser',
                        });

                        const record = await store.getRecordByName(recordName);

                        stripeInvoicePaidEvent();

                        const result = await controller.handleStripeWebhook({
                            requestBody: 'request_body',
                            signature: 'request_signature',
                        });

                        expect(result).toEqual({ success: true });

                        const ownerAccount = unwrap(
                            await financialController.getFinancialAccount({
                                userId: userId,
                                ledger: LEDGERS.credits,
                            })
                        );

                        checkAccounts(financialInterface, [
                            {
                                id: ownerAccount.account.id,
                                credits_pending: 0n,
                                credits_posted: 500n,
                                debits_pending: 0n,
                                debits_posted: 0n,
                            },
                            {
                                id: BigInt(record.creditAccountId),
                                credits_pending: 0n,
                                credits_posted: 0n,
                                debits_pending: 0n,
                                debits_posted: 0n,
                            },
                        ]);
                    });
                });

                it('should do nothing if no grant is set', async () => {
                    stripeMock.constructWebhookEvent.mockReturnValueOnce({
                        id: 'event_id',
                        type: 'invoice.paid',
                        object: 'event',
                        account: 'account_id',
                        api_version: 'api_version',
                        created: 123,
                        data: {
                            object: {
                                id: 'invoiceId',
                                customer: 'customer_id',
                                currency: 'usd',
                                total: 1000,
                                subtotal: 1000,
                                tax: 0,
                                description: 'description',
                                status: 'paid',
                                paid: true,
                                hosted_invoice_url: 'invoiceUrl',
                                invoice_pdf: 'pdfUrl',
                                lines: {
                                    object: 'list',
                                    data: [
                                        {
                                            id: 'line_item_1_id',
                                            price: {
                                                id: 'price_1',
                                                product: 'product_1_id',
                                            },
                                        },
                                    ],
                                },
                                subscription: 'sub',
                            },
                        },
                        livemode: true,
                        pending_webhooks: 1,
                        request: {} as any,
                    });
                    stripeMock.getSubscriptionById.mockResolvedValueOnce({
                        id: 'sub',
                        status: 'active',
                        current_period_start: 456,
                        current_period_end: 999,
                        cancel_at: 7777,
                        canceled_at: null,
                        ended_at: null,
                        start_date: 123,
                    });

                    const result = await controller.handleStripeWebhook({
                        requestBody: 'request_body',
                        signature: 'request_signature',
                    });

                    expect(result).toEqual({
                        success: true,
                    });
                    expect(
                        stripeMock.constructWebhookEvent
                    ).toHaveBeenCalledTimes(1);
                    expect(
                        stripeMock.constructWebhookEvent
                    ).toHaveBeenCalledWith(
                        'request_body',
                        'request_signature',
                        'webhook_secret'
                    );

                    const account =
                        await financialController.getFinancialAccount({
                            userId: userId,
                            ledger: LEDGERS.credits,
                        });

                    expect(account).toEqual(
                        failure({
                            errorCode: 'not_found',
                            errorMessage:
                                'The financial account does not exist.',
                        })
                    );
                });
            });

            describe('creditExpiration', () => {
                beforeEach(() => {
                    stripeMock.constructWebhookEvent.mockReturnValueOnce({
                        id: 'event_id',
                        type: 'invoice.paid',
                        object: 'event',
                        account: 'account_id',
                        api_version: 'api_version',
                        created: 123,
                        data: {
                            object: {
                                id: 'invoiceId',
                                customer: 'customer_id',
                                currency: 'usd',
                                total: 1000,
                                subtotal: 1000,
                                tax: 0,
                                description: 'description',
                                status: 'paid',
                                paid: true,
                                hosted_invoice_url: 'invoiceUrl',
                                invoice_pdf: 'pdfUrl',
                                lines: {
                                    object: 'list',
                                    data: [
                                        {
                                            id: 'line_item_1_id',
                                            price: {
                                                id: 'price_1',
                                                product: 'product_1_id',
                                            },
                                        },
                                    ],
                                },
                                subscription: 'sub',
                            },
                        },
                        livemode: true,
                        pending_webhooks: 1,
                        request: {} as any,
                    });
                    stripeMock.getSubscriptionById.mockResolvedValueOnce({
                        id: 'sub',
                        status: 'active',
                        current_period_start: 456,
                        current_period_end: 999,
                        cancel_at: 7777,
                        canceled_at: null,
                        ended_at: null,
                        start_date: 123,
                    });
                });

                it('should expire credits if set to expire-after-period', async () => {
                    for (let sub of store.subscriptionConfiguration
                        .subscriptions) {
                        sub.creditExpiration = 'expire-after-period';
                    }

                    const userAccount = unwrap(
                        await financialController.getOrCreateFinancialAccount({
                            userId: userId,
                            ledger: LEDGERS.credits,
                        })
                    );

                    unwrap(
                        await financialController.internalTransaction({
                            transfers: [
                                {
                                    transferId: 999n,
                                    amount: 123456n,
                                    code: TransferCodes.purchase_credits,
                                    debitAccountId:
                                        ACCOUNT_IDS.liquidity_credits,
                                    creditAccountId: userAccount.account.id,
                                    currency: CurrencyCodes.credits,
                                },
                            ],
                        })
                    );

                    const result = await controller.handleStripeWebhook({
                        requestBody: 'request_body',
                        signature: 'request_signature',
                    });

                    expect(result).toEqual({
                        success: true,
                    });
                    expect(
                        stripeMock.constructWebhookEvent
                    ).toHaveBeenCalledTimes(1);
                    expect(
                        stripeMock.constructWebhookEvent
                    ).toHaveBeenCalledWith(
                        'request_body',
                        'request_signature',
                        'webhook_secret'
                    );

                    await checkAccounts(financialInterface, [
                        {
                            id: userAccount.account.id,
                            credits_pending: 0n,
                            credits_posted: 123456n,
                            debits_pending: 0n,
                            debits_posted: 123456n,
                        },
                    ]);

                    checkTransfers(
                        await financialInterface.lookupTransfers([4n]),
                        [
                            {
                                id: 4n,
                                amount: 123456n,
                                code: TransferCodes.credit_expiration,
                                debit_account_id: userAccount.account.id,
                                credit_account_id:
                                    ACCOUNT_IDS.credit_expiration,
                                flags: TransferFlags.balancing_debit,
                            },
                        ]
                    );
                });

                it('should expire credits before granting new ones', async () => {
                    for (let sub of store.subscriptionConfiguration
                        .subscriptions) {
                        sub.creditExpiration = 'expire-after-period';
                        sub.creditGrant = 500;
                    }

                    const userAccount = unwrap(
                        await financialController.getOrCreateFinancialAccount({
                            userId: userId,
                            ledger: LEDGERS.credits,
                        })
                    );

                    unwrap(
                        await financialController.internalTransaction({
                            transfers: [
                                {
                                    transferId: 999n,
                                    amount: 123456n,
                                    code: TransferCodes.purchase_credits,
                                    debitAccountId:
                                        ACCOUNT_IDS.liquidity_credits,
                                    creditAccountId: userAccount.account.id,
                                    currency: CurrencyCodes.credits,
                                },
                            ],
                        })
                    );

                    const result = await controller.handleStripeWebhook({
                        requestBody: 'request_body',
                        signature: 'request_signature',
                    });

                    expect(result).toEqual({
                        success: true,
                    });
                    expect(
                        stripeMock.constructWebhookEvent
                    ).toHaveBeenCalledTimes(1);
                    expect(
                        stripeMock.constructWebhookEvent
                    ).toHaveBeenCalledWith(
                        'request_body',
                        'request_signature',
                        'webhook_secret'
                    );

                    await checkAccounts(financialInterface, [
                        {
                            id: userAccount.account.id,
                            credits_pending: 0n,
                            credits_posted: 123456n + 500n,
                            debits_pending: 0n,
                            debits_posted: 123456n,
                        },
                    ]);

                    checkTransfers(
                        await financialInterface.lookupTransfers([4n, 5n, 6n]),
                        [
                            {
                                id: 4n,
                                amount: 123456n,
                                code: TransferCodes.credit_expiration,
                                debit_account_id: userAccount.account.id,
                                credit_account_id:
                                    ACCOUNT_IDS.credit_expiration,
                                flags:
                                    TransferFlags.linked |
                                    TransferFlags.balancing_debit,
                            },
                            {
                                id: 5n,
                                amount: 1000n,
                                code: TransferCodes.purchase_credits,
                                debit_account_id: ACCOUNT_IDS.assets_stripe,
                                credit_account_id: ACCOUNT_IDS.liquidity_usd,
                            },
                            {
                                id: 6n,
                                amount: 500n,
                                code: TransferCodes.purchase_credits,
                                debit_account_id: ACCOUNT_IDS.liquidity_credits,
                                credit_account_id: userAccount.account.id,
                            },
                        ]
                    );
                });

                describe.each(subscriptionEventTypes)('%s events', (type) => {
                    describe.each(subscriptionStatusTypes)(
                        '%s',
                        (status, active) => {
                            beforeEach(() => {
                                stripeMock.constructWebhookEvent.mockReset();
                                stripeMock.constructWebhookEvent.mockReturnValueOnce(
                                    {
                                        id: 'event_id',
                                        object: 'event',
                                        account: 'account_id',
                                        api_version: 'api_version',
                                        created: 123,
                                        data: {
                                            object: {
                                                id: 'subscription',
                                                status: status,
                                                customer: 'customer_id',
                                                items: {
                                                    object: 'list',
                                                    data: [
                                                        {
                                                            price: {
                                                                id: 'price_1',
                                                                product:
                                                                    'product_1_id',
                                                            },
                                                        },
                                                    ],
                                                },
                                                current_period_start: 123,
                                                current_period_end: 456,
                                            },
                                        },
                                        livemode: true,
                                        pending_webhooks: 1,
                                        request: {} as any,
                                        type: type,
                                    }
                                );
                            });

                            if (!active) {
                                it('should sweep credits', async () => {
                                    for (let sub of store
                                        .subscriptionConfiguration
                                        .subscriptions) {
                                        sub.creditExpiration =
                                            'expire-after-period';
                                    }

                                    const userAccount = unwrap(
                                        await financialController.getOrCreateFinancialAccount(
                                            {
                                                userId: userId,
                                                ledger: LEDGERS.credits,
                                            }
                                        )
                                    );

                                    unwrap(
                                        await financialController.internalTransaction(
                                            {
                                                transfers: [
                                                    {
                                                        transferId: 999n,
                                                        amount: 123456n,
                                                        code: TransferCodes.purchase_credits,
                                                        debitAccountId:
                                                            ACCOUNT_IDS.liquidity_credits,
                                                        creditAccountId:
                                                            userAccount.account
                                                                .id,
                                                        currency:
                                                            CurrencyCodes.credits,
                                                    },
                                                ],
                                            }
                                        )
                                    );

                                    const result =
                                        await controller.handleStripeWebhook({
                                            requestBody: 'request_body',
                                            signature: 'request_signature',
                                        });

                                    expect(result).toEqual({
                                        success: true,
                                    });
                                    expect(
                                        stripeMock.constructWebhookEvent
                                    ).toHaveBeenCalledTimes(1);
                                    expect(
                                        stripeMock.constructWebhookEvent
                                    ).toHaveBeenCalledWith(
                                        'request_body',
                                        'request_signature',
                                        'webhook_secret'
                                    );

                                    await checkAccounts(financialInterface, [
                                        {
                                            id: userAccount.account.id,
                                            credits_pending: 0n,
                                            credits_posted: 123456n,
                                            debits_pending: 0n,
                                            debits_posted: 123456n,
                                        },
                                    ]);

                                    checkTransfers(
                                        await financialInterface.lookupTransfers(
                                            [4n]
                                        ),
                                        [
                                            {
                                                id: 4n,
                                                amount: 123456n,
                                                code: TransferCodes.credit_expiration,
                                                debit_account_id:
                                                    userAccount.account.id,
                                                credit_account_id:
                                                    ACCOUNT_IDS.credit_expiration,
                                                flags: TransferFlags.balancing_debit,
                                            },
                                        ]
                                    );
                                });
                            } else {
                                it('should not sweep credits', async () => {
                                    for (let sub of store
                                        .subscriptionConfiguration
                                        .subscriptions) {
                                        sub.creditExpiration =
                                            'expire-after-period';
                                    }

                                    const userAccount = unwrap(
                                        await financialController.getOrCreateFinancialAccount(
                                            {
                                                userId: userId,
                                                ledger: LEDGERS.credits,
                                            }
                                        )
                                    );

                                    unwrap(
                                        await financialController.internalTransaction(
                                            {
                                                transfers: [
                                                    {
                                                        transferId: 999n,
                                                        amount: 123456n,
                                                        code: TransferCodes.purchase_credits,
                                                        debitAccountId:
                                                            ACCOUNT_IDS.liquidity_credits,
                                                        creditAccountId:
                                                            userAccount.account
                                                                .id,
                                                        currency:
                                                            CurrencyCodes.credits,
                                                    },
                                                ],
                                            }
                                        )
                                    );

                                    const result =
                                        await controller.handleStripeWebhook({
                                            requestBody: 'request_body',
                                            signature: 'request_signature',
                                        });

                                    expect(result).toEqual({
                                        success: true,
                                    });
                                    expect(
                                        stripeMock.constructWebhookEvent
                                    ).toHaveBeenCalledTimes(1);
                                    expect(
                                        stripeMock.constructWebhookEvent
                                    ).toHaveBeenCalledWith(
                                        'request_body',
                                        'request_signature',
                                        'webhook_secret'
                                    );

                                    await checkAccounts(financialInterface, [
                                        {
                                            id: userAccount.account.id,
                                            credits_pending: 0n,
                                            credits_posted: 123456n,
                                            debits_pending: 0n,
                                            debits_posted: 0n,
                                        },
                                    ]);
                                });
                            }
                        }
                    );
                });
            });
        });

        describe('studio', () => {
            let studio: Studio;
            let studioId: string;

            beforeEach(async () => {
                studioId = 'studioId';
                studio = {
                    id: studioId,
                    displayName: 'my studio',
                    stripeCustomerId: 'customer_id',
                };

                await store.addStudio(studio);
                await store.addStudioAssignment({
                    userId,
                    studioId,
                    isPrimaryContact: true,
                    role: 'admin',
                });
            });

            describe.each(subscriptionEventTypes)(
                'should handle %s events',
                (type) => {
                    describe.each(subscriptionStatusTypes)(
                        '%s',
                        (status, active) => {
                            beforeEach(async () => {
                                await store.updateStudio({
                                    ...studio,
                                    subscriptionStatus: 'anything',
                                });
                            });

                            it('should handle subscriptions', async () => {
                                stripeMock.constructWebhookEvent.mockReturnValueOnce(
                                    {
                                        id: 'event_id',
                                        object: 'event',
                                        account: 'account_id',
                                        api_version: 'api_version',
                                        created: 123,
                                        data: {
                                            object: {
                                                id: 'subscription',
                                                status: status,
                                                customer: 'customer_id',
                                                items: {
                                                    object: 'list',
                                                    data: [
                                                        {
                                                            price: {
                                                                id: 'price_1',
                                                                product:
                                                                    'product_1_id',
                                                            },
                                                        },
                                                    ],
                                                },
                                                current_period_start: 123,
                                                current_period_end: 456,
                                            },
                                        },
                                        livemode: true,
                                        pending_webhooks: 1,
                                        request: {} as any,
                                        type: type,
                                    }
                                );

                                const result =
                                    await controller.handleStripeWebhook({
                                        requestBody: 'request_body',
                                        signature: 'request_signature',
                                    });

                                expect(result).toEqual({
                                    success: true,
                                });
                                expect(
                                    stripeMock.constructWebhookEvent
                                ).toHaveBeenCalledTimes(1);
                                expect(
                                    stripeMock.constructWebhookEvent
                                ).toHaveBeenCalledWith(
                                    'request_body',
                                    'request_signature',
                                    'webhook_secret'
                                );

                                const studio = await store.getStudioById(
                                    studioId
                                );
                                expect(studio?.subscriptionStatus).toBe(status);
                                expect(studio?.subscriptionId).toBe('sub_1');
                                expect(studio?.subscriptionInfoId).toBeTruthy();
                                expect(studio?.subscriptionPeriodStartMs).toBe(
                                    123000
                                );
                                expect(studio?.subscriptionPeriodEndMs).toBe(
                                    456000
                                );

                                // Should create/update subscription info
                                const sub = await store.getSubscriptionById(
                                    studio?.subscriptionInfoId
                                );
                                expect(sub).toEqual({
                                    id: expect.any(String),
                                    stripeCustomerId: 'customer_id',
                                    stripeSubscriptionId: 'subscription',
                                    subscriptionStatus: status,
                                    subscriptionId: 'sub_1',
                                    userId: null,
                                    studioId: studio?.id,
                                    currentPeriodStartMs: 123000,
                                    currentPeriodEndMs: 456000,
                                });
                            });

                            it('should do nothing for products that are not configured', async () => {
                                stripeMock.constructWebhookEvent.mockReturnValueOnce(
                                    {
                                        id: 'event_id',
                                        object: 'event',
                                        account: 'account_id',
                                        api_version: 'api_version',
                                        created: 123,
                                        data: {
                                            object: {
                                                id: 'subscription',
                                                status: status,
                                                customer: 'customer_id',
                                                items: {
                                                    object: 'list',
                                                    data: [
                                                        {
                                                            price: {
                                                                id: 'price_1',
                                                                product:
                                                                    'wrong_product_id',
                                                            },
                                                        },
                                                    ],
                                                },
                                            },
                                        },
                                        livemode: true,
                                        pending_webhooks: 1,
                                        request: {} as any,
                                        type: type,
                                    }
                                );

                                const result =
                                    await controller.handleStripeWebhook({
                                        requestBody: 'request_body',
                                        signature: 'request_signature',
                                    });

                                expect(result).toEqual({
                                    success: true,
                                });
                                expect(
                                    stripeMock.constructWebhookEvent
                                ).toHaveBeenCalledTimes(1);
                                expect(
                                    stripeMock.constructWebhookEvent
                                ).toHaveBeenCalledWith(
                                    'request_body',
                                    'request_signature',
                                    'webhook_secret'
                                );

                                const studio = await store.getStudioById(
                                    studioId
                                );

                                // Do nothing
                                expect(studio.subscriptionStatus).toBe(
                                    'anything'
                                );
                            });
                        }
                    );
                }
            );

            describe('should handle invoice.paid events', () => {
                it('should update subscription periods', async () => {
                    stripeMock.constructWebhookEvent.mockReturnValueOnce({
                        id: 'event_id',
                        type: 'invoice.paid',
                        object: 'event',
                        account: 'account_id',
                        api_version: 'api_version',
                        created: 123,
                        data: {
                            object: {
                                id: 'invoiceId',
                                customer: 'customer_id',
                                currency: 'usd',
                                total: 1000,
                                subtotal: 1000,
                                tax: 0,
                                description: 'description',
                                status: 'paid',
                                paid: true,
                                hosted_invoice_url: 'invoiceUrl',
                                invoice_pdf: 'pdfUrl',
                                lines: {
                                    object: 'list',
                                    data: [
                                        {
                                            id: 'line_item_1_id',
                                            price: {
                                                id: 'price_1',
                                                product: 'product_1_id',
                                            },
                                        },
                                    ],
                                },
                                subscription: 'sub',
                            },
                        },
                        livemode: true,
                        pending_webhooks: 1,
                        request: {} as any,
                    });
                    stripeMock.getSubscriptionById.mockResolvedValueOnce({
                        id: 'sub',
                        status: 'active',
                        current_period_start: 456,
                        current_period_end: 999,
                        cancel_at: 7777,
                        canceled_at: null,
                        ended_at: null,
                        start_date: 123,
                    });

                    const result = await controller.handleStripeWebhook({
                        requestBody: 'request_body',
                        signature: 'request_signature',
                    });

                    expect(result).toEqual({
                        success: true,
                    });
                    expect(
                        stripeMock.constructWebhookEvent
                    ).toHaveBeenCalledTimes(1);
                    expect(
                        stripeMock.constructWebhookEvent
                    ).toHaveBeenCalledWith(
                        'request_body',
                        'request_signature',
                        'webhook_secret'
                    );

                    const studio = await store.getStudioById(studioId);
                    expect(studio?.subscriptionPeriodStartMs).toBe(456000);
                    expect(studio?.subscriptionPeriodEndMs).toBe(999000);
                });
            });

            describe('creditGrant', () => {
                it('should support match-invoice', async () => {
                    for (let sub of store.subscriptionConfiguration
                        .subscriptions) {
                        sub.creditGrant = 'match-invoice';
                    }
                    stripeMock.constructWebhookEvent.mockReturnValueOnce({
                        id: 'event_id',
                        type: 'invoice.paid',
                        object: 'event',
                        account: 'account_id',
                        api_version: 'api_version',
                        created: 123,
                        data: {
                            object: {
                                id: 'invoiceId',
                                customer: 'customer_id',
                                currency: 'usd',
                                total: 1000,
                                subtotal: 1000,
                                tax: 0,
                                description: 'description',
                                status: 'paid',
                                paid: true,
                                hosted_invoice_url: 'invoiceUrl',
                                invoice_pdf: 'pdfUrl',
                                lines: {
                                    object: 'list',
                                    data: [
                                        {
                                            id: 'line_item_1_id',
                                            price: {
                                                id: 'price_1',
                                                product: 'product_1_id',
                                            },
                                        },
                                    ],
                                },
                                subscription: 'sub',
                            },
                        },
                        livemode: true,
                        pending_webhooks: 1,
                        request: {} as any,
                    });
                    stripeMock.getSubscriptionById.mockResolvedValueOnce({
                        id: 'sub',
                        status: 'active',
                        current_period_start: 456,
                        current_period_end: 999,
                        cancel_at: 7777,
                        canceled_at: null,
                        ended_at: null,
                        start_date: 123,
                    });

                    const result = await controller.handleStripeWebhook({
                        requestBody: 'request_body',
                        signature: 'request_signature',
                    });

                    expect(result).toEqual({
                        success: true,
                    });
                    expect(
                        stripeMock.constructWebhookEvent
                    ).toHaveBeenCalledTimes(1);
                    expect(
                        stripeMock.constructWebhookEvent
                    ).toHaveBeenCalledWith(
                        'request_body',
                        'request_signature',
                        'webhook_secret'
                    );

                    const studioAccount = unwrap(
                        await financialController.getFinancialAccount({
                            studioId: studioId,
                            ledger: LEDGERS.credits,
                        })
                    );

                    checkAccounts(financialInterface, [
                        {
                            id: studioAccount.account.id,
                            credits_pending: 0n,
                            credits_posted: 1000n * USD_TO_CREDITS,
                            debits_pending: 0n,
                            debits_posted: 0n,
                        },
                    ]);

                    checkTransfers(
                        await financialInterface.lookupTransfers([3n, 4n]),
                        [
                            {
                                id: 3n,
                                amount: 1000n,
                                code: TransferCodes.purchase_credits,
                                debit_account_id: ACCOUNT_IDS.assets_stripe,
                                credit_account_id: ACCOUNT_IDS.liquidity_usd,
                            },
                            {
                                id: 4n,
                                amount: 1000n * USD_TO_CREDITS,
                                code: TransferCodes.purchase_credits,
                                debit_account_id: ACCOUNT_IDS.liquidity_credits,
                                credit_account_id: studioAccount.account.id,
                            },
                        ]
                    );
                });

                it('should support a fixed number', async () => {
                    for (let sub of store.subscriptionConfiguration
                        .subscriptions) {
                        sub.creditGrant = 500;
                    }

                    stripeMock.constructWebhookEvent.mockReturnValueOnce({
                        id: 'event_id',
                        type: 'invoice.paid',
                        object: 'event',
                        account: 'account_id',
                        api_version: 'api_version',
                        created: 123,
                        data: {
                            object: {
                                id: 'invoiceId',
                                customer: 'customer_id',
                                currency: 'usd',
                                total: 1000,
                                subtotal: 1000,
                                tax: 0,
                                description: 'description',
                                status: 'paid',
                                paid: true,
                                hosted_invoice_url: 'invoiceUrl',
                                invoice_pdf: 'pdfUrl',
                                lines: {
                                    object: 'list',
                                    data: [
                                        {
                                            id: 'line_item_1_id',
                                            price: {
                                                id: 'price_1',
                                                product: 'product_1_id',
                                            },
                                        },
                                    ],
                                },
                                subscription: 'sub',
                            },
                        },
                        livemode: true,
                        pending_webhooks: 1,
                        request: {} as any,
                    });
                    stripeMock.getSubscriptionById.mockResolvedValueOnce({
                        id: 'sub',
                        status: 'active',
                        current_period_start: 456,
                        current_period_end: 999,
                        cancel_at: 7777,
                        canceled_at: null,
                        ended_at: null,
                        start_date: 123,
                    });

                    const result = await controller.handleStripeWebhook({
                        requestBody: 'request_body',
                        signature: 'request_signature',
                    });

                    expect(result).toEqual({
                        success: true,
                    });
                    expect(
                        stripeMock.constructWebhookEvent
                    ).toHaveBeenCalledTimes(1);
                    expect(
                        stripeMock.constructWebhookEvent
                    ).toHaveBeenCalledWith(
                        'request_body',
                        'request_signature',
                        'webhook_secret'
                    );

                    const studioAccount = unwrap(
                        await financialController.getFinancialAccount({
                            studioId: studioId,
                            ledger: LEDGERS.credits,
                        })
                    );

                    checkAccounts(financialInterface, [
                        {
                            id: studioAccount.account.id,
                            credits_pending: 0n,
                            credits_posted: 500n,
                            debits_pending: 0n,
                            debits_posted: 0n,
                        },
                    ]);

                    checkTransfers(
                        await financialInterface.lookupTransfers([3n, 4n]),
                        [
                            {
                                id: 3n,
                                amount: 1000n,
                                code: TransferCodes.purchase_credits,
                                debit_account_id: ACCOUNT_IDS.assets_stripe,
                                credit_account_id: ACCOUNT_IDS.liquidity_usd,
                            },
                            {
                                id: 4n,
                                amount: 500n,
                                code: TransferCodes.purchase_credits,
                                debit_account_id: ACCOUNT_IDS.liquidity_credits,
                                credit_account_id: studioAccount.account.id,
                            },
                        ]
                    );
                });

                it('should do nothing if no grant is set', async () => {
                    stripeMock.constructWebhookEvent.mockReturnValueOnce({
                        id: 'event_id',
                        type: 'invoice.paid',
                        object: 'event',
                        account: 'account_id',
                        api_version: 'api_version',
                        created: 123,
                        data: {
                            object: {
                                id: 'invoiceId',
                                customer: 'customer_id',
                                currency: 'usd',
                                total: 1000,
                                subtotal: 1000,
                                tax: 0,
                                description: 'description',
                                status: 'paid',
                                paid: true,
                                hosted_invoice_url: 'invoiceUrl',
                                invoice_pdf: 'pdfUrl',
                                lines: {
                                    object: 'list',
                                    data: [
                                        {
                                            id: 'line_item_1_id',
                                            price: {
                                                id: 'price_1',
                                                product: 'product_1_id',
                                            },
                                        },
                                    ],
                                },
                                subscription: 'sub',
                            },
                        },
                        livemode: true,
                        pending_webhooks: 1,
                        request: {} as any,
                    });
                    stripeMock.getSubscriptionById.mockResolvedValueOnce({
                        id: 'sub',
                        status: 'active',
                        current_period_start: 456,
                        current_period_end: 999,
                        cancel_at: 7777,
                        canceled_at: null,
                        ended_at: null,
                        start_date: 123,
                    });

                    const result = await controller.handleStripeWebhook({
                        requestBody: 'request_body',
                        signature: 'request_signature',
                    });

                    expect(result).toEqual({
                        success: true,
                    });
                    expect(
                        stripeMock.constructWebhookEvent
                    ).toHaveBeenCalledTimes(1);
                    expect(
                        stripeMock.constructWebhookEvent
                    ).toHaveBeenCalledWith(
                        'request_body',
                        'request_signature',
                        'webhook_secret'
                    );

                    const account =
                        await financialController.getFinancialAccount({
                            studioId: studioId,
                            ledger: LEDGERS.credits,
                        });

                    expect(account).toEqual(
                        failure({
                            errorCode: 'not_found',
                            errorMessage:
                                'The financial account does not exist.',
                        })
                    );
                });
            });

            describe('creditExpiration', () => {
                beforeEach(() => {
                    stripeMock.constructWebhookEvent.mockReturnValueOnce({
                        id: 'event_id',
                        type: 'invoice.paid',
                        object: 'event',
                        account: 'account_id',
                        api_version: 'api_version',
                        created: 123,
                        data: {
                            object: {
                                id: 'invoiceId',
                                customer: 'customer_id',
                                currency: 'usd',
                                total: 1000,
                                subtotal: 1000,
                                tax: 0,
                                description: 'description',
                                status: 'paid',
                                paid: true,
                                hosted_invoice_url: 'invoiceUrl',
                                invoice_pdf: 'pdfUrl',
                                lines: {
                                    object: 'list',
                                    data: [
                                        {
                                            id: 'line_item_1_id',
                                            price: {
                                                id: 'price_1',
                                                product: 'product_1_id',
                                            },
                                        },
                                    ],
                                },
                                subscription: 'sub',
                            },
                        },
                        livemode: true,
                        pending_webhooks: 1,
                        request: {} as any,
                    });
                    stripeMock.getSubscriptionById.mockResolvedValueOnce({
                        id: 'sub',
                        status: 'active',
                        current_period_start: 456,
                        current_period_end: 999,
                        cancel_at: 7777,
                        canceled_at: null,
                        ended_at: null,
                        start_date: 123,
                    });
                });

                it('should expire credits if set to expire-after-period', async () => {
                    for (let sub of store.subscriptionConfiguration
                        .subscriptions) {
                        sub.creditExpiration = 'expire-after-period';
                    }

                    const studioAccount = unwrap(
                        await financialController.getOrCreateFinancialAccount({
                            studioId: studioId,
                            ledger: LEDGERS.credits,
                        })
                    );

                    unwrap(
                        await financialController.internalTransaction({
                            transfers: [
                                {
                                    transferId: 999n,
                                    amount: 123456n,
                                    code: TransferCodes.purchase_credits,
                                    debitAccountId:
                                        ACCOUNT_IDS.liquidity_credits,
                                    creditAccountId: studioAccount.account.id,
                                    currency: CurrencyCodes.credits,
                                },
                            ],
                        })
                    );

                    const result = await controller.handleStripeWebhook({
                        requestBody: 'request_body',
                        signature: 'request_signature',
                    });

                    expect(result).toEqual({
                        success: true,
                    });
                    expect(
                        stripeMock.constructWebhookEvent
                    ).toHaveBeenCalledTimes(1);
                    expect(
                        stripeMock.constructWebhookEvent
                    ).toHaveBeenCalledWith(
                        'request_body',
                        'request_signature',
                        'webhook_secret'
                    );

                    await checkAccounts(financialInterface, [
                        {
                            id: studioAccount.account.id,
                            credits_pending: 0n,
                            credits_posted: 123456n,
                            debits_pending: 0n,
                            debits_posted: 123456n,
                        },
                    ]);

                    checkTransfers(
                        await financialInterface.lookupTransfers([4n]),
                        [
                            {
                                id: 4n,
                                amount: 123456n,
                                code: TransferCodes.credit_expiration,
                                debit_account_id: studioAccount.account.id,
                                credit_account_id:
                                    ACCOUNT_IDS.credit_expiration,
                                flags: TransferFlags.balancing_debit,
                            },
                        ]
                    );
                });

                it('should expire credits before granting new ones', async () => {
                    for (let sub of store.subscriptionConfiguration
                        .subscriptions) {
                        sub.creditExpiration = 'expire-after-period';
                        sub.creditGrant = 500;
                    }

                    const studioAccount = unwrap(
                        await financialController.getOrCreateFinancialAccount({
                            studioId: studioId,
                            ledger: LEDGERS.credits,
                        })
                    );

                    unwrap(
                        await financialController.internalTransaction({
                            transfers: [
                                {
                                    transferId: 999n,
                                    amount: 123456n,
                                    code: TransferCodes.purchase_credits,
                                    debitAccountId:
                                        ACCOUNT_IDS.liquidity_credits,
                                    creditAccountId: studioAccount.account.id,
                                    currency: CurrencyCodes.credits,
                                },
                            ],
                        })
                    );

                    const result = await controller.handleStripeWebhook({
                        requestBody: 'request_body',
                        signature: 'request_signature',
                    });

                    expect(result).toEqual({
                        success: true,
                    });
                    expect(
                        stripeMock.constructWebhookEvent
                    ).toHaveBeenCalledTimes(1);
                    expect(
                        stripeMock.constructWebhookEvent
                    ).toHaveBeenCalledWith(
                        'request_body',
                        'request_signature',
                        'webhook_secret'
                    );

                    await checkAccounts(financialInterface, [
                        {
                            id: studioAccount.account.id,
                            credits_pending: 0n,
                            credits_posted: 123456n + 500n,
                            debits_pending: 0n,
                            debits_posted: 123456n,
                        },
                    ]);

                    checkTransfers(
                        await financialInterface.lookupTransfers([4n, 5n, 6n]),
                        [
                            {
                                id: 4n,
                                amount: 123456n,
                                code: TransferCodes.credit_expiration,
                                debit_account_id: studioAccount.account.id,
                                credit_account_id:
                                    ACCOUNT_IDS.credit_expiration,
                                flags:
                                    TransferFlags.linked |
                                    TransferFlags.balancing_debit,
                            },
                            {
                                id: 5n,
                                amount: 1000n,
                                code: TransferCodes.purchase_credits,
                                debit_account_id: ACCOUNT_IDS.assets_stripe,
                                credit_account_id: ACCOUNT_IDS.liquidity_usd,
                            },
                            {
                                id: 6n,
                                amount: 500n,
                                code: TransferCodes.purchase_credits,
                                debit_account_id: ACCOUNT_IDS.liquidity_credits,
                                credit_account_id: studioAccount.account.id,
                            },
                        ]
                    );
                });

                describe.each(subscriptionEventTypes)('%s events', (type) => {
                    describe.each(subscriptionStatusTypes)(
                        '%s',
                        (status, active) => {
                            beforeEach(() => {
                                stripeMock.constructWebhookEvent.mockReset();
                                stripeMock.constructWebhookEvent.mockReturnValueOnce(
                                    {
                                        id: 'event_id',
                                        object: 'event',
                                        account: 'account_id',
                                        api_version: 'api_version',
                                        created: 123,
                                        data: {
                                            object: {
                                                id: 'subscription',
                                                status: status,
                                                customer: 'customer_id',
                                                items: {
                                                    object: 'list',
                                                    data: [
                                                        {
                                                            price: {
                                                                id: 'price_1',
                                                                product:
                                                                    'product_1_id',
                                                            },
                                                        },
                                                    ],
                                                },
                                                current_period_start: 123,
                                                current_period_end: 456,
                                            },
                                        },
                                        livemode: true,
                                        pending_webhooks: 1,
                                        request: {} as any,
                                        type: type,
                                    }
                                );
                            });

                            if (!active) {
                                it('should sweep credits', async () => {
                                    for (let sub of store
                                        .subscriptionConfiguration
                                        .subscriptions) {
                                        sub.creditExpiration =
                                            'expire-after-period';
                                    }

                                    const studioAccount = unwrap(
                                        await financialController.getOrCreateFinancialAccount(
                                            {
                                                studioId: studioId,
                                                ledger: LEDGERS.credits,
                                            }
                                        )
                                    );

                                    unwrap(
                                        await financialController.internalTransaction(
                                            {
                                                transfers: [
                                                    {
                                                        transferId: 999n,
                                                        amount: 123456n,
                                                        code: TransferCodes.purchase_credits,
                                                        debitAccountId:
                                                            ACCOUNT_IDS.liquidity_credits,
                                                        creditAccountId:
                                                            studioAccount
                                                                .account.id,
                                                        currency:
                                                            CurrencyCodes.credits,
                                                    },
                                                ],
                                            }
                                        )
                                    );

                                    const result =
                                        await controller.handleStripeWebhook({
                                            requestBody: 'request_body',
                                            signature: 'request_signature',
                                        });

                                    expect(result).toEqual({
                                        success: true,
                                    });
                                    expect(
                                        stripeMock.constructWebhookEvent
                                    ).toHaveBeenCalledTimes(1);
                                    expect(
                                        stripeMock.constructWebhookEvent
                                    ).toHaveBeenCalledWith(
                                        'request_body',
                                        'request_signature',
                                        'webhook_secret'
                                    );

                                    await checkAccounts(financialInterface, [
                                        {
                                            id: studioAccount.account.id,
                                            credits_pending: 0n,
                                            credits_posted: 123456n,
                                            debits_pending: 0n,
                                            debits_posted: 123456n,
                                        },
                                    ]);

                                    checkTransfers(
                                        await financialInterface.lookupTransfers(
                                            [4n]
                                        ),
                                        [
                                            {
                                                id: 4n,
                                                amount: 123456n,
                                                code: TransferCodes.credit_expiration,
                                                debit_account_id:
                                                    studioAccount.account.id,
                                                credit_account_id:
                                                    ACCOUNT_IDS.credit_expiration,
                                                flags: TransferFlags.balancing_debit,
                                            },
                                        ]
                                    );
                                });
                            } else {
                                it('should not sweep credits', async () => {
                                    for (let sub of store
                                        .subscriptionConfiguration
                                        .subscriptions) {
                                        sub.creditExpiration =
                                            'expire-after-period';
                                    }

                                    const studioAccount = unwrap(
                                        await financialController.getOrCreateFinancialAccount(
                                            {
                                                studioId: studioId,
                                                ledger: LEDGERS.credits,
                                            }
                                        )
                                    );

                                    unwrap(
                                        await financialController.internalTransaction(
                                            {
                                                transfers: [
                                                    {
                                                        transferId: 999n,
                                                        amount: 123456n,
                                                        code: TransferCodes.purchase_credits,
                                                        debitAccountId:
                                                            ACCOUNT_IDS.liquidity_credits,
                                                        creditAccountId:
                                                            studioAccount
                                                                .account.id,
                                                        currency:
                                                            CurrencyCodes.credits,
                                                    },
                                                ],
                                            }
                                        )
                                    );

                                    const result =
                                        await controller.handleStripeWebhook({
                                            requestBody: 'request_body',
                                            signature: 'request_signature',
                                        });

                                    expect(result).toEqual({
                                        success: true,
                                    });
                                    expect(
                                        stripeMock.constructWebhookEvent
                                    ).toHaveBeenCalledTimes(1);
                                    expect(
                                        stripeMock.constructWebhookEvent
                                    ).toHaveBeenCalledWith(
                                        'request_body',
                                        'request_signature',
                                        'webhook_secret'
                                    );

                                    await checkAccounts(financialInterface, [
                                        {
                                            id: studioAccount.account.id,
                                            credits_pending: 0n,
                                            credits_posted: 123456n,
                                            debits_pending: 0n,
                                            debits_posted: 0n,
                                        },
                                    ]);
                                });
                            }
                        }
                    );
                });
            });
        });

        it('should handle when constructWebhookEvent() throws an error', async () => {
            stripeMock.constructWebhookEvent.mockImplementation(() => {
                throw new Error('Unable to parse event!');
            });

            const result = await controller.handleStripeWebhook({
                requestBody: 'request_body',
                signature: 'request_signature',
            });

            expect(result).toEqual({
                success: false,
                errorCode: 'invalid_request',
                errorMessage: 'The request was not valid.',
            });
            expect(stripeMock.constructWebhookEvent).toHaveBeenCalledTimes(1);
        });

        it('should return an invalid_request if no signature is included', async () => {
            stripeMock.constructWebhookEvent.mockReturnValueOnce({
                id: 'event_id',
                object: 'event',
                account: 'account_id',
                api_version: 'api_version',
                created: 123,
                data: {
                    object: {
                        id: 'subscription',
                        status: 'active',
                        customer: 'customer_id',
                    },
                },
                livemode: true,
                pending_webhooks: 1,
                request: {} as any,
                type: 'customer.subscription.created',
            });

            const result = await controller.handleStripeWebhook({
                requestBody: 'request_body',
                signature: '',
            });

            expect(result).toEqual({
                success: false,
                errorCode: 'invalid_request',
                errorMessage: 'The request was not valid.',
            });
        });

        it('should return a not_supported result if the controller has no stripe integration', async () => {
            (controller as any)._stripe = null;

            const result = await controller.handleStripeWebhook({
                requestBody: 'test',
                signature: 'signature',
            });

            expect(result).toEqual({
                success: false,
                errorCode: 'not_supported',
                errorMessage: 'This method is not supported.',
            });
        });

        describe('store', () => {
            let studio: Studio;
            let studioId: string;

            beforeEach(async () => {
                store.subscriptionConfiguration = merge(
                    createTestSubConfiguration(),
                    {
                        subscriptions: [
                            {
                                id: 'sub1',
                                eligibleProducts: [],
                                product: '',
                                featureList: [],
                                tier: 'tier1',
                                creditExpiration: 'never-expire',
                            },
                        ],
                        tiers: {
                            tier1: {
                                features: merge(allowAllFeatures(), {
                                    store: {
                                        allowed: true,
                                        currencyLimits: {
                                            usd: {
                                                maxCost: 10000,
                                                minCost: 10,
                                            },
                                        },
                                    },
                                } as Partial<FeaturesConfiguration>),
                            },
                        },
                    } as Partial<SubscriptionConfiguration>
                );

                studioId = 'studioId';
                studio = {
                    id: studioId,
                    subscriptionId: 'sub1',
                    subscriptionStatus: 'active',
                    subscriptionPeriodStartMs: 100,
                    subscriptionPeriodEndMs: 1000,
                    displayName: 'my studio',
                    stripeCustomerId: 'customer_id',
                    stripeAccountId: 'account_id',
                    stripeAccountRequirementsStatus: null,
                    stripeAccountStatus: null,
                };

                await store.addStudio(studio);
                await store.addStudioAssignment({
                    userId,
                    studioId,
                    isPrimaryContact: true,
                    role: 'admin',
                });

                nowMock.mockReturnValue(200);
            });

            describe('account.updated', () => {
                it('should update account statuses', async () => {
                    stripeMock.constructWebhookEvent.mockReturnValueOnce({
                        id: 'event_id',
                        type: 'account.updated',
                        object: 'event',
                        account: 'account_id',
                        api_version: 'api_version',
                        created: 123,
                        data: {
                            object: {
                                id: 'account_id',
                                object: 'account',
                            },
                        },
                        livemode: true,
                        pending_webhooks: 1,
                        request: {} as any,
                    });

                    stripeMock.getAccountById.mockResolvedValueOnce({
                        id: 'account_id',
                        charges_enabled: true,
                        requirements: {
                            currently_due: [],
                            current_deadline: null,
                            disabled_reason: null,
                            errors: [],
                            eventually_due: [],
                            past_due: [],
                            pending_verification: [],
                        },
                    });

                    const result = await controller.handleStripeWebhook({
                        requestBody: 'request_body',
                        signature: 'request_signature',
                    });

                    expect(result).toEqual({
                        success: true,
                    });

                    const studio = await store.getStudioById(studioId);
                    expect(studio?.stripeAccountStatus).toBe('active');
                    expect(studio?.stripeAccountRequirementsStatus).toBe(
                        'complete'
                    );
                });

                it('should do nothing if no studio matches the account', async () => {
                    stripeMock.constructWebhookEvent.mockReturnValueOnce({
                        id: 'event_id',
                        type: 'account.updated',
                        object: 'event',
                        account: 'account_id',
                        api_version: 'api_version',
                        created: 123,
                        data: {
                            object: {
                                id: 'missing',
                                object: 'account',
                            },
                        },
                        livemode: true,
                        pending_webhooks: 1,
                        request: {} as any,
                    });

                    stripeMock.getAccountById.mockResolvedValueOnce({
                        id: 'account_id',
                        charges_enabled: true,
                        requirements: {
                            currently_due: [],
                            current_deadline: null,
                            disabled_reason: null,
                            errors: [],
                            eventually_due: [],
                            past_due: [],
                            pending_verification: [],
                        },
                    });

                    const result = await controller.handleStripeWebhook({
                        requestBody: 'request_body',
                        signature: 'request_signature',
                    });

                    expect(result).toEqual({
                        success: true,
                    });

                    const studio = await store.getStudioById(studioId);
                    expect(studio?.stripeAccountStatus).toBe(null);
                    expect(studio?.stripeAccountRequirementsStatus).toBe(null);
                });
            });

            describe('checkout.session.completed', () => {
                it('should update checkout session status', async () => {
                    stripeMock.constructWebhookEvent.mockReturnValueOnce({
                        id: 'event_id',
                        type: 'checkout.session.completed',
                        object: 'event',
                        account: 'account_id',
                        api_version: 'api_version',
                        created: 123,
                        data: {
                            object: {
                                id: 'checkout_id',
                                object: 'checkout.session',
                                client_reference_id: 'uuid',
                                payment_status: 'paid',
                                status: 'complete',
                            },
                        },
                        livemode: true,
                        pending_webhooks: 1,
                        request: {} as any,
                    });

                    await store.updateCheckoutSessionInfo({
                        id: 'uuid',
                        userId: userId,
                        stripeCheckoutSessionId: 'checkout_id',
                        paid: false,
                        status: 'open',
                        paymentStatus: 'unpaid',
                        invoice: null,
                        fulfilledAtMs: null,
                        items: [
                            {
                                type: 'role',
                                recordName: 'studioId',
                                purchasableItemAddress: 'item1',
                                role: 'myRole',
                                roleGrantTimeMs: null,
                            },
                        ],
                    });

                    const result = await controller.handleStripeWebhook({
                        requestBody: 'request_body',
                        signature: 'request_signature',
                    });

                    expect(result).toEqual({
                        success: true,
                    });

                    expect(store.checkoutSessions).toEqual([
                        {
                            id: 'uuid',
                            userId,
                            stripeCheckoutSessionId: 'checkout_id',
                            paid: true,
                            stripeStatus: 'complete',
                            stripePaymentStatus: 'paid',
                            invoiceId: null,
                            fulfilledAtMs: null,
                            items: [
                                {
                                    type: 'role',
                                    recordName: 'studioId',
                                    purchasableItemAddress: 'item1',
                                    role: 'myRole',
                                    roleGrantTimeMs: null,
                                },
                            ],
                        },
                    ]);
                });
            });

            describe('checkout.session.expired', () => {
                it('should update checkout session status', async () => {
                    stripeMock.constructWebhookEvent.mockReturnValueOnce({
                        id: 'event_id',
                        type: 'checkout.session.expired',
                        object: 'event',
                        account: 'account_id',
                        api_version: 'api_version',
                        created: 123,
                        data: {
                            object: {
                                id: 'checkout_id',
                                object: 'checkout.session',
                                client_reference_id: 'uuid',
                                payment_status: 'unpaid',
                                status: 'expired',
                            },
                        },
                        livemode: true,
                        pending_webhooks: 1,
                        request: {} as any,
                    });

                    await store.updateCheckoutSessionInfo({
                        id: 'uuid',
                        userId: userId,
                        stripeCheckoutSessionId: 'checkout_id',
                        paid: false,
                        status: 'open',
                        paymentStatus: 'unpaid',
                        invoice: null,
                        fulfilledAtMs: null,
                        items: [
                            {
                                type: 'role',
                                recordName: 'studioId',
                                purchasableItemAddress: 'item1',
                                role: 'myRole',
                                roleGrantTimeMs: null,
                            },
                        ],
                    });

                    const result = await controller.handleStripeWebhook({
                        requestBody: 'request_body',
                        signature: 'request_signature',
                    });

                    expect(result).toEqual({
                        success: true,
                    });

                    expect(store.checkoutSessions).toEqual([
                        {
                            id: 'uuid',
                            userId,
                            stripeCheckoutSessionId: 'checkout_id',
                            paid: false,
                            stripeStatus: 'expired',
                            stripePaymentStatus: 'unpaid',
                            invoiceId: null,
                            fulfilledAtMs: null,
                            items: [
                                {
                                    type: 'role',
                                    recordName: 'studioId',
                                    purchasableItemAddress: 'item1',
                                    role: 'myRole',
                                    roleGrantTimeMs: null,
                                },
                            ],
                        },
                    ]);
                });
            });

            describe('invoice.paid', () => {
                it('should update the invoice attached to a checkout session', async () => {
                    stripeMock.constructWebhookEvent.mockReturnValueOnce({
                        id: 'event_id',
                        type: 'invoice.paid',
                        object: 'event',
                        account: 'account_id',
                        api_version: 'api_version',
                        created: 123,
                        data: {
                            object: {
                                id: 'invoiceId',
                                customer: 'customer_id',
                                currency: 'usd',
                                total: 100,
                                subtotal: 100,
                                tax: 0,
                                description: 'description',
                                status: 'paid',
                                paid: true,
                                hosted_invoice_url: 'invoiceUrl',
                                invoice_pdf: 'pdfUrl',
                                lines: {
                                    object: 'list',
                                    data: [
                                        {
                                            id: 'line_item_1_id',
                                            price: {
                                                id: 'price_1',
                                                product: 'product_1_id',
                                            },
                                        },
                                    ],
                                },
                            },
                        },
                        livemode: true,
                        pending_webhooks: 1,
                        request: {} as any,
                    });

                    await store.updateCheckoutSessionInfo({
                        id: 'uuid',
                        userId: userId,
                        stripeCheckoutSessionId: 'checkout_id',
                        paid: false,
                        status: 'open',
                        paymentStatus: 'unpaid',
                        invoice: {
                            stripeInvoiceId: 'invoiceId',
                            currency: 'usd',
                            description: 'description',
                            status: 'open',
                            paid: false,
                            tax: 0,
                            subtotal: 100,
                            total: 100,
                            stripeHostedInvoiceUrl: 'invoiceUrl',
                            stripeInvoicePdfUrl: 'pdfUrl',
                        },
                        fulfilledAtMs: null,
                        items: [
                            {
                                type: 'role',
                                recordName: 'studioId',
                                purchasableItemAddress: 'item1',
                                role: 'myRole',
                                roleGrantTimeMs: null,
                            },
                        ],
                    });

                    const result = await controller.handleStripeWebhook({
                        requestBody: 'request_body',
                        signature: 'request_signature',
                    });

                    expect(result).toEqual({
                        success: true,
                    });

                    expect(
                        await store.getInvoiceByStripeId('invoiceId')
                    ).toEqual({
                        id: expect.any(String),
                        stripeInvoiceId: 'invoiceId',
                        currency: 'usd',
                        description: 'description',
                        status: 'paid',
                        paid: true,
                        tax: 0,
                        subtotal: 100,
                        total: 100,
                        stripeHostedInvoiceUrl: 'invoiceUrl',
                        stripeInvoicePdfUrl: 'pdfUrl',
                        subscriptionId: null,
                        checkoutSessionId: 'uuid',
                        periodId: null,
                    });
                });
            });
        });

        describe('xp', () => {
            let user: AuthUser;
            const recordName = 'recordName';

            beforeEach(async () => {
                store.subscriptionConfiguration = createTestSubConfiguration();

                const userAccount = unwrap(
                    await financialController.getOrCreateFinancialAccount({
                        userId: userId,
                        ledger: LEDGERS.usd,
                    })
                );
                user = await store.findUser(userId);

                user = {
                    ...user,
                    stripeAccountId: 'account_id',
                    stripeAccountRequirementsStatus: null,
                    stripeAccountStatus: null,
                };

                await store.saveUser(user);

                await store.addRecord({
                    name: recordName,
                    ownerId: userId,
                    secretHashes: [],
                    secretSalt: '',
                    studioId: null,
                });

                nowMock.mockReturnValue(200);
            });

            describe('account.updated', () => {
                it('should update account statuses', async () => {
                    stripeMock.constructWebhookEvent.mockReturnValueOnce({
                        id: 'event_id',
                        type: 'account.updated',
                        object: 'event',
                        account: 'account_id',
                        api_version: 'api_version',
                        created: 123,
                        data: {
                            object: {
                                id: 'account_id',
                                object: 'account',
                            },
                        },
                        livemode: true,
                        pending_webhooks: 1,
                        request: {} as any,
                    });

                    stripeMock.getAccountById.mockResolvedValueOnce({
                        id: 'account_id',
                        charges_enabled: true,
                        requirements: {
                            currently_due: [],
                            current_deadline: null,
                            disabled_reason: null,
                            errors: [],
                            eventually_due: [],
                            past_due: [],
                            pending_verification: [],
                        },
                    });

                    const result = await controller.handleStripeWebhook({
                        requestBody: 'request_body',
                        signature: 'request_signature',
                    });

                    expect(result).toEqual({
                        success: true,
                    });

                    const studio = await store.findUser(userId);
                    expect(studio?.stripeAccountStatus).toBe('active');
                    expect(studio?.stripeAccountRequirementsStatus).toBe(
                        'complete'
                    );
                });

                it('should do nothing if no user matches the account', async () => {
                    stripeMock.constructWebhookEvent.mockReturnValueOnce({
                        id: 'event_id',
                        type: 'account.updated',
                        object: 'event',
                        account: 'account_id',
                        api_version: 'api_version',
                        created: 123,
                        data: {
                            object: {
                                id: 'missing',
                                object: 'account',
                            },
                        },
                        livemode: true,
                        pending_webhooks: 1,
                        request: {} as any,
                    });

                    stripeMock.getAccountById.mockResolvedValueOnce({
                        id: 'account_id',
                        charges_enabled: true,
                        requirements: {
                            currently_due: [],
                            current_deadline: null,
                            disabled_reason: null,
                            errors: [],
                            eventually_due: [],
                            past_due: [],
                            pending_verification: [],
                        },
                    });

                    const result = await controller.handleStripeWebhook({
                        requestBody: 'request_body',
                        signature: 'request_signature',
                    });

                    expect(result).toEqual({
                        success: true,
                    });

                    const studio = await store.findUser(userId);
                    expect(studio?.stripeAccountStatus).toBe(null);
                    expect(studio?.stripeAccountRequirementsStatus).toBe(null);
                });
            });

            describe('checkout.session.completed', () => {
                it('should update checkout session status', async () => {
                    stripeMock.constructWebhookEvent.mockReturnValueOnce({
                        id: 'event_id',
                        type: 'checkout.session.completed',
                        object: 'event',
                        account: 'account_id',
                        api_version: 'api_version',
                        created: 123,
                        data: {
                            object: {
                                id: 'checkout_id',
                                object: 'checkout.session',
                                client_reference_id: 'uuid',
                                payment_status: 'paid',
                                status: 'complete',
                            },
                        },
                        livemode: true,
                        pending_webhooks: 1,
                        request: {} as any,
                    });

                    await contractStore.createItem(recordName, {
                        id: 'contractId',
                        address: 'item1',
                        holdingUserId: userId,
                        issuingUserId: userId,
                        initialValue: 100,
                        rate: 1,
                        issuedAtMs: 100,
                        markers: [PUBLIC_READ_MARKER],
                        status: 'pending',
                    });

                    await store.updateCheckoutSessionInfo({
                        id: 'uuid',
                        userId: userId,
                        stripeCheckoutSessionId: 'checkout_id',
                        paid: false,
                        status: 'open',
                        paymentStatus: 'unpaid',
                        invoice: null,
                        fulfilledAtMs: null,
                        items: [
                            {
                                type: 'contract',
                                contractId: 'contractId',
                                recordName: 'studioId',
                                contractAddress: 'item1',
                                value: 100,
                            },
                        ],
                        shouldBeAutomaticallyFulfilled: true,
                    });

                    const result = await controller.handleStripeWebhook({
                        requestBody: 'request_body',
                        signature: 'request_signature',
                    });

                    expect(result).toEqual({
                        success: true,
                    });

                    expect(store.checkoutSessions).toEqual([
                        {
                            id: 'uuid',
                            userId,
                            stripeCheckoutSessionId: 'checkout_id',
                            paid: true,
                            stripeStatus: 'complete',
                            stripePaymentStatus: 'paid',
                            invoiceId: null,
                            fulfilledAtMs: 200,
                            items: [
                                {
                                    type: 'contract',
                                    contractId: 'contractId',
                                    recordName: 'studioId',
                                    contractAddress: 'item1',
                                    value: 100,
                                },
                            ],
                            shouldBeAutomaticallyFulfilled: true,
                            transfersPending: false,
                        },
                    ]);
                });

                it('should automatically fulfill the checkout session if paid', async () => {
                    stripeMock.constructWebhookEvent.mockReturnValueOnce({
                        id: 'event_id',
                        type: 'checkout.session.completed',
                        object: 'event',
                        account: 'account_id',
                        api_version: 'api_version',
                        created: 123,
                        data: {
                            object: {
                                id: 'checkout_id',
                                object: 'checkout.session',
                                client_reference_id: 'uuid',
                                payment_status: 'paid',
                                status: 'complete',
                            },
                        },
                        livemode: true,
                        pending_webhooks: 1,
                        request: {} as any,
                    });

                    await contractStore.createItem(recordName, {
                        id: 'contractId',
                        address: 'item1',
                        holdingUserId: userId,
                        issuingUserId: userId,
                        initialValue: 100,
                        rate: 1,
                        issuedAtMs: 100,
                        markers: [PUBLIC_READ_MARKER],
                        status: 'pending',
                    });

                    const contractAccount = unwrap(
                        await financialController.getOrCreateFinancialAccount({
                            contractId: 'contractId',
                            ledger: LEDGERS.usd,
                        })
                    );

                    unwrap(
                        await financialController.internalTransaction({
                            transfers: [
                                {
                                    transferId: '10',
                                    amount: 100,
                                    code: TransferCodes.contract_payment,
                                    debitAccountId: ACCOUNT_IDS.assets_stripe,
                                    creditAccountId:
                                        contractAccount!.account.id,
                                    currency: CurrencyCodes.usd,
                                    pending: true,
                                    timeoutSeconds: 300,
                                },
                                {
                                    transferId: '11',
                                    amount: 10,
                                    code: TransferCodes.xp_platform_fee,
                                    debitAccountId: ACCOUNT_IDS.assets_stripe,
                                    creditAccountId:
                                        ACCOUNT_IDS.revenue_xp_platform_fees,
                                    currency: CurrencyCodes.usd,
                                    pending: true,
                                    timeoutSeconds: 300,
                                },
                            ],
                        })
                    );

                    await store.updateCheckoutSessionInfo({
                        id: 'uuid',
                        userId: userId,
                        stripeCheckoutSessionId: 'checkout_id',
                        paid: false,
                        status: 'open',
                        paymentStatus: 'unpaid',
                        invoice: null,
                        fulfilledAtMs: null,
                        items: [
                            {
                                type: 'contract',
                                contractId: 'contractId',
                                recordName: recordName,
                                contractAddress: 'item1',
                                value: 100,
                            },
                        ],
                        transferIds: ['10', '11'],
                        transfersPending: true,
                        transactionId: '9',
                        shouldBeAutomaticallyFulfilled: true,
                    });

                    nowMock.mockReturnValue(333);

                    const result = await controller.handleStripeWebhook({
                        requestBody: 'request_body',
                        signature: 'request_signature',
                    });

                    expect(result).toEqual({
                        success: true,
                    });

                    expect(store.checkoutSessions).toEqual([
                        {
                            id: 'uuid',
                            userId,
                            stripeCheckoutSessionId: 'checkout_id',
                            paid: true,
                            stripeStatus: 'complete',
                            stripePaymentStatus: 'paid',
                            invoiceId: null,
                            fulfilledAtMs: 333,
                            items: [
                                {
                                    type: 'contract',
                                    contractId: 'contractId',
                                    recordName: recordName,
                                    contractAddress: 'item1',
                                    value: 100,
                                },
                            ],
                            transferIds: ['10', '11'],
                            transfersPending: false,
                            transactionId: '9',
                            shouldBeAutomaticallyFulfilled: true,
                        },
                    ]);

                    const contract = await contractStore.getItemByAddress(
                        recordName,
                        'item1'
                    );
                    expect(contract).toMatchObject({
                        status: 'open',
                    });

                    checkTransfers(
                        await financialInterface.lookupTransfers([
                            10n,
                            11n,
                            4n,
                            5n,
                        ]),
                        [
                            {
                                id: 10n,
                                amount: 100n,
                                code: TransferCodes.contract_payment,
                                credit_account_id: contractAccount!.account.id,
                                debit_account_id: ACCOUNT_IDS.assets_stripe,
                                // Should no longer be pending
                                flags:
                                    TransferFlags.linked |
                                    TransferFlags.pending,
                                ledger: LEDGERS.usd,
                            },
                            {
                                id: 11n,
                                amount: 10n,
                                code: TransferCodes.xp_platform_fee,
                                credit_account_id:
                                    ACCOUNT_IDS.revenue_xp_platform_fees,
                                debit_account_id: ACCOUNT_IDS.assets_stripe,
                                flags: TransferFlags.pending,
                                ledger: LEDGERS.usd,
                            },
                            {
                                id: 4n,
                                pending_id: 10n,
                                flags:
                                    TransferFlags.linked |
                                    TransferFlags.post_pending_transfer,
                                user_data_128: 9n,
                            },
                            {
                                id: 5n,
                                pending_id: 11n,
                                flags: TransferFlags.post_pending_transfer,
                                user_data_128: 9n,
                            },
                        ]
                    );

                    await checkAccounts(financialInterface, [
                        {
                            id: ACCOUNT_IDS.assets_stripe,
                            credits_posted: 0n,
                            debits_posted: 110n,
                            credits_pending: 0n,
                            debits_pending: 0n,
                        },
                        {
                            id: ACCOUNT_IDS.revenue_xp_platform_fees,
                            credits_posted: 10n,
                            debits_posted: 0n,
                            credits_pending: 0n,
                            debits_pending: 0n,
                        },
                        {
                            id: contractAccount!.account.id,
                            credits_posted: 100n,
                            debits_posted: 0n,
                            credits_pending: 0n,
                            debits_pending: 0n,
                        },
                    ]);
                });
            });

            describe('checkout.session.expired', () => {
                it('should update checkout session status', async () => {
                    stripeMock.constructWebhookEvent.mockReturnValueOnce({
                        id: 'event_id',
                        type: 'checkout.session.expired',
                        object: 'event',
                        account: 'account_id',
                        api_version: 'api_version',
                        created: 123,
                        data: {
                            object: {
                                id: 'checkout_id',
                                object: 'checkout.session',
                                client_reference_id: 'uuid',
                                payment_status: 'unpaid',
                                status: 'expired',
                            },
                        },
                        livemode: true,
                        pending_webhooks: 1,
                        request: {} as any,
                    });

                    await contractStore.createItem(recordName, {
                        id: 'contractId',
                        address: 'item1',
                        holdingUserId: userId,
                        issuingUserId: userId,
                        initialValue: 100,
                        rate: 1,
                        issuedAtMs: 100,
                        markers: [PUBLIC_READ_MARKER],
                        status: 'pending',
                    });

                    await store.updateCheckoutSessionInfo({
                        id: 'uuid',
                        userId: userId,
                        stripeCheckoutSessionId: 'checkout_id',
                        paid: false,
                        status: 'open',
                        paymentStatus: 'unpaid',
                        invoice: null,
                        fulfilledAtMs: null,
                        items: [
                            {
                                type: 'contract',
                                contractId: 'contractId',
                                recordName: 'studioId',
                                contractAddress: 'item1',
                                value: 100,
                            },
                        ],
                    });

                    const result = await controller.handleStripeWebhook({
                        requestBody: 'request_body',
                        signature: 'request_signature',
                    });

                    expect(result).toEqual({
                        success: true,
                    });

                    expect(store.checkoutSessions).toEqual([
                        {
                            id: 'uuid',
                            userId,
                            stripeCheckoutSessionId: 'checkout_id',
                            paid: false,
                            stripeStatus: 'expired',
                            stripePaymentStatus: 'unpaid',
                            invoiceId: null,
                            fulfilledAtMs: null,
                            items: [
                                {
                                    type: 'contract',
                                    contractId: 'contractId',
                                    recordName: 'studioId',
                                    contractAddress: 'item1',
                                    value: 100,
                                },
                            ],
                        },
                    ]);
                });

                it('should void any pending transfers', async () => {
                    stripeMock.constructWebhookEvent.mockReturnValueOnce({
                        id: 'event_id',
                        type: 'checkout.session.expired',
                        object: 'event',
                        account: 'account_id',
                        api_version: 'api_version',
                        created: 123,
                        data: {
                            object: {
                                id: 'checkout_id',
                                object: 'checkout.session',
                                client_reference_id: 'uuid',
                                payment_status: 'unpaid',
                                status: 'expired',
                            },
                        },
                        livemode: true,
                        pending_webhooks: 1,
                        request: {} as any,
                    });

                    await contractStore.createItem(recordName, {
                        id: 'contractId',
                        address: 'item1',
                        holdingUserId: userId,
                        issuingUserId: userId,
                        initialValue: 100,
                        rate: 1,
                        issuedAtMs: 100,
                        markers: [PUBLIC_READ_MARKER],
                        status: 'pending',
                    });

                    unwrap(
                        await financialController.internalTransaction({
                            transfers: [
                                {
                                    transferId: '10',
                                    amount: 100,
                                    currency: CurrencyCodes.usd,
                                    code: TransferCodes.contract_payment,
                                    creditAccountId:
                                        ACCOUNT_IDS.revenue_xp_platform_fees,
                                    debitAccountId: ACCOUNT_IDS.assets_stripe,
                                    pending: true,
                                    timeoutSeconds: 300,
                                },
                                {
                                    transferId: '11',
                                    amount: 999,
                                    currency: CurrencyCodes.usd,
                                    code: TransferCodes.contract_payment,
                                    creditAccountId:
                                        ACCOUNT_IDS.revenue_xp_platform_fees,
                                    debitAccountId: ACCOUNT_IDS.assets_stripe,
                                    pending: true,
                                    timeoutSeconds: 300,
                                },
                            ],
                            transactionId: '9',
                        })
                    );

                    await store.updateCheckoutSessionInfo({
                        id: 'uuid',
                        userId: userId,
                        stripeCheckoutSessionId: 'checkout_id',
                        paid: false,
                        status: 'open',
                        paymentStatus: 'unpaid',
                        invoice: null,
                        fulfilledAtMs: null,
                        items: [
                            {
                                type: 'contract',
                                contractId: 'contractId',
                                recordName: 'studioId',
                                contractAddress: 'item1',
                                value: 100,
                            },
                        ],
                        transferIds: ['10', '11'],
                        transfersPending: true,
                        transactionId: '9',
                    });

                    const result = await controller.handleStripeWebhook({
                        requestBody: 'request_body',
                        signature: 'request_signature',
                    });

                    expect(result).toEqual({
                        success: true,
                    });

                    expect(store.checkoutSessions).toEqual([
                        {
                            id: 'uuid',
                            userId,
                            stripeCheckoutSessionId: 'checkout_id',
                            paid: false,
                            stripeStatus: 'expired',
                            stripePaymentStatus: 'unpaid',
                            invoiceId: null,
                            fulfilledAtMs: null,
                            items: [
                                {
                                    type: 'contract',
                                    contractId: 'contractId',
                                    recordName: 'studioId',
                                    contractAddress: 'item1',
                                    value: 100,
                                },
                            ],
                            transferIds: ['10', '11'],
                            transfersPending: false,
                            transactionId: '9',
                        },
                    ]);

                    checkTransfers(
                        await financialInterface.lookupTransfers([
                            10n,
                            11n,
                            2n,
                            3n,
                        ]),
                        [
                            {
                                id: 10n,
                                amount: 100n,
                            },
                            {
                                id: 11n,
                                amount: 999n,
                            },
                            {
                                id: 2n,
                                flags:
                                    TransferFlags.linked |
                                    TransferFlags.void_pending_transfer,
                                pending_id: 10n,
                            },
                            {
                                id: 3n,
                                flags: TransferFlags.void_pending_transfer,
                                pending_id: 11n,
                            },
                        ]
                    );
                });
            });

            // describe('invoice.paid', () => {
            //     it('should update the invoice attached to a checkout session', async () => {
            //         stripeMock.constructWebhookEvent.mockReturnValueOnce({
            //             id: 'event_id',
            //             type: 'invoice.paid',
            //             object: 'event',
            //             account: 'account_id',
            //             api_version: 'api_version',
            //             created: 123,
            //             data: {
            //                 object: {
            //                     id: 'invoiceId',
            //                     customer: 'customer_id',
            //                     currency: 'usd',
            //                     total: 100,
            //                     subtotal: 100,
            //                     tax: 0,
            //                     description: 'description',
            //                     status: 'paid',
            //                     paid: true,
            //                     hosted_invoice_url: 'invoiceUrl',
            //                     invoice_pdf: 'pdfUrl',
            //                     lines: {
            //                         object: 'list',
            //                         data: [
            //                             {
            //                                 id: 'line_item_1_id',
            //                                 price: {
            //                                     id: 'price_1',
            //                                     product: 'product_1_id',
            //                                 },
            //                             },
            //                         ],
            //                     },
            //                 },
            //             },
            //             livemode: true,
            //             pending_webhooks: 1,
            //             request: {} as any,
            //         });

            //         await store.updateCheckoutSessionInfo({
            //             id: 'uuid',
            //             userId: userId,
            //             stripeCheckoutSessionId: 'checkout_id',
            //             paid: false,
            //             status: 'open',
            //             paymentStatus: 'unpaid',
            //             invoice: {
            //                 stripeInvoiceId: 'invoiceId',
            //                 currency: 'usd',
            //                 description: 'description',
            //                 status: 'open',
            //                 paid: false,
            //                 tax: 0,
            //                 subtotal: 100,
            //                 total: 100,
            //                 stripeHostedInvoiceUrl: 'invoiceUrl',
            //                 stripeInvoicePdfUrl: 'pdfUrl',
            //             },
            //             fulfilledAtMs: null,
            //             items: [
            //                 {
            //                     type: 'role',
            //                     recordName: 'studioId',
            //                     purchasableItemAddress: 'item1',
            //                     role: 'myRole',
            //                     roleGrantTimeMs: null,
            //                 },
            //             ],
            //         });

            //         const result = await controller.handleStripeWebhook({
            //             requestBody: 'request_body',
            //             signature: 'request_signature',
            //         });

            //         expect(result).toEqual({
            //             success: true,
            //         });

            //         expect(
            //             await store.getInvoiceByStripeId('invoiceId')
            //         ).toEqual({
            //             id: expect.any(String),
            //             stripeInvoiceId: 'invoiceId',
            //             currency: 'usd',
            //             description: 'description',
            //             status: 'paid',
            //             paid: true,
            //             tax: 0,
            //             subtotal: 100,
            //             total: 100,
            //             stripeHostedInvoiceUrl: 'invoiceUrl',
            //             stripeInvoicePdfUrl: 'pdfUrl',
            //             subscriptionId: null,
            //             checkoutSessionId: 'uuid',
            //             periodId: null,
            //         });
            //     });
            // });
        });

        describe('purchaseCredits', () => {
            let user: AuthUser;
            const recordName = 'recordName';

            beforeEach(async () => {
                store.subscriptionConfiguration = createTestSubConfiguration();

                const userAccount = unwrap(
                    await financialController.getOrCreateFinancialAccount({
                        userId: userId,
                        ledger: LEDGERS.usd,
                    })
                );
                user = await store.findUser(userId);

                user = {
                    ...user,
                    stripeAccountId: 'account_id',
                    stripeAccountRequirementsStatus: null,
                    stripeAccountStatus: null,
                };

                await store.saveUser(user);

                await store.addRecord({
                    name: recordName,
                    ownerId: userId,
                    secretHashes: [],
                    secretSalt: '',
                    studioId: null,
                });

                nowMock.mockReturnValue(200);
            });

            describe('checkout.session.completed', () => {
                describe('user', () => {
                    it('should transfer credits to the user', async () => {
                        const checkoutSession: StripeCheckoutSession = {
                            id: 'checkout_id',
                            object: 'checkout.session',
                            client_reference_id: null,
                            payment_status: 'paid',
                            status: 'complete',
                            line_items: {
                                object: 'list',
                                data: [
                                    {
                                        id: 'line_item_1_id',
                                        amount_subtotal: 123,
                                        amount_total: 133,
                                        amount_tax: 10,
                                        amount_discount: 0,
                                        currency: 'usd',
                                        quantity: 1,
                                        price: {
                                            id: 'price_123',
                                            product: 'prod_123',
                                            unit_amount: 100,
                                        },
                                        metadata: {
                                            targetUserId: userId,
                                        },
                                    },
                                ],
                            },
                            metadata: {
                                userId: 'test',
                            },
                        };
                        stripeMock.constructWebhookEvent.mockReturnValueOnce({
                            id: 'event_id',
                            type: 'checkout.session.completed',
                            object: 'event',
                            account: 'account_id',
                            api_version: 'api_version',
                            created: 123,
                            data: {
                                object: checkoutSession,
                            },
                            livemode: true,
                            pending_webhooks: 1,
                            request: {} as any,
                        });
                        stripeMock.getCheckoutSessionById.mockResolvedValueOnce(
                            checkoutSession
                        );

                        stripeMock.getProductAndPriceInfo.mockResolvedValueOnce(
                            {
                                id: 'prod_123',
                                name: '100 Credits',
                                description: '100 Credits',
                                default_price: {
                                    id: 'price_123',
                                    unit_amount: 123,
                                    currency: 'usd',
                                    recurring: null,
                                    metadata: {
                                        'casualos.credits': '100',
                                    },
                                },
                            }
                        );

                        const result = await controller.handleStripeWebhook({
                            requestBody: 'request_body',
                            signature: 'request_signature',
                        });

                        expect(result).toEqual({
                            success: true,
                        });

                        expect(
                            stripeMock.constructWebhookEvent
                        ).toHaveBeenCalledWith(
                            'request_body',
                            'request_signature',
                            'webhook-secret'
                        );

                        const userAccount = unwrap(
                            await financialController.getOrCreateFinancialAccount(
                                {
                                    userId: userId,
                                    ledger: LEDGERS.credits,
                                }
                            )
                        );

                        await checkAccounts(financialInterface, [
                            {
                                id: userAccount.account.id,
                                credits_pending: 0n,
                                credits_posted: 100n,
                                debits_pending: 0n,
                                debits_posted: 0n,
                            },
                            {
                                id: ACCOUNT_IDS.assets_stripe,
                                credits_pending: 0n,
                                credits_posted: 0n,
                                debits_pending: 0n,
                                debits_posted: 123n,
                            },
                            {
                                id: ACCOUNT_IDS.liquidity_usd,
                                credits_pending: 0n,
                                credits_posted: 123n,
                                debits_pending: 0n,
                                debits_posted: 0n,
                            },
                        ]);

                        checkTransfers(
                            await financialInterface.lookupTransfers([4n, 5n]),
                            [
                                {
                                    id: 4n,
                                    amount: 123n,
                                    code: TransferCodes.purchase_credits,
                                    credit_account_id:
                                        ACCOUNT_IDS.liquidity_usd,
                                    debit_account_id: ACCOUNT_IDS.assets_stripe,
                                    ledger: LEDGERS.usd,
                                    flags: TransferFlags.linked,
                                },
                                {
                                    id: 5n,
                                    amount: 100n,
                                    code: TransferCodes.purchase_credits,
                                    debit_account_id:
                                        ACCOUNT_IDS.liquidity_credits,
                                    credit_account_id: userAccount.account.id,
                                    ledger: LEDGERS.credits,
                                    flags: TransferFlags.none,
                                },
                            ]
                        );
                    });
                });

                describe('studio', () => {
                    const studioId = 'studioId';
                    beforeEach(async () => {
                        await store.addStudio({
                            id: studioId,
                            displayName: 'test studio',
                        });
                    });

                    it('should transfer credits to the studio', async () => {
                        const checkoutSession: StripeCheckoutSession = {
                            id: 'checkout_id',
                            object: 'checkout.session',
                            client_reference_id: null,
                            payment_status: 'paid',
                            status: 'complete',
                            line_items: {
                                object: 'list',
                                data: [
                                    {
                                        id: 'line_item_1_id',
                                        amount_subtotal: 123,
                                        amount_total: 133,
                                        amount_tax: 10,
                                        amount_discount: 0,
                                        currency: 'usd',
                                        quantity: 1,
                                        price: {
                                            id: 'price_123',
                                            product: 'prod_123',
                                            unit_amount: 100,
                                        },
                                        metadata: {
                                            targetStudioId: studioId,
                                        },
                                    },
                                ],
                            },
                            metadata: {
                                userId: 'test',
                            },
                        };
                        stripeMock.constructWebhookEvent.mockReturnValueOnce({
                            id: 'event_id',
                            type: 'checkout.session.completed',
                            object: 'event',
                            account: 'account_id',
                            api_version: 'api_version',
                            created: 123,
                            data: {
                                object: checkoutSession,
                            },
                            livemode: true,
                            pending_webhooks: 1,
                            request: {} as any,
                        });
                        stripeMock.getCheckoutSessionById.mockResolvedValueOnce(
                            checkoutSession
                        );

                        stripeMock.getProductAndPriceInfo.mockResolvedValueOnce(
                            {
                                id: 'prod_123',
                                name: '100 Credits',
                                description: '100 Credits',
                                default_price: {
                                    id: 'price_123',
                                    unit_amount: 123,
                                    currency: 'usd',
                                    recurring: null,
                                    metadata: {
                                        'casualos.credits': '100',
                                    },
                                },
                            }
                        );

                        const result = await controller.handleStripeWebhook({
                            requestBody: 'request_body',
                            signature: 'request_signature',
                        });

                        expect(result).toEqual({
                            success: true,
                        });

                        expect(
                            stripeMock.constructWebhookEvent
                        ).toHaveBeenCalledWith(
                            'request_body',
                            'request_signature',
                            'webhook-secret'
                        );

                        const studioAccount = unwrap(
                            await financialController.getOrCreateFinancialAccount(
                                {
                                    studioId,
                                    ledger: LEDGERS.credits,
                                }
                            )
                        );

                        await checkAccounts(financialInterface, [
                            {
                                id: studioAccount.account.id,
                                credits_pending: 0n,
                                credits_posted: 100n,
                                debits_pending: 0n,
                                debits_posted: 0n,
                            },
                            {
                                id: ACCOUNT_IDS.assets_stripe,
                                credits_pending: 0n,
                                credits_posted: 0n,
                                debits_pending: 0n,
                                debits_posted: 123n,
                            },
                            {
                                id: ACCOUNT_IDS.liquidity_usd,
                                credits_pending: 0n,
                                credits_posted: 123n,
                                debits_pending: 0n,
                                debits_posted: 0n,
                            },
                        ]);

                        checkTransfers(
                            await financialInterface.lookupTransfers([4n, 5n]),
                            [
                                {
                                    id: 4n,
                                    amount: 123n,
                                    code: TransferCodes.purchase_credits,
                                    credit_account_id:
                                        ACCOUNT_IDS.liquidity_usd,
                                    debit_account_id: ACCOUNT_IDS.assets_stripe,
                                    ledger: LEDGERS.usd,
                                    flags: TransferFlags.linked,
                                },
                                {
                                    id: 5n,
                                    amount: 100n,
                                    code: TransferCodes.purchase_credits,
                                    debit_account_id:
                                        ACCOUNT_IDS.liquidity_credits,
                                    credit_account_id: studioAccount.account.id,
                                    ledger: LEDGERS.credits,
                                    flags: TransferFlags.none,
                                },
                            ]
                        );
                    });
                });
            });
        });
    });
});

describe('getAccountStatus()', () => {
    const disabledReasonCases: [string, StripeAccountStatus][] = [
        ['action_required.requested_capabilities', 'disabled'],
        ['requirements.past_due', 'disabled'],
        ['requirements.pending_verification', 'pending'],
        ['listed', 'disabled'],
        ['platform_paused', 'disabled'],
        ['rejected.fraud', 'rejected'],
        ['rejected.incomplete_verification', 'rejected'],
        ['rejected.listed', 'rejected'],
        ['rejected.other', 'rejected'],
        ['rejected.terms_of_service', 'rejected'],
        ['under_review', 'pending'],
        ['other', 'disabled'],
    ];

    it.each(disabledReasonCases)(
        'should return %s for %s',
        (reason, expected) => {
            expect(
                getAccountStatus({
                    id: 'account_id',
                    charges_enabled: false,
                    requirements: {
                        currently_due: [],
                        current_deadline: null,
                        disabled_reason: reason,
                        errors: [],
                        eventually_due: [],
                        past_due: [],
                        pending_verification: [],
                    },
                })
            ).toBe(expected);
        }
    );

    it('should return pending if there is no disabled reason but charges are also not enabled', () => {
        expect(
            getAccountStatus({
                id: 'account_id',
                charges_enabled: false,
                requirements: {
                    currently_due: [],
                    current_deadline: null,
                    disabled_reason: null,
                    errors: [],
                    eventually_due: [],
                    past_due: [],
                    pending_verification: [],
                },
            })
        ).toBe('pending');
    });

    it('should return active if charges are enabled', () => {
        expect(
            getAccountStatus({
                id: 'account_id',
                charges_enabled: true,
                requirements: {
                    currently_due: [],
                    current_deadline: null,
                    disabled_reason: null,
                    errors: [],
                    eventually_due: [],
                    past_due: [],
                    pending_verification: [],
                },
            })
        ).toBe('active');
    });
});

describe('formatV1ActivationKey()', () => {
    it('should format an access key', () => {
        const result = formatV1ActivationKey('id', 'password');

        const [version, id, password] = result.split('.');

        expect(version).toBe('vAK1');
        expect(id).toBe(toBase64String('id'));
        expect(password).toBe(toBase64String('password'));
    });
});

describe('parseActivationKey()', () => {
    it('should be able to parse the given access key', () => {
        const result = formatV1ActivationKey('id', 'password');
        const parsed = parseActivationKey(result);
        expect(parsed).toEqual(['id', 'password']);
    });

    it('should return null if given null', () => {
        expect(parseActivationKey(null)).toBeNull();
    });

    it('should return null if given a string without a version', () => {
        expect(parseActivationKey('')).toBeNull();
    });

    it('should return null if given a string without an id', () => {
        expect(parseActivationKey('vAK1.')).toBeNull();
    });

    it('should return null if given a string without a password', () => {
        expect(parseActivationKey('vAK1.id')).toBeNull();
    });

    it('should return null if given a string with invalid base64', () => {
        expect(parseActivationKey('vAK1.id.password')).toBeNull();
    });
});

describe('charactarizeTransfer()', () => {
    const cases = [
        [
            'Admin credit from Stripe',
            TransferCodes.admin_credit,
            ACCOUNT_IDS.assets_stripe,
            1n,
        ] as const,
        [
            'Admin credit from Cash',
            TransferCodes.admin_credit,
            ACCOUNT_IDS.assets_cash,
            1n,
        ] as const,
        [
            'Admin credit to Stripe',
            TransferCodes.admin_credit,
            1n,
            ACCOUNT_IDS.assets_stripe,
        ] as const,
        [
            'Admin credit to Cash',
            TransferCodes.admin_credit,
            1n,
            ACCOUNT_IDS.assets_cash,
        ] as const,

        [
            'Admin debit from Stripe',
            TransferCodes.admin_debit,
            ACCOUNT_IDS.assets_stripe,
            1n,
        ] as const,
        [
            'Admin debit from Cash',
            TransferCodes.admin_debit,
            ACCOUNT_IDS.assets_cash,
            1n,
        ] as const,
        [
            'Admin debit to Stripe',
            TransferCodes.admin_debit,
            1n,
            ACCOUNT_IDS.assets_stripe,
        ] as const,
        [
            'Admin debit to Cash',
            TransferCodes.admin_debit,
            1n,
            ACCOUNT_IDS.assets_cash,
        ] as const,

        ['Account closing', TransferCodes.account_closing, 1n, 2n] as const,
        [
            'Account closing from Stripe',
            TransferCodes.account_closing,
            ACCOUNT_IDS.assets_stripe,
            1n,
        ] as const,
        [
            'Account closing from Cash',
            TransferCodes.account_closing,
            ACCOUNT_IDS.assets_cash,
            1n,
        ] as const,
        [
            'Account closing to Stripe',
            TransferCodes.account_closing,
            1n,
            ACCOUNT_IDS.assets_stripe,
        ] as const,
        [
            'Account closing to Cash',
            TransferCodes.account_closing,
            1n,
            ACCOUNT_IDS.assets_cash,
        ] as const,

        ['Credit purchase', TransferCodes.purchase_credits, 1n, 2n] as const,
        [
            'Exchange from USD to Credits',
            TransferCodes.exchange,
            1n,
            ACCOUNT_IDS.liquidity_usd,
        ] as const,
        [
            'Exchange from Credits to USD',
            TransferCodes.exchange,
            ACCOUNT_IDS.liquidity_usd,
            1n,
        ] as const,

        [
            'Contract payment from Stripe',
            TransferCodes.contract_payment,
            ACCOUNT_IDS.assets_stripe,
            1n,
        ] as const,
        [
            'Contract payment from Cash',
            TransferCodes.contract_payment,
            ACCOUNT_IDS.assets_cash,
            1n,
        ] as const,

        [
            'Contract refund to Stripe',
            TransferCodes.contract_refund,
            1n,
            ACCOUNT_IDS.assets_stripe,
        ] as const,
        [
            'Contract refund to Cash',
            TransferCodes.contract_refund,
            1n,
            ACCOUNT_IDS.assets_cash,
        ] as const,

        [
            'Item payment from Stripe',
            TransferCodes.item_payment,
            ACCOUNT_IDS.assets_stripe,
            1n,
        ] as const,
        [
            'Item payment from Cash',
            TransferCodes.item_payment,
            ACCOUNT_IDS.assets_cash,
            1n,
        ] as const,

        [
            'Invoice payment from Stripe',
            TransferCodes.invoice_payment,
            ACCOUNT_IDS.assets_stripe,
            1n,
        ] as const,
        [
            'Invoice payment from Cash',
            TransferCodes.invoice_payment,
            ACCOUNT_IDS.assets_cash,
            1n,
        ] as const,

        [
            'Platform fee',
            TransferCodes.xp_platform_fee,
            1n,
            ACCOUNT_IDS.revenue_xp_platform_fees,
        ] as const,
        [
            'Platform fee',
            TransferCodes.store_platform_fee,
            1n,
            ACCOUNT_IDS.revenue_store_platform_fees,
        ] as const,

        [
            'Payout to Stripe',
            TransferCodes.user_payout,
            1n,
            ACCOUNT_IDS.assets_stripe,
        ] as const,
        [
            'Payout to Cash',
            TransferCodes.user_payout,
            1n,
            ACCOUNT_IDS.assets_cash,
        ] as const,
    ];

    it.each(cases)('should support %s', (note, code, debit, credit) => {
        const calculated = charactarizeTransfer({
            amount: 500n,
            code: code,
            debit_account_id: debit,
            credit_account_id: credit,
            timestamp: 1234n,
            flags: TransferFlags.none,
            id: 9n,
            ledger: LEDGERS.credits,
            user_data_32: 0,
            user_data_64: 0n,
            user_data_128: 0n,
            timeout: 0,
            pending_id: 0n,
        });

        expect(calculated).toBe(note);
    });
});
