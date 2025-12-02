// auth.js - Simple JWT-based authentication
const jwt = require("jsonwebtoken");
const crypto = require("crypto");

const JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString("hex");
const JWT_EXPIRY = "7d";

/**
 * Generate a JWT token for a chat session
 * @param {string} chatId
 * @returns {string} JWT token
 */
function generateToken(chatId) {
  return jwt.sign({ chatId, iat: Date.now() }, JWT_SECRET, { expiresIn: JWT_EXPIRY });
}

/**
 * Verify a JWT token
 * @param {string} token
 * @returns {object|null} decoded token or null if invalid
 */
function verifyToken(token) {
  try {
    return jwt.verify(token, JWT_SECRET);
  } catch (err) {
    return null;
  }
}

/**
 * Middleware to check for valid token in WebSocket handshake
 * Expects token in query string: ws://localhost:5000?token=<jwt>
 * @param {http.IncomingMessage} req
 * @returns {object|null} decoded token or null if invalid
 */
function extractTokenFromRequest(req) {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const token = url.searchParams.get("token");
    if (!token) return null;
    return verifyToken(token);
  } catch (err) {
    return null;
  }
}

module.exports = { generateToken, verifyToken, extractTokenFromRequest, JWT_SECRET };
