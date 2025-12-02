// geminiModel.js (CommonJS)
const { GoogleGenerativeAI } = require("@google/generative-ai");
const dotenv = require("dotenv");

dotenv.config();

if (!process.env.GEMINI_API_KEY) {
  console.warn("⚠️ Missing GEMINI_API_KEY in .env file — Gemini model will not be available");
}

let model = null;
try {
  if (process.env.GEMINI_API_KEY) {
    const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
    model = genAI.getGenerativeModel({ model: "gemini-2.5-flash" });
    console.log("✅ Gemini model initialized successfully");
  }
} catch (err) {
  console.error("❌ Failed to initialize Gemini model:", err);
  model = null;
}

module.exports = { model };

