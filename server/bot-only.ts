require("dotenv").config();
import "dotenv/config";
import {
  Client,
  Events,
  GatewayIntentBits,
  REST,
  Routes,
  Message,
  MessageType,
  EmbedBuilder,
  TextChannel,
  ChannelType,
  PermissionFlagsBits,
  MessageFlags,
  ButtonBuilder,
  ButtonStyle,
  ActionRowBuilder,
  ActivityType,
  VoiceState,
  Partials,
  StringSelectMenuInteraction,
  ButtonInteraction,
} from "discord.js";
import logger from "./logger";
import { registerSlashCommands, handleSlashCommand, handleButtonInteraction } from "./discordCommands";
import { handleRoleSelection } from "./roleManager";
import { Role } from "discord.js";

// Define a global interface to ensure TypeScript understands our global variables
declare global {
  var moderatedChannels: Map<
    string,
    {
      defaultReason: string;
      guildId: string;
    }
  >;
  var logChannels: Map<string, string>;
  var userWarnings: Map<
    string,
    Array<{
      id: number;
      reason: string;
      moderator: string;
      timestamp: string;
    }>
  >;
  var paskoChannels: Map<string, string>;
  var ticketCounter: Map<string, number>;
  var activeTickets: Map<
    string,
    {
      channelId: string;
      userId: string;
      type: string;
      timestamp: string;
      ticketType: string;
      requesterName: string;
      requesterId: string;
    }
  >;
  var mediaOnlyChannels: Map<string, { guildId: string; channelName: string }>;
  var joinToCreateChannels: Map<string, {
    guildId: string;
    channelId: string;
    channelName: string;
    isPrivate: boolean;
    createdChannels: Set<string>;
  }>;
  var createdJTCChannels: Map<string, {
    ownerId: string;
    parentJTCId: string;
    isPrivate: boolean;
    createdAt: number;
  }>;
  var discordClient: Client;
}

export class DiscordBot {
  private client: Client;
  private rest: REST;
  private token: string;
  private clientId: string;
  private isConnected: boolean = false;
  private startTime: Date = new Date();

  constructor(token: string, clientId: string) {
    this.token = token;
    this.clientId = clientId;

    // Create Discord client with necessary intents
    this.client = new Client({
      intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.GuildVoiceStates,
        GatewayIntentBits.GuildMessageReactions,
        GatewayIntentBits.DirectMessages,
      ],
      partials: [Partials.Message, Partials.Channel, Partials.Reaction],
    });

    // Create REST instance for API calls
    this.rest = new REST({ version: "10" }).setToken(token);

    // Set the client globally for other modules to access
    global.discordClient = this.client;

    // Initialize global variables
    if (!global.moderatedChannels) global.moderatedChannels = new Map();
    if (!global.logChannels) global.logChannels = new Map();
    if (!global.userWarnings) global.userWarnings = new Map();
    if (!global.paskoChannels) global.paskoChannels = new Map();
    if (!global.ticketCounter) global.ticketCounter = new Map();
    if (!global.activeTickets) global.activeTickets = new Map();
    if (!global.mediaOnlyChannels) global.mediaOnlyChannels = new Map();
    if (!global.joinToCreateChannels) global.joinToCreateChannels = new Map();
    if (!global.createdJTCChannels) global.createdJTCChannels = new Map();

    // Register event handlers
    this.registerEventHandlers();
    
    // Initialize join-to-create system
    this.setupJoinToCreateSystem();
    
