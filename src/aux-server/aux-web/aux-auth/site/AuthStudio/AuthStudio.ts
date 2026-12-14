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
import Vue from 'vue';
import Component from 'vue-class-component';
import { Prop, Watch } from 'vue-property-decorator';
import { authManager } from '../../shared/index';
import { SvgIcon } from '@casual-simulation/aux-components';
import AuthSubscription from '../AuthSubscription/AuthSubscription';
import type {
    AIHumeFeaturesConfiguration,
    AllowedStudioCreators,
    ListedStudioMember,
    PurchasableItemFeaturesConfiguration,
    StudioAssignmentRole,
    StudioComIdFeaturesConfiguration,
    StudioLoomFeaturesConfiguration,
    StripeAccountStatus,
    StripeRequirementsStatus,
    UpdateStudioRequest,
    ListedCustomDomain,
    DomainNameVerificationDNSRecord,
} from '@casual-simulation/aux-records';
import { getFormErrors } from '@casual-simulation/aux-common';
import FieldErrors from '../../../shared/vue-components/FieldErrors/FieldErrors';
import type { BiosOption, FormError } from '@casual-simulation/aux-common';
import { isEqual } from 'es-toolkit/compat';
import type { RecordsClientInputs } from '@casual-simulation/aux-records/RecordsClient';
import type {
    LoginEmailPlaceholder,
    LoginEmailTemplate,
} from '@casual-simulation/aux-records/LoginEmailTemplate';
import type { StudioEmailServerInfo } from '@casual-simulation/aux-records/StudioEmailServerConfig';
// LoginEmailTemplate only depends on zod, so it is safe to bundle for the preview.
/* eslint-disable casualos/no-non-type-imports */
import {
    LOGIN_EMAIL_PLACEHOLDERS,
    LOGIN_EMAIL_PLACEHOLDER_DESCRIPTIONS,
    renderLoginEmail,
} from '@casual-simulation/aux-records/LoginEmailTemplate';
/* eslint-enable casualos/no-non-type-imports */

const DEFAULT_LOGIN_EMAIL_TEMPLATE: LoginEmailTemplate = {
    subject: 'Your {{studioName}} login code',
    text: 'Your login code for {{studioName}} is: {{code}}\n\nThis code expires in {{expiresInMinutes}} minutes. If you did not request this code, you can ignore this email.',
    html: '<p>Your login code for {{studioName}} is:</p>\n<p style="font-size: 24px; font-weight: bold; letter-spacing: 4px;">{{code}}</p>\n<p>This code expires in {{expiresInMinutes}} minutes. If you did not request this code, you can ignore this email.</p>',
};

// TODO: Support uploading logos
// import vueBotPond from 'vue-filepond';
// import 'filepond/dist/filepond.min.css';
// const FilePond = vueBotPond();
@Component({
    components: {
        'svg-icon': SvgIcon,
        'auth-subscription': AuthSubscription,
        'field-errors': FieldErrors,
        // 'file-pond': FilePond,
    },
})
export default class AuthStudio extends Vue {
    @Prop({ required: true })
    studioId: string;

    @Prop({ required: true })
    studioName: string;

    isAdmin: boolean = false;
    members: ListedStudioMember[] = [];
    loadingMembers: boolean = false;
    showAddMember: boolean = false;
    addMemberEmail: string = '';
    addMemberRole: string = 'member';
    addingMember: boolean = false;
    addMemberErrorCode: string = null;

    originalDisplayName: string = null;
    displayName: string = null;

    // originalComId: string = null;
    comId: string = null;
    requestedComId: string = null;

    originalOwnerStudioComId: string = null;
    ownerStudioComId: string = null;

    originalLogoUrl: string = null;
    logoUrl: string = null;

    logoBackgroundColor: string = '';
    originalLogoBackgroundColor: string = null;

    comIdFeatures: StudioComIdFeaturesConfiguration = {
        allowed: false,
    };
    loomFeatures: StudioLoomFeaturesConfiguration = {
        allowed: false,
    };
    humeFeatures: AIHumeFeaturesConfiguration = {
        allowed: false,
    };
    storeFeatures: PurchasableItemFeaturesConfiguration = {
        allowed: false,
        currencyLimits: {},
    };
    stripeAccountStatus: StripeAccountStatus = null;
    stripeRequirementsStatus: StripeRequirementsStatus = null;

    originalAllowedStudioCreators: AllowedStudioCreators = 'anyone';
    allowedStudioCreators: AllowedStudioCreators = 'anyone';

    originalAb1BootstrapUrl: string = null;
    ab1BootstrapUrl: string = null;

    originalArcGisApiKey: string = null;
    arcGisApiKey: string = null;

    originalAllowedBiosOptions: BiosOption[] = null;
    allowedBiosOptions: BiosOption[] = null;

    originalDefaultBiosOption: BiosOption | 0 = null;
    defaultBiosOption: BiosOption = null;

