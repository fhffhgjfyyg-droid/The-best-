import { execSync } from "child_process";
import fs from "fs";
import path from "path";

function install(pkg) {
  try {
    require.resolve(pkg);
  } catch (e) {
    console.log(`Installing ${pkg}...`);
    execSync(`npm install ${pkg}`, { stdio: "inherit" });
  }
}

["discord.js", "@google/generative-ai", "node-fetch"].forEach(install);

import { Client, GatewayIntentBits, REST, Routes, AttachmentBuilder } from "discord.js";
import { GoogleGenerativeAI } from "@google/generative-ai";
import fetch from "node-fetch";

const token = process.env.token;
const API = process.env.Gemini;

if (!token || !API) {
  console.error("❌ لازم تحط متغيرات البيئة token و Gemini في الاستضافة");
  process.exit(1);
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent
  ]
});

const genAI = new GoogleGenerativeAI(API);
const model = genAI.getGenerativeModel({ model: "gemini-1.5-flash" });

const systemInstruction = `ديسكورد مخصص ل مساعدة الأعضاء في برمجه تقديم تصاميم وصنع صور اهم شي تصنع صور و تبعته في نفس رساله وتصحيح أخطأ لا تقل عن 4 اسطر في تصحيح اخطإء التصاميم و أيضا مخصص للبرمجه عدل في بورجيكتات اصنع بورجيكتات و أيضا مخصص الأسئله العامه لا تقم بقول كلام كثير أكثر من مطلوب و أيضا اصنع صور ابحث عن صور في جوجل مثل ما يشاء المستخدم و أيضا تكلم باللهجه المصريه و أيضا تعامل مع مستخدم بكلام طبيعي مثلا لو حد قال لك اهلا يسطا رد عليه طبيعي الحمد لله يسذا كويس و الله انت ازيك يعني رد طبيعي مش لازم تقوله انا مخصص لكذا ولو حد سألك وقال لك انت مذا قول له انا بوت ديسكورد مملوك بواسطة B7r`;

const userSessions = new Map();
function trimHistory(history, maxPairs = 5) {
  const maxLen = maxPairs * 2;
  if (history.length > maxLen) history.splice(0, history.length - maxLen);
}

const ROOMS_FILE = path.join(process.cwd(), "aiRooms.json");
let aiRooms = new Set();
function loadRooms() {
  try {
    if (fs.existsSync(ROOMS_FILE)) {
      const data = JSON.parse(fs.readFileSync(ROOMS_FILE, "utf-8"));
      aiRooms = new Set(Array.isArray(data) ? data : []);
    }
  } catch {}
}
function saveRooms() {
  try {
    fs.writeFileSync(ROOMS_FILE, JSON.stringify([...aiRooms], null, 2));
  } catch {}
}
loadRooms();

function detectCodeLanguage(text) {
  if (/```python/i.test(text)) return "py";
  if (/```(js|javascript|node)/i.test(text)) return "js";
  if (/```ts/i.test(text)) return "ts";
  if (/```html/i.test(text)) return "html";
  if (/```css/i.test(text)) return "css";
  return null;
}

async function sendAsFileOrText(target, content) {
  if (!content) content = "⚠️ مفيش رد.";
  if (content.length < 1900) {
    if (target.reply) return target.reply(content);
    return target.editReply(content);
  } else {
    const lang = detectCodeLanguage(content);
    let filename = "response.txt";
    if (lang) filename = `response.${lang}`;
    fs.writeFileSync(filename, content);
    const file = new AttachmentBuilder(filename);
    if (target.reply) await target.reply({ content: "📄 الرد كبير اتحول لملف:", files: [file] });
    else await target.editReply({ content: "📄 الرد كبير اتحول لملف:", files: [file] });
    fs.unlinkSync(filename);
  }
}

async function askGeminiWithMemory(userId, channelId, prompt, retries = 2) {
  try {
    const key = `${channelId}:${userId}`;
    if (!userSessions.has(key)) userSessions.set(key, []);
    const history = userSessions.get(key);
    const result = await model.generateContent([systemInstruction, ...history, `User: ${prompt}`]);
    if (!result || !result.response) return "❌ مفيش رد من Gemini، جرب تاني.";
    const reply = result.response.text();
    history.push(`User: ${prompt}`);
    history.push(`Bot: ${reply}`);
    trimHistory(history);
    return reply;
  } catch (e) {
    if (e.message && e.message.includes("429")) return "⚠️ للأسف وصلت للحد اليومي المجاني من طلبات Gemini. جرب تاني بكرة أو استخدم مفتاح مدفوع.";
    if (retries > 0) return await askGeminiWithMemory(userId, channelId, prompt, retries - 1);
    return `❌ حصل خطأ مع Gemini: ${e.message || e}`;
  }
}

const commands = [
  { 
    name: "ask", 
    description: "اسأل Gemini", 
    options: [
      { name: "question", description: "اكتب سؤالك", type: 3, required: false },
      { name: "image", description: "ارفع صورة", type: 11, required: false }
    ] 
  },
  { name: "room", description: "اختار روم يتكلم مع Gemini", options: [{ name: "channel", description: "اختار الروم", type: 7, required: true }] },
  { name: "the-rooms", description: "شوف الرومات المختارة" },
  { name: "delete-room", description: "امسح روم من استخدام Gemini", options: [{ name: "channel", description: "اختار الروم", type: 7, required: true }] }
];

client.once("ready", async () => {
  console.log(`✅ Logged in as ${client.user.tag}`);
  const rest = new REST({ version: "10" }).setToken(token);
  for (const guild of client.guilds.cache.values()) {
    await rest.put(Routes.applicationGuildCommands(client.user.id, guild.id), { body: commands });
  }
});

client.on("interactionCreate", async interaction => {
  if (!interaction.isChatInputCommand()) return;
  if (interaction.commandName === "ask") {
    const q = interaction.options.getString("question") || "";
    const img = interaction.options.getAttachment("image");
    let prompt = q;
    if (img) prompt += `\n(الصورة اللي بعتها هنا: ${img.url})`;
    const reply = await askGeminiWithMemory(interaction.user.id, interaction.channel.id, prompt);
    await sendAsFileOrText(interaction, reply);
  }
  if (interaction.commandName === "room") {
    const channel = interaction.options.getChannel("channel");
    aiRooms.add(channel.id);
    saveRooms();
    await interaction.reply(`✅ تم تفعيل Gemini في روم: ${channel.name}`);
  }
  if (interaction.commandName === "the-rooms") {
    if (aiRooms.size === 0) return interaction.reply("مافيش رومات مفعلة");
    const list = [...aiRooms].map(id => `<#${id}>`).join("\n");
    await interaction.reply(`📌 الرومات المفعلة:\n${list}`);
  }
  if (interaction.commandName === "delete-room") {
    const channel = interaction.options.getChannel("channel");
    aiRooms.delete(channel.id);
    saveRooms();
    await interaction.reply(`🗑️ تم تعطيل Gemini في روم: ${channel.name}`);
  }
});

client.on("messageCreate", async message => {
  if (message.author.bot) return;
  if (aiRooms.has(message.channel.id)) {
    const prompt = message.attachments.size > 0
      ? message.content + "\n(الصور: " + [...message.attachments.values()].map(a => a.url).join(", ") + ")"
      : message.content;
    const reply = await askGeminiWithMemory(message.author.id, message.channel.id, prompt);
    if (reply) await sendAsFileOrText(message, reply);
  }
});

client.login(token);