    // Configure specific media-only channel
    this.setupSpecificMediaOnlyChannel();
  }

  private registerEventHandlers(): void {
    // Ready event - when bot successfully connects to Discord
    this.client.once(Events.ClientReady, async (c) => {
      this.isConnected = true;
      this.startTime = new Date();
      logger.info(`Bot logged in as ${c.user.tag}`);

      try {
        // Register slash commands (continue even if fails)
        registerSlashCommands(this.rest, this.clientId).catch(error => {
          logger.error('Failed to register commands, but bot will continue:', error);
        });

        // Start Christmas countdown interval (runs daily at midnight)
        this.startChristmasCountdown();
      } catch (error) {
        logger.error("Failed to register slash commands:", error);
      }
    });

    // Guild delete event - when bot leaves a server
    this.client.on(Events.GuildDelete, async (guild) => {
      logger.info(`Bot left guild: ${guild.name} (${guild.id})`);
    });

    // Interaction create event - handles slash commands and button/menu interactions
    this.client.on(Events.InteractionCreate, async (interaction) => {
      try {
        if (interaction.isChatInputCommand()) {
          await handleSlashCommand(interaction);
        } else if (interaction.isStringSelectMenu()) {
          if (interaction.customId === "ticket_select") {
            await this.handleTicketSelection(interaction);
          } else if (interaction.customId === "raffle_select") {
            // Handle raffle selection through button interaction handler
            await handleButtonInteraction(interaction as any);
          } else {
            await handleRoleSelection(interaction);
          }
        } else if (interaction.isButton()) {
          if (interaction.customId.startsWith("close_ticket_")) {
            await this.handleTicketClose(interaction);
          } else if (interaction.customId.startsWith("raffle_")) {
            await handleButtonInteraction(interaction);
          }
        }
      } catch (error) {
        logger.error("Error handling interaction:", error);
      }
    });

    // Message create event - handle media-only channels
    this.client.on(Events.MessageCreate, async (message) => {
      try {
        await this.handleMediaOnlyMessage(message);
      } catch (error) {
        logger.error("Error handling media-only message:", error);
      }
    });

    // Message reaction add event - handle verification
    this.client.on(Events.MessageReactionAdd, async (reaction, user) => {
      try {
        // Fetch partial messages and reactions to ensure we have complete data
        if (reaction.partial) {
          try {
            await reaction.fetch();
          } catch (error) {
            logger.error('Failed to fetch partial reaction:', error);
            return;
          }
        }
        
        if (reaction.message.partial) {
          try {
            await reaction.message.fetch();
          } catch (error) {
            logger.error('Failed to fetch partial message:', error);
            return;
          }
        }
        
        await this.handleVerificationReaction(reaction, user);
      } catch (error) {
        logger.error("Error handling verification reaction:", error);
      }
    });

    // Voice state update event for join-to-create system
    this.client.on(Events.VoiceStateUpdate, async (oldState, newState) => {
      try {
        await this.handleJoinToCreateChannels(oldState, newState);
      } catch (error) {
        logger.error("Error handling join-to-create channels:", error);
      }
    });

    // Guild member remove event - cleanup user data
    this.client.on(Events.GuildMemberRemove, async (member) => {
      try {
        // Clean up user warnings when they leave
        if (global.userWarnings.has(member.id)) {
          global.userWarnings.delete(member.id);
          logger.info(`Cleaned up warnings for user ${member.user?.tag} who left guild ${member.guild.name}`);
        }
      } catch (error) {
        logger.error("Error handling member remove:", error);
      }
    });
  }

  // Handle verification reactions
  private async handleVerificationReaction(reaction: any, user: any): Promise<void> {
    // Skip if user is a bot
    if (user.bot) return;
    
    // Check if it's the aprob emoji on a verification message
    if (reaction.emoji.name === 'aprob' || reaction.emoji.id === 'aprob') {
      const guild = reaction.message.guild;
      if (!guild) return;
      
      try {
        // Get the member object
        const member = await guild.members.fetch(user.id);
        if (!member) return;
        
        // Check if the message contains verification content (KA messages or general welcome messages)
        const messageContent = reaction.message.content?.toLowerCase() || '';
        const embedContent = reaction.message.embeds?.[0]?.description?.toLowerCase() || '';
        const embedTitle = reaction.message.embeds?.[0]?.title?.toLowerCase() || '';
        
        if (messageContent.includes('tuloy po kayo') || embedContent.includes('tuloy po kayo') || 
            embedTitle.includes('tuloy po kayo') || messageContent.includes('verify') || 
            embedContent.includes('verify') || messageContent.includes('welcome') || 
            embedContent.includes('welcome') || embedTitle.includes('welcome')) {

          // Look for "tambay" role specifically
          const tambayRole = guild.roles.cache.find((role: Role) =>
            role.name.toLowerCase().includes('tambay')
          );

          // Get additional verification roles by ID
          const additionalRole1 = guild.roles.cache.get('1251064364929126410');
          const additionalRole2 = guild.roles.cache.get('1251062969635438682');
          
          if (tambayRole) {
            // Add tambay role if user doesn't have it
            if (!member.roles.cache.has(tambayRole.id)) {
              await member.roles.add(tambayRole);
              logger.info(`Tambay role "${tambayRole.name}" added to ${user.tag} via reaction verification`);
            }
            
            // Add additional verification roles
            if (additionalRole1 && !member.roles.cache.has(additionalRole1.id)) {
              await member.roles.add(additionalRole1);
              logger.info(`Additional role "${additionalRole1.name}" added to ${user.tag} via reaction verification`);
            }
            
            if (additionalRole2 && !member.roles.cache.has(additionalRole2.id)) {
              await member.roles.add(additionalRole2);
              logger.info(`Additional role "${additionalRole2.name}" added to ${user.tag} via reaction verification`);
            }
              
            // Send welcome message to specific channel
            try {
              const welcomeChannel = guild.channels.cache.get('1397748954111672352');
              if (welcomeChannel && welcomeChannel.isTextBased()) {
                const welcomeEmbed = new EmbedBuilder()
                  .setColor(0x6E8878)
                  .setTitle(`⋆₊˚ ଘ Welcome, ${user.displayName}! ଓ ˚₊⋆`)
                  .setDescription(`If you haven't already, read the rules and self-assign roles in https://discord.com/channels/1184864945142251530/1400650511257964634!\n\n⁺₊ Don't be a lurker, ${user}! Hindi kami nangangagat (tumatahol lang). ₊⁺`)
                  .setThumbnail(user.displayAvatarURL())
                  .setImage('https://cdn.discordapp.com/attachments/1401918031155826890/1401918648154587267/image.png?ex=689205fc&is=6890b47c&hm=fb890247f395f295b6b65455b28f9b7f3e24dd027e4c622d526977b682a59635&');
                
                await welcomeChannel.send({ embeds: [welcomeEmbed] });
                logger.info(`Welcome message sent to channel 1397748954111672352 for ${user.tag}`);
              }
            } catch (channelError) {
              logger.warn(`Could not send welcome message to channel 1397748954111672352 for ${user.tag}:`, channelError);
            }
            
            // Send confirmation DM
            try {
              const welcomeDM = new EmbedBuilder()
                .setColor(0x00ff00)
                .setTitle('✅ Verification Complete!')
                .setDescription(`Welcome to **${guild.name}**! You have been verified and now have access to all channels.`)
                .setTimestamp();
              
              await user.send({ embeds: [welcomeDM] });
            } catch (dmError) {
              logger.warn(`Could not send verification DM to ${user.tag}:`, dmError);
            }
          } else {
            logger.warn('No tambay role found for verification');
          }
        }
        
      } catch (error) {
        logger.error(`Error handling verification reaction for ${user.tag}:`, error);
      }
    }
  }

  // Handle media-only message processing
  private async handleMediaOnlyMessage(message: Message): Promise<void> {
    // Skip bot messages
    if (message.author.bot) return;
    
    // Check if this channel is set to media-only mode
    const channelId = message.channel.id;
    const guildId = message.guild?.id;
    
    if (!guildId || !global.mediaOnlyChannels || !global.mediaOnlyChannels.has(channelId)) return;
    
    // Get channel data from global map (stored by channelId, not guildId)
    const channelData = global.mediaOnlyChannels.get(channelId);
    if (!channelData || channelData.guildId !== guildId) return;
    
    // Check if message has media attachments
    const hasMedia = message.attachments.size > 0;
    
    // Check for media URLs in message content
    const mediaUrlRegex = /\.(jpg|jpeg|png|gif|webp|mp4|mov|avi|webm|mp3|wav|ogg)(\?.*)?$/i;
    const hasMediaUrl = mediaUrlRegex.test(message.content);
    
    // Check for common media hosting domains
    const mediaHosts = ['imgur.com', 'gyazo.com', 'prnt.sc', 'youtube.com', 'youtu.be', 'twitch.tv', 'spotify.com'];
    const hasMediaHost = mediaHosts.some(host => message.content.includes(host));
    
    // If message has no media content, delete it
    if (!hasMedia && !hasMediaUrl && !hasMediaHost) {
      try {
        await message.delete();
        
        // Send DM to user explaining deletion
        try {
          await message.author.send({
            embeds: [{
              color: 0xff6b6b,
              title: "Message Deleted - Media Only Channel",
              description: `Your message in **${message.guild?.name}** was deleted because <#${channelId}> is set to media-only mode.`,
              fields: [
                {
                  name: "What's allowed:",
                  value: "• Images, videos, and audio files\n• Links to media content\n• Messages with media attachments",
                  inline: false
                },
                {
                  name: "Your message:",
                  value: `"${message.content.slice(0, 200)}${message.content.length > 200 ? '...' : ''}"`,
                  inline: false
                }
              ],
              footer: { text: "Please repost with media content if needed" }
            }]
          });
        } catch (dmError) {
          logger.warn(`Could not send DM to user ${message.author.tag} about media-only deletion:`, dmError);
        }
        
        logger.info(`Deleted text-only message "${message.content}" from ${message.author.tag} in media-only channel ${channelId}`);
        
      } catch (deleteError) {
        logger.error(`Failed to delete message in media-only channel ${channelId}:`, deleteError);
      }
    } else if (hasMedia || hasMediaUrl || hasMediaHost) {
      // Message has media, create thread if it doesn't exist
      try {
        if (message.channel.isTextBased() && 'threads' in message.channel) {
          const thread = await message.startThread({
            name: `💬 ${message.author.displayName}'s post`,
            autoArchiveDuration: 1440, // 24 hours
            reason: 'Auto-thread for media post in media-only channel'
          });
          
          logger.info(`Created thread "${thread.name}" for media post in channel ${channelId}`);
        }
      } catch (threadError) {
        logger.warn(`Could not create thread for media post in channel ${channelId}:`, threadError);
      }
    }
  }

  // Handle ticket selection
  private async handleTicketSelection(interaction: StringSelectMenuInteraction): Promise<void> {
    try {
      const selectedValue = interaction.values[0];
      const user = interaction.user;
      
      // Map selection values to descriptive names
      const ticketTypes: Record<string, string> = {
        'report_concern': '☰ Report a concern',
        'host_event': '✷ Host an event',
        'collaborate': '✎ Collaborate',
        'suggestion': '✾ Suggest an idea',
        'partnership': '⚑ Apply for partnership',
        'other': '⋰ Other'
      };
      
      const ticketType = ticketTypes[selectedValue] || 'Unknown';
      
      // Get the ticket category
      const ticketCategoryId = '1400294589599846511';
      const ticketCategory = interaction.guild?.channels.cache.get(ticketCategoryId);
      
      if (ticketCategory && interaction.guild) {
        // Create a private text channel for the ticket
        const ticketChannel = await interaction.guild.channels.create({
          name: `ticket-${user.username}-${Date.now()}`,
          type: ChannelType.GuildText,
          parent: ticketCategoryId,
          permissionOverwrites: [
            {
              id: interaction.guild.roles.everyone.id,
              deny: [PermissionFlagsBits.ViewChannel]
            },
            {
              id: user.id,
              allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory]
            }
          ],
          reason: `Ticket created by ${user.tag} for: ${ticketType}`
        });
        
        // Store ticket data for logging when closed
        if (!global.activeTickets) {
          global.activeTickets = new Map();
        }
        
        global.activeTickets.set(ticketChannel.id, {
          channelId: ticketChannel.id,
          userId: user.id,
          type: selectedValue,
          timestamp: new Date().toISOString(),
          ticketType: ticketType,
          requesterName: user.username,
          requesterId: user.id
        });
        
        // Create ticket embed
        const ticketEmbed = new EmbedBuilder()
          .setColor(0x6E8878)
          .setTitle('🎫 Support Ticket Created')
          .setDescription(`**Ticket Type:** ${ticketType}\n**Created by:** ${user}\n**Status:** Open\n\nPlease describe your request in detail. A staff member will assist you shortly.`)
          .setTimestamp()
          .setFooter({ text: `Ticket ID: ${ticketChannel.id}` });
        
        // Create close button
        const closeButton = new ActionRowBuilder<ButtonBuilder>()
          .addComponents(
            new ButtonBuilder()
              .setCustomId(`close_ticket_${ticketChannel.id}`)
              .setLabel('🔒 Close Ticket')
              .setStyle(ButtonStyle.Danger)
          );
        
        // Send initial message in channel
        await ticketChannel.send({
          content: `${user} Welcome to your support ticket!`,
          embeds: [ticketEmbed],
          components: [closeButton]
        });
        
        // Reply to the interaction
        await interaction.reply({
          content: `✅ Your ticket has been created! Please check ${ticketChannel} to continue.`,
          flags: MessageFlags.Ephemeral
        });
        
        logger.info(`Ticket created: ${ticketChannel.name} (${ticketChannel.id}) by ${user.tag} for: ${ticketType}`);
        
      } else {
        await interaction.reply({
          content: '❌ Unable to create ticket channel. The ticket category may not be available.',
          flags: MessageFlags.Ephemeral
        });
      }
      
    } catch (error) {
      logger.error('Error handling ticket selection:', error);
      await interaction.reply({
        content: '❌ An error occurred while creating your ticket. Please try again.',
        ephemeral: true
      });
    }
  }

  // Handle ticket close
  private async handleTicketClose(interaction: ButtonInteraction): Promise<void> {
    try {
      const channelId = interaction.customId.replace('close_ticket_', '');
      
      if (interaction.channel && interaction.channel.id === channelId) {
        // Get ticket data for logging
        const ticketData = global.activeTickets?.get(channelId);
        
        if (ticketData) {
          // Create confirmation embed
          const confirmEmbed = new EmbedBuilder()
            .setColor(0xED4245)
            .setTitle('🔒 Ticket Closed')
            .setDescription(`This ticket has been closed by ${interaction.user}.\n\nChannel will be deleted in 10 seconds.`)
            .setTimestamp();
          
          await interaction.reply({
            embeds: [confirmEmbed]
          });
          
          // Log the closed ticket
          const logChannelId = '1400295230099558421';
          const logChannel = interaction.guild?.channels.cache.get(logChannelId);
          
          if (logChannel && logChannel.isTextBased()) {
            const closedAt = new Date();
            const createdAt = new Date(ticketData.timestamp);
            
            // Convert to Chicago CST/CDT time (UTC-6/-5)
            // During summer (CDT), it's UTC-5; during winter (CST), it's UTC-6
            // August is CDT (UTC-5)
            const chicagoOffset = -5 * 60; // -5 hours in minutes for CDT
            const createdAtChicago = new Date(createdAt.getTime() + (chicagoOffset * 60000));
            const closedAtChicago = new Date(closedAt.getTime() + (chicagoOffset * 60000));
            
            const logEmbed = new EmbedBuilder()
              .setColor(0xf57c00)
              .setTitle('🔒 Ticket Closed')
              .addFields(
                { name: 'Ticket:', value: `ticket-1-${ticketData.requesterName}`, inline: false },
                { name: 'Ticket Type', value: ticketData.ticketType, inline: true },
                { name: 'Requester', value: `${ticketData.requesterName}\n(${ticketData.requesterId})`, inline: true },
                { name: 'Closed By', value: `${interaction.user.username}\n(${interaction.user.id})`, inline: true },
                { name: 'Created At', value: `${createdAtChicago.toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}\n${createdAtChicago.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true })}`, inline: true },
                { name: 'Closed At', value: `${closedAtChicago.toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}\n${closedAtChicago.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true })}`, inline: true },
                { name: 'Channel ID', value: channelId, inline: true }
              )
              .setFooter({ text: `${createdAtChicago.toLocaleDateString('en-US', { weekday: 'long' })} at ${createdAtChicago.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true })} • ${closedAtChicago.toLocaleDateString('en-US', { month: 'numeric', day: 'numeric', year: 'numeric' })} ${closedAtChicago.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true })}` })
              .setTimestamp();
            
            await logChannel.send({ embeds: [logEmbed] });
          }
          
          // Remove from active tickets
          global.activeTickets.delete(channelId);
          
          // Delete the channel after a short delay
          setTimeout(async () => {
            try {
              if (interaction.channel && 'delete' in interaction.channel) {
                await interaction.channel.delete('Ticket closed by user');
                logger.info(`Ticket channel ${channelId} closed and deleted by ${interaction.user.tag}`);
              }
            } catch (deleteError) {
              logger.error('Error deleting ticket channel:', deleteError);
            }
          }, 10000);
          
        } else {
          await interaction.reply({
            content: '❌ Ticket data not found.',
            flags: MessageFlags.Ephemeral
          });
        }
        
      } else {
        await interaction.reply({
          content: '❌ This button can only be used in the associated ticket channel.',
          flags: MessageFlags.Ephemeral
        });
      }
      
    } catch (error) {
      logger.error('Error handling ticket close:', error);
      await interaction.reply({
        content: '❌ An error occurred while closing the ticket.',
        flags: MessageFlags.Ephemeral
      });
    }
  }