    originalAutomaticBiosOption: BiosOption | 0 = null;
    automaticBiosOption: BiosOption = null;

    originalAutomaticBiosOptionInst: string = null;
    automaticBiosOptionInst: string = null;

    originalNoAutomaticGridPortal: boolean = null;
    noAutomaticGridPortal: boolean = null;

    originalJitsiAppName: string = null;
    jitsiAppName: string = null;

    originalWhat3WordsApiKey: string = null;
    what3WordsApiKey: string = null;

    originalLoomPublicAppId: string = null;
    loomPublicAppId: string = null;
    loomPrivateKey: string = null;

    originalHumeApiKey: string = null;
    humeApiKey: string = null;
    humeSecretKey: string = null;

    originalPostHogApiKey: string = null;
    postHogApiKey: string = null;

    originalPostHogApiHost: string = null;
    postHogApiHost: string = null;

    isLoadingInfo: boolean = false;
    isSavingStudio: boolean = false;
    isManagingStore: boolean = false;

    showUpdatePlayerConfig: boolean = false;
    showUpdateComIdConfig: boolean = false;
    showUpdateStudioInfo: boolean = false;
    showRequestComId: boolean = false;

    /**
     * The custom login email that is currently saved for the studio.
     */
    loginEmail: LoginEmailTemplate = null;
    showUpdateLoginEmail: boolean = false;
    isSavingLoginEmail: boolean = false;
    loginEmailSubject: string = '';
    loginEmailText: string = '';
    loginEmailHtml: string = '';
    loginEmailPreviewMode: 'html' | 'text' = 'html';

    /**
     * The email server that is currently saved for the studio (without the password).
     */
    emailServer: StudioEmailServerInfo = null;
    showUpdateEmailServer: boolean = false;
    isSavingEmailServer: boolean = false;
    emailServerHost: string = '';
    emailServerPort: string = '587';
    emailServerSecure: boolean = false;
    emailServerUsername: string = '';
    emailServerPassword: string = '';
    emailServerFromAddress: string = '';
    emailServerFromName: string = '';
    comIdRequestPending: boolean = false;
    showUpdateLoomConfig: boolean = false;
    showUpdateHumeConfig: boolean = false;
    showUpdateStoreConfig: boolean = false;
    showCustomDomains: boolean = false;

    customDomains: ListedCustomDomain[] = [];
    loadingDomains: boolean = false;
    newDomainName: string = '';
    addingDomain: boolean = false;
    verifyingDomain: string = null;
    deletingDomain: string = null;
    domainError: string = null;
    verificationRecords: DomainNameVerificationDNSRecord[] = null;
    editingAppConfigDomain: ListedCustomDomain = null;
    appConfigText: string = '';
    appConfigError: string = null;
    savingAppConfig: boolean = false;

    errors: FormError[] = [];

    // TODO: Support uploading logos
    // logoFile: File = null;

    get usePrivoLogin() {
        return authManager.usePrivoLogin;
    }

    get addressFieldClass() {
        return this.addMemberErrorCode ? 'md-invalid' : '';
    }

    get displayNameFieldClass() {
        return this.errors.some((e) => e.for === 'displayName')
            ? 'md-invalid'
            : '';
    }

    get logoUrlFieldClass() {
        return this.errors.some((e) => e.for === 'logoUrl') ? 'md-invalid' : '';
    }

    get logoBackgroundColorFieldClass() {
        return this.errors.some((e) => e.for === 'logoBackgroundColor')
            ? 'md-invalid'
            : '';
    }

    get comIdFieldClass() {
        return this.errors.some((e) => e.for === 'comId') ? 'md-invalid' : '';
    }

    get ab1BootstrapUrlFieldClass() {
        return this.errors.some((e) => e.for === 'playerConfig.ab1BootstrapUrl')
            ? 'md-invalid'
            : '';
    }

    get arcGisApiKeyFieldClass() {
        return this.errors.some((e) => e.for === 'playerConfig.arcGisApiKey')
            ? 'md-invalid'
            : '';
    }

    get allowedBiosOptionsFieldClass() {
        return this.errors.some(
            (e) => e.for === 'playerConfig.allowedBiosOptions'
        )
            ? 'md-invalid'
            : '';
    }

    get defaultBiosOptionFieldClass() {
        return this.errors.some(
            (e) => e.for === 'playerConfig.defaultBiosOption'
        )
            ? 'md-invalid'
            : '';
    }

    get automaticBiosOptionFieldClass() {
        return this.errors.some(
            (e) => e.for === 'playerConfig.automaticBiosOption'
        )
            ? 'md-invalid'
            : '';
    }

    get automaticBiosOptionInstFieldClass() {
        return this.errors.some(
            (e) => e.for === 'playerConfig.automaticBiosOptionInst'
        )
            ? 'md-invalid'
            : '';
    }

