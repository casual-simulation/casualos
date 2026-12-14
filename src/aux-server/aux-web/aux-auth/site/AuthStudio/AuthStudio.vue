<template>
    <div class="studio-container">
        <h2>
            <img v-if="logoUrl" :src="logoUrl" class="logo" :alt="studioName" />
            <span v-else>{{ studioName }}</span>
        </h2>

        <auth-subscription :studioId="studioId" />

        <h2>Members</h2>
        <div v-if="loadingMembers">
            <div>
                <md-progress-spinner
                    md-mode="indeterminate"
                    :md-diameter="20"
                    :md-stroke="2"
                ></md-progress-spinner>
            </div>
            <p class="sr-only">Members Loading...</p>
        </div>
        <div v-else-if="members.length === 0">
            <p>No members</p>
        </div>
        <div v-else>
            <md-table>
                <md-table-row>
                    <md-table-head>Name</md-table-head>
                    <md-table-head>Address</md-table-head>
                    <md-table-head>Role</md-table-head>
                    <md-table-head>Is Primary Contact</md-table-head>
                    <md-table-head v-if="isAdmin">Options</md-table-head>
                </md-table-row>

                <md-table-row v-for="member of members" :key="member.userId">
                    <md-table-cell
                        >{{ member.user.name || member.user.email }}
                        <span v-if="member.user.isServiceAccount" class="service-account-label"
                            >(service account)</span
                        ></md-table-cell
                    >
                    <md-table-cell>{{
                        member.user.email || member.user.phoneNumber || member.user.displayName
                    }}</md-table-cell>
                    <md-table-cell>{{ member.role }}</md-table-cell>
                    <md-table-cell>{{ member.isPrimaryContact }}</md-table-cell>
                    <md-table-cell v-if="isAdmin">
                        <md-menu md-align-trigger>
                            <md-button md-menu-trigger class="md-icon-button">
                                <md-icon>more_vert</md-icon>
                                <span class="sr-only">Member Options</span>
                                <md-tooltip>Member Options</md-tooltip>
                            </md-button>
                            <md-menu-content>
                                <md-menu-item @click="revokeMembership(member)"
                                    >Revoke Membership</md-menu-item
                                >
                            </md-menu-content>
                        </md-menu>
                    </md-table-cell>
                </md-table-row>
            </md-table>

            <md-button v-if="isAdmin" class="md-raised md-primary" @click="openAddMember()"
                >Add Member</md-button
            >
        </div>

        <div v-if="isLoadingInfo">
            <div>
                <md-progress-spinner
                    md-mode="indeterminate"
                    :md-diameter="20"
                    :md-stroke="2"
                ></md-progress-spinner>
            </div>
            <p class="sr-only">Info Loading...</p>
        </div>
        <div v-else class="settings-container">
            <h2>Studio Configuration</h2>
            <md-table class="comId-configuration-table">
                <md-table-row>
                    <md-table-head>Feature</md-table-head>
                    <md-table-head>Value</md-table-head>
                </md-table-row>

                <md-table-row @click="updateStudioInfo()">
                    <md-tooltip>The name of the studio. Click to change.</md-tooltip>
                    <md-table-cell>studio.name</md-table-cell>
                    <md-table-cell>{{ originalDisplayName || '(null)' }}</md-table-cell>
                </md-table-row>
                <md-table-row v-if="allowComId" @click="startRequestComId()">
                    <md-tooltip>The comID for this studio. Click to request new comID.</md-tooltip>
                    <md-table-cell>comID</md-table-cell>
                    <md-table-cell
                        >{{ comId || '(null)' }}
                        <span v-if="comIdRequestPending"
                            >(request pending approval)</span
                        ></md-table-cell
                    >
                </md-table-row>
                <md-table-row v-if="allowComId" @click="updateComIdConfig()">
                    <md-tooltip
                        >The URL of the logo that this studio uses. Click to change.</md-tooltip
                    >
                    <md-table-cell>comID.logoURL</md-table-cell>
                    <md-table-cell>{{ originalLogoUrl || '(null)' }}</md-table-cell>
                </md-table-row>
                <md-table-row v-if="allowComId" @click="updateComIdConfig()">
                    <md-tooltip
                        >The background color that should be used when displaying the logo. Click to
                        change.</md-tooltip
                    >
                    <md-table-cell>comID.logoBackgroundColor</md-table-cell>
                    <md-table-cell>{{ originalLogoBackgroundColor || '(null)' }}</md-table-cell>
                </md-table-row>
                <md-table-row v-if="allowComId">
                    <md-tooltip>The maximum number of studios allowed for this comID.</md-tooltip>
                    <md-table-cell>comID.maxStudios</md-table-cell>
                    <md-table-cell>{{ comIdFeatures.maxStudios || 'Unlimited' }}</md-table-cell>
                </md-table-row>
                <md-table-row v-if="allowComId" @click="updateComIdConfig()">
                    <md-tooltip
                        >Whether anyone can create a studio in this comID. Click to
                        change.</md-tooltip
                    >
                    <md-table-cell>comID.allowedStudioCreators</md-table-cell>
                    <md-table-cell>{{ originalAllowedStudioCreators }}</md-table-cell>
                </md-table-row>
                <md-table-row v-if="allowCustomEmails" @click="updateLoginEmail()">
                    <md-tooltip
                        >The email that users get when they request a login code for this comID.
                        Click to change.</md-tooltip
                    >
                    <md-table-cell>comID.loginEmail</md-table-cell>
                    <md-table-cell>{{
                        loginEmail ? loginEmail.subject : '(default)'
                    }}</md-table-cell>
                </md-table-row>
                <md-table-row v-if="allowCustomEmails" @click="updateEmailServer()">
                    <md-tooltip
                        >The SMTP server that this comID's custom emails are sent through. Click to
                        change.</md-tooltip
                    >
                    <md-table-cell>comID.emailServer</md-table-cell>
                    <md-table-cell>{{
                        emailServer
                            ? `${emailServer.host}:${emailServer.port} (${emailServer.fromAddress})`
                            : requireCustomEmailServer
                            ? '(none, required for custom emails)'
                            : '(default)'
                    }}</md-table-cell>
                </md-table-row>
                <md-table-row v-if="allowComId" @click="updatePlayerConfig()">
                    <md-tooltip
                        >The URL of the bootstrapper that should be used for insts that are created
                        with this comID. Click to change.</md-tooltip
                    >
                    <md-table-cell>comID.ab1BootstrapURL</md-table-cell>
                    <md-table-cell>{{ originalAb1BootstrapUrl || '(default)' }}</md-table-cell>
                </md-table-row>
                <md-table-row v-if="allowComId" @click="updatePlayerConfig()">
                    <md-tooltip>The list of options that can be selected from the BIOS.</md-tooltip>
                    <md-table-cell>comID.allowedBiosOptions</md-table-cell>
                    <md-table-cell>{{ originalAllowedBiosOptions || '(default)' }}</md-table-cell>
                </md-table-row>
                <md-table-row v-if="allowComId" @click="updatePlayerConfig()">
                    <md-tooltip>The option that is selected in the BIOS by default.</md-tooltip>
                    <md-table-cell>comID.defaultBiosOption</md-table-cell>
                    <md-table-cell>{{ originalDefaultBiosOption || '(default)' }}</md-table-cell>
                </md-table-row>
                <md-table-row v-if="allowComId" @click="updatePlayerConfig()">
                    <md-tooltip
                        >The option that is automatically executed when no BIOS option is specified
                        in the URL.</md-tooltip
                    >
                    <md-table-cell>comID.automaticBiosOption</md-table-cell>
                    <md-table-cell>{{ originalAutomaticBiosOption || '(default)' }}</md-table-cell>
                </md-table-row>
                <md-table-row v-if="allowComId" @click="updatePlayerConfig()">
                    <md-tooltip
                        >The inst that should be automatically loaded when executing the automatic
                        BIOS option. Has no effect if the automatic BIOS option is not
                        set.</md-tooltip
                    >
                    <md-table-cell>comID.automaticBiosOptionInst</md-table-cell>
                    <md-table-cell>{{
                        originalAutomaticBiosOptionInst || '(default)'
                    }}</md-table-cell>
                </md-table-row>
                <md-table-row v-if="allowComId" @click="updatePlayerConfig()">
                    <md-tooltip>Whether to disable loading the grid portal by default.</md-tooltip>
                    <md-table-cell>comID.noAutomaticGridPortal</md-table-cell>
                    <md-table-cell>{{
                        originalNoAutomaticGridPortal || '(default)'
                    }}</md-table-cell>
                </md-table-row>
                <md-table-row v-if="allowComId" @click="updatePlayerConfig()">
                    <md-tooltip
                        >The name of the Jitsi App that should be used for the
                        meetPortal.</md-tooltip
                    >
                    <md-table-cell>comID.jitsiAppName</md-table-cell>
                    <md-table-cell>{{ originalJitsiAppName || '(default)' }}</md-table-cell>
                </md-table-row>
                <md-table-row v-if="allowComId" @click="updatePlayerConfig()">
                    <md-tooltip
                        >The API Key that should be used for what3words integration.</md-tooltip
                    >
                    <md-table-cell>comID.what3WordsApiKey</md-table-cell>
                    <md-table-cell>{{ originalWhat3WordsApiKey || '(default)' }}</md-table-cell>
                </md-table-row>
                <md-table-row v-if="allowComId" @click="updatePlayerConfig()">
                    <md-tooltip>The API Key that should be used for PostHog analytics.</md-tooltip>
                    <md-table-cell>comID.postHogApiKey</md-table-cell>
                    <md-table-cell>{{ originalPostHogApiKey || '(default)' }}</md-table-cell>
                </md-table-row>
                <md-table-row v-if="allowComId" @click="updatePlayerConfig()">
                    <md-tooltip
                        >The HTTP Host that should be used for PostHog analytics.</md-tooltip
                    >
                    <md-table-cell>comID.postHogApiHost</md-table-cell>
                    <md-table-cell>{{ originalPostHogApiHost || '(default)' }}</md-table-cell>
                </md-table-row>
                <md-table-row v-if="allowLoom" @click="updateLoomConfig()">
                    <md-tooltip
                        >The public App ID of the Loom app that should be used for the
                        studio.</md-tooltip
                    >
                    <md-table-cell>loom.publicAppId</md-table-cell>
                    <md-table-cell>{{ originalLoomPublicAppId || '(not set)' }}</md-table-cell>
                </md-table-row>
                <md-table-row v-if="allowLoom" @click="updateLoomConfig()">
                    <md-tooltip>The private key that Loom generated for the app.</md-tooltip>
                    <md-table-cell>loom.privateKey</md-table-cell>
                    <md-table-cell>{{ '(secret)' }}</md-table-cell>
                </md-table-row>
                <md-table-row v-if="allowHume" @click="updateHumeConfig()">
                    <md-tooltip>The API key that used to access Hume.</md-tooltip>
                    <md-table-cell>hume.apiKey</md-table-cell>
                    <md-table-cell>{{ originalHumeApiKey || '(not set)' }}</md-table-cell>
                </md-table-row>
                <md-table-row v-if="allowHume" @click="updateHumeConfig()">
                    <md-tooltip>The Secret API key that used to access Hume.</md-tooltip>
                    <md-table-cell>hume.secretKey</md-table-cell>
                    <md-table-cell>{{ '(secret)' }}</md-table-cell>
                </md-table-row>
                <md-table-row v-if="allowStore" @click="updateStoreConfig()">
                    <md-tooltip
                        >The status of the Stripe account that is attached to this
                        studio.</md-tooltip
                    >
                    <md-table-cell>store.account</md-table-cell>
                    <md-table-cell>{{ stripeAccountStatus || '(not setup)' }}</md-table-cell>
                </md-table-row>
                <md-table-row v-if="allowStore" @click="updateStoreConfig()">
                    <md-tooltip>The status of the requirements for the stripe account.</md-tooltip>
                    <md-table-cell>store.requirements</md-table-cell>
                    <md-table-cell>{{ stripeRequirementsStatus || '(not setup)' }}</md-table-cell>
                </md-table-row>
                <md-table-row v-if="allowComId" @click="openCustomDomains()">
                    <md-tooltip>Manage custom domains for this comID. Click to manage.</md-tooltip>
                    <md-table-cell>comID.customDomains</md-table-cell>
                    <md-table-cell>{{ customDomainsCount }} domain(s)</md-table-cell>
                </md-table-row>
            </md-table>
        </div>

        <md-dialog :md-active.sync="showAddMember">
            <md-dialog-content v-if="addingMember">
                <div>
                    <md-progress-spinner
                        md-mode="indeterminate"
                        :md-diameter="20"
                        :md-stroke="2"
                    ></md-progress-spinner>
                </div>
                <p class="sr-only">Adding Member...</p>
            </md-dialog-content>
            <md-dialog-content v-else>
                <md-field :class="addressFieldClass">
                    <label>Email <span v-if="usePrivoLogin">or Display Name</span></label>
                    <md-input v-model="addMemberEmail" />
                    <span v-if="addMemberErrorCode === 'user_not_found'" class="md-error"
                        >No user with this email was found.</span
                    >
                    <span v-else-if="addMemberErrorCode" class="md-error">An error occurred.</span>
                </md-field>
                <md-field>
                    <label>Role</label>
                    <md-select v-model="addMemberRole">
                        <md-option value="admin">Admin</md-option>
                        <md-option value="member">Member</md-option>
                    </md-select>
                </md-field>
            </md-dialog-content>

            <md-dialog-actions>
                <md-button @click="closeAddMember()">Cancel</md-button>
                <md-button class="md-primary" @click="addMember()">Add Member</md-button>
            </md-dialog-actions>
        </md-dialog>

        <md-dialog :md-active.sync="showRequestComId">
            <md-dialog-title> Request comID </md-dialog-title>
            <md-dialog-content>
                <md-field :class="comIdFieldClass">
                    <label for="comId">comID</label>
                    <md-input id="comId" v-model="requestedComId" type="text"></md-input>
                    <field-errors field="comId" :errors="errors" />
                </md-field>
                <field-errors :field="null" :errors="errors" />
            </md-dialog-content>
            <md-dialog-actions>
                <md-button class="md-primary" @click="requestComId()">
                    <md-progress-spinner
                        md-mode="indeterminate"
                        :md-diameter="20"
                        :md-stroke="2"
                        v-if="isSavingStudio"
                    >
                    </md-progress-spinner>
                    <span v-else>Request</span>
                </md-button>
            </md-dialog-actions>
        </md-dialog>

        <md-dialog :md-active.sync="showUpdatePlayerConfig" @md-closed="cancelUpdateStudio()">
            <md-dialog-title> Update Player Config </md-dialog-title>
            <md-dialog-content class="player-config-dialog">
                <md-field :class="ab1BootstrapUrlFieldClass">
                    <label for="ab1BootstrapURL">comID.ab1BootstrapURL</label>
                    <md-input id="ab1BootstrapURL" v-model="ab1BootstrapUrl" type="text"></md-input>
                    <span class="md-helper-text">The URL of the bootstrapper.</span>
                    <field-errors field="playerConfig.ab1BootstrapUrl" :errors="errors" />
                </md-field>
                <md-field :class="allowedBiosOptionsFieldClass">
                    <label for="allowedBiosOptions">comID.allowedBiosOptions</label>
                    <md-select
                        name="allowedBiosOptions"
                        id="allowedBiosOptions"
                        v-model="allowedBiosOptions"
                        multiple
                    >
                        <md-option value="join inst">join inst</md-option>
                        <md-option value="temp">temp</md-option>
                        <md-option value="local inst">local inst</md-option>
                        <md-option value="free inst">free inst</md-option>
                        <md-option value="studio inst">studio inst</md-option>
                        <md-option value="sign in">sign in</md-option>
                        <md-option value="sign up">sign up</md-option>
                        <md-option value="sign out">sign out</md-option>
                    </md-select>
                    <span class="md-helper-text">The allowed BIOS options.</span>
                    <field-errors field="playerConfig.allowedBiosOptions" :errors="errors" />
                </md-field>
                <md-field :class="defaultBiosOptionFieldClass">
                    <label for="defaultBiosOption">comID.defaultBiosOption</label>
                    <md-select
                        name="defaultBiosOption"
                        id="defaultBiosOption"
                        v-model="defaultBiosOption"
                    >
                        <md-option :value="0">(default)</md-option>
                        <md-option value="join inst">join inst</md-option>
                        <md-option value="temp">temp</md-option>
                        <md-option value="local inst">local inst</md-option>
                        <md-option value="free inst">free inst</md-option>
                        <md-option value="studio inst">studio inst</md-option>
                        <md-option value="sign in">sign in</md-option>
                        <md-option value="sign up">sign up</md-option>
                        <md-option value="sign out">sign out</md-option>
                    </md-select>
                    <span class="md-helper-text">The default BIOS option.</span>
                    <field-errors field="playerConfig.defaultBiosOption" :errors="errors" />
                </md-field>
                <md-field :class="automaticBiosOptionFieldClass">
                    <label for="automaticBiosOption">comID.automaticBiosOption</label>
                    <md-select
                        name="automaticBiosOption"
                        id="automaticBiosOption"
                        v-model="automaticBiosOption"
                    >
                        <md-option :value="0">(default)</md-option>
                        <md-option value="join inst">join inst</md-option>
                        <md-option value="temp">temp</md-option>
                        <md-option value="local inst">local inst</md-option>
                        <md-option value="free inst">free inst</md-option>
                        <md-option value="studio inst">studio inst</md-option>
                        <md-option value="sign in">sign in</md-option>
                        <md-option value="sign up">sign up</md-option>
                        <md-option value="sign out">sign out</md-option>
                    </md-select>
                    <span class="md-helper-text">The automatic BIOS option.</span>
                    <field-errors field="playerConfig.automaticBiosOption" :errors="errors" />
                </md-field>
                <md-field :class="automaticBiosOptionInstFieldClass">
                    <label for="automaticBiosOptionInst">comID.automaticBiosOptionInst</label>
                    <md-input
                        id="automaticBiosOptionInst"
                        v-model="automaticBiosOptionInst"
                        type="text"
                    ></md-input>
                    <span class="md-helper-text">
                        The inst that should be loaded when executing the automatic BIOS option.
                    </span>
                    <md-tooltip>
                        The format should be <code>{recordName}/{instName}</code>. For
                        local/public/free insts, recordName can be omitted (e.g.
                        <code>/{instName}</code>).
                    </md-tooltip>
                    <field-errors field="playerConfig.automaticBiosOptionInst" :errors="errors" />
                </md-field>
                <md-field :class="noAutomaticGridPortalFieldClass">
                    <!-- <label for="noAutomaticGridPortal">comID.noAutomaticGridPortal</label> -->
                    <md-checkbox
                        id="noAutomaticGridPortal"
                        class="com-id-checkbox"
                        v-model="noAutomaticGridPortal"
                        >comID.noAutomaticGridPortal</md-checkbox
                    >
                    <span class="md-helper-text">
                        Check this to disable loading the grid portal by default.
                    </span>
                    <field-errors field="playerConfig.noAutomaticGridPortal" :errors="errors" />
                </md-field>
                <md-field :class="jitsiAppNameFieldClass">
                    <label for="jistiAppName">comID.jistiAppName</label>
                    <md-input id="jistiAppName" v-model="jitsiAppName" type="text"></md-input>
                    <span class="md-helper-text"
                        >The name of the
                        <a href="https://jaas.8x8.vc/#/" target="_blank">Jitsi App</a> that the
                        meetPortal uses.</span
                    >
                    <field-errors field="playerConfig.jistiAppName" :errors="errors" />
                </md-field>
                <md-field :class="what3WordsApiKeyFieldClass">
                    <label for="what3WordsApiKey">comID.what3WordsApiKey</label>
                    <md-input
                        id="what3WordsApiKey"
                        v-model="what3WordsApiKey"
                        type="text"
                    ></md-input>
                    <span class="md-helper-text"
                        >The <a href="https://what3words.com/">what3words</a> API Key.</span
                    >
                    <field-errors field="playerConfig.what3WordsApiKey" :errors="errors" />
                </md-field>
                <md-field :class="arcGisApiKeyFieldClass">
                    <label for="arcGisApiKey">comID.ArcGISApiKey</label>
                    <md-input id="arcGisApiKey" v-model="arcGisApiKey" type="text"></md-input>
                    <span class="md-helper-text"
                        >The <a href="https://www.arcgis.com/index.html">ArcGIS</a> API Key that the
                        mapPortal uses.</span
                    >
                    <field-errors field="playerConfig.arcGisApiKey" :errors="errors" />
                </md-field>
                <md-field :class="postHogApiKeyFieldClass">
                    <label for="postHogApiKey">comID.postHogApiKey</label>
                    <md-input id="postHogApiKey" v-model="postHogApiKey" type="text"></md-input>
                    <span class="md-helper-text"
                        >The <a href="https://posthog.com/">PostHog</a> API Key that CasualOS uses
                        for analytics.</span
                    >
                    <field-errors field="playerConfig.postHogApiKey" :errors="errors" />
                </md-field>
                <md-field :class="postHogApiHostFieldClass">
                    <label for="postHogApiHost">comID.postHogApiHost</label>
                    <md-input id="postHogApiHost" v-model="postHogApiHost" type="text"></md-input>
                    <span class="md-helper-text"
                        >The HTTP Host that CasualOS should use for PostHog analytics.</span
                    >
                    <field-errors field="playerConfig.postHogApiHost" :errors="errors" />
                </md-field>
                <field-errors :field="null" :errors="errors" />
            </md-dialog-content>

            <md-dialog-actions>
                <md-button class="md-primary" @click="saveStudio()">
                    <md-progress-spinner
                        md-mode="indeterminate"
                        :md-diameter="20"
                        :md-stroke="2"
                        v-if="isSavingStudio"
                    >
                    </md-progress-spinner>
                    <span v-else>Save</span>
                </md-button>
            </md-dialog-actions>
        </md-dialog>

        <md-dialog :md-active.sync="showUpdateComIdConfig" @md-closed="cancelUpdateStudio()">
            <md-dialog-title> Update comID Config </md-dialog-title>
            <md-dialog-content>
                <md-field :class="logoUrlFieldClass">
                    <label for="logoUrl">Logo URL</label>
                    <md-input id="logoUrl" v-model="logoUrl" type="text"></md-input>
                    <field-errors field="logoUrl" :errors="errors" />
                </md-field>
                <md-field :class="logoBackgroundColorFieldClass">
                    <label for="logoBackgroundColor">Logo Background Color</label>
                    <md-input
                        id="logoBackgroundColor"
                        v-model="logoBackgroundColor"
                        type="text"
                    ></md-input>
                    <!-- <md-input id="logoBackgroundColor" v-model="logoBackgroundColor" type="text"></md-input> -->
                    <field-errors field="logoBackgroundColor" :errors="errors" />
                </md-field>
                <!-- TODO: Support uploading logos -->
                <!-- <file-pond :allow-multiple="false" @addFile="onLogoFileAdded" @removeFile="onLogoFileRemoved" accepted-file-types="image/jpeg, image/png, image/gif, image/webp"/> -->
                <md-field :class="allowedStudioCreatorsFieldClass">
                    <label for="logoUrl">Who can create studios?</label>
                    <md-select v-model="allowedStudioCreators">
                        <md-option value="anyone">Anyone</md-option>
                        <md-option value="only-members">Only Members</md-option>
                    </md-select>
                    <field-errors field="comIdConfig.allowedStudioCreators" :errors="errors" />
                </md-field>
                <field-errors :field="null" :errors="errors" />
            </md-dialog-content>
            <md-dialog-actions>
                <md-button class="md-primary" @click="saveStudio()">
                    <md-progress-spinner
                        md-mode="indeterminate"
                        :md-diameter="20"
                        :md-stroke="2"
                        v-if="isSavingStudio"
                    >
                    </md-progress-spinner>
                    <span v-else>Save</span>
                </md-button>
            </md-dialog-actions>
        </md-dialog>

        <md-dialog
            :md-active.sync="showUpdateLoginEmail"
            @md-closed="cancelUpdateLoginEmail()"
            class="login-email-dialog"
        >
            <md-dialog-title> Login Email </md-dialog-title>
            <md-dialog-content>
                <p>
                    Customize the email that users get when they request a login code for this
                    comID. The text and HTML bodies must include <code v-pre>{{ code }}</code
                    >.
                </p>
                <p v-if="missingRequiredEmailServer" class="login-email-warning">
                    Users will get the default email until you
                    <a href="#" @click.prevent="openEmailServerFromLoginEmail()"
                        >set up an email server</a
                    >
                    for this comID.
                </p>
                <md-field :class="loginEmailSubjectFieldClass">
                    <label for="loginEmailSubject">Subject</label>
                    <md-input
                        id="loginEmailSubject"
                        v-model="loginEmailSubject"
                        type="text"
                        maxlength="200"
                    ></md-input>
                    <field-errors field="comIdConfig.loginEmail.subject" :errors="errors" />
                </md-field>
                <md-field :class="loginEmailTextFieldClass">
                    <label for="loginEmailText">Plain Text Body</label>
                    <md-textarea
                        id="loginEmailText"
                        v-model="loginEmailText"
                        md-autogrow
                    ></md-textarea>
                    <field-errors field="comIdConfig.loginEmail.text" :errors="errors" />
                </md-field>
                <md-field :class="loginEmailHtmlFieldClass">
                    <label for="loginEmailHtml">HTML Body (optional)</label>
                    <md-textarea
                        id="loginEmailHtml"
                        v-model="loginEmailHtml"
                        class="login-email-html"
                        md-autogrow
                    ></md-textarea>
                    <field-errors field="comIdConfig.loginEmail.html" :errors="errors" />
                </md-field>

                <h4>Placeholders</h4>
                <md-table class="login-email-placeholders">
                    <md-table-row
                        v-for="placeholder of loginEmailPlaceholders"
                        :key="placeholder.name"
                    >
                        <md-table-cell
                            ><code>{{ placeholder.token }}</code></md-table-cell
                        >
                        <md-table-cell>{{ placeholder.description }}</md-table-cell>
                    </md-table-row>
                </md-table>

                <h4>Preview</h4>
                <div class="login-email-preview-mode">
                    <md-radio
                        v-model="loginEmailPreviewMode"
                        value="html"
                        :disabled="!loginEmailHtml"
                        >HTML</md-radio
                    >
                    <md-radio v-model="loginEmailPreviewMode" value="text">Plain Text</md-radio>
                </div>
                <div class="login-email-preview">
                    <div class="login-email-preview-subject">
                        <strong>Subject:</strong> {{ loginEmailPreview.subject }}
                    </div>
                    <iframe
                        v-if="loginEmailPreviewMode === 'html' && loginEmailPreview.html"
                        class="login-email-preview-html"
                        sandbox=""
                        referrerpolicy="no-referrer"
                        title="HTML email preview"
                        :srcdoc="loginEmailPreview.html"
                    ></iframe>
                    <pre v-else class="login-email-preview-text">{{ loginEmailPreview.text }}</pre>
                </div>
                <field-errors :field="null" :errors="errors" />
            </md-dialog-content>
            <md-dialog-actions>
                <md-button
                    v-if="loginEmail"
                    class="md-accent"
                    @click="resetLoginEmail()"
                    :disabled="isSavingLoginEmail"
                    >Use Default Email</md-button
                >
                <md-button @click="cancelUpdateLoginEmail()">Cancel</md-button>
                <md-button class="md-primary" @click="saveLoginEmail()">
                    <md-progress-spinner
                        md-mode="indeterminate"
                        :md-diameter="20"
                        :md-stroke="2"
                        v-if="isSavingLoginEmail"
                    >
                    </md-progress-spinner>
                    <span v-else>Save</span>
                </md-button>
            </md-dialog-actions>
        </md-dialog>

        <md-dialog
            :md-active.sync="showUpdateEmailServer"
            @md-closed="cancelUpdateEmailServer()"
            class="email-server-dialog"
        >
            <md-dialog-title> Email Server </md-dialog-title>
            <md-dialog-content>
                <p>
                    The SMTP server that this comID's custom emails are sent through. Your SMTP
                    provider (for example your email host, SendGrid, Mailgun or Amazon SES) gives
                    you these settings. The password is stored on the server and is never shown
                    again.
                </p>
                <md-field :class="emailServerFieldClass('host')">
                    <label for="emailServerHost">SMTP Host</label>
                    <md-input
                        id="emailServerHost"
                        v-model="emailServerHost"
                        type="text"
                        placeholder="smtp.example.com"
                    ></md-input>
                    <field-errors field="emailServerConfig.host" :errors="errors" />
                </md-field>
                <md-field :class="emailServerFieldClass('port')">
                    <label for="emailServerPort">Port</label>
                    <md-select
                        id="emailServerPort"
                        v-model="emailServerPort"
                        @md-selected="onEmailServerPortChanged()"
                    >
                        <md-option value="587">587 (STARTTLS)</md-option>
                        <md-option value="465">465 (TLS)</md-option>
                        <md-option value="2525">2525 (STARTTLS)</md-option>
                        <md-option value="25">25 (STARTTLS)</md-option>
                    </md-select>
                    <field-errors field="emailServerConfig.port" :errors="errors" />
                </md-field>
                <md-checkbox v-model="emailServerSecure"
                    >Use TLS from the start (usually port 465). Otherwise STARTTLS is
                    required.</md-checkbox
                >
                <md-field :class="emailServerFieldClass('username')">
                    <label for="emailServerUsername">Username</label>
                    <md-input
                        id="emailServerUsername"
                        v-model="emailServerUsername"
                        type="text"
                        autocomplete="off"
                    ></md-input>
                    <field-errors field="emailServerConfig.username" :errors="errors" />
                </md-field>
                <md-field :class="emailServerFieldClass('password')">
                    <label for="emailServerPassword">Password</label>
                    <md-input
                        id="emailServerPassword"
                        v-model="emailServerPassword"
                        type="password"
                        autocomplete="new-password"
                        :placeholder="emailServer ? 'Leave blank to keep the current password' : ''"
                    ></md-input>
                    <span v-if="emailServer" class="md-helper-text"
                        >Required again if you change the host, port or username.</span
                    >
                    <field-errors field="emailServerConfig.password" :errors="errors" />
                </md-field>
                <md-field :class="emailServerFieldClass('fromAddress')">
                    <label for="emailServerFromAddress">From Email Address</label>
                    <md-input
                        id="emailServerFromAddress"
                        v-model="emailServerFromAddress"
                        type="email"
                        placeholder="no-reply@example.com"
                    ></md-input>
                    <field-errors field="emailServerConfig.fromAddress" :errors="errors" />
                </md-field>
                <md-field :class="emailServerFieldClass('fromName')">
                    <label for="emailServerFromName">From Display Name (optional)</label>
                    <md-input
                        id="emailServerFromName"
                        v-model="emailServerFromName"
                        type="text"
                        maxlength="128"
                    ></md-input>
                    <field-errors field="emailServerConfig.fromName" :errors="errors" />
                </md-field>
                <field-errors :field="null" :errors="errors" />
            </md-dialog-content>
            <md-dialog-actions>
                <md-button
                    v-if="emailServer"
                    class="md-accent"
                    @click="removeEmailServer()"
                    :disabled="isSavingEmailServer"
                    >Remove Email Server</md-button
                >
                <md-button @click="cancelUpdateEmailServer()">Cancel</md-button>
                <md-button class="md-primary" @click="saveEmailServer()">
                    <md-progress-spinner
                        md-mode="indeterminate"
                        :md-diameter="20"
                        :md-stroke="2"
                        v-if="isSavingEmailServer"
                    >
                    </md-progress-spinner>
                    <span v-else>Save</span>
                </md-button>
            </md-dialog-actions>
        </md-dialog>

        <md-dialog :md-active.sync="showUpdateStudioInfo" @md-closed="cancelUpdateStudio()">
            <md-dialog-title> Update Studio Info </md-dialog-title>
            <md-dialog-content>
                <md-field :class="displayNameFieldClass">
                    <label for="displayName">Studio Name</label>
                    <md-input id="displayName" v-model="displayName" type="text"></md-input>
                    <field-errors field="displayName" :errors="errors" />
                </md-field>
                <field-errors :field="null" :errors="errors" />
            </md-dialog-content>
            <md-dialog-actions>
                <md-button class="md-primary" @click="saveStudio()">
                    <md-progress-spinner
                        md-mode="indeterminate"
                        :md-diameter="20"
                        :md-stroke="2"
                        v-if="isSavingStudio"
                    >
                    </md-progress-spinner>
                    <span v-else>Save</span>
                </md-button>
            </md-dialog-actions>
        </md-dialog>

        <md-dialog :md-active.sync="showUpdateLoomConfig" @md-closed="cancelUpdateStudio()">
            <md-dialog-title> Update Loom Config</md-dialog-title>
            <md-dialog-content>
                <md-field :class="loomPublicAppIdFieldClass">
                    <label for="loomPublicAppId">Loom Public App ID</label>
                    <md-input id="loomPublicAppId" v-model="loomPublicAppId" type="text"></md-input>
                    <field-errors field="loomPublicAppId" :errors="errors" />
                </md-field>
                <md-field :class="loomPrivateKeyFieldClass">
                    <label for="loomPrivateKey">Loom Private Key</label>
                    <md-textarea id="loomPrivateKey" v-model="loomPrivateKey"></md-textarea>
                    <field-errors field="loomPrivateKey" :errors="errors" />
                </md-field>
                <field-errors :field="null" :errors="errors" />
            </md-dialog-content>
            <md-dialog-actions>
                <md-button class="md-primary" @click="saveStudio()">
                    <md-progress-spinner
                        md-mode="indeterminate"
                        :md-diameter="20"
                        :md-stroke="2"
                        v-if="isSavingStudio"
                    >
                    </md-progress-spinner>
                    <span v-else>Save</span>
                </md-button>
            </md-dialog-actions>
        </md-dialog>

        <md-dialog :md-active.sync="showUpdateHumeConfig" @md-closed="cancelUpdateStudio()">
            <md-dialog-title> Update Hume Config</md-dialog-title>
            <md-dialog-content>
                <md-field :class="humeApiKeyFieldClass">
                    <label for="humeApiKey">Loom Public App ID</label>
                    <md-input id="humeApiKey" v-model="humeApiKey" type="text"></md-input>
                    <field-errors field="humeConfig.apiKey" :errors="errors" />
                </md-field>
                <md-field :class="humeSecretKeyFieldClass">
                    <label for="humeSecretKey">Hume Secret Key</label>
                    <md-input id="humeSecretKey" v-model="humeSecretKey" type="text"></md-input>
                    <field-errors field="humeConfig.secretKey" :errors="errors" />
                </md-field>
                <field-errors :field="null" :errors="errors" />
            </md-dialog-content>
            <md-dialog-actions>
                <md-button class="md-primary" @click="saveStudio()">
                    <md-progress-spinner
                        md-mode="indeterminate"
                        :md-diameter="20"
                        :md-stroke="2"
                        v-if="isSavingStudio"
                    >
                    </md-progress-spinner>
                    <span v-else>Save</span>
                </md-button>
            </md-dialog-actions>
        </md-dialog>

        <md-dialog :md-active.sync="showUpdateStoreConfig" @md-closed="cancelUpdateStudio()">
            <md-dialog-title>Store</md-dialog-title>
            <md-dialog-content>
                <div v-if="!stripeAccountStatus">
                    <p>Your store account is not setup.</p>
                </div>
                <div v-else-if="stripeAccountStatus === 'active'">
                    <div v-if="stripeRequirementsStatus === 'complete'">
                        <p>Your store account is active.</p>
                    </div>
                    <div v-else>
                        <p>
                            Your store account has been created, but we need some additional
                            information before it can be fully activated.
                        </p>
                    </div>
                </div>
                <div v-else-if="stripeAccountStatus === 'pending'">
                    <div v-if="stripeRequirementsStatus === 'complete'">
                        <p>Your store account is awaiting approval.</p>
                    </div>
                    <div v-else>
                        <p>
                            Your store account has been created, but we need some additional
                            information before it can be fully approved.
                        </p>
                    </div>
                </div>
                <div v-else-if="stripeAccountStatus === 'rejected'">
                    <p>Your store account has been rejected.</p>
                </div>
                <div v-else-if="stripeAccountStatus === 'disabled'">
                    <p>Your store account is disabled.</p>

                    <div v-if="stripeRequirementsStatus === 'complete'"></div>
                    <div v-else>
                        <p>
                            Your store account has been created, but we need some additional
                            information before it can be fully activated.
                        </p>
                        <p>Click "Manage" below to provide the required information.</p>
                    </div>
                </div>
            </md-dialog-content>
            <md-dialog-actions>
                <md-button class="md-primary" @click="manageStore()">
                    <md-progress-spinner
                        md-mode="indeterminate"
                        :md-diameter="20"
                        :md-stroke="2"
                        v-if="isManagingStore"
                    >
                    </md-progress-spinner>
                    <span v-else-if="!stripeAccountStatus">Setup</span>
                    <span v-else>Manage</span>
                </md-button>
            </md-dialog-actions>
        </md-dialog>

        <md-dialog :md-active.sync="showCustomDomains" class="custom-domains-dialog">
            <md-dialog-title>Custom Domains</md-dialog-title>
            <md-dialog-content>
                <div v-if="loadingDomains">
                    <md-progress-spinner
                        md-mode="indeterminate"
                        :md-diameter="20"
                        :md-stroke="2"
                    ></md-progress-spinner>
                    <p class="sr-only">Loading domains...</p>
                </div>
                <div v-else>
                    <div v-if="customDomains.length === 0">
                        <p>No custom domains configured.</p>
                    </div>
                    <md-table v-else>
                        <md-table-row>
                            <md-table-head>Domain Name</md-table-head>
                            <md-table-head>Status</md-table-head>
                            <md-table-head>Last Checked</md-table-head>
                            <md-table-head>Actions</md-table-head>
                        </md-table-row>
                        <md-table-row v-for="domain of customDomains" :key="domain.id">
                            <md-table-cell>{{ domain.domainName }}</md-table-cell>
                            <md-table-cell>
                                <md-chip
                                    v-if="domain.verified && domain.consecutiveFailedChecks > 0"
                                    class="md-accent"
                                >
                                    Check Failing
                                    <md-tooltip
                                        >The last {{ domain.consecutiveFailedChecks }} DNS check(s)
                                        failed. The domain will be unverified if the verification
                                        TXT record is not restored.</md-tooltip
                                    >
                                </md-chip>
                                <md-chip v-else-if="domain.verified" class="md-primary"
                                    >Verified</md-chip
                                >
                                <md-chip v-else>Pending</md-chip>
                            </md-table-cell>
                            <md-table-cell>{{ formatDomainLastChecked(domain) }}</md-table-cell>
                            <md-table-cell>
                                <md-button
                                    v-if="!domain.verified"
                                    class="md-icon-button"
                                    @click="verifyDomain(domain)"
                                    :disabled="verifyingDomain === domain.id"
                                >
                                    <md-icon>verified</md-icon>
                                    <md-tooltip>Verify Domain</md-tooltip>
                                </md-button>
                                <md-button
                                    class="md-icon-button"
                                    @click="editDomainAppConfig(domain)"
                                >
                                    <md-icon>settings</md-icon>
                                    <md-tooltip>Edit App Config</md-tooltip>
                                </md-button>
                                <md-button
                                    class="md-icon-button"
                                    @click="deleteDomain(domain)"
                                    :disabled="deletingDomain === domain.id"
                                >
                                    <md-icon>delete</md-icon>
                                    <md-tooltip>Delete Domain</md-tooltip>
                                </md-button>
                            </md-table-cell>
                        </md-table-row>
                    </md-table>

                    <div v-if="editingAppConfigDomain" class="app-config-section">
                        <h3>App Config for {{ editingAppConfigDomain.domainName }}</h3>
                        <p>
                            A JSON object that apps running on this domain can read to get their own
                            settings. It is returned by the public domain lookup endpoint, so it
                            <strong>must not contain secrets</strong>. Limited to 16 KB.
                        </p>
                        <md-field :class="appConfigFieldClass">
                            <label>App Config (JSON)</label>
                            <md-textarea
                                v-model="appConfigText"
                                class="app-config-input"
                                placeholder='{ "key": "value" }'
                            ></md-textarea>
                            <span v-if="appConfigError" class="md-error">{{ appConfigError }}</span>
                        </md-field>
                        <md-button
                            class="md-raised md-primary"
                            @click="saveDomainAppConfig()"
                            :disabled="savingAppConfig"
                        >
                            <md-progress-spinner
                                v-if="savingAppConfig"
                                md-mode="indeterminate"
                                :md-diameter="20"
                                :md-stroke="2"
                            ></md-progress-spinner>
                            <span v-else>Save</span>
                        </md-button>
                        <md-button
                            @click="clearDomainAppConfig()"
                            :disabled="savingAppConfig || !editingAppConfigDomain.appConfig"
                            >Clear</md-button
                        >
                        <md-button @click="cancelEditDomainAppConfig()" :disabled="savingAppConfig"
                            >Cancel</md-button
                        >
                    </div>

                    <div class="add-domain-section">
                        <h3>Add New Domain</h3>
                        <md-field :class="newDomainFieldClass">
                            <label>Domain Name</label>
                            <md-input v-model="newDomainName" placeholder="example.com"></md-input>
                            <span v-if="domainError" class="md-error">{{ domainError }}</span>
                        </md-field>
                        <md-button
                            class="md-raised md-primary"
                            @click="addDomain()"
                            :disabled="addingDomain || !newDomainName"
                        >
                            <md-progress-spinner
                                v-if="addingDomain"
                                md-mode="indeterminate"
                                :md-diameter="20"
                                :md-stroke="2"
                            ></md-progress-spinner>
                            <span v-else>Add Domain</span>
                        </md-button>
                    </div>

                    <div v-if="verificationRecords" class="verification-instructions">
                        <h3>Verification Instructions</h3>
                        <p>
                            To verify your domain <strong>{{ newDomainName }}</strong
                            >, add the following DNS records:
                        </p>
                        <div
                            class="dns-record"
                            v-for="record in verificationRecords"
                            :key="record.recordType + record.name"
                        >
                            <p>
                                <strong>{{
                                    record.purpose === 'routing'
                                        ? 'Routes traffic to this server'
                                        : 'Proves that this comID owns the domain (required)'
                                }}</strong>
                            </p>
                            <p><strong>Type:</strong> {{ record.recordType }}</p>
                            <p><strong>Name:</strong> {{ record.name }}</p>
                            <p><strong>Value:</strong> {{ record.value }}</p>
                            <p><strong>TTL:</strong> {{ record.ttlSeconds }} seconds</p>
                        </div>
                        <p>
                            After adding the DNS records, click the verify button next to the domain
                            to check verification status. Keep the TXT record in place after the
                            domain is verified. Domains are checked periodically and will be
                            unverified if the TXT record is removed.
                        </p>
                    </div>
                </div>
            </md-dialog-content>
            <md-dialog-actions>
                <md-button @click="closeCustomDomains()">Close</md-button>
            </md-dialog-actions>
        </md-dialog>
    </div>
</template>
<script src="./AuthStudio.ts"></script>
<style src="./AuthStudio.css" scoped></style>
<style src="./AuthStudioGlobals.css"></style>
