import * as I from '../../interfaces';
import * as Utility from '../../utility';
import { updateAllCommands } from './update';
import { deleteRole } from '../database/role';
import {
    ButtonInteraction,
    ChatInputCommandInteraction,
    Client,
    Events,
    Guild,
    GuildMember,
    Interaction,
    RESTPostAPIChatInputApplicationCommandsJSONBody,
    Role,
    SlashCommandBuilder,
    SlashCommandOptionsOnlyBuilder,
} from 'discord.js';

type RegisteredSlashCommand = SlashCommandBuilder | SlashCommandOptionsOnlyBuilder;

type InteractionCallback = (interaction: Interaction) => Promise<any>;
type ChatInputCommandInteractionCallback = (interaction: ChatInputCommandInteraction) => Promise<any>;
type ButtonInteractionCallback = (interaction: ButtonInteraction) => Promise<any>;
interface CommandButtonCallback {
    customId: string;
    callback: InteractionCallback | ButtonInteractionCallback;
}

const client: Client = new Client({
    // No privileged intents: Discord rejects the login unless the application is approved for them.
    intents: ['Guilds', 'GuildMessages', 'GuildModeration'],
});

const commands: {
    [name: string]: {
        original: RegisteredSlashCommand;
        callback: InteractionCallback | ChatInputCommandInteractionCallback;
        buttonCallbacks: CommandButtonCallback[];
    };
} = {};

/**
 * Handles slash command and button interactions.
 *
 * @param {Interaction} interaction
 */
async function handleInteraction(interaction: Interaction) {
    if (!interaction.isChatInputCommand() && !interaction.isButton()) {
        return;
    }

    let commandName: string = '';
    let buttonCallback: CommandButtonCallback = {customId:'', callback: async()=>{}};
    if (interaction.isChatInputCommand()) {
        commandName = interaction.commandName;
    } else if (interaction.isButton()) {
        Object.keys(commands).forEach((key) => {
            let button = commands[key].buttonCallbacks.findIndex(c => c.customId === interaction.customId);
            if (button >= 0) {
                commandName = key;
                buttonCallback = commands[key].buttonCallbacks[button];
            }
        });
    }
    if (commandName === '') return;

    const existingCommand = commands[commandName];
    if (!existingCommand) {
        return;
    }

    try {
        if (interaction.isChatInputCommand() && existingCommand.callback) await existingCommand.callback(interaction);
        if (interaction.isButton()) await buttonCallback.callback(interaction);
    } catch (err) {
        Utility.log.warn(`Error while executing command ${existingCommand.original.name}: ${err}`);
        if (interaction.replied || interaction.deferred) {
            await interaction.followUp({
                //
                content: 'There was an error while executing this command!',
                ephemeral: true,
            });
        } else {
            await interaction.reply({
                //
                content: 'There was an error while executing this command!',
                ephemeral: true,
            });
        }
    }
}

/**
 * Handles role deletion from discord.
 * Will check if that role is assigned to any factories and will delete the role object from db.
 *
 * @param {Interaction} interaction
 */
async function handleRoleDelete(role: Role) {
    try {
        Utility.log.info(`handleRoleDelete for role [${role.name} - ${role.id}]`);

        // Delete role if it exists in the db (i.e if it's a factory role)
        // deleteRole method handles all the validation and edge cases
        await deleteRole(role.id);
    } catch (error) {
        Utility.log.info(`Role [${role.name} - ${role.id}] deletion failed due to error: ${error}`);
    }
}

/**
 * Register a Slash Command
 *
 * @export
 * @param {RegisteredSlashCommand} command
 * @param {(interaction: Interaction) => void} callback
 */
export function register(
    command: RegisteredSlashCommand,
    callback: InteractionCallback | ChatInputCommandInteractionCallback,
    buttonCallbacks: CommandButtonCallback[] = [],
) {
    Utility.log.info(`Added Command: ${command.name}`);
    commands[command.name] = {
        original: command,
        callback,
        buttonCallbacks
    };
}

/**
 * Return the Discord Client
 *
 * @export
 * @return {Client}
 */
export function getClient(): Client {
    return client;
}

/**
 * Get the current Discord Guild where this bot is located.
 *
 * @export
 * @return {(Guild | undefined)}
 */
export function getGuild(): Guild | undefined {
    const config = Utility.config.get() as Required<I.Config>;
    return client.guilds.cache.get(config.GUILD_ID);
}

/**
 * Get a member that is currently in the discord server where the bot is located.
 *
 * @export
 * @param {string} id
 * @return {(GuildMember | undefined)}
 */
export async function getMember(id: string): Promise<GuildMember | undefined> {
    const guild = getGuild();
    if (typeof guild === 'undefined') {
        return undefined;
    }

    try {
        // Without the GuildMembers intent cached roles are never updated, so always ask the API.
        const member = await guild.members.fetch({ user: id, force: true });
        return member;
    } catch (err) {
        return undefined;
    }
}

/**
 * Get member roles.
 *
 * Returns undefined if not found.
 *
 * @export
 * @param {string} discord
 * @return {Promise<string[]>}
 */
export async function getMemberAndRoles(
    discord: string
): Promise<{ member: GuildMember; roles: string[] } | undefined> {
    const member = await getMember(discord);
    if (typeof member === 'undefined') {
        return undefined;
    }

    const roles = member.roles.cache.map((role) => {
        return role.id;
    });

    return { member, roles };
}

/**
 * Initializes a Discord Client with a bot token, and returns true if the bot has authenticated successfully.
 *
 * @export
 * @param {string} token
 * @return {Promise<boolean>}
 */
export async function init(token: string): Promise<boolean> {
    return new Promise((resolve: (result: boolean) => void) => {
        Utility.log.info('Attempting to authenticate');

        const handleError = (err: Error) => {
            Utility.log.error(`Invalid Token, did not Authenticate`);
            client.off(Events.ClientReady, handleReady);
            return resolve(false);
        };

        const handleReady = async () => {
            Utility.log.info(`Authenticated`);
            Utility.log.info(`Discord Bot is Running`);
            client.off(Events.Error, handleError);
            client.on(Events.InteractionCreate, handleInteraction);
            client.on(Events.GuildRoleDelete, handleRoleDelete);

            await import('./commands').catch((err) => {
                Utility.log.error(`Error: ${err}`);
                Utility.log.error(`Could not find commands to import.`);
            });

            const commandList: RESTPostAPIChatInputApplicationCommandsJSONBody[] = [];
            Object.keys(commands).forEach((key) => {
                commandList.push(commands[key].original.toJSON());
            });

            updateAllCommands(commandList);
            return resolve(true);
        };

        client.once(Events.ClientReady, handleReady);
        client.once(Events.Error, handleError);
        client.login(token);
    });
}

/**
 * Get a role in the discord server where the bot is located.
 *
 * @export
 * @param {string} id
 * @return {(Role | undefined)}
 */
export async function getRole(id: string | number): Promise<Role | undefined> {
    const guild = getGuild();
    if (typeof guild === 'undefined') {
        return undefined;
    }

    try {
        if (typeof id === 'number') id = id.toString();
        const role = await guild.roles.fetch(id);
        if (!role) return undefined;
        return role;
    } catch (err) {
        return undefined;
    }
}