    get noAutomaticGridPortalFieldClass() {
        return this.errors.some(
            (e) => e.for === 'playerConfig.noAutomaticGridPortal'
        )
            ? 'md-invalid'
            : '';
    }

    get jitsiAppNameFieldClass() {
        return this.errors.some((e) => e.for === 'playerConfig.jitsiAppName')
            ? 'md-invalid'
            : '';
    }

    get what3WordsApiKeyFieldClass() {
        return this.errors.some(
            (e) => e.for === 'playerConfig.what3WordsApiKey'
        )
            ? 'md-invalid'
            : '';
    }

    get allowedStudioCreatorsFieldClass() {
        return this.errors.some(
            (e) => e.for === 'comIdConfig.allowedStudioCreators'
        )
            ? 'md-invalid'
            : '';
    }

    get loomPublicAppIdFieldClass() {
        return this.errors.some((e) => e.for === 'loomConfig.appId')
            ? 'md-invalid'
            : '';
    }

    get loomPrivateKeyFieldClass() {
        return this.errors.some((e) => e.for === 'loomConfig.privateKey')
            ? 'md-invalid'
            : '';
    }

    get humeApiKeyFieldClass() {
        return this.errors.some((e) => e.for === 'humeConfig.apiKey')
            ? 'md-invalid'
            : '';
    }

    get humeSecretKeyFieldClass() {
        return this.errors.some((e) => e.for === 'humeConfig.secretKey')
            ? 'md-invalid'
            : '';
    }

    get allowComId() {
        return this.comIdFeatures?.allowed;
    }

    get allowCustomEmails() {
        return (
            this.comIdFeatures?.allowed &&
            this.comIdFeatures?.allowCustomEmails === true
        );
    }

    get requireCustomEmailServer() {
        return this.comIdFeatures?.requireCustomEmailServer ?? true;
    }

    /**
     * Whether custom emails are not sent because the studio needs its own email server first.
     */
    get missingRequiredEmailServer() {
        return this.requireCustomEmailServer && !this.emailServer;
    }

    emailServerFieldClass(field: string) {
        return this.errors.some((e) => e.for === `emailServerConfig.${field}`)
            ? 'md-invalid'
            : '';
    }

    get loginEmailPlaceholders(): {
        name: LoginEmailPlaceholder;
        token: string;
        description: string;
    }[] {
        return LOGIN_EMAIL_PLACEHOLDERS.map((name) => ({
            name,
            token: `{{${name}}}`,
            description: LOGIN_EMAIL_PLACEHOLDER_DESCRIPTIONS[name],
        }));
    }

    get loginEmailPreview() {
        return renderLoginEmail(
            {
                subject: this.loginEmailSubject ?? '',
                text: this.loginEmailText ?? '',
                html: this.loginEmailHtml || null,
            },
            {
                code: '123456',
                address: 'user@example.com',
                comId: this.comId ?? '',
                studioName: this.originalDisplayName ?? '',
                expiresInMinutes: '5',
            }
        );
    }

    get loginEmailSubjectFieldClass() {
        return this.errors.some(
            (e) => e.for === 'comIdConfig.loginEmail.subject'
        )
            ? 'md-invalid'
            : '';
    }

    get loginEmailTextFieldClass() {
        return this.errors.some((e) => e.for === 'comIdConfig.loginEmail.text')
            ? 'md-invalid'
            : '';
    }

    get loginEmailHtmlFieldClass() {
        return this.errors.some((e) => e.for === 'comIdConfig.loginEmail.html')
            ? 'md-invalid'
            : '';
    }

    get allowLoom() {
        return this.loomFeatures?.allowed;
    }

    get allowHume() {
        return this.humeFeatures?.allowed;
    }

    get allowStore() {
        return this.storeFeatures?.allowed;
    }

    get customDomainsCount() {
        return this.customDomains.length;
    }

    get appConfigFieldClass() {
        return this.appConfigError ? 'md-invalid' : '';
    }

    get newDomainFieldClass() {
        return this.domainError ? 'md-invalid' : '';
    }

    get hasStudioChange() {
        return (
            this.displayName !== this.originalDisplayName ||
            this.logoUrl !== this.originalLogoUrl ||
            this.logoBackgroundColor !== this.originalLogoBackgroundColor ||
            this.allowedStudioCreators !== this.originalAllowedStudioCreators ||
            this.ab1BootstrapUrl !== this.originalAb1BootstrapUrl
        );
    }

    @Watch('studioId')
    studioIdChanged() {
        this._loadPageInfo();
    }

    created() {}

    mounted() {
        this.loadingMembers = false;
        this.showAddMember = false;
        this.addingMember = false;
        this.isAdmin = false;
        this.addMemberEmail = '';
        this.addMemberRole = 'member';
        this.addMemberErrorCode = null;
        this.members = [];
        this.errors = [];

        this._loadPageInfo();
    }

