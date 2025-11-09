// geminiModel.js
import { GoogleGenerativeAI } from "@google/generative-ai";
import dotenv from "dotenv";

dotenv.config();

if (!process.env.GEMINI_API_KEY) {
  console.error("❌ Missing GEMINI_API_KEY in .env file");
  process.exit(1);
}

// Initialize Gemini model
const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);

// Use the most capable Gemini model
export const model = genAI.getGenerativeModel({
  model: "gemini-2.5-flash", // Fast and cost-efficient; change to 1.5-pro if needed
});

console.log("✅ Gemini model initialized successfully");

