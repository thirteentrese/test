#!/usr/bin/env node

console.log("Start.js: running...");

require("dotenv").config();

const token = process.env.DISCORD_TOKEN;
const clientId = process.env.DISCORD_CLIENT_ID;
console.log("Token length:", token ? token.length : 0);
console.log("Client ID:", clientId);

// 🔧 Register ts-node so Node can understand .ts files
require("ts-node").register({
  transpileOnly: true,
  compilerOptions: {
    module: "commonjs",
  },
});

// Load the TypeScript bot file
require("./server/bot-only.ts");