    async openCustomDomains() {
        this.showCustomDomains = true;
        this.newDomainName = '';
        this.domainError = null;
        this.verificationRecords = null;
        await this.loadCustomDomains();
    }

    closeCustomDomains() {
        this.showCustomDomains = false;
        this.cancelEditDomainAppConfig();
        this.newDomainName = '';
        this.domainError = null;
        this.verificationRecords = null;
    }

    async loadCustomDomains() {
        try {
            this.loadingDomains = true;
            const result = await authManager.client.listCustomDomains({
                studioId: this.studioId,
            });

            if (result.success === false) {
                console.error('Failed to load custom domains:', result);
                return;
            }

            this.customDomains = result.domains;
        } catch (error) {
            console.error('Error loading custom domains:', error);
        } finally {
            this.loadingDomains = false;
        }
    }

    async addDomain() {
        try {
            this.addingDomain = true;
            this.domainError = null;
            this.verificationRecords = null;

            const result = await authManager.client.addCustomDomain({
                studioId: this.studioId,
                domain: this.newDomainName,
            });

            if (result.success === false) {
                this.domainError =
                    result.errorMessage || 'Failed to add domain';
                return;
            }

            // Store verification record for display
            this.verificationRecords = result.items;

            // Reload the domains list
            await this.loadCustomDomains();

            // Clear the input but keep verification instructions visible
            // this.newDomainName = '';
        } catch (error) {
            console.error('Error adding domain:', error);
            this.domainError = 'An error occurred while adding the domain';
        } finally {
            this.addingDomain = false;
        }
    }

    formatDomainLastChecked(domain: ListedCustomDomain): string {
        if (!domain.lastCheckedAtMs) {
            return 'Never';
        }
        return new Date(domain.lastCheckedAtMs).toLocaleString();
    }

    async verifyDomain(domain: ListedCustomDomain) {
        try {
            this.verifyingDomain = domain.id;
            this.domainError = null;

            const result = await authManager.client.verifyCustomDomain({
                customDomainId: domain.id,
            });

            if (result.success === false) {
                this.domainError =
                    result.errorMessage || 'Failed to verify domain';
                return;
            }

            // Reload the domains list to show updated status
            await this.loadCustomDomains();

            // Clear verification instructions if visible
            if (this.newDomainName === domain.domainName) {
                this.verificationRecords = null;
            }
        } catch (error) {
            console.error('Error verifying domain:', error);
            this.domainError = 'An error occurred while verifying the domain';
        } finally {
            this.verifyingDomain = null;
        }
    }

    editDomainAppConfig(domain: ListedCustomDomain) {
        this.editingAppConfigDomain = domain;
        this.appConfigError = null;
        this.appConfigText = domain.appConfig
            ? JSON.stringify(domain.appConfig, null, 2)
            : '';
    }

    cancelEditDomainAppConfig() {
        this.editingAppConfigDomain = null;
        this.appConfigText = '';
        this.appConfigError = null;
    }

    async saveDomainAppConfig() {
        const text = this.appConfigText.trim();
        let appConfig: Record<string, unknown> = null;
        if (text) {
            try {
                appConfig = JSON.parse(text);
            } catch (err) {
                this.appConfigError = 'The app config must be valid JSON.';
                return;
            }
            if (
                !appConfig ||
                typeof appConfig !== 'object' ||
                Array.isArray(appConfig)
            ) {
                this.appConfigError = 'The app config must be a JSON object.';
                return;
            }
        }
        await this._updateDomainAppConfig(appConfig);
    }

    async clearDomainAppConfig() {
        if (
            !confirm(
                `Are you sure you want to clear the app config for ${this.editingAppConfigDomain.domainName}?`
            )
        ) {
            return;
        }
        await this._updateDomainAppConfig(null);
    }

    private async _updateDomainAppConfig(
        appConfig: Record<string, unknown> | null
    ) {
        const domain = this.editingAppConfigDomain;
        if (!domain) {
            return;
        }
        try {
            this.savingAppConfig = true;
            this.appConfigError = null;

            const result = await authManager.client.updateCustomDomainAppConfig(
                {
                    customDomainId: domain.id,
                    appConfig,
                }
            );

            if (result.success === false) {
                this.appConfigError =
                    result.errorMessage || 'Failed to save the app config';
                return;
            }

            this.cancelEditDomainAppConfig();
            await this.loadCustomDomains();
        } catch (error) {
            console.error('Error saving domain app config:', error);
            this.appConfigError =
                'An error occurred while saving the app config';
        } finally {
            this.savingAppConfig = false;
        }
    }

