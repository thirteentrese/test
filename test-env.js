require('dotenv').config();

const token = process.env.DISCORD_BOT_TOKEN || '';
const clientId = process.env.DISCORD_CLIENT_ID || '';

console.log('DISCORD_BOT_TOKEN length:', token.length);
console.log('DISCORD_BOT_TOKEN preview:', token.slice(0, 10)); // do NOT share full token
console.log('DISCORD_CLIENT_ID:', clientId);