// Set up join-to-create voice channel system
  private setupJoinToCreateSystem(): void {
    // Initialize global join-to-create channels map
    if (typeof global.joinToCreateChannels === "undefined") {
      global.joinToCreateChannels = new Map();
    }
    if (typeof global.createdJTCChannels === "undefined") {
      global.createdJTCChannels = new Map();
    }

    // Pre-configure the specific JTC channels
    this.configureDefaultJTCChannels();

    logger.info("Join-to-create voice channel system initialized");
  }

  // Configure default JTC channels
  private configureDefaultJTCChannels(): void {
    // Configure exclu-vc as private (invite-only)
    global.joinToCreateChannels.set('1336054025925169226', {
      guildId: '1184864945142251530', // KA server ID
      channelId: '1336054025925169226',
      channelName: 'exclu-vc',
      isPrivate: true,
      createdChannels: new Set()
    });

    // Configure inclu-vc as public
    global.joinToCreateChannels.set('1232496558042517534', {
      guildId: '1184864945142251530', // KA server ID
      channelId: '1232496558042517534',
      channelName: 'inclu-vc',
      isPrivate: false,
      createdChannels: new Set()
    });

    logger.info("Pre-configured JTC channels: exclu-vc (private), inclu-vc (public)");
  }

  // Handle voice state updates for JTC system
  private async handleVoiceStateUpdate(oldState: VoiceState, newState: VoiceState): Promise<void> {
    const guild = newState.guild || oldState.guild;
    if (!guild) return;

    // Handle tambay role dragging restrictions
    await this.handleTambayDragRestrictions(oldState, newState, guild);

    // Handle joining a JTC channel
    if (newState.channelId && global.joinToCreateChannels.has(newState.channelId)) {
      await this.handleJTCJoin(newState, guild);
    }

    // Handle being moved INTO a created private JTC channel
    if (newState.channelId && global.createdJTCChannels.has(newState.channelId)) {
      const jtcChannel = global.createdJTCChannels.get(newState.channelId);
      if (jtcChannel && jtcChannel.isPrivate && newState.member) {
        const user = newState.member.user;
        // Skip if this is the channel owner or if they were already in this channel
        if (user.id !== jtcChannel.ownerId && oldState.channelId !== newState.channelId) {
          await this.handleJTCMemberAdded(newState, user);
        }
      }
    }

    // Handle leaving a created channel (cleanup empty channels)
    if (oldState.channelId && global.createdJTCChannels.has(oldState.channelId)) {
      await this.handleJTCLeave(oldState, guild);
    }
  }

  // Handle tambay role dragging restrictions
  private async handleTambayDragRestrictions(oldState: VoiceState, newState: VoiceState, guild: any): Promise<void> {
    // Check if someone was moved between channels (dragged)
    if (!oldState.channelId || !newState.channelId || oldState.channelId === newState.channelId) {
      return; // No channel change, not a drag
    }

    const member = newState.member;
    if (!member) return;

    // Define channel IDs
    const ALLOWED_DRAG_SOURCE = '1400641173273575454'; // The only channel tambay can drag from
    const TAMBAY_ROLE_ID = '1397749137808150629';

    // Check if the member has tambay role
    const hasTambayRole = member.roles.cache.has(TAMBAY_ROLE_ID);
    if (!hasTambayRole) return; // Not a tambay member, no restrictions

    // Check if the source channel is a JTC channel or created JTC channel
    const isFromJTCChannel = global.joinToCreateChannels.has(oldState.channelId) || 
                            global.createdJTCChannels.has(oldState.channelId);
    
    // If dragged from a JTC channel and it's NOT the allowed source channel
    if (isFromJTCChannel && oldState.channelId !== ALLOWED_DRAG_SOURCE) {
      // This is an unauthorized drag - move the user back
      try {
        await newState.setChannel(oldState.channel);
        
        // Send a warning message to the user
        try {
          const warningEmbed = new EmbedBuilder()
            .setColor(0xFF6B6B)
            .setTitle('⚠️ Dragging Restricted')
            .setDescription(`You can only drag members from <#${ALLOWED_DRAG_SOURCE}>.\n\nYou cannot drag members from JTC voice channels or other generated channels.`)
            .setFooter({ text: 'Contact a moderator if you need assistance' })
            .setTimestamp();

          await member.send({ embeds: [warningEmbed] });
          logger.info(`⚠️ Prevented tambay member ${member.user.tag} from dragging from unauthorized channel ${oldState.channelId}`);
        } catch (dmError) {
          logger.warn(`Could not send drag restriction warning to ${member.user.tag}:`, dmError);
        }

        // Log the restriction
        logger.info(`🚫 Tambay drag restriction: ${member.user.tag} tried to drag from ${oldState.channelId} (not allowed), moved back`);
        
      } catch (error) {
        logger.error(`Failed to enforce tambay drag restriction for ${member.user.tag}:`, error);
      }
    }
  }

  // Handle when someone is moved INTO a private JTC channel
  private async handleJTCMemberAdded(voiceState: VoiceState, user: any): Promise<void> {
    if (!voiceState.channel) return;
    
    try {
      // Grant connect and participation permissions to invited member
      await voiceState.channel.permissionOverwrites.create(user.id, {
        ViewChannel: true,        // Can see channel
        Connect: true,           // Can join the channel
        Speak: true,             // Can speak
        UseVAD: true,            // Can use voice activity
        Stream: true,            // Can stream
        SendMessages: true,      // Can send messages
        ReadMessageHistory: true, // Can read history
        EmbedLinks: true,        // Can embed links  
        AttachFiles: true,       // Can attach files
        UseExternalEmojis: true, // Can use emojis
        AddReactions: true       // Can add reactions
      });
      
      logger.info(`✅ Granted access permissions to ${user.username} for private JTC channel ${voiceState.channel.name}`);
    } catch (error) {
      logger.error(`❌ Failed to grant permissions to ${user.username}:`, error);
    }
  }

  // Handle user joining a JTC channel
  private async handleJTCJoin(voiceState: VoiceState, guild: any): Promise<void> {
    const jtcConfig = global.joinToCreateChannels.get(voiceState.channelId!);
    if (!jtcConfig || !voiceState.member) return;

    const user = voiceState.member.user;
    const originalChannel = guild.channels.cache.get(voiceState.channelId!);
    if (!originalChannel) return;

    try {
      // Create new voice channel
      const newChannelName = `${user.displayName}'s Channel`;
      const newChannel = await guild.channels.create({
        name: newChannelName,
        type: ChannelType.GuildVoice,
        parent: originalChannel.parent,
        userLimit: originalChannel.userLimit || 0,
        bitrate: originalChannel.bitrate,
        reason: 'Join-to-create channel created',
        permissionOverwrites: jtcConfig.isPrivate ? [
          {
            id: guild.roles.everyone.id,
            deny: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect]
          },
          {
            id: user.id,
            allow: [
              PermissionFlagsBits.ViewChannel,
              PermissionFlagsBits.Connect,
              PermissionFlagsBits.Speak,
              PermissionFlagsBits.UseVAD,
              PermissionFlagsBits.Stream,
              PermissionFlagsBits.MoveMembers,
              PermissionFlagsBits.ManageChannels,
              PermissionFlagsBits.ManageRoles
            ]
          }
        ] : [
          {
            id: user.id,
            allow: [PermissionFlagsBits.MoveMembers, PermissionFlagsBits.ManageChannels]
          }
        ]
      });

      // Set up permissions based on channel type
      if (jtcConfig.isPrivate) {
        // Create private channel - visible but invite-only
        const everyoneRole = guild.roles.everyone;
        
        // Allow viewing but deny joining for @everyone
        await newChannel.permissionOverwrites.create(everyoneRole.id, {
          ViewChannel: true,   // Can see the channel
          Connect: false       // Can't join directly
        });
        
        // Give channel owner full permissions
        await newChannel.permissionOverwrites.create(user.id, {
          ViewChannel: true,
          Connect: true,
          Speak: true,
          UseVAD: true,
          Stream: true,
          SendMessages: true,
          ReadMessageHistory: true,
          EmbedLinks: true,
          AttachFiles: true,
          UseExternalEmojis: true,
          AddReactions: true,
          MoveMembers: true,
          ManageChannels: true,
          ManageRoles: true
        });

        // Deny Tambay role from moving members (prevents dragging abuse)
        const tambayRoleId = '1397749137808150629';
        const tambayRole = guild.roles.cache.get(tambayRoleId);
        if (tambayRole) {
          await newChannel.permissionOverwrites.create(tambayRole.id, {
            ViewChannel: true,   // Can see the channel
            Connect: false,      // Can't join directly
            MoveMembers: false   // Can't drag themselves or others in
          });
        }

        // Find and allow administrator/moderator roles
        try {
          const adminRoles = guild.roles.cache.filter((role: any) => {
            return role.permissions.has(PermissionFlagsBits.Administrator) ||
                   role.permissions.has(PermissionFlagsBits.ManageGuild) ||
                   role.permissions.has(PermissionFlagsBits.ManageChannels);
          });
          
          for (const [roleId, role] of adminRoles) {
            if (role.id !== everyoneRole.id) { // Skip @everyone
              await newChannel.permissionOverwrites.create(roleId, {
                ViewChannel: true,
                Connect: true,
                Speak: true,
                UseVAD: true,
                Stream: true,
                SendMessages: true,
                ReadMessageHistory: true,
                EmbedLinks: true,
                AttachFiles: true,
                UseExternalEmojis: true,
                AddReactions: true,
                MoveMembers: true,
                ManageChannels: true
              });
            }
          }
          
          logger.info(`Set permissions for ${adminRoles.size} admin/mod roles on private channel - Tambay role denied MoveMembers`);
        } catch (permError) {
          logger.warn("Error setting mod permissions:", permError);
        }
        
        logger.info(`Created PRIVATE JTC channel "${newChannelName}" - invite-only, owner-controlled access`);
      } else {
        // Public channel - everyone can see and join, owner gets management permissions
        await newChannel.permissionOverwrites.create(user.id, {
          MoveMembers: true,
          ManageChannels: true
        });
        logger.info(`Created PUBLIC JTC channel "${newChannelName}" - visible to all`);
      }

      // Move user to new channel
      await voiceState.setChannel(newChannel);

      // Track the created channel
      global.createdJTCChannels.set(newChannel.id, {
        ownerId: user.id,
        parentJTCId: voiceState.channelId!,
        isPrivate: jtcConfig.isPrivate,
        createdAt: Date.now()
      });

      // Send welcome message if private
      logger.info(`JTC channel created - isPrivate: ${jtcConfig.isPrivate}, channel: ${jtcConfig.channelName}, user: ${user.tag}`);
      
      if (jtcConfig.isPrivate) {
        logger.info(`Preparing to send private JTC welcome message for ${user.tag}`);
        try {
          const embed = new EmbedBuilder()
            .setColor(0x6E8878)
            .setTitle('🔒 Private Voice Channel Created')
            .setDescription(`Welcome to your private voice channel, ${user.displayName}!\n\n**How to invite others:**\n• Drag members from other voice channels into this channel\n• Or ask a moderator to move members here\n\n*Note: Admins and moderators can always see and join this channel.*`)
            .setTimestamp();

          // Send message directly to the created private voice channel
          try {
            await newChannel.send({
              content: `<@${user.id}>`,
              embeds: [embed]
            });
            logger.info(`✅ Successfully sent private JTC welcome message for ${user.tag} to their private voice channel`);
          } catch (channelSendError) {
            logger.warn(`Could not send message to private voice channel, attempting DM to ${user.tag}:`, channelSendError);
            // Fallback: send DM to user if channel message fails
            try {
              await user.send({ embeds: [embed] });
              logger.info(`✅ Successfully sent private JTC welcome message to ${user.tag} via DM`);
            } catch (dmError) {
              logger.error(`❌ Could not send JTC welcome message to ${user.tag} via DM:`, dmError);
            }
          }
        } catch (error) {
          logger.error("❌ Error sending JTC welcome message:", error);
        }
      } else {
        logger.info(`Public JTC channel created for ${user.tag} - no welcome message needed`);
      }

      logger.info(`Created JTC channel "${newChannelName}" for user ${user.tag} (${user.id})`);

    } catch (error) {
      logger.error("Failed to create JTC channel:", error);
    }
  }

  // Handle user leaving a created JTC channel
  private async handleJTCLeave(voiceState: VoiceState, guild: any): Promise<void> {
    const channelConfig = global.createdJTCChannels.get(voiceState.channelId!);
    if (!channelConfig) return;

    const channel = guild.channels.cache.get(voiceState.channelId!);
    if (!channel) return;

    // Wait a moment to avoid race conditions
    setTimeout(async () => {
      try {
        // Refresh channel data
        const updatedChannel = guild.channels.cache.get(voiceState.channelId!);
        if (!updatedChannel) return;

        // If channel is empty, delete it
        if (updatedChannel.members.size === 0) {
          await updatedChannel.delete('Empty JTC channel cleanup');
          global.createdJTCChannels.delete(voiceState.channelId!);
          logger.info(`Deleted empty JTC channel: ${updatedChannel.name}`);
        }
      } catch (error) {
        logger.error("Failed to cleanup JTC channel:", error);
      }
    }, 1000); // 1 second delay
  }

  // Join-to-Create Channel Handler (now calls the complete implementation)
  private async handleJoinToCreateChannels(oldState: VoiceState, newState: VoiceState): Promise<void> {
    await this.handleVoiceStateUpdate(oldState, newState);
  }

  // Configure specific media-only channel
  private setupSpecificMediaOnlyChannel(): void {
    // Initialize media-only channels map if needed
    if (!global.mediaOnlyChannels) {
      global.mediaOnlyChannels = new Map();
    }

    // Configure channel 1397724955411615754 as media-only
    global.mediaOnlyChannels.set('1397724955411615754', {
      guildId: '1184864945142251530', // KA server ID
      channelName: 'media-channel'
    });

    logger.info("Pre-configured media-only channel: 1397724955411615754");
  }

  // Christmas countdown functionality
  private startChristmasCountdown(): void {
    // Implementation for Christmas countdown would go here
    // This is a placeholder for the countdown functionality
  }

  // Connect to Discord
  async connect(): Promise<void> {
    try {
      await this.client.login(this.token);
      logger.info("Discord bot connection initiated");
    } catch (error) {
      logger.error("Failed to connect to Discord:", error);
      throw error;
    }
  }

  // Disconnect from Discord
  async disconnect(): Promise<void> {
    try {
      this.client.destroy();
      this.isConnected = false;
      logger.info("Discord bot disconnected");
    } catch (error) {
      logger.error("Error disconnecting from Discord:", error);
      throw error;
    }
  }

  // Get connection status
  getConnectionStatus(): boolean {
    return this.isConnected;
  }

  // Get uptime
  getUptime(): number {
    return Date.now() - this.startTime.getTime();
  }
}
// Main execution
const main = async () => {
  try {
    const token =
      process.env.DISCORD_TOKEN || process.env.DISCORD_TOKEN;
    const clientId =
      process.env.DISCORD_CLIENT_ID || process.env.DISCORD_APPLICATION_ID;

    if (!token) {
      logger.error(
        "DISCORD_TOKEN (or DISCORD_TOKEN) environment variable is required"
      );
      process.exit(1);
    }

    if (!clientId) {
      logger.error("DISCORD_CLIENT_ID environment variable is required");
      process.exit(1);
    }

    const bot = new DiscordBot(token, clientId);
    await bot.connect();

    // Graceful shutdown handling
    process.on("SIGINT", async () => {
      logger.info("Received SIGINT, shutting down gracefully...");
      await bot.disconnect();
      process.exit(0);
    });

    process.on("SIGTERM", async () => {
      logger.info("Received SIGTERM, shutting down gracefully...");
      await bot.disconnect();
      process.exit(0);
    });
  } catch (error) {
    logger.error("Failed to start Discord bot:", error);
    process.exit(1);
  }
};

if (require.main === module) {
  main();
}
main().catch(err => {
  console.error("Fatal startup error:", err);
});