    async deleteDomain(domain: ListedCustomDomain) {
        if (!confirm(`Are you sure you want to delete ${domain.domainName}?`)) {
            return;
        }

        try {
            this.deletingDomain = domain.id;
            this.domainError = null;

            const result = await authManager.client.deleteCustomDomain({
                customDomainId: domain.id,
            });

            if (result.success === false) {
                this.domainError =
                    result.errorMessage || 'Failed to delete domain';
                return;
            }

            if (this.editingAppConfigDomain?.id === domain.id) {
                this.cancelEditDomainAppConfig();
            }

            // Clear verification instructions if this was the domain being added
            if (this.newDomainName === domain.domainName) {
                this.verificationRecords = null;
                this.newDomainName = '';
            }

            // Reload the domains list
            await this.loadCustomDomains();
        } catch (error) {
            console.error('Error deleting domain:', error);
            this.domainError = 'An error occurred while deleting the domain';
        } finally {
            this.deletingDomain = null;
        }
    }

    async saveStudio() {
        try {
            this.isSavingStudio = true;
            let hasUpdate = false;
            let update: UpdateStudioRequest['studio'] = {
                id: this.studioId,
            };

            if (this.displayName !== this.originalDisplayName) {
                update.displayName = this.displayName;
                hasUpdate = true;
            }

            if (this.logoUrl !== this.originalLogoUrl) {
                update.logoUrl = this.logoUrl || null;
                hasUpdate = true;
            }

            if (this.logoBackgroundColor !== this.originalLogoBackgroundColor) {
                update.playerConfig = {
                    ...(update.playerConfig || {}),
                    logoBackgroundColor: this.logoBackgroundColor || null,
                };
                hasUpdate = true;
            }

            if (
                this.allowedStudioCreators !==
                this.originalAllowedStudioCreators
            ) {
                update.comIdConfig = {
                    allowedStudioCreators: this.allowedStudioCreators,
                };
                hasUpdate = true;
            }

            if (this.ab1BootstrapUrl !== this.originalAb1BootstrapUrl) {
                update.playerConfig = {
                    ...(update.playerConfig || {}),
                    ab1BootstrapURL: this.ab1BootstrapUrl || null,
                };
                hasUpdate = true;
            }

            if (this.arcGisApiKey !== this.originalArcGisApiKey) {
                update.playerConfig = {
                    ...(update.playerConfig || {}),
                    arcGisApiKey: this.arcGisApiKey || null,
                };
                hasUpdate = true;
            }
            let allowedBiosOptions = this.allowedBiosOptions;
            if (allowedBiosOptions?.length <= 0) {
                allowedBiosOptions = null;
            }
            if (!isEqual(allowedBiosOptions, this.originalAllowedBiosOptions)) {
                update.playerConfig = {
                    ...(update.playerConfig || {}),
                    allowedBiosOptions: allowedBiosOptions || null,
                };
                hasUpdate = true;
            }

            if (this.defaultBiosOption !== this.originalDefaultBiosOption) {
                update.playerConfig = {
                    ...(update.playerConfig || {}),
                    defaultBiosOption: this.defaultBiosOption || null,
                };
                hasUpdate = true;
            }

            if (this.automaticBiosOption !== this.originalAutomaticBiosOption) {
                update.playerConfig = {
                    ...(update.playerConfig || {}),
                    automaticBiosOption: this.automaticBiosOption || null,
                };
                hasUpdate = true;
            }

            if (
                this.automaticBiosOptionInst !==
                this.originalAutomaticBiosOptionInst
            ) {
                update.playerConfig = {
                    ...(update.playerConfig || {}),
                    automaticBiosOptionInst:
                        this.automaticBiosOptionInst || null,
                };
                hasUpdate = true;
            }

            if (
                this.noAutomaticGridPortal !==
                this.originalNoAutomaticGridPortal
            ) {
                update.playerConfig = {
                    ...(update.playerConfig || {}),
                    noAutomaticGridPortal: this.noAutomaticGridPortal || null,
                };
                hasUpdate = true;
            }

            if (this.jitsiAppName !== this.originalJitsiAppName) {
                update.playerConfig = {
                    ...(update.playerConfig || {}),
                    jitsiAppName: this.jitsiAppName || null,
                };
                hasUpdate = true;
            }

            if (this.what3WordsApiKey !== this.originalWhat3WordsApiKey) {
                update.playerConfig = {
                    ...(update.playerConfig || {}),
                    what3WordsApiKey: this.what3WordsApiKey || null,
                };
                hasUpdate = true;
            }

            if (this.postHogApiKey !== this.originalPostHogApiKey) {
                update.playerConfig = {
                    ...(update.playerConfig || {}),
                    postHogApiKey: this.postHogApiKey || null,
                };
                hasUpdate = true;
            }

            if (this.postHogApiHost !== this.originalPostHogApiHost) {
                update.playerConfig = {
                    ...(update.playerConfig || {}),
                    postHogApiHost: this.postHogApiHost || null,
                };
                hasUpdate = true;
            }

            if (
                this.loomPrivateKey ||
                this.loomPublicAppId !== this.originalLoomPublicAppId
            ) {
                update.loomConfig = {
                    appId: this.loomPublicAppId || null,
                    privateKey: this.loomPrivateKey || null,
                };
                hasUpdate = true;
            }

            if (
                this.humeSecretKey ||
                this.humeApiKey !== this.originalHumeApiKey
            ) {
                update.humeConfig = {
                    apiKey: this.humeApiKey || null,
                    secretKey: this.humeSecretKey || null,
                };
                hasUpdate = true;
            }

            if (!hasUpdate) {
                this.showUpdateComIdConfig = false;
                this.showUpdatePlayerConfig = false;
                this.showUpdateStudioInfo = false;
                this.showUpdateLoomConfig = false;
                this.showUpdateHumeConfig = false;
                return;
            }
            const result = await authManager.client.updateStudio(update);

            this.errors = getFormErrors(result);
            if (result.success) {
                this.originalDisplayName = this.displayName;
                this.originalLogoUrl = this.logoUrl;
                this.originalLogoBackgroundColor = this.logoBackgroundColor;
                this.originalAllowedStudioCreators = this.allowedStudioCreators;
                this.originalAb1BootstrapUrl = this.ab1BootstrapUrl;
                this.originalArcGisApiKey = this.arcGisApiKey;
                if (allowedBiosOptions) {
                    this.originalAllowedBiosOptions =
                        this.allowedBiosOptions.slice();
                } else {
                    this.originalAllowedBiosOptions = this.allowedBiosOptions =
                        null;
                }
                this.originalDefaultBiosOption = this.defaultBiosOption =
                    this.defaultBiosOption || null;
                this.originalAutomaticBiosOption = this.automaticBiosOption =
                    this.automaticBiosOption || null;
                this.originalAutomaticBiosOptionInst =
                    this.automaticBiosOptionInst =
                        this.automaticBiosOptionInst || null;
                this.originalNoAutomaticGridPortal =
                    this.noAutomaticGridPortal =
                        this.noAutomaticGridPortal || null;
                this.originalJitsiAppName = this.jitsiAppName;
                this.originalWhat3WordsApiKey = this.what3WordsApiKey;
                this.originalLoomPublicAppId = this.loomPublicAppId;
                this.originalPostHogApiHost = this.postHogApiHost;
                this.originalPostHogApiKey = this.postHogApiKey;
                this.loomPrivateKey = null;
                this.originalHumeApiKey = this.humeApiKey;
                this.humeSecretKey = null;

                this.showUpdateComIdConfig = false;
                this.showUpdatePlayerConfig = false;
                this.showUpdateStudioInfo = false;
                this.showUpdateLoomConfig = false;
                this.showUpdateHumeConfig = false;
            }
        } finally {
            this.isSavingStudio = false;
        }
    }

    async cancelUpdateStudio() {
        this.displayName = this.originalDisplayName;
        this.logoUrl = this.originalLogoUrl;
        this.logoBackgroundColor = this.originalLogoBackgroundColor;
        this.allowedStudioCreators = this.originalAllowedStudioCreators;
        this.ab1BootstrapUrl = this.originalAb1BootstrapUrl;
        this.showUpdateComIdConfig = false;
        this.showUpdatePlayerConfig = false;
        this.showUpdateStudioInfo = false;
        this.showUpdateLoomConfig = false;
        this.showUpdateHumeConfig = false;
        this.showUpdateStoreConfig = false;
    }

    private async _loadPageInfo() {
        this._loadStudioInfo();
        this._loadMembers();
        this.loadCustomDomains();
    }

    private async _loadStudioInfo() {
        try {
            const studioId = this.studioId;
            this.isLoadingInfo = true;
            const result = await authManager.client.getStudio({
                studioId: this.studioId,
            });
            if (studioId === this.studioId && result.success === true) {
                this.originalDisplayName = this.displayName =
                    result.studio.displayName;
                this.originalLogoUrl = this.logoUrl = result.studio.logoUrl;
                this.originalLogoBackgroundColor = this.logoBackgroundColor =
                    result.studio.playerConfig?.logoBackgroundColor ?? '';
                this.requestedComId = this.comId = result.studio.comId;
                this.ownerStudioComId = result.studio.ownerStudioComId;
                this.comIdFeatures = result.studio.comIdFeatures;
                this.loomFeatures = result.studio.loomFeatures;
                this.humeFeatures = result.studio.humeFeatures;
                this.storeFeatures = result.studio.storeFeatures ?? {
                    allowed: false,
                    currencyLimits: {},
                };
                this.stripeAccountStatus = result.studio.stripeAccountStatus;
                this.stripeRequirementsStatus =
                    result.studio.stripeRequirementsStatus;
                this.originalAllowedStudioCreators =
                    this.allowedStudioCreators =
                        result.studio.comIdConfig?.allowedStudioCreators ??
                        'anyone';
                this.loginEmail = result.studio.comIdConfig?.loginEmail ?? null;
                this.emailServer = result.studio.emailServerConfig ?? null;
                this.originalAb1BootstrapUrl = this.ab1BootstrapUrl =
                    result.studio.playerConfig?.ab1BootstrapURL ?? null;
                this.originalArcGisApiKey = this.arcGisApiKey =
                    result.studio.playerConfig?.arcGisApiKey ?? null;
                this.originalAllowedBiosOptions = this.allowedBiosOptions =
                    result.studio.playerConfig?.allowedBiosOptions ?? null;
                this.originalDefaultBiosOption = this.defaultBiosOption =
                    result.studio.playerConfig?.defaultBiosOption ?? null;
                this.originalAutomaticBiosOption = this.automaticBiosOption =
                    result.studio.playerConfig?.automaticBiosOption ?? null;
                this.originalAutomaticBiosOptionInst =
                    this.automaticBiosOptionInst =
                        result.studio.playerConfig?.automaticBiosOptionInst ??
                        null;
                this.originalNoAutomaticGridPortal =
                    this.noAutomaticGridPortal =
                        result.studio.playerConfig?.noAutomaticGridPortal ??
                        null;
                this.originalJitsiAppName = this.jitsiAppName =
                    result.studio.playerConfig?.jitsiAppName ?? null;
                this.originalWhat3WordsApiKey = this.what3WordsApiKey =
                    result.studio.playerConfig?.what3WordsApiKey ?? null;
                this.originalLoomPublicAppId = this.loomPublicAppId =
                    result.studio.loomConfig?.appId ?? null;
                this.originalHumeApiKey = this.humeApiKey =
                    result.studio.humeConfig?.apiKey ?? null;
                this.originalPostHogApiKey = this.postHogApiKey =
                    result.studio.playerConfig?.postHogApiKey ?? null;
                this.originalPostHogApiHost = this.postHogApiHost =
                    result.studio.playerConfig?.postHogApiHost ?? null;
                this.loomPrivateKey = null;
                this.humeSecretKey = null;
            }
        } finally {
            this.isLoadingInfo = false;
        }
    }

    private async _loadMembers() {
        try {
            const studioId = this.studioId;
            this.loadingMembers = true;
            const result = await authManager.client.listStudioMembers({
                studioId: this.studioId,
            });

            if (result.success === false) {
                this.members = [];
                return;
            }

            const members = result.members ?? [];
            if (studioId === this.studioId) {
                this.members = members;
                const userId = authManager.userId;
                const user = this.members.find((m) => m.userId === userId);
                this.isAdmin = user?.role === 'admin';
            }
        } finally {
            this.loadingMembers = false;
        }
    }

    openAddMember() {
        this.showAddMember = true;
        this.addMemberEmail = '';
        this.addMemberRole = 'member';
        this.addMemberErrorCode = null;
    }

    closeAddMember() {
        this.showAddMember = false;
    }

    async addMember() {
        try {
            this.addingMember = true;
            const request: RecordsClientInputs['addStudioMember'] = {
                studioId: this.studioId,
                role: this.addMemberRole as StudioAssignmentRole,
                comId: authManager.getComId() ?? undefined,
            };
            const isEmail = this.addMemberEmail.includes('@');
            if (this.usePrivoLogin && !isEmail) {
                request.addedDisplayName = this.addMemberEmail;
            } else if (isEmail) {
                request.addedEmail = this.addMemberEmail;
            } else if (authManager.supportsSms) {
                request.addedPhoneNumber = this.addMemberEmail;
            } else {
                request.addedUserId = this.addMemberEmail;
            }

            let result = await authManager.client.addStudioMember(request);

            if (
                result.success === false &&
                result.errorCode === 'user_not_found'
            ) {
                if (!request.addedUserId) {
                    // Try adding the user by userId if we didn't already try that
                    const idResult = await authManager.client.addStudioMember({
                        studioId: this.studioId,
                        role: this.addMemberRole as StudioAssignmentRole,
                        addedUserId: this.addMemberEmail,
                    });

                    if (idResult.success === true) {
                        result = idResult;
                    }
                }
            }

            if (result.success === true) {
                this.showAddMember = false;
                this._loadMembers();
            } else {
                this.addMemberErrorCode = result.errorCode;
            }
        } finally {
            this.addingMember = false;
        }
    }

    async revokeMembership(member: ListedStudioMember) {
        const result = await authManager.client.removeStudioMember({
            studioId: this.studioId,
            removedUserId: member.userId,
        });
        if (result.success === true) {
            this._loadMembers();
        }
    }

    startRequestComId() {
        this.showRequestComId = true;
    }

    async requestComId() {
        try {
            this.isSavingStudio = true;

            const comId = this.requestedComId;
            const result = await authManager.client.requestStudioComId({
                studioId: this.studioId,
                comId,
            });
            this.errors = getFormErrors(result);
            if (result.success === true) {
                this.showRequestComId = false;
                if (result.status === 'approved') {
                    this.comId = this.requestedComId = result.comId ?? comId;
                    this.comIdRequestPending = false;
                } else {
                    this.comIdRequestPending = true;
                    this.requestedComId = this.comId;
                }
            }
        } finally {
            this.isSavingStudio = false;
        }
    }

    updatePlayerConfig() {
        this.showUpdatePlayerConfig = true;
    }

    updateComIdConfig() {
        this.showUpdateComIdConfig = true;
    }

    updateLoginEmail() {
        const template = this.loginEmail ?? DEFAULT_LOGIN_EMAIL_TEMPLATE;
        this.loginEmailSubject = template.subject;
        this.loginEmailText = template.text;
        this.loginEmailHtml = template.html ?? '';
        this.loginEmailPreviewMode = template.html ? 'html' : 'text';
        this.errors = [];
        this.showUpdateLoginEmail = true;
    }

    cancelUpdateLoginEmail() {
        this.showUpdateLoginEmail = false;
        this.errors = [];
    }

    async saveLoginEmail() {
        await this._setLoginEmail({
            subject: this.loginEmailSubject,
            text: this.loginEmailText,
            html: this.loginEmailHtml || null,
        });
    }

    async resetLoginEmail() {
        await this._setLoginEmail(null);
    }

    updateEmailServer() {
        const server = this.emailServer;
        this.emailServerHost = server?.host ?? '';
        this.emailServerPort = String(server?.port ?? 587);
        this.emailServerSecure = server?.secure ?? false;
        this.emailServerUsername = server?.username ?? '';
        this.emailServerPassword = '';
        this.emailServerFromAddress = server?.fromAddress ?? '';
        this.emailServerFromName = server?.fromName ?? '';
        this.errors = [];
        this.showUpdateEmailServer = true;
    }

    openEmailServerFromLoginEmail() {
        this.showUpdateLoginEmail = false;
        this.updateEmailServer();
    }

    cancelUpdateEmailServer() {
        this.showUpdateEmailServer = false;
        this.emailServerPassword = '';
        this.errors = [];
    }

    onEmailServerPortChanged() {
        // Port 465 uses TLS from the start, the other ports upgrade the connection with STARTTLS.
        this.emailServerSecure = this.emailServerPort === '465';
    }

    async saveEmailServer() {
        await this._setEmailServer({
            host: this.emailServerHost.trim(),
            port: Number(this.emailServerPort),
            secure: this.emailServerSecure,
            username: this.emailServerUsername,
            password: this.emailServerPassword || undefined,
            fromAddress: this.emailServerFromAddress.trim(),
            fromName: this.emailServerFromName.trim() || null,
        });
    }

    async removeEmailServer() {
        await this._setEmailServer(null);
    }

    private async _setEmailServer(
        emailServerConfig: RecordsClientInputs['updateStudio']['emailServerConfig']
    ) {
        try {
            this.isSavingEmailServer = true;
            this.errors = [];
            const result = await authManager.client.updateStudio({
                id: this.studioId,
                emailServerConfig,
            });

            this.errors = getFormErrors(result);
            if (result.success) {
                this.emailServer = emailServerConfig
                    ? {
                          host: emailServerConfig.host,
                          port: emailServerConfig.port,
                          secure: emailServerConfig.secure,
                          username: emailServerConfig.username,
                          fromAddress: emailServerConfig.fromAddress,
                          fromName: emailServerConfig.fromName ?? null,
                      }
                    : null;
                this.emailServerPassword = '';
                this.showUpdateEmailServer = false;
            }
        } finally {
            this.isSavingEmailServer = false;
        }
    }

    private async _setLoginEmail(loginEmail: LoginEmailTemplate | null) {
        try {
            this.isSavingLoginEmail = true;
            this.errors = [];
            const result = await authManager.client.updateStudio({
                id: this.studioId,
                comIdConfig: {
                    loginEmail,
                },
            });

            this.errors = getFormErrors(result);
            if (result.success) {
                this.loginEmail = loginEmail;
                this.showUpdateLoginEmail = false;
            }
        } finally {
            this.isSavingLoginEmail = false;
        }
    }

    updateStudioInfo() {
        this.showUpdateStudioInfo = true;
    }

    updateLoomConfig() {
        this.showUpdateLoomConfig = true;
    }

    updateHumeConfig() {
        this.showUpdateHumeConfig = true;
    }

    updateStoreConfig() {
        this.showUpdateStoreConfig = true;
    }

    async manageStore() {
        this.isManagingStore = true;
        try {
            const result = await authManager.client.getManageStudioStoreLink({
                studioId: this.studioId,
            });

            if (result.success === true) {
                location.href = result.url;
            }
        } finally {
            this.isManagingStore = false;
        }
    }

    // TODO: Support uploading logos
    // onLogoFileAdded(file: File) {
    //     this.logoFile = file;
    // }

    // onLogoFileRemoved(file: File) {
    //     if (this.logoFile === file) {
    //         this.logoFile = null;
    //     }
    // }
}
